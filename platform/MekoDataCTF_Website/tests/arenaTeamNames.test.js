const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.DB_FILE = ':memory:';
const Team = require('../models/Team');
const { withRegisteredNames } = require('../helpers/arenaTeamNames');
const decorate = (rows, registrations) => withRegisteredNames(rows, registrations, t => Team.forcadCandidates(t));

test('explicit admin assignment decorates ships without changing score identity', () => {
  const original = { name: 'team1', team_id: 7, total: 300 };
  const [row] = decorate([original], [{ name: 'UTC', forcad_name: 'TEAM1' }]);
  assert.deepEqual(row, { ...original, registered_name: 'UTC', display_name: 'UTC' });
  assert.equal(original.registered_name, undefined);
});

test('supports default slug matching and preserves Vietnamese registered names', () => {
  const [row] = decorate([{ name: 'doi-an-toan' }], [{ name: 'Đội An Toàn', forcad_name: '' }]);
  assert.equal(row.display_name, 'Đội An Toàn');
});

test('explicit assignment takes precedence over an inferred registered name', () => {
  const [row] = decorate([{ name: 'team1' }], [
    { name: 'team1', forcad_name: '' }, { name: 'UTC', forcad_name: 'team1' },
  ]);
  assert.equal(row.registered_name, 'UTC');
});

test('ambiguous assignments are not attributed to an arbitrary registered team', () => {
  const [row] = decorate([{ name: 'team1' }], [
    { name: 'UTC', forcad_name: 'team1' }, { name: 'CTU', forcad_name: 'team1' },
  ]);
  assert.equal(row.registered_name, null);
  assert.equal(row.display_name, 'team1');
});

test('reassignment removes the old label and attaches it to the new slot', () => {
  const rows = decorate([{ name: 'team1' }, { name: 'team2' }], [{ name: 'UTC', forcad_name: 'team2' }]);
  assert.equal(rows[0].registered_name, null);
  assert.equal(rows[1].display_name, 'UTC');
});

test('matching names do not duplicate the slot in the ship label', () => {
  const [row] = decorate([{ name: 'team1' }], [{ name: 'team1', forcad_name: 'team1' }]);
  assert.equal(row.registered_name, 'team1');
  assert.equal(row.display_name, 'team1');
});
