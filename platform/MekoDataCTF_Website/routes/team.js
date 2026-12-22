const router = require('express').Router();
const teamController = require('../controllers/teamController');
const { requireCaptain, requireContestant } = require('../middlewares/auth');
const incident = require('../controllers/incidentController');
const { memberAction } = require('../middlewares/traffic');

router.get('/incidents', requireContestant, incident.list);
router.get('/incidents/new', requireContestant, incident.new);
router.post('/incidents', requireContestant, incident.create);
router.get('/incidents/:id', requireContestant, incident.detail);
router.post('/incidents/:id/comments', requireContestant, incident.comment);
router.post('/incidents/:id/close', requireContestant, incident.close);
router.post('/incidents/:id/attachments', requireContestant, incident.upload);
router.get('/incidents/:id/attachments/:attachmentId', requireContestant, incident.download);

// Chưa có đội: trang chọn Tạo đội / Vào đội. Đã có đội: trang thông tin đội.
router.get('/', requireContestant, teamController.show);
router.post('/profile', requireContestant, memberAction, teamController.saveProfile);
router.post('/create', requireContestant, memberAction, teamController.create);
router.post('/join', requireContestant, memberAction, teamController.join);
router.post('/leave', requireContestant, memberAction, teamController.leave);

// Nộp writeup (tệp nén) — gửi bằng fetch FormData kèm header X-CSRF-Token.
router.post('/writeup', requireContestant, teamController.submitWriteup);
router.post('/writeup/:id/delete', requireContestant, teamController.deleteOwnWriteup);

// Chỉ đội trưởng
router.get('/edit', requireCaptain, teamController.edit);
router.post('/', requireCaptain, memberAction, teamController.save);
router.post('/members/:id/remove', requireCaptain, memberAction, teamController.removeMember);
router.post('/disband', requireCaptain, memberAction, teamController.disband);

module.exports = router;
