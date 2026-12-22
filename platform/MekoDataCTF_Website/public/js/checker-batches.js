// Pure presentation state. A DOWN result is a missed award, not a negative score.
(() => {
  window.createCheckerBatches = () => {
    let seen = null, rosterKey = '', lastTick = null, lastRound = null;
    return (checks, roster, game) => {
      const rosterIds = roster.map(t => String(t.id)).sort().join('|');
      const nameId = new Map(roster.map(t => [String(t.name).toLowerCase(), String(t.id)]));
      const identity = c => `${c.tick}:${String(c.team).toLowerCase()}`;
      const currentTick = Number(game.overall_tick ?? game.tick);
      const reset = seen === null || rosterKey !== rosterIds ||
        (lastTick !== null && currentTick < lastTick) ||
        (lastRound !== null && game.round !== lastRound);
      rosterKey = rosterIds; lastTick = currentTick; lastRound = game.round;
      if (reset || document.hidden) {
        seen = new Set(checks.map(identity));
        return [];
      }
      const ticks = new Map();
      for (const c of checks) {
        const team = nameId.get(String(c.team).toLowerCase());
        if (!team) continue;
        if (!ticks.has(c.tick)) ticks.set(c.tick, new Map());
        ticks.get(c.tick).set(team, c);
      }
      const batches = [];
      for (const [tick, results] of [...ticks].sort((a,b) => Number(a[0])-Number(b[0]))) {
        // Never release half a tick: all active teams must have a recorded verdict.
        if (results.size !== roster.length || !roster.length) continue;
        if ([...results.values()].every(c => seen.has(identity(c)))) continue;
        const denominator = Number(game.ticks_per_round) || 10;
        batches.push([...results].map(([team_id,c]) => {
          seen.add(identity(c));
          const failed = Number(c.status) !== 101;
          return {team_id, tick, failed, status: Number(c.status),
            delta: failed ? 0 : Number(c.points || 0) / denominator};
        }));
      }
      return batches;
    };
  };
})();
