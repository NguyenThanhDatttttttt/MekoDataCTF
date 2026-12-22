// Shared ranking policy for standings and both arena renderers.
((root) => {
  'use strict';
  const fields = ['total', 'sla', 'attack', 'defense'];
  const value = (row, field) => Number(row[field] ?? 0);
  function comparePerformance(a, b) {
    for (const field of fields) {
      const difference = value(b, field) - value(a, field);
      if (difference) return difference;
    }
    return 0;
  }
  function rankScores(scores) {
    const rows = [...scores].sort((a, b) => comparePerformance(a, b)
      || String(a.name).localeCompare(String(b.name)));
    let rank = 0;
    return rows.map((row, index) => {
      // A name only stabilizes display order; identical performance shares rank.
      if (index === 0 || comparePerformance(row, rows[index - 1]) !== 0) rank = index + 1;
      return { ...row, rank };
    });
  }
  const api = { comparePerformance, rankScores };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ScoreboardRanking = api;
})(globalThis);
