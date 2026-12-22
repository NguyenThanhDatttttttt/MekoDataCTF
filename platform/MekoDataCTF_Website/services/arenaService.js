// Dữ liệu World Arena dùng chung cho mọi người xem.
// - Một vòng lấy dữ liệu ForcAD: cache ngắn + gộp các yêu cầu đồng thời (không gọi ForcAD theo số người xem).
// - /scoreboard/state: JSON có ETag (304 khi không đổi).
// - /scoreboard/stream: Server-Sent Events, đẩy trạng thái mới ngay khi đổi; chỉ chạy vòng hỏi khi có người xem.
// Chỉ chuyển tiếp danh sách trường công khai cố định; không bao giờ trả flag, token hay dữ liệu checker riêng.
const crypto = require('crypto');
const Setting = require('../models/Setting');
const Team = require('../models/Team');
const { withRegisteredNames } = require('../helpers/arenaTeamNames');
const ZODIAC = require('../config/zodiac');
const { sessionTeam } = require('../middlewares/auth');
const { createSlots, integer, limited, count } = require('../helpers/traffic');

const ORIGIN = process.env.FORCAD_URL || 'http://127.0.0.1:18080';
const STATE_TTL = 1500;      // ms: dữ liệu dùng lại cho các yêu cầu sát nhau
const TEAMS_TTL = 30000;     // ms: danh sách đội ít thay đổi
const PUSH_INTERVAL = 2000;  // ms: chu kỳ hỏi ForcAD khi có người xem SSE
const HEARTBEAT = 15000;     // ms: giữ kết nối SSE và đồng bộ đồng hồ
const MAX_CLIENTS = integer('SCOREBOARD_SSE_TOTAL', 100, { min: 3 });
const SSE_ACCOUNT = integer('SCOREBOARD_SSE_ACCOUNT', 2);
const SSE_TEAM = integer('SCOREBOARD_SSE_TEAM', 8);
const SSE_GUEST_IP = integer('SCOREBOARD_SSE_GUEST_IP', 4);

async function fetchJson(path) {
  const response = await fetch(new URL(path, ORIGIN), { signal: AbortSignal.timeout(6000), redirect: 'error' });
  if (!response.ok) throw new Error('upstream ' + response.status);
  return response.json();
}

/* ---------- Gán con giáp: ngẫu nhiên nhưng ổn định cho cả giải ---------- */
let zodiacSeed = null;
function seed() {
  if (zodiacSeed !== null) return zodiacSeed;
  const saved = Number(Setting.all().arena_zodiac_seed);
  if (Number.isInteger(saved) && saved > 0) return (zodiacSeed = saved);
  zodiacSeed = crypto.randomInt(1, 2 ** 31);
  Setting.set('arena_zodiac_seed', zodiacSeed);
  return zodiacSeed;
}
function shuffled(n, s) {
  let a = s >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const order = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  return order;
}
// Đội xếp theo id; đội thứ i nhận con giáp thứ i của hoán vị (tối đa 12 con khác nhau, sau đó lặp lại).
function withZodiac(teams) {
  const order = shuffled(ZODIAC.length, seed());
  return [...teams].sort((a, b) => (Number(a.id) || 1e9) - (Number(b.id) || 1e9) || String(a.name).localeCompare(String(b.name)))
    .map((t, i) => ({ id: t.id, name: t.name, registered_name: t.registered_name,
      display_name: t.display_name, zodiac: ZODIAC[order[i % ZODIAC.length]].id }));
}

/* ---------- Dựng trạng thái từ ForcAD ---------- */
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o && o[k] !== undefined).map(k => [k, o[k]]));
const list = v => (Array.isArray(v) ? v : []);
const publicCache = new Map(['tick-status', 'arena', 'teams'].map(key => [key, {}]));

function getPublicData(endpoint) {
  const cache = publicCache.get(endpoint);
  if (!cache) return Promise.reject(new Error('unsupported scoreboard endpoint'));
  if (cache.inflight) return cache.inflight;
  if (cache.until > Date.now()) return cache.failed ? Promise.reject(new Error('upstream unavailable')) : Promise.resolve(cache.data);
  cache.inflight = fetchJson(`/api/client/${endpoint}/`).then(data => {
    cache.data = data;
    cache.failed = false;
    cache.until = Date.now() + (endpoint === 'teams' ? TEAMS_TTL : STATE_TTL);
    return data;
  }, error => {
    count('scoreboard.upstream-error');
    cache.failed = true;
    cache.until = Date.now() + STATE_TTL;
    throw error;
  }).finally(() => { cache.inflight = null; });
  return cache.inflight;
}

