const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const db = require('../config/database');
const User = require('../models/User');

const TTL = 5 * 60_000;
const HOUR = 60 * 60_000;

function acceptsEmail(email) {
  return typeof email === 'string' && email.length <= 120
    && /^[^\s@]+@student\.ctu\.edu\.vn$/i.test(email);
}
const key = process.env.OTP_SECRET || process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
let transport;

db.exec(`
  CREATE TABLE IF NOT EXISTS pending_registrations (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL, full_name TEXT NOT NULL, student_id TEXT NOT NULL,
    otp_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS registration_mail_limits (
    email TEXT PRIMARY KEY COLLATE NOCASE, window_start INTEGER NOT NULL,
    last_sent INTEGER NOT NULL, count INTEGER NOT NULL
  );
`);

function failure(code) { return Object.assign(new Error(code), { code }); }
function hash(id, code) {
  return crypto.createHmac('sha256', key).update(id + ':' + code).digest('hex');
}
function mailer() {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) throw failure('mailUnavailable');
  if (!transport) transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: (process.env.SMTP_SECURE || 'true') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS.replace(/\s/g, '') },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
  });
  return transport;
}
function pending(id) {
  return typeof id === 'string' ? db.prepare('SELECT * FROM pending_registrations WHERE id=?').get(id) : null;
}
const reserve = db.transaction((profile, passwordHash, id, code) => {
  const now = Date.now();
  db.prepare('DELETE FROM pending_registrations WHERE created_at < ?').run(now - HOUR);
  db.prepare('DELETE FROM registration_mail_limits WHERE last_sent < ?').run(now - HOUR);
  const limit = db.prepare('SELECT * FROM registration_mail_limits WHERE email=?').get(profile.email);
  if (limit && now - limit.last_sent < 60000) {
    throw failure('sendLimited');
  }
  if (User.findByEmail(profile.email) || User.isStudentIdTaken(profile.studentId)) throw failure('taken');
  db.prepare(`INSERT INTO registration_mail_limits(email,window_start,last_sent,count) VALUES(?,?,?,1)
    ON CONFLICT(email) DO UPDATE SET
      count=CASE WHEN ?-window_start>=? THEN 1 ELSE count+1 END,
      window_start=CASE WHEN ?-window_start>=? THEN ? ELSE window_start END, last_sent=?`)
    .run(profile.email, now, now, now, HOUR, now, HOUR, now, now);
  db.prepare('DELETE FROM pending_registrations WHERE email=?').run(profile.email);
  db.prepare(`INSERT INTO pending_registrations
    (id,email,password_hash,full_name,student_id,otp_hash,expires_at,created_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .run(id, profile.email, passwordHash, profile.fullName, profile.studentId, hash(id, code), now + TTL, now);
});

async function send(profile, passwordHash) {
  if (!acceptsEmail(profile.email)) throw failure('domainRestricted');
  const sender = mailer();
  const id = crypto.randomBytes(32).toString('hex');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  reserve.immediate(profile, passwordHash, id, code);
  try {
    const result = await sender.sendMail({
      from: process.env.MAIL_FROM || process.env.SMTP_USER,
      to: profile.email,
      subject: 'MekoDataCTF - Email verification / Xác thực email',
      text: `Mã xác thực / Verification code: ${code}

Mã có hiệu lực trong 5 phút và chỉ dùng một lần.
This code expires in 5 minutes and can only be used once.

Nếu bạn không đăng ký, hãy bỏ qua email này.
If you did not register, ignore this email.`,
    });
    if (!result.accepted || !result.accepted.length) throw failure('mailUnavailable');
    const sentAt = Date.now();
    db.prepare('UPDATE pending_registrations SET sent_at=?,expires_at=? WHERE id=?')
      .run(sentAt, sentAt + TTL, id);
    return id;
  } catch (_) {
    db.prepare('DELETE FROM pending_registrations WHERE id=?').run(id);
    throw failure('mailUnavailable');
  }
}

const consume = db.transaction((id, code) => {
  const row = pending(id);
  if (!row) return { error: 'missing' };
  if (!acceptsEmail(row.email)) return { error: 'domainRestricted' };
  if (!row.sent_at || row.expires_at <= Date.now()) return { error: 'expired' };
  if (row.attempts >= 5) return { error: 'locked' };
  const correct = /^\d{6}$/.test(code) && crypto.timingSafeEqual(
    Buffer.from(hash(id, code), 'hex'), Buffer.from(row.otp_hash, 'hex'));
  if (!correct) {
    db.prepare('UPDATE pending_registrations SET attempts=attempts+1 WHERE id=?').run(id);
    return { error: row.attempts + 1 >= 5 ? 'locked' : 'invalid' };
  }
  if (User.findByEmail(row.email) || User.isStudentIdTaken(row.student_id)) return { error: 'taken' };
  const result = db.prepare(`INSERT INTO users(email,password_hash,role,full_name,student_id)
    VALUES(?,?,'contestant',?,?)`).run(row.email, row.password_hash, row.full_name, row.student_id);
  db.prepare('DELETE FROM pending_registrations WHERE id=?').run(id);
  return { userId: result.lastInsertRowid };
});

module.exports = {
  acceptsEmail,
  pending,
  async begin(profile, password) {
    if (!acceptsEmail(profile.email)) throw failure('domainRestricted');
    mailer();
    return send(profile, await bcrypt.hash(password, 10));
  },
  async resend(id) {
    const row = pending(id);
    if (!row) throw failure('missing');
    return send({ email: row.email, fullName: row.full_name, studentId: row.student_id }, row.password_hash);
  },
  verify(id, code) { return consume.immediate(id, code); },
};
