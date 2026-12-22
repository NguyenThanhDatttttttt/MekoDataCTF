const db = require('../config/database');

// Metadata bài nộp writeup. Tệp thật nằm trên đĩa (services/writeupService.js quản lý).
const Writeup = {
  create({ teamId, userId, originalName, storedName, size, kind }) {
    const info = db
      .prepare(
        'INSERT INTO writeups (team_id, user_id, original_name, stored_name, size, kind) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(teamId, userId || null, originalName, storedName, size, kind);
    return this.find(info.lastInsertRowid);
  },

  find(id) {
    return db.prepare('SELECT * FROM writeups WHERE id = ?').get(id);
  },

  listForTeam(teamId) {
    return db.prepare('SELECT * FROM writeups WHERE team_id = ? ORDER BY id DESC').all(teamId);
  },

  // Tất cả bài nộp kèm tên đội, gom theo đội (đội có bài mới nhất lên trước).
  all() {
    return db
      .prepare(
        `SELECT w.*, t.name AS team_name
           FROM writeups w JOIN teams t ON t.id = w.team_id
          ORDER BY t.name COLLATE NOCASE, w.id DESC`
      )
      .all();
  },

  delete(id) {
    return db.prepare('DELETE FROM writeups WHERE id = ?').run(id).changes;
  },

  deleteAll() {
    return db.prepare('DELETE FROM writeups').run().changes;
  },

  stats() {
    return db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM writeups').get();
  },

  statsForTeam(teamId) {
    return db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM writeups WHERE team_id = ?').get(teamId);
  },
};

module.exports = Writeup;
