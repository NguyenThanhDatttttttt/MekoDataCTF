const router = require('express').Router();
const authController = require('../controllers/authController');
const { requireGuest, requireSession } = require('../middlewares/auth');

router.get('/login', requireGuest, authController.showLogin);
router.post('/login', requireGuest, authController.login);
router.get('/register', requireGuest, authController.showRegister);
router.post('/register', requireGuest, authController.register);
router.get('/register/verify', requireGuest, authController.showVerify);
router.post('/register/verify', requireGuest, authController.verifyRegistration);
router.post('/register/resend', requireGuest, authController.resendRegistration);
router.post('/logout', requireSession, authController.logout);

module.exports = router;
