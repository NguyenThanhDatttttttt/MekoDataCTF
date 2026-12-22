const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/scoreboard-ranking.json');
const { rankScores } = require('../public/js/scoreboard-ranking');

for (const fixture of fixtures) {
  test(fixture.name, () => {
    const rows = fixture.rows.map(row => ({ ...row,
      attack: row.attack_raw, defense: row.defense_raw,
      total: (2400 + row.attack_raw + row.defense_raw) * row.sla }));
    const before = structuredClone(rows);
    const ranked = rankScores(rows);
    assert.deepEqual(ranked.map(row => row.name), fixture.order);
    assert.deepEqual(ranked.map(row => row.rank), fixture.ranks);
    assert.deepEqual(rows, before, 'Ranking must not mutate scores or input order');
    for (const row of ranked) {
      const { rank, ...score } = row;
      assert.deepEqual(score, rows.find(original => original.name === row.name));
    }
  });
}

test('Empty standings remain empty', () => assert.deepEqual(rankScores([]), []));
