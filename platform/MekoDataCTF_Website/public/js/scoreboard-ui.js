// Giao diện /scoreboard: nhận sự kiện 'arena-state' từ arena.js và dựng nhật ký, trạng thái service, form nộp flag.
// Mọi con số lấy từ ForcAD. Sân đấu (public/arena-ui) đọc sự kiện 'crypto-range:state' nên file này đổi dữ liệu
// ForcAD sang định dạng đó, chỉ để dựng hiệu ứng.
(() => {
'use strict';
const root = document.querySelector('[data-arena]');
if (!root) return;

const $ = s => document.querySelector(s);
const json = (v, fallback) => { try { return JSON.parse(v); } catch (_) { return fallback; } };
const key = name => String(name || '').toLowerCase();
const fmt = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);
const timeOf = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleTimeString('vi-VN'); };

const STATUS = { 101: 'UP', 102: 'CORRUPT', 103: 'MUMBLE', 104: 'DOWN', 110: 'CHECKING', '-1': 'NOT CHECKED' };
const BLOCK_REASON = { expired: 'flag hết hạn', invalid: 'flag sai định dạng/hết hạn', duplicate: 'flag đã nộp rồi' };
const MAX_FX = 12;   // số đòn tối đa mỗi lần cập nhật để sân đấu không quá tải

const teams = new Map();   // key(tên đội) -> { id, name }; id là chuỗi vì sân đấu sắp xếp bằng localeCompare
let liveTeams = false;     // false khi chưa nhận được danh sách đội thật
let lastCaptures = [], lastDefends = [];

/* ---------- Dựng phần tử (chỉ dùng textContent cho dữ liệu từ ForcAD) ---------- */
function row(parent, tag, tone, text, time) {
  const line = document.createElement('div');
  line.className = 'capture-row';
  if (tag) {
    const label = document.createElement('span');
    label.className = 'log-tag ' + tone;
    label.textContent = tag;
    line.append(label);
  }
  const body = document.createElement('span');
  body.textContent = text;
  line.append(body);
  if (time) {
    const stamp = document.createElement('time');
    stamp.textContent = time;
    line.append(stamp);
  }
  parent.append(line);
}
function empty(parent, text) {
  const note = document.createElement('div');
  note.className = 'feed-empty';
  note.textContent = text;
  parent.replaceChildren(note);
}

/* ---------- Nhật ký ---------- */
const defendId = x => [key(x.attacker), key(x.victim), x.time, x.reason].join(':');
const captureId = c => 'c' + c.attacker_id + ':' + c.capture_flag_id;
const localEvents = [];   // đòn bị chặn mô phỏng tại chỗ từ form nộp flag

let feedKey = '';
function renderFeed(captures, defends) {
  const events = [
    ...captures.map(c => ({ id: captureId(c), time: c.submit_time, kind: 'hit', text: `Tick ${c.tick} · ${c.attacker} → ${c.victim}` })),
    ...defends.map(x => ({ id: 'd' + defendId(x), time: x.time, kind: 'block', text: `Tick ${x.tick ?? '—'} · ${x.attacker} → ${x.victim} · ${BLOCK_REASON[x.reason] || x.reason || 'bị chặn'}` })),
    ...localEvents,
  ].sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, 60);
  const signature = events.map(e => e.id).join('|');
  if (signature === feedKey) return;
  feedKey = signature;
  const feed = $('#world-feed');
  if (!events.length) return empty(feed, 'Chưa có đòn tấn công nào được ghi nhận. Chiến trường đang yên lặng.');
  feed.replaceChildren();
  for (const ev of events) row(feed, ev.kind === 'hit' ? 'HIT' : 'BLOCKED', ev.kind === 'hit' ? 'hit' : 'block', ev.text, timeOf(ev.time));
}

/* ---------- Trạng thái service ---------- */
function updateServiceCount(services) {
  const count = [...teams.keys()].filter(team => {
    const mine = services.filter(s => key(s.team) === team);
    return mine.length && mine.every(s => s.status === 101);
  }).length;
  const stat = $('[data-stat-up]');
  if (stat) stat.textContent = `${count}/${teams.size}`;
}

let checksKey = '';
let checksRevealTimer = null, latestChecks = [], pendingChecksId = null;
document.addEventListener('checker-impact', e => {
  if (pendingChecksId !== null && e.detail?.id >= pendingChecksId) {
    pendingChecksId = null;
    renderChecks(latestChecks);
  }
});
function renderChecks(checks) {
  const signature = JSON.stringify(checks);
  if (signature === checksKey) return;
  checksKey = signature;
  const box = $('#world-checks');
  if (!checks.length) return empty(box, 'Chưa có kết quả checker cuối tick.');
  box.replaceChildren();
  for (const c of checks) {
    const up = c.status === 101, down = c.status === 104;
    row(box, up ? 'SLA ' + fmt(c.points) : down ? 'DOWN' : STATUS[c.status] || 'UNKNOWN', up ? 'sla' : down ? 'down' : 'info', `Tick ${c.tick} · ${c.team}`);
  }
}

