const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const installRules = require('../config/teamNameRules');
const { normalizeTeamName, teamNameKey } = require('../helpers/teamName');

// All model writes in this suite are isolated from the running website database.
process.env.DB_FILE = ':memory:';
const db = require('../config/database');
const Team = require('../models/Team');
let sequence = 0;
function captain() {
  const n = ++sequence;
  const user = { email: `captain${n}@example.test`, full_name: `Captain ${n}`, student_id: `TEST${n}` };
  user.id = db.prepare('INSERT INTO users(email,password_hash,full_name,student_id) VALUES(?,?,?,?)')
    .run(user.email, 'test-only', user.full_name, user.student_id).lastInsertRowid;
  return user;
}
function create(user, name) {
  return Team.createForCaptain(user, { name, school: '', phone: '' });
}
afterEach(() => db.exec('DELETE FROM teams; DELETE FROM users'));

test('normalization preserves accents and unifies Unicode, spaces and invisible characters', () => {
  assert.equal(normalizeTeamName('  ĐỘI\u00a0\u00a0A\u200b '), 'ĐỘI A');
  assert.equal(teamNameKey('ĐỘI A'), teamNameKey('đội a'.normalize('NFD')));
  assert.notEqual(teamNameKey('Đội A'), teamNameKey('Doi A'));
});

test('different emails cannot create the same name or a normalized variant', () => {
  create(captain(), 'Đội An Toàn');
  for (const name of ['Đội An Toàn', 'ĐỘI AN TOÀN', 'đội an toàn'.normalize('NFD'),
    ' Đội   An\u00a0Toàn ', 'Đội An\u200b Toàn']) {
    assert.equal(Team.isNameTaken(name), true);
    assert.throws(() => create(captain(), name), e => e.code.startsWith('SQLITE_CONSTRAINT'));
  }
  assert.equal(Team.count(), 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM members').get().n, 1);
});

test('database rejects duplicate inserts even when validation is skipped', () => {
  create(captain(), 'Đội Một');
  const other = captain();
  assert.throws(() => db.prepare('INSERT INTO teams(user_id,name) VALUES(?,?)')
    .run(other.id, 'ĐỘI MỘT'), e => e.code === 'SQLITE_CONSTRAINT_TRIGGER');
});

test('rename cannot collide; own normalized name and a distinct team are allowed', () => {
  const a = create(captain(), 'Đội Một');
  const b = create(captain(), 'Đội Hai');
  assert.equal(Team.isNameTaken('ĐỘI MỘT', a), false);
  assert.equal(Team.isNameTaken('ĐỘI MỘT', b), true);
  assert.throws(() => Team.update(b, { name: 'ĐỘI MỘT', school: '', phone: '' }));
  Team.update(a, { name: '  ĐỘI   MỘT ', school: '', phone: '' });
  assert.equal(Team.findById(a).name, 'ĐỘI MỘT');
  assert.equal(Team.count(), 2);
});

test('a captain still cannot create a second team', () => {
  const user = captain();
  create(user, 'Alpha');
  assert.throws(() => create(user, 'Beta'), e => e.code.startsWith('SQLITE_CONSTRAINT'));
  assert.equal(Team.count(), 1);
});

test('legacy database migration preserves existing collisions and blocks new ones', () => {
  const legacy = new Database(':memory:');
  legacy.exec("CREATE TABLE teams(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO teams(name) VALUES('Đội A'),('ĐỘI A')");
  installRules(legacy);
  assert.equal(legacy.prepare('SELECT count(*) AS n FROM teams').get().n, 2);
  assert.throws(() => legacy.prepare('INSERT INTO teams(name) VALUES(?)').run('đội a'));
  legacy.prepare('UPDATE teams SET name=? WHERE id=2').run('Đội B');
  assert.equal(legacy.prepare('SELECT name FROM teams WHERE id=2').get().name, 'Đội B');
  legacy.close();
});
