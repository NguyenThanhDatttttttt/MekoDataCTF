const crypto = require('crypto');

// Token CSRF đồng bộ theo session: mọi form POST phải gửi trường _csrf.
module.exports = function csrf(req, res, next) {
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const pathname = req.path.toLowerCase().replace(/\/$/, '');
  if (readOnly && /^\/scoreboard\/(stream|state|data\/[^/]+)$/.test(pathname)) return next();
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  res.locals.csrfToken = req.session.csrfToken;

  if (readOnly) return next();

  const sent = String((req.body && req.body._csrf) || req.get('x-csrf-token') || '');
  const expected = req.session.csrfToken;
  const actual = Buffer.from(sent);
  const secret = Buffer.from(expected);
  if (actual.length === secret.length && crypto.timingSafeEqual(actual, secret)) {
    return next();
  }
  res.status(403).render('error', { title: '403', message: req.t('errors.csrf') });
};