/* ---------- Sự kiện cho sân đấu ---------- */
// Sân đấu chỉ bắn những id lớn hơn id đã thấy, nên id được cấp tăng dần theo từng đòn cần diễn.
let nextFxId = 0;
let seenCaptures = null, seenDefends = null;   // null ở lần nhận đầu: không bắn lại lịch sử
const checkerBatches = window.createCheckerBatches();
const shipHealth = window.createShipHealth();
let currentHealth = {};
let fxCaptures = [], fxDefenses = [], fxChecker = [];

const idOf = name => teams.get(key(name))?.id;
const keep = (list, items) => [...list, ...items].slice(-MAX_FX);

function collectFx(captures, defends, checks, game) {
  const tick = game.tick;
  const shots = [], shields = [], checker = [];
  if (seenCaptures && !document.hidden) {   // tab ẩn: chỉ ghi nhận, không bắn bù
    captures.filter(c => !seenCaptures.has(captureId(c))).reverse().slice(-MAX_FX).forEach(c => {
      shots.push({ id: ++nextFxId, attacker_id: idOf(c.attacker), victim_id: idOf(c.victim), task: c.service, tick: c.tick });
    });
    defends.filter(x => !seenDefends.has(defendId(x))).reverse().slice(-MAX_FX).forEach(x => {
      shields.push({ id: ++nextFxId, team_id: idOf(x.victim), task: x.service, tick: x.tick ?? tick, note: 'chặn flag', float: 'BLOCKED' });
    });
  }
  for (const batch of checkerBatches(checks, [...teams.entries()].map(([name,t]) => ({id:t.id,name})), game)) {
    const batchId = ++nextFxId;
    checker.push(...batch.map(hit => ({...hit, id:batchId, batchId})));
  }
  seenCaptures = new Set(captures.map(captureId));
  seenDefends = new Set(defends.map(defendId));
  fxCaptures = keep(fxCaptures, shots);
  fxDefenses = keep(fxDefenses, shields);
  fxChecker = [...fxChecker, ...checker].slice(-Math.max(120, teams.size * 10));
  return checker;
}

function publishArena(game, scores) {
  const ranked = window.ScoreboardRanking.rankScores(scores)
    .map(s => ({ ...s, team_id: idOf(s.name) }));
  const state = { game, teams: [...teams.values()], scores: ranked, captures: fxCaptures, defenses: fxDefenses, checker: fxChecker, health: currentHealth };
  window.cryptoRangeState = state;   // sân đấu tải muộn đọc trạng thái mới nhất từ đây
  document.dispatchEvent(new CustomEvent('crypto-range:state', { detail: state }));
}

/* ---------- Nhận trạng thái ---------- */
root.addEventListener('arena-state', e => {
  const d = e.detail || {}, game = d.game || {};
  const list = v => (Array.isArray(v) ? v : []);
  const scores = list(d.scores), captures = list(d.captures), defends = list(d.defends);
  currentHealth = shipHealth(game, list(d.round_losses));

  const liveList = list(d.teams).length ? d.teams : scores.map(t => ({ id: t.team_id, name: t.name }));
  liveTeams = liveList.length > 0;
  teams.clear();
  for (const t of liveList) if (t && t.name) teams.set(key(t.name), { id: String(t.id), name: t.display_name || t.name });

  $('[data-stat-round]').textContent = game.round ?? '—';
  $('[data-stat-captures]').textContent = captures.length >= 50 ? '50+' : captures.length;
  if (game.phase === 'running') $('[data-phase]').textContent = 'BATTLE IN PROGRESS';

  lastCaptures = captures; lastDefends = defends;
  syncSubmitTeams();
  updateServiceCount(list(d.services));
  const checks = list(d.checks);
  renderFeed(captures, defends);
  const checker = collectFx(captures, defends, checks, game);
  d.checkerFx = checker;
  if (checker.length) {
    clearTimeout(checksRevealTimer);
    if (window.cryptoArena?.mode === '3d') pendingChecksId = Math.max(...checker.map(x => x.id));
    else { pendingChecksId = null; checksRevealTimer = setTimeout(() => { checksRevealTimer = null; renderChecks(latestChecks); }, 1308); }
  } else if (!checksRevealTimer && pendingChecksId === null) renderChecks(checks);
  latestChecks = checks;
  if (liveTeams) publishArena(game, scores);
});

