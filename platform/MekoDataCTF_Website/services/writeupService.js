// Lưu/đọc/xóa/xuất bài nộp writeup. Tệp nằm ở data/writeups/<team_id>/<stored_name>.
// Chỉ nhận tệp nén: kiểm tra bằng CHỮ KÝ (magic bytes) + phần mở rộng, không tin filename do client gửi.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const archiver = require('archiver');
const Writeup = require('../models/Writeup');
const Team = require('../models/Team');
const { integer } = require('../helpers/traffic');
const malwareScanner = require('./malwareScanner');

const ROOT = process.env.WRITEUP_STORAGE_DIR ? path.resolve(process.env.WRITEUP_STORAGE_DIR)
  : path.join(__dirname, '..', 'data', 'writeups');
const STAGING = path.join(ROOT, '.staging');
const MAX_BYTES = integer('WRITEUP_MAX_BYTES', 25 * 1024 * 1024);
const MAX_PER_TEAM = integer('WRITEUP_MAX_PER_TEAM', 20);
const MAX_TEAM_BYTES = integer('WRITEUP_MAX_TEAM_BYTES', 200 * 1024 * 1024);
const MAX_TOTAL_BYTES = integer('WRITEUP_MAX_TOTAL_BYTES', 600 * 1024 * 1024);

// Mỗi loại: cách nhận biết từ nội dung. tar không có magic đầu tệp nên nhận bằng "ustar" ở offset 257.
const SIGNATURES = [
  { kind: 'zip', test: (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07) },
  { kind: '7z', test: (b) => b.slice(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) },
  { kind: 'rar', test: (b) => b.slice(0, 6).equals(Buffer.from('Rar!\x1a\x07', 'latin1')) },
  { kind: 'gzip', test: (b) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b }, // .gz, .tgz, .tar.gz
  { kind: 'bzip2', test: (b) => b.slice(0, 3).equals(Buffer.from('BZh', 'latin1')) }, // .bz2, .tbz2
  { kind: 'xz', test: (b) => b.slice(0, 6).equals(Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) },
  { kind: 'zstd', test: (b) => b.slice(0, 4).equals(Buffer.from([0x28, 0xb5, 0x2f, 0xfd])) }, // .zst
  { kind: 'tar', test: (b) => b.length > 262 && b.slice(257, 262).equals(Buffer.from('ustar', 'latin1')) },
];

const ALLOWED_EXT = /\.(zip|7z|rar|gz|tgz|bz2|tbz2|xz|txz|zst|tar)$/i;

function ensureRoot() {
  fs.mkdirSync(STAGING, { recursive: true });
}

function detectKind(buf) {
  for (const sig of SIGNATURES) {
    if (sig.test(buf)) return sig.kind;
  }
  return null;
}

// Tên lưu trên đĩa: chỉ ASCII an toàn, không dấu, không ký tự lạ.
function safeName(name) {
  const base = path.basename(String(name || '')).replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(0, 80);
  return base || 'writeup';
}

// Tên hiển thị/tải về: giữ Unicode (tiếng Việt), chỉ bỏ ký tự điều khiển và dấu tách thư mục.
function displayName(name) {
  const base = path.basename(String(name || '')).replace(/[\u0000-\u001f/\\]+/g, '').trim().slice(0, 120);
  return base || 'writeup.zip';
}

function teamDir(teamId) {
  return path.join(ROOT, String(teamId));
}

function fileError(code, status) {
  return Object.assign(new Error(code), { code, status });
}

// Lưu một bài nộp. Ném lỗi có .code để controller dịch sang thông báo người dùng.
async function save({ team, user, file }) {
  if (!file?.path || !file.size) throw fileError('empty', 400);
  if (file.size > MAX_BYTES) throw fileError('tooLarge', 413);
  if (!ALLOWED_EXT.test(file.filename || '')) throw fileError('unsupported', 415);
  const fd = fs.openSync(file.path, 'r');
  let kind;
  try {
    const signature = Buffer.alloc(262);
    const length = fs.readSync(fd, signature, 0, signature.length, 0);
    kind = detectKind(signature.subarray(0, length));
  } finally {
    fs.closeSync(fd);
  }
  if (!kind) throw fileError('unsupported', 415);
  const stats = Writeup.statsForTeam(team.id);
  if (stats.count >= MAX_PER_TEAM) throw fileError('tooMany', 409);
  if (stats.bytes + file.size > MAX_TEAM_BYTES) throw fileError('teamQuota', 409);
  if (Writeup.stats().bytes + file.size > MAX_TOTAL_BYTES) throw fileError('totalQuota', 503);

  // The parser's private staging file remains outside permanent storage until clamd approves it.
  await malwareScanner.scan(file.path);

  const dir = teamDir(team.id);
  fs.mkdirSync(dir, { recursive: true });
  const stored = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}-${safeName(file.filename)}`;
  const destination = path.join(dir, stored);
  fs.renameSync(file.path, destination);
  try {
    return Writeup.create({
      teamId: team.id,
      userId: user && user.id,
      originalName: displayName(file.filename),
      storedName: stored,
      size: file.size,
      kind,
    });
  } catch (err) {
    fs.rmSync(destination, { force: true });
    throw err;
  }
}

function filePath(row) {
  // basename() chặn mọi mưu đồ thoát thư mục qua stored_name.
  return path.join(teamDir(row.team_id), path.basename(row.stored_name));
}

function listForTeam(teamId) {
  return Writeup.listForTeam(teamId);
}

// Gom theo đội cho trang quản trị: [{teamId, teamName, items:[...]}].
function grouped() {
  const rows = Writeup.all();
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.team_id)) map.set(row.team_id, { teamId: row.team_id, teamName: row.team_name, items: [] });
    map.get(row.team_id).items.push(row);
  }
  return [...map.values()];
}

function stats() {
  return Writeup.stats();
}

// Xóa một bài nộp (tệp + metadata). Trả true nếu có xóa.
function remove(id) {
  const row = Writeup.find(id);
  if (!row) return false;
  try {
    fs.rmSync(filePath(row), { force: true });
  } catch (_) {
    /* tệp có thể đã mất; vẫn xóa metadata */
  }
  Writeup.delete(id);
  return true;
}

// Xóa toàn bộ bài nộp và dọn sạch thư mục writeups.
function clearAll() {
  Writeup.deleteAll();
  try {
    for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\d+$/.test(entry.name)) fs.rmSync(teamDir(entry.name), { recursive: true, force: true });
    }
  } catch (_) {
    /* bỏ qua */
  }
  ensureRoot();
}

// Ghi một file ZIP gộp toàn bộ bài nộp vào stream (res). Mỗi tệp đặt dưới thư mục tên đội.
function exportArchive(res) {
  const rows = Writeup.all();
  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('warning', () => {});
  archive.on('error', (err) => res.destroy(err));
  archive.pipe(res);
  const used = new Set();
  for (const row of rows) {
    const full = filePath(row);
    if (!fs.existsSync(full)) continue;
    const folder = (Team.slugOf(row.team_name) || `team-${row.team_id}`);
    let entry = `${folder}/${row.id}-${row.original_name}`;
    while (used.has(entry)) entry = `${folder}/${row.id}-${crypto.randomBytes(2).toString('hex')}-${row.original_name}`;
    used.add(entry);
    archive.file(full, { name: entry });
  }
  archive.finalize();
}

ensureRoot();

module.exports = {
  MAX_BYTES,
  MAX_PER_TEAM,
  STAGING,
  save,
  filePath,
  listForTeam,
  grouped,
  stats,
  remove,
  clearAll,
  exportArchive,
  find: Writeup.find,
};
