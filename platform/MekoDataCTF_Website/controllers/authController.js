const User = require('../models/User');
const Setting = require('../models/Setting');
const registrationOtp = require('../services/registrationOtp');
const { createWindow, createSlots, integer, limited } = require('../helpers/traffic');

const STUDENT_ID_RE = /^B[0-9]{7}$/;
const failedLogins = createWindow(integer('LOGIN_FAILURE_LIMIT', 10), 15 * 60_000);
const passwordSlots = createSlots(integer('AUTH_MAX_ACTIVE', 2));

// Chỉ cho phép chuyển hướng nội bộ sau khi đăng nhập
function safeNext(next) {
  return typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') ? next : null;
}

function loginView(res, req, { status = 200, email = '', next = '', errors = [] } = {}) {
  res.status(status).render('auth/login', { title: req.t('auth.loginTitle'), email, next, errors });
}

exports.showLogin = (req, res) => {
  loginView(res, req, { next: req.query.next || '' });
};

exports.login = async (req, res, next) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const key = email.length <= 120 ? email : '';
  const wait = failedLogins.retry(key);
  if (wait) return limited(res, 429, wait, 'login-account', { html: true });
  const release = passwordSlots.take([[key, 1]]);
  if (!release) return limited(res, 503, 1, 'auth', { html: true });
  let user;
  let valid;
  try {
    user = User.findByEmail(email);
    valid = user && await User.verifyPasswordAsync(user, password);
    if (!valid) failedLogins.take(key);
    else failedLogins.clear(key);
  } catch (err) {
    return next(err);
  } finally {
    release();
  }

  if (!valid) {
    return loginView(res, req, { status: 401, email, next: req.body.next || '', errors: [req.t('auth.invalidCredentials')] });
  }

  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = user.id;
    req.flash('success', req.t('auth.loggedIn'));
    res.redirect(safeNext(req.body.next) || (user.role === 'admin' ? '/admin' : '/team'));
  });
};

function registerView(res, req, { status = 200, form = {}, errors = [] } = {}) {
  res.status(status).render('auth/register', {
    title: req.t('auth.registerTitle'),
    form: { email: '', fullName: '', studentId: '', ...form },
    registrationOpen: Setting.isRegistrationOpen(),
    errors,
  });
}

exports.showRegister = (req, res) => registerView(res, req);

// Mỗi thí sinh (đội trưởng hay thành viên) tự tạo tài khoản với họ tên, MSSV; sau đó chọn Tạo đội hoặc Vào đội.
exports.register = async (req, res, next) => {
  const form = {
    email: String(req.body.email || '').trim().toLowerCase(),
    fullName: String(req.body.fullName || '').trim().replace(/\s+/g, ' ').slice(0, 80),
    studentId: String(req.body.studentId || '').trim().toUpperCase(),
  };
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirmPassword || '');

  const errors = [];
  if (!Setting.isRegistrationOpen()) errors.push(req.t('auth.registrationClosed'));
  if (!registrationOtp.acceptsEmail(form.email)) errors.push(req.t('otp.domainRestricted'));
  if (form.fullName.length < 2) errors.push(req.t('auth.fullNameRequired'));
  if (!STUDENT_ID_RE.test(form.studentId)) errors.push(req.t('auth.studentIdInvalid'));
  if (password.length < 8) errors.push(req.t('auth.passwordTooShort'));
  if (password !== confirm) errors.push(req.t('auth.passwordMismatch'));
  if (errors.length === 0 && User.findByEmail(form.email)) errors.push(req.t('auth.emailTaken'));
  if (errors.length === 0 && User.isStudentIdTaken(form.studentId)) errors.push(req.t('auth.studentIdTaken'));
  if (errors.length) return registerView(res, req, { status: 400, form, errors });

  const release = passwordSlots.take();
  if (!release) return limited(res, 503, 1, 'auth', { html: true });
  let pendingId;
  try {
    pendingId = await registrationOtp.begin(form, password);
  } catch (err) {
    const messages = { domainRestricted: 'otp.domainRestricted', taken: 'auth.emailOrStudentTaken', sendLimited: 'otp.sendLimited', mailUnavailable: 'otp.mailUnavailable' };
    if (messages[err.code]) return registerView(res, req, {
      status: err.code === 'sendLimited' ? 429 : err.code === 'mailUnavailable' ? 503 : 409,
      form, errors: [req.t(messages[err.code])],
    });
    return next(err);
  } finally {
    release();
  }
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.pendingRegistration = pendingId;
    req.session.save(err => err ? next(err) : res.redirect('/register/verify'));
  });
};