async function load() {
  const [tick, arena, teams] = await Promise.all([
    getPublicData('tick-status'),
    getPublicData('arena').catch(() => publicCache.get('arena').data || {}),
    getPublicData('teams').catch(() => publicCache.get('teams').data || []),
  ]);
  const registrations = Team.publicNames();
  const decorate = rows => withRegisteredNames(rows, registrations, t => Team.forcadCandidates(t));
  const scores = decorate(list(tick.scores).map(s => pick(s, ['team_id', 'name', 'total', 'sla', 'attack', 'defense', 'attack_raw', 'defense_raw', 'total_raw', 'flag_points', 'flags_captured', 'flags_lost'])));
  const known = new Map(list(teams).filter(t => t?.name).map(t => [String(t.name).toLowerCase(), t]));
  scores.forEach(s => { if (!known.has(String(s.name).toLowerCase())) known.set(String(s.name).toLowerCase(), { id: s.team_id, name: s.name }); });
  return {
    ok: true,
    game: pick(tick, ['mode', 'round', 'tick', 'phase', 'deadline', 'preview_seconds', 'sla_ticks', 'tick_seconds', 'ticks_per_round', 'max_rounds', 'running', 'overall_tick']),
    scores,
    teams: withZodiac(decorate([...known.values()])),
    services: list(arena.services).map(s => pick(s, ['team', 'service', 'status'])),
    captures: list(arena.captures).slice(0, 50).map(c => pick(c, ['tick', 'attacker', 'attacker_id', 'victim', 'victim_id', 'capture_flag_id', 'service', 'submit_time'])),
    checks: list(arena.checks).slice(0, 60).map(c => pick(c, ['tick', 'team', 'status', 'points'])),
    round_losses: list(arena.round_losses).map(row => pick(row, ['round', 'team_id', 'flags_lost'])),
    defends: list(arena.defends).slice(0, 50).map(x => pick(x, ['tick', 'attacker', 'victim', 'service', 'reason', 'time'])),
  };
}

/* ---------- Cache + gộp yêu cầu ---------- */
let current = null;   // { at, observedAt, state, json, etag }
let inflight = null;

function store(state, observedAt = Date.now()) {
  const json = JSON.stringify(state);
  const etag = 'W/"' + crypto.createHash('sha1').update(json).digest('base64url').slice(0, 20) + '"';
  const changed = !current || current.etag !== etag;
  current = { at: Date.now(), observedAt, state, json, etag };
  if (changed) broadcast('state', current);
  return current;
}

function getState() {
  if (current && Date.now() - current.at < STATE_TTL) return Promise.resolve(current);
  if (!inflight) {
    inflight = load().then(state => store(state), () => current?.state.ok
      ? store({ ...current.state, stale: true }, current.observedAt)
      : store({ ok: false }, null))
      .finally(() => { inflight = null; });
  }
  return inflight;
}

// Thời điểm máy chủ (giây) giúp trình duyệt đồng bộ đồng hồ đếm ngược với hạn tick của ForcAD.
const withNow = entry => entry.json.replace(/^\{/, `{"now":${Date.now() / 1000},"updated_at":${entry.observedAt},`);

/* ---------- Server-Sent Events ---------- */
const clients = new Set();
const slots = createSlots(MAX_CLIENTS);
let pollTimer = null, beatTimer = null;

function write(res, event, data, id) {
  if (res.destroyed || res.writableEnded) return;
  if (res.writableNeedDrain) {
    count('scoreboard.sse-backpressure');
    return res.destroy();
  }
  res.write(`event: ${event}\n${id ? `id: ${id}\n` : ''}data: ${data}\n\n`);
}
function broadcast(event, entry) {
  if (!clients.size) return;
  const data = withNow(entry);
  for (const res of clients) write(res, event, data, entry.etag);
}
function startLoop() {
  if (pollTimer) return;
  pollTimer = setInterval(() => { getState().catch(() => {}); }, PUSH_INTERVAL);
  beatTimer = setInterval(() => { for (const res of clients) write(res, 'ping', `{"now":${Date.now() / 1000}}`); }, HEARTBEAT);
}
function stopLoop() {
  clearInterval(pollTimer); clearInterval(beatTimer);
  pollTimer = beatTimer = null;
}

function subscribe(req, res) {
  const admin = req.user?.role === 'admin';
  if (!admin && process.env.WEBSITE_PAUSE_PUBLIC_SSE === '1') return limited(res, 503, 3, 'sse-paused');
  const team = sessionTeam(req)?.team;
  const keys = req.user ? [[`account:${req.user.id}`, SSE_ACCOUNT]] : [[`guest:${req.ip}`, SSE_GUEST_IP]];
  if (team) keys.push([`team:${team.id}`, SSE_TEAM]);
  if (slots.full(keys)) return limited(res, 429, 3, 'sse');
  if (!admin) keys.push(['public', MAX_CLIENTS - 2]);
  const release = slots.take(keys);
  if (!release) return limited(res, 503, 3, 'sse');
  const close = () => {
    release();
    clients.delete(res);
    if (!clients.size) stopLoop();
  };
  res.once('close', close);
  res.once('error', () => { close(); res.destroy(); });
  clients.add(res);
  res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  if (!res.write(`retry: ${3500 + Math.floor(Math.random() * 1500)}\n\n`)) return res.destroy();
  startLoop();
  const known = current;
  if (known) write(res, 'state', withNow(known), known.etag);
  getState().catch(() => {}); // store() broadcasts newly available state.
}

async function sendState(req, res) {
  const entry = await getState();
  if (!entry.state.ok) return res.set('Retry-After', '3').status(503).type('application/json').send(withNow(entry));
  res.set({ 'Cache-Control': 'no-cache', ETag: entry.etag });
  if (req.get('if-none-match') === entry.etag) return res.status(304).end();
  res.type('application/json').send(withNow(entry));
}

module.exports = { getState, getPublicData, subscribe, sendState, activeStreams: () => slots.size, ZODIAC };
