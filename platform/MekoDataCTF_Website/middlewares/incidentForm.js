const router = require('express').Router();
const { requireContestant, requireAdmin, sessionTeam } = require('./auth');
const { parseMultipart } = require('../helpers/multipart');
const { MAX_BYTES } = require('../services/incidentService');
const labels = require('../helpers/incidentLabels');
const { incidentComment, uploadSlot } = require('./traffic');
const { count } = require('../helpers/traffic');

// Native multipart forms carry the CSRF token in a field. Decode before the
// global CSRF check, and leave validation and all writes to the controller.
async function decodeForm(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  if (req.user.role !== 'admin' && !sessionTeam(req)) return res.redirect('/team');
  const release = uploadSlot(req, res, { html: true });
  if (!release) return;

  try {
    const { fields, files } = await parseMultipart(req, { maxBytes: 5 * MAX_BYTES + 64 * 1024, maxFileBytes: MAX_BYTES });
    if (res.destroyed) return release();
    res.once('finish', release);
    res.once('close', release);
    req.body = fields;
    req.incidentFiles = files.filter(file => file.filename || file.data.length);
    delete req.teamSession;
    next();
  } catch (error) {
    release();
    if (res.destroyed) return;
    if (!error.status) return next(error);
    if (!req.complete && (error.status !== 400 || !req.headers['content-length'])) res.set('Connection', 'close');
    if (error.status === 413 || error.status === 408) count(`upload.${error.status}`);
    res.status(error.status).send((labels[req.lang] || labels.vi).fileHint);
  }
}
router.post('/team/incidents', requireContestant, decodeForm);
router.post('/team/incidents/:id/comments', requireContestant, incidentComment, decodeForm);
router.post('/admin/incidents/:id/comments', requireAdmin, decodeForm);

module.exports = router;