function otpView(req, res, status = 200, errors = []) {
  const row = registrationOtp.pending(req.session.pendingRegistration);
  if (!row) return res.redirect('/register');
  res.set('Cache-Control', 'no-store');
  return res.status(status).render('auth/verify-email', {
    title: req.t('otp.title'), email: row.email, errors,
  });
}

exports.showVerify = (req, res) => otpView(req, res);

exports.verifyRegistration = (req, res, next) => {
  if (!Setting.isRegistrationOpen()) return otpView(req, res, 403, [req.t('auth.registrationClosed')]);
  const pending = registrationOtp.pending(req.session.pendingRegistration);
  if (pending && !STUDENT_ID_RE.test(pending.student_id)) {
    return otpView(req, res, 400, [req.t('auth.studentIdInvalid')]);
  }
  let result;
  try {
    result = registrationOtp.verify(req.session.pendingRegistration, String(req.body.otp || '').trim());
  } catch (err) {
    if (String(err.code).startsWith('SQLITE_CONSTRAINT')) return otpView(req, res, 409, [req.t('auth.emailOrStudentTaken')]);
    return next(err);
  }
  if (result.error) {
    if (result.error === 'missing') return res.redirect('/register');
    return otpView(req, res, 400, [req.t(result.error === 'taken' ? 'auth.emailOrStudentTaken' : 'otp.' + result.error)]);
  }
  req.session.regenerate(err => {
    if (err) return next(err);
    req.session.userId = Number(result.userId);
    req.flash('success', req.t('otp.verified'));
    req.session.save(err => err ? next(err) : res.redirect('/team'));
  });
};

const resendLimits = createWindow(10, 60 * 60_000);
exports.resendRegistration = async (req, res, next) => {
  if (!Setting.isRegistrationOpen()) return otpView(req, res, 403, [req.t('auth.registrationClosed')]);
  const pending = registrationOtp.pending(req.session.pendingRegistration);
  if (pending && !STUDENT_ID_RE.test(pending.student_id)) {
    return otpView(req, res, 400, [req.t('auth.studentIdInvalid')]);
  }
  if (resendLimits.take(req.ip)) return otpView(req, res, 429, [req.t('otp.sendLimited')]);
  const release = passwordSlots.take();
  if (!release) return limited(res, 503, 1, 'auth', { html: true });
  try {
    req.session.pendingRegistration = await registrationOtp.resend(req.session.pendingRegistration);
    req.session.save(err => err ? next(err) : res.redirect('/register/verify'));
  } catch (err) {
    if (err.code === 'missing') return res.redirect('/register');
    const key = err.code === 'domainRestricted' ? 'otp.domainRestricted'
      : err.code === 'taken' ? 'auth.emailOrStudentTaken'
      : err.code === 'sendLimited' ? 'otp.sendLimited' : 'otp.mailUnavailable';
    return otpView(req, res, err.code === 'sendLimited' ? 429 : 503, [req.t(key)]);
  } finally {
    release();
  }
};

exports.logout = (req, res) => {
  const t = req.t;
  req.session.regenerate(() => {
    req.flash('success', t('auth.loggedOut'));
    res.redirect('/');
  });
};
