// Keep Vietnamese accents; unify Unicode forms, invisible characters and spacing.
function normalizeTeamName(value) {
  return String(value ?? '').normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/\s+/gu, ' ').trim();
}

function teamNameKey(value) {
  return normalizeTeamName(value).toLowerCase();
}

module.exports = { normalizeTeamName, teamNameKey };
