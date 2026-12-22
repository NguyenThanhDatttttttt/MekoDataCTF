const { createWindow, createSlots, integer, limited } = require('../helpers/traffic');
const { sessionTeam } = require('./auth');

const minute = 60_000;
const loginIp = createWindow(integer('LOGIN_IP_LIMIT', 100), 5 * minute);
const registerIp = createWindow(integer('REGISTER_IP_LIMIT', 10), 60 * minute);
const entryIp = createWindow(integer('WEBSITE_IP_LIMIT', 900), minute);
const submitIngress = createWindow(integer('FLAG_INGRESS_PER_SECOND', 8), 1000);
const teamActions = createWindow(integer('TEAM_ACTION_LIMIT', 20), minute);
const memberActions = createWindow(integer('MEMBER_ACTION_LIMIT', 20), minute);
const comments = createWindow(integer('INCIDENT_COMMENT_LIMIT', 20), 5 * minute);
const uploads = createSlots(integer('UPLOAD_MAX_ACTIVE', 2));
const adminUploads = createSlots(1);

function earlyLimit(req, res, next) {
  const path = req.path.replace(/\/$/, '').toLowerCase();
  // Reserve the early IP budget for other traffic. Submissions have their own team budget.
  const submits = req.method === 'POST' && path === '/scoreboard/submit';
  const limiter = req.method === 'POST' && path === '/login' ? loginIp
    : req.method === 'POST' && path === '/register' ? registerIp : entryIp;
  const wait = submits ? 0 : limiter.take(req.ip);
  if (!wait) return next();
  const html = limiter !== entryIp;
  return limited(res, 429, wait, html ? path.slice(1) : 'entry', { plain: html, close: true });
}

function memberAction(req, res, next) {
  const team = sessionTeam(req)?.team;
  const wait = memberActions.retry(req.user.id) || (team && teamActions.retry(team.id));
  if (wait) return limited(res, 429, wait, 'team-action', { html: true });
  memberActions.take(req.user.id);
  if (team) teamActions.take(team.id);
  next();
}

function beforeSubmitBody(req, res, next) {
  const team = sessionTeam(req)?.team;
  if (!team) {
    res.set({ Connection: 'close', 'Cache-Control': 'no-store' });
    return res.status(401).json({ error: 'Đăng nhập và vào một đội để nộp flag.' });
  }
  const wait = submitIngress.take(team.id);
  if (wait) return limited(res, 429, wait, 'submit-ingress', { close: true });
  next();
}

function incidentComment(req, res, next) {
  if (req.incidentCommentLimited) return next();
  const team = sessionTeam(req)?.team;
  if (!team) return next();
  const wait = comments.take(team.id);
  if (wait) return limited(res, 429, wait, 'incident-comment', { html: true, close: true });
  req.incidentCommentLimited = true;
  next();
}

function uploadSlot(req, res, { html = false } = {}) {
  if (process.env.WEBSITE_PAUSE_CONTESTANT_UPLOADS === '1' && req.user.role !== 'admin') {
    limited(res, 503, 15, 'upload-paused', { html, close: true });
    return null;
  }
  const admin = req.user.role === 'admin';
  const pool = admin ? adminUploads : uploads;
  const team = sessionTeam(req)?.team;
  const keys = [[admin ? `admin:${req.user.id}` : `team:${team?.id}`, 1]];
  const status = pool.full(keys) ? 429 : 503;
  const release = pool.take(keys);
  if (!release) limited(res, status, 3, 'upload', { html, close: true });
  return release;
}

module.exports = { earlyLimit, beforeSubmitBody, memberAction, incidentComment, uploadSlot,
  activeUploads: () => uploads.size + adminUploads.size };
