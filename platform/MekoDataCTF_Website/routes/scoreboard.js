const router = require('express').Router();
const arena = require('../services/arenaService');
const arenaMap = require('../config/arenaMap');
const Team = require('../models/Team');
const Setting = require('../models/Setting');
const { sessionTeam } = require('../middlewares/auth');
const { createWindow, createPacer, createSlots, integer, limited, count } = require('../helpers/traffic');
const origin = process.env.FORCAD_URL || 'http://127.0.0.1:18080';
router.get('/scoreboard/team-names', (req, res) => {
  const origin = req.get('origin');
  if (origin) {
    try { const url = new URL(origin); if (url.hostname === req.hostname && url.port === new URL(process.env.FORCAD_URL || 'http://127.0.0.1:18080').port) res.set('Access-Control-Allow-Origin', origin).vary('Origin'); } catch (_) {}
  }
  res.set('Cache-Control', 'no-store').json(Team.publicNames().map(t => ({name:t.name, keys:Team.forcadCandidates(t)})));
});
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const FORCAD_FLAG_BODY_BYTES = 10 * 1024; // nginx on /flags uses client_max_body_size 10K.
const submitPace = createPacer(integer('FLAG_SUBMIT_INTERVAL_MS', 500, { min: 500 }));
const submitSlots = createSlots(integer('FLAG_SUBMIT_MAX_ACTIVE', 3, { min: 3 }));
const readWindow = integer('SCOREBOARD_POLL_INTERVAL_MS', 2000, { min: 1000 });
const readAccount = createWindow(1, readWindow);
const readGuest = createWindow(integer('SCOREBOARD_GUEST_READS', 12), readWindow);

function scoreboardRead(group) {
  return (req, res, next) => {
    const wait = req.user ? readAccount.take(`${group}:${req.user.id}`) : readGuest.take(`${group}:${req.ip}`);
    if (wait) return limited(res, 429, wait, 'scoreboard-read');
    next();
  };
}

function requireScoreboardOpen(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (req.user?.role === 'admin') return next();

  // The competition schedule is entered as local time in Vietnam (UTC+7).
  const { contest_start } = Setting.all();
  const hasOffset = /(?:Z|[+-]\d{2}:\d{2})$/i.test(contest_start);
  const startsAt = Date.parse(hasOffset ? contest_start : contest_start + '+07:00');
  const opensAt = startsAt - ONE_DAY_MS;
  if (Date.now() >= opensAt) return next();

  const date = Number.isFinite(opensAt) ? new Date(opensAt) : null;
  const message = date ? req.t('scoreboard.opensAt', {
    time: date.toLocaleString(req.lang === 'en' ? 'en-GB' : 'vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
    }),
  }) : req.t('scoreboard.scheduleUnavailable');
  if (req.path === '/scoreboard' || req.path === '/scoreboard/') {
    return res.status(403).render('scoreboard-waiting', { title: 'Scoreboard', message });
  }
  return res.status(403).json({ error: message, opens_at: date?.toISOString() ?? null });
}