/* ---------- Nộp flag (AJAX) ---------- */
// "Đội của bạn" cố định theo đội đang đăng nhập: khớp tên khai riêng / slug / tên đội (data-my-teams)
// với danh sách đội ForcAD. "Đội mục tiêu" gồm các đội ForcAD còn lại.
const form = $('#world-submit');
function syncSubmitTeams() {
  if (!form) return;
  const attacker = $('#fx-attacker'), victim = $('#fx-victim');
  const myTeam = json(form.dataset.myTeams, []).find(k => teams.has(k)) || '';
  attacker.replaceChildren(myTeam ? new Option(teams.get(myTeam).name, myTeam) : new Option('— chưa ghép với ForcAD —', ''));
  $('#submit-unlinked').hidden = !!myTeam || !liveTeams;
  const chosen = victim.value;
  victim.replaceChildren(new Option('—', ''));
  for (const [team, info] of teams) if (team !== myTeam) victim.append(new Option(info.name, team));
  victim.value = chosen !== myTeam && teams.has(chosen) ? chosen : '';
}

function classify(message) {
  const m = String(message || '').replace(/^\[[^\]]*\]\s*/, '');
  if (/^Flag accepted/i.test(m)) return 'accepted';
  if (/already stolen/i.test(m)) return 'duplicate';
  if (/your own/i.test(m)) return 'own';
  if (/invalid or too old/i.test(m)) return 'invalid';
  if (/too old|expired/i.test(m)) return 'expired';
  if (/invalid/i.test(m)) return 'invalid';
  return 'rejected';
}
const RESULT_LABEL = { accepted: 'ACCEPTED', duplicate: 'DUPLICATE', own: 'OWN FLAG', invalid: 'INVALID', expired: 'EXPIRED', rejected: 'REJECTED' };

// Token đội không đi qua trình duyệt: máy chủ lấy token của đội đang đăng nhập.
form?.addEventListener('reset', () => { $('#world-submit-result').textContent = ''; });
form?.addEventListener('submit', async e => {
  e.preventDefault();
  const button = form.querySelector('button[type=submit]'), out = $('#world-submit-result');
  const attacker = $('#fx-attacker').value, victim = $('#fx-victim').value;
  button.disabled = true;
  out.textContent = 'Đang gửi…';
  try {
    const r = await fetch('/scoreboard/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': form.elements._csrf.value },
      body: JSON.stringify({ flags: form.elements.flags.value.trim().split(/\s+/) }),
      signal: AbortSignal.timeout(10000),
    });
    // Website trả trang HTML khi phiên/CSRF hết hạn (403) hoặc lỗi máy chủ: báo đúng lý do, không báo "mất kết nối".
    let result;
    try { result = await r.json(); } catch (_) {
      out.textContent = r.status === 403
        ? 'Phiên làm việc đã hết hạn. Tải lại trang (F5) rồi nộp lại.'
        : 'Website trả lỗi HTTP ' + r.status + '. Thử lại hoặc báo ban tổ chức.';
      return;
    }
    if (!Array.isArray(result)) { out.textContent = result.error || JSON.stringify(result); return; }
    const kinds = result.map(x => classify(x.msg));
    out.textContent = result.map((x, i) => RESULT_LABEL[kinds[i]] + ' · ' + (x.msg || '')).join('\n');
    // Flag hết hạn / sai định dạng / đã nộp: đội mục tiêu phòng thủ thành công.
    // Flag hợp lệ sẽ đến qua captures của ForcAD nên không diễn ở đây để tránh trùng.
    if (attacker && victim && attacker !== victim && teams.has(attacker) && teams.has(victim)) {
      kinds.filter(k => BLOCK_REASON[k]).slice(0, 5).forEach(k => {
        localEvents.unshift({ id: 'l' + Date.now() + Math.random(), time: new Date().toISOString(), kind: 'block',
          text: `${teams.get(attacker).name} → ${teams.get(victim).name} · ${BLOCK_REASON[k]} (mô phỏng tại chỗ)` });
        window.cryptoArena?.queue.push({ type: 'shield', team: teams.get(victim).id, tick: window.cryptoRangeState?.game?.tick || 0, tasks: ['block'], note: 'chặn flag', float: 'BLOCKED' });
      });
      localEvents.splice(20);
      renderFeed(lastCaptures, lastDefends);
    }
  } catch (_) {
    out.textContent = 'Không kết nối được bộ nhận flag.';
  } finally {
    button.disabled = false;
  }
});
})();
