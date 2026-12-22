const router = require('express').Router();
const adminController = require('../controllers/adminController');
const { requireAdmin } = require('../middlewares/auth');

router.use(requireAdmin);

// Khu quản trị dùng khung riêng (sidebar), không dùng layout của trang công khai.
router.use((req, res, next) => {
  res.locals.layout = 'layouts/admin';
  next();
});

const incident = require('../controllers/incidentController');
router.get('/incidents', incident.list);
router.get('/incidents/summary', incident.summary);
router.get('/incidents/:id/export.json', incident.export);
router.get('/incidents/:id', incident.detail);
router.post('/incidents/:id/comments', incident.comment);
router.post('/incidents/:id/status', incident.update);
router.post('/incidents/:id/quick-status', incident.quickStatus);
router.post('/incidents/delete-all', incident.removeAll);
router.post('/incidents/:id/attachments', incident.upload);
router.get('/incidents/:id/attachments/:attachmentId', incident.download);

router.get('/', adminController.dashboard);
router.get('/contents', adminController.contents);
router.post('/contents', adminController.saveContents);
router.get('/schedule', adminController.schedule);
router.post('/schedule', adminController.saveSchedule);
router.get('/accounts', adminController.accounts);
router.post('/accounts/:id/delete', adminController.deleteAccount);
router.get('/teams', adminController.teams);
router.get('/teams/:id', adminController.teamDetail);
router.post('/teams/:id/delete', adminController.deleteTeam);
router.post('/teams/:id/submission-ban', adminController.submissionBan);
router.post('/teams/:id/token', adminController.regenerateToken);
router.post('/teams/:id/forcad', adminController.saveForcadName);
router.get('/export.xlsx', adminController.exportXlsx);
router.get('/export.csv', adminController.exportCsv);

// Writeup: xem danh sách, tải một tệp, xuất gộp ZIP, xóa một bài, xóa tất cả.
router.get('/writeups', adminController.writeups);
router.get('/writeups/export.zip', adminController.exportWriteups);
router.get('/writeups/:id/download', adminController.downloadWriteup);
router.post('/writeups/:id/delete', adminController.deleteWriteup);
router.post('/writeups/clear', adminController.clearWriteups);

module.exports = router;
