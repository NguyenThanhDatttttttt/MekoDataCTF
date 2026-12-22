// Nguồn dữ liệu trực tiếp của World Arena + bảng xếp hạng + đồng hồ tick.
// Ưu tiên Server-Sent Events (/scoreboard/stream): máy chủ đẩy trạng thái ngay khi đổi.
// Nếu trình duyệt/mạng không giữ được SSE thì chuyển sang AJAX /scoreboard/state với ETag (304 khi không đổi).
// Mỗi trạng thái mới phát sự kiện 'arena-state' cho scoreboard-ui.js.
(() => {
'use strict';
const root = document.querySelector('[data-arena]');
if (!root) return;
const get = s => root.querySelector(s);
const labels = { preview: 'XEM ĐỀ', ready: 'READY', preparing: 'PREPARING', running: 'RUNNING', paused: 'PAUSED', checking: 'CHECKING', draining: 'FINAL FLAG WINDOW', finished: 'FINISHED', archived: 'ARCHIVED', recreating: 'RESETTING' };

let state = null;          // trạng thái hợp lệ gần nhất
let connected = false;
let stale = false;
let skew = 0;              // giờ máy chủ - giờ trình duyệt (giây)
let rankingKey = '';
let slaRevealTimer = null;
let pendingCheckerId = null;
const previous = new Map();
const serverNow = () => Date.now() / 1000 + skew;

function setConnected(on, updatedAt = null) {
  const oldData = !on && !!updatedAt;
  if (connected === on && stale === oldData && root.dataset.ready) return;
  connected = on;
  stale = oldData;
  root.dataset.ready = '1';
  root.classList.toggle('disconnected', !on);
  get('[data-live]').textContent = on ? 'LIVE DATA CONNECTED' : oldData
    ? `LAST UPDATE ${new Date(updatedAt).toLocaleTimeString()}` : 'LIVE DATA DISCONNECTED';
  root.dispatchEvent(new CustomEvent('arena-connection', { detail: { connected: on } }));
  if (!on && !state) placeholder('Chưa lấy được dữ liệu ForcAD. Đang thử kết nối lại…');
  timer();
}

// Một dòng thông báo trải hết bảng xếp hạng (không đặt text thẳng vào tbody để khỏi vỡ bảng).
function placeholder(text) {
  const body = get('[data-ranking]');
  body.replaceChildren();
  const cell = body.insertRow().insertCell();
  cell.colSpan = 8;
  cell.className = 'loading';
  cell.textContent = text;
  rankingKey = '';
}

function timer() {
  const el = get('[data-timer]'), game = state?.game;
  if (!game || !connected) { el.textContent = '--:--'; el.classList.remove('urgent'); return; }
  if (!['preview', 'running', 'checking', 'draining'].includes(game.phase) || !game.deadline) { el.textContent = '--:--'; el.classList.remove('urgent'); return; }
  const left = Math.max(0, Math.ceil(game.deadline - serverNow()));
  el.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
  el.classList.toggle('urgent', left <= 20);
  const bar = get('[data-progress]');
  bar.max = game.phase === 'preview' ? game.preview_seconds : (game.tick_seconds || 120);
  bar.value = Math.max(0, bar.max - left);
}

function renderRanking() {
  const game = state.game || {}, body = get('[data-ranking]');
  get('[data-phase]').textContent = game.mode === 'round1' ? (labels[game.phase] || game.phase || '—') : 'READY';
  get('[data-tick]').textContent = game.mode === 'round1' ? `T${game.tick ?? '—'}/${game.ticks_per_round ?? '—'}` : '—';
  get('[data-updated]').textContent = 'Cập nhật lúc ' + new Date().toLocaleTimeString('vi-VN');
  if (game.mode !== 'round1') {
    if (rankingKey === 'idle') return;
    placeholder('Chưa có bảng điểm Round 1. Ban tổ chức chưa chuẩn bị cuộc thi.');
    rankingKey = 'idle';
    return;
  }
  const rows = window.ScoreboardRanking.rankScores(state.scores || []);
  const slaTicks = game.sla_ticks || game.ticks_per_round;
  const key = JSON.stringify(rows) + slaTicks;
  if (key === rankingKey) return; // không đổi: không đụng DOM
  rankingKey = key;
  const fragment = document.createDocumentFragment();
  rows.forEach(team => {
    const rank = team.rank;
    const tr = document.createElement('tr');
    tr.classList.toggle('leader', rank === 1);
    if (previous.has(team.team_id) && previous.get(team.team_id) !== team.total) tr.classList.add('changed');
    const formatScore = n => Number(n).toLocaleString('vi-VN', {maximumFractionDigits: 2});
    const cell = (text, tag, className) => {
      const td = document.createElement('td');
      if (tag) { const el = document.createElement(tag); el.className = className; el.textContent = String(text); td.append(el); }
      else td.textContent = String(text);
      tr.append(td);
    };
    cell(rank);
    cell(team.registered_name || '—', 'span', 'team-name');
    cell(formatScore(team.flag_points ?? team.total_raw), 'b', 'total-score');
    cell(formatScore(team.total), 'b', 'total-score');
    cell(team.flags_captured ?? 0);
    cell(formatScore(team.attack), 'span', team.attack < 0 ? 'score-neg' : 'score-pos');
    if (team.attack_raw != null) tr.lastElementChild.title = `Attack thô: ${team.attack_raw}`;
    cell(formatScore(team.defense), 'span', team.defense < 0 ? 'score-neg' : 'score-pos');
    if (team.defense_raw != null) tr.lastElementChild.title = `Defense thô: ${team.defense_raw}`;
    cell(formatScore(team.sla), 'span', 'score-sla');
    fragment.append(tr);
    previous.set(team.team_id, team.total);
  });
  body.replaceChildren(fragment);
  if (!rows.length) placeholder('Chưa có đội đang hoạt động.');
}

function accept(data) {
  if (typeof data.now === 'number') skew = data.now - Date.now() / 1000;
  if (!data.ok) return setConnected(false); // giữ dữ liệu cũ trên màn hình
  state = data;
  setConnected(!data.stale, data.updated_at);
  root.dispatchEvent(new CustomEvent('arena-state', { detail: state }));
  if (data.checkerFx?.length) {
    clearTimeout(slaRevealTimer);
    if (window.cryptoArena?.mode === '3d') pendingCheckerId = Math.max(...data.checkerFx.map(x => x.id));
    else { pendingCheckerId = null; slaRevealTimer = setTimeout(() => { slaRevealTimer = null; renderRanking(); }, 1308); }
  } else if (!slaRevealTimer && pendingCheckerId === null) renderRanking();
  timer();
}
document.addEventListener('checker-impact', e => {
  if (pendingCheckerId !== null && e.detail?.id >= pendingCheckerId) {
    pendingCheckerId = null;
    renderRanking();
  }
});

/* ---------- AJAX dự phòng (ETag) ---------- */
let etag = null, pollTimer = null;
let failures = 0;
async function poll() {
  clearTimeout(pollTimer);
  let retryAfter = 0;
  try {
    const r = await fetch('/scoreboard/state', { cache: 'no-store', headers: etag ? { 'If-None-Match': etag } : {}, signal: AbortSignal.timeout(8000) });
    if (r.status === 304) setConnected(!state?.stale, state?.updated_at);
    else if (r.ok) { etag = r.headers.get('ETag'); accept(await r.json()); }
    else {
      retryAfter = (Number(r.headers.get('Retry-After')) || 0) * 1000;
      throw Error();
    }
    failures = state?.stale ? Math.min(failures + 1, 4) : 0;
  } catch (_) {
    failures = Math.min(failures + 1, 4);
    setConnected(false, state?.updated_at);
  }
  const delay = Math.max(retryAfter, document.hidden ? 15000 : 3000, failures ? 3000 * 2 ** failures : 0);
  pollTimer = setTimeout(poll, delay + Math.random() * 1000);
}

/* ---------- SSE ---------- */
function stream() {
  if (!window.EventSource) return poll();
  const source = new EventSource('/scoreboard/stream');
  let failures = 0;
  source.addEventListener('state', e => { failures = 0; try { accept(JSON.parse(e.data)); } catch (_) {} });
  source.addEventListener('ping', e => { try { skew = JSON.parse(e.data).now - Date.now() / 1000; } catch (_) {} });
  source.onopen = () => { failures = 0; };
  source.onerror = () => {
    setConnected(false, state?.updated_at);
    // EventSource tự nối lại; lỗi liên tiếp (proxy chặn stream…) thì chuyển hẳn sang AJAX.
    if (++failures >= 3 || source.readyState === EventSource.CLOSED) {
      source.close();
      pollTimer = setTimeout(poll, 3000 + Math.random() * 1500);
    }
  };
}

if (new URLSearchParams(location.search).get('bossdemo') === '1') {
  // Browser-only demo: exercises the real SLA event path without changing ForcAD data.
  const names = ['team1', 'team2', 'team3'];
  const sla = [0.4, 0.5, 0.6];
  let step = 0;
  const pushDemo = () => {
    const failedTeam = step > 0 && step % 2 ? 2 : -1;
    if (step) sla.forEach((value,i) => { if(i !== failedTeam) sla[i]=Math.round((value+.1)*10)/10; });
    const now = Date.now() / 1000;
    accept({ ok: true, now, updated_at: new Date().toISOString(),
      game: { mode: 'round1', phase: 'running', round: 1, tick: step + 1, ticks_per_round: 10, tick_seconds: 300, deadline: now + 300 },
      teams: names.map((name, i) => ({ id: String(i + 1), name })),
      scores: names.map((name, i) => ({ team_id: String(i + 1), name, registered_name: name,
        total: Math.round(sla[i] * 2400), flag_points: 2400, attack: 0, defense: 0, flags_captured: 0, sla: sla[i] })),
      checks: step ? names.map((team, i) => ({ team, tick: step + 1, status: i === failedTeam ? 104 : 101, points: i === failedTeam ? 0 : 1 })) : [],
      services: names.map(team => ({ team, status: team === names[failedTeam] ? 104 : 101 })), captures: [], defends: [] });
    step++;
  };
  pushDemo();
  setInterval(() => { if (!document.hidden) pushDemo(); }, 2900);
} else stream();
setInterval(timer, 1000);
})();
