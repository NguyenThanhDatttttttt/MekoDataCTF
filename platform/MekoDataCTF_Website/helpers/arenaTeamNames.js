// Enrich public display names without changing ForcAD identifiers or matching keys.
function withRegisteredNames(rows, registrations, candidatesOf) {
  const explicit = new Map(), inferred = new Map();
  for (const team of registrations) {
    const index = String(team.forcad_name || '').trim() ? explicit : inferred;
    for (const candidate of candidatesOf(team)) {
      const key = String(candidate).trim().toLowerCase();
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(team);
    }
  }
  return rows.map(row => {
    const key = String(row.name || '').trim().toLowerCase();
    const matches = explicit.get(key) || inferred.get(key) || [];
    // An ambiguous assignment must not silently label a ship as the wrong team.
    const registered = matches.length === 1 ? matches[0].name : null;
    return { ...row, registered_name: registered,
      display_name: registered || row.name };
  });
}

module.exports = { withRegisteredNames };