router.get('/scoreboard', requireScoreboardOpen, (req,res) => {
 // Đội của tài khoản đang đăng nhập (đội trưởng hoặc thành viên): form nộp flag dùng token của đội này.
 // Trình duyệt khớp arenaKeys với danh sách đội ForcAD để khóa ô "Đội của bạn".
 const session = sessionTeam(req);
 const submitTeam = session ? {name:session.team.name, arenaKeys:Team.forcadCandidates(session.team), forcadName:Team.forcadNameOf(session.team), banned:!!session.team.submission_banned} : null;
 res.render('scoreboard',{layout:false,title:'WORLD ARENA',worldGamePage:true,arenaMap,zodiac:arena.ZODIAC,submitTeam});
});
// Trạng thái gộp (điểm, đội + con giáp, service, capture, checker): SSE đẩy trực tiếp, JSON + ETag làm dự phòng.
router.get('/scoreboard/stream', requireScoreboardOpen, (req,res) => arena.subscribe(req,res));
router.get('/scoreboard/state', scoreboardRead('state'), requireScoreboardOpen, (req,res) => arena.sendState(req,res).catch(() => limited(res, 503, 3, 'scoreboard-state')));
// Fixed read-only upstream routes: never relay cookies, credentials or admin APIs.
for (const endpoint of ['tick-status','teams','arena']) {
 router.get('/scoreboard/data/'+endpoint, scoreboardRead(endpoint), requireScoreboardOpen, async (req,res) => {
  res.set('Cache-Control','no-store');
  try {
   const data = await arena.getPublicData(endpoint);
   // defends: feed tùy chọn các lần nộp flag bị chặn (hết hạn/sai định dạng/trùng); chỉ giữ trường công khai.
   const defends = Array.isArray(data.defends) ? data.defends.slice(0,50).map(x => ({tick:x.tick,attacker:x.attacker,victim:x.victim,service:x.service,reason:x.reason,time:x.time})) : [];
   if (endpoint === 'arena') return res.json({services:data.services,captures:data.captures,checks:data.checks,round_losses:data.round_losses,defends});
   if (endpoint === 'teams') return res.json(data.map(t => ({id:t.id,name:t.name})));
   return res.json({mode:data.mode,round:data.round,tick:data.tick,phase:data.phase,deadline:data.deadline,preview_seconds:data.preview_seconds,sla_ticks:data.sla_ticks,tick_seconds:data.tick_seconds,ticks_per_round:data.ticks_per_round,max_rounds:data.max_rounds,scores:data.scores,results:data.results,running:data.running,overall_tick:data.overall_tick});
  } catch (_) { limited(res, 503, 3, 'scoreboard-data'); }
 });
}
// Nộp flag: token lấy từ đội của phiên đăng nhập (không nhận token từ trình duyệt),
// nên ForcAD luôn cộng điểm cho đúng đội đang đăng nhập.
router.post('/scoreboard/submit', requireScoreboardOpen, async (req, res) => {
  const session = sessionTeam(req);
  if (!session) return res.status(401).json({ error: 'Đăng nhập và vào một đội để nộp flag.' });
  if (session.team.submission_banned) return res.status(403).json({ error: req.t('admin.flagBanMessage') });
  const { flags } = req.body || {};
  if (!Array.isArray(flags) || flags.length < 1 || flags.length > 100 || flags.some(f => typeof f !== 'string' || f.length > 100)) {
    return res.status(400).json({ error: 'Kiểm tra danh sách flag (tối đa 100).' });
  }
  const payload = JSON.stringify(flags);
  const tooLarge = { error: 'Lô flag vượt 10 KiB. Hãy chia thành các lô nhỏ hơn.' };
  if (Buffer.byteLength(payload, 'utf8') > FORCAD_FLAG_BODY_BYTES) {
    count('submit.413');
    return res.status(413).json(tooLarge);
  }

  const key = `team:${session.team.id}`;
  const keys = [[key, 1]];
  if (submitSlots.full(keys)) return limited(res, 429, 1, 'submit');
  const release = submitSlots.take(keys);
  if (!release) return limited(res, 503, 1, 'submit');
  const started = Date.now();
  let reachedJudge = false;
  try {
    const wait = submitPace(key);
    if (wait) return limited(res, 429, wait, 'submit');
    reachedJudge = true;
    const upstream = await fetch(new URL('/flags/', origin), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Team-Token': session.team.token },
      body: payload,
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
    const body = await upstream.text();
    if (upstream.status === 429) {
      const seconds = Number(upstream.headers.get('Retry-After'));
      return limited(res, 429, Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 1, 'submit-upstream');
    }
    if (upstream.status === 413) {
      count('submit-upstream.413');
      return res.status(413).json(tooLarge);
    }
    if (upstream.status >= 500) count('submit.upstream-error');
    try {
      return res.status(upstream.status).json(JSON.parse(body));
    } catch (_) {
      return res.status(502).json({ error: `Bộ nhận flag trả lỗi HTTP ${upstream.status}.` });
    }
  } catch (_) {
    count('submit.upstream-unavailable');
    return res.status(503).json({ error: 'Chưa rõ kết quả xử lý flag. Vui lòng kiểm tra trước khi nộp lại.' });
  } finally {
    release();
    if (reachedJudge) count(`submit.upstream-ms.${Date.now() - started < 1000 ? 'under-1000' : '1000-or-more'}`);
  }
});
router.activeSubmissions = () => submitSlots.size;
module.exports=router;
