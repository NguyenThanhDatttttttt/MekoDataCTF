require('dotenv').config();

const path = require('path');
const crypto = require('crypto');
const { statfs } = require('node:fs/promises');
const express = require('express');
const session = require('express-session');
const BaseSqliteStore = require('better-sqlite3-session-store')(session);
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const expressLayouts = require('express-ejs-layouts');

const db = require('./config/database');
const i18n = require('./middlewares/i18n');
const locals = require('./middlewares/locals');
const csrf = require('./middlewares/csrf');
const { earlyLimit, beforeSubmitBody, activeUploads } = require('./middlewares/traffic');
const { integer, count, drainCounters } = require('./helpers/traffic');
const scoreboard = require('./routes/scoreboard');
const arena = require('./services/arenaService');
const { STAGING } = require('./services/writeupService');
const { renderBody, formatDateTime } = require('./helpers/format');

class SqliteStore extends BaseSqliteStore {
  startInterval() {
    setInterval(() => this.clearExpiredSessions(), this.expired.intervalMs).unref();
  }
}

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';
const requireHttps = process.env.WEBSITE_REQUIRE_HTTPS === '1';

if (!process.env.SESSION_SECRET) {
  console.warn('[!] SESSION_SECRET chưa được đặt trong .env — đang dùng khóa tạm thời.');
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('layout', 'layouts/main');
// Trust only the proxy addresses supplied by the operator. Direct LAN access trusts none.
if (process.env.WEBSITE_TRUSTED_PROXIES) {
  app.set('trust proxy', process.env.WEBSITE_TRUSTED_PROXIES.split(',').map(value => value.trim()));
}

if (requireHttps) {
  app.use((req, res, next) => {
    if (req.secure) return next();
    return res.set('Cache-Control', 'no-store').status(403).type('text/plain').send('Website yêu cầu HTTPS.');
  });
}

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        'default-src': ["'self'"],
        'style-src': ["'self'", 'https://fonts.googleapis.com'],
        'font-src': ["'self'", 'https://fonts.gstatic.com'],
        'img-src': ["'self'", 'data:'],
        // HTTP qua IP LAN: giữ chỉ thị này thì trình duyệt ép CSS/JS sang HTTPS và trang vỡ.
        'upgrade-insecure-requests': isProd ? [] : null,
      },
    },
  })
);
app.use(express.static(path.join(__dirname, 'public'), { maxAge: isProd ? '7d' : 0 }));
app.use(earlyLimit);
app.use(cookieParser());
app.use(
  session({
    store: new SqliteStore({ client: db, expired: { clear: true, intervalMs: 15 * 60 * 1000 } }),
    name: 'mekodata.sid',
    secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: isProd || requireHttps, maxAge: 7 * 24 * 3600 * 1000 },
  })
);
app.use(i18n);
app.use(locals);
app.post('/scoreboard/submit', beforeSubmitBody);
app.use(express.json({ limit: '20kb' }));
app.use(express.urlencoded({ extended: true, limit: '200kb' }));
app.use(require('./middlewares/incidentForm'));
app.use(csrf);
app.use(expressLayouts);

app.locals.renderBody = renderBody;
app.locals.formatDateTime = formatDateTime;

app.use('/', scoreboard);
app.use('/', require('./routes/index'));
app.use('/', require('./routes/auth'));
app.use('/team', require('./routes/team'));
app.use('/admin', require('./routes/admin'));

app.use((req, res) => {
  res.status(404).render('error', { title: '404', message: req.t('errors.notFound') });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status === 413) count('http.413');
  if (req.path.toLowerCase().replace(/\/$/, '') === '/scoreboard/submit' && err.status < 500) {
    return res.status(err.status || 400).json({ error: 'Yêu cầu nộp flag không hợp lệ.' });
  }
  if (err.status === 413) return res.status(413).send('Dữ liệu gửi vượt dung lượng cho phép.');
  count('http.error');
  res.status(500).render('error', { title: '500', message: req.t ? req.t('errors.server') : 'Server error' });
});

// Mở trên mọi card mạng (0.0.0.0) để máy khác trong LAN truy cập được; mỗi lần khởi động tự dò IP LAN hiện tại.
const HOST = process.env.HOST || '0.0.0.0';
async function announceWebsite() {
  const { detectLanAddress } = require('./helpers/lanAddress');
  const lan = await detectLanAddress();
  const lanUrl = `http://${lan.address}:${PORT}`;
  console.log('MekoDataCTF đang chạy:');
  console.log(`  - Máy này : http://localhost:${PORT}`);
  if (HOST !== '0.0.0.0' && HOST !== '::') {
    console.log(`  - Chỉ lắng nghe trên ${HOST} (HOST trong .env) — máy khác có thể không truy cập được.`);
  } else if (lan.address) {
    console.log(`  - LAN     : ${lanUrl}   <- gửi địa chỉ này cho thí sinh (${lan.name})`);
    const others = lan.all.filter((c) => c.address !== lan.address).map((c) => `${c.address} (${c.name})`);
    if (others.length) console.log(`    Card khác: ${others.join(', ')} — đặt PUBLIC_HOST trong .env nếu cần chọn card khác.`);
  } else {
    console.log('  - LAN     : không tìm thấy card mạng nào đang kết nối.');
  }
  // Token đội website → ForcAD: đồng bộ khi khởi động và định kỳ (services/forcadSync.js).
  require('./services/forcadSync').start();
}

if (require.main === module) {
  const timeout = integer('WEBSITE_REQUEST_TIMEOUT_MS', 120_000, { max: 600_000 });
  const metricsInterval = integer('WEBSITE_TRAFFIC_LOG_SECONDS', 60, { min: 0, max: 3600 });
  const server = app.listen(PORT, HOST, announceWebsite);
  server.on('error', err => {
    if (err.code !== 'EADDRINUSE') throw err;
    console.error(`[!] Cổng ${PORT} đang bị một chương trình khác dùng. Tắt chương trình đó hoặc đổi PORT trong .env.`);
    process.exit(1);
  });
  server.requestTimeout = timeout;
  server.headersTimeout = Math.min(timeout, 15_000);

  if (metricsInterval) setInterval(async () => {
    const disk = typeof statfs === 'function' ? await statfs(STAGING).catch(() => null) : null;
    console.log('[website-traffic]', JSON.stringify({
      memoryBytes: process.memoryUsage.rss(),
      diskFreeBytes: disk ? disk.bavail * disk.bsize : null,
      uploads: activeUploads(),
      streams: arena.activeStreams(),
      submissions: scoreboard.activeSubmissions(),
      counters: drainCounters(),
    }));
  }, metricsInterval * 1000).unref();
}

module.exports = app;
