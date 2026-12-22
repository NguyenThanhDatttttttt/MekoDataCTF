const { teamNameKey } = require('../helpers/teamName');

// SQLite NOCASE only folds ASCII. Enforce the same Unicode key as the UI/model.
// Triggers protect old databases too, without deleting/renaming existing teams.
module.exports = function installTeamNameRules(db) {
  db.function('team_name_key_v1', { deterministic: true }, teamNameKey);
  db.exec(`
    CREATE INDEX IF NOT EXISTS teams_name_key_v1_idx ON teams(team_name_key_v1(name));
    CREATE TRIGGER IF NOT EXISTS teams_name_key_v1_insert
    BEFORE INSERT ON teams
    WHEN EXISTS (SELECT 1 FROM teams WHERE team_name_key_v1(name) = team_name_key_v1(NEW.name))
    BEGIN
      SELECT RAISE(ABORT, 'team name already exists');
    END;
    CREATE TRIGGER IF NOT EXISTS teams_name_key_v1_update
    BEFORE UPDATE OF name ON teams
    WHEN EXISTS (SELECT 1 FROM teams WHERE id != OLD.id AND team_name_key_v1(name) = team_name_key_v1(NEW.name))
    BEGIN
      SELECT RAISE(ABORT, 'team name already exists');
    END;
  `);
};
