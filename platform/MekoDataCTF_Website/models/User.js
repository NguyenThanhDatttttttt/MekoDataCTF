const bcrypt = require('bcryptjs');
const db = require('../config/database');

function insertUser({ email, role = 'contestant', fullName = '', studentId = '' }, hash) {
  const info = db.prepare('INSERT INTO users (email, password_hash, role, full_name, student_id) VALUES (?, ?, ?, ?, ?)')
    .run(email, hash, role, fullName, studentId);
  return User.findById(info.lastInsertRowid);
}

const User = {
  findById(id) {
    return db.prepare('SELECT id, email, role, full_name, student_id, created_at FROM users WHERE id = ?').get(id);
  },

  findByEmail(email) {
    return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  },

  create(user) {
    return insertUser(user, bcrypt.hashSync(user.password, 10));
  },

  async createAsync(user) {
    const hash = await bcrypt.hash(user.password, 10);
    if (user.studentId && this.isStudentIdTaken(user.studentId)) {
      throw Object.assign(new Error('Student ID already registered'), { code: 'SQLITE_CONSTRAINT' });
    }
    return insertUser(user, hash);
  },

  setPassword(id, password) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), id);
  },

  setProfile(id, { fullName, studentId }) {
    db.prepare('UPDATE users SET full_name = ?, student_id = ? WHERE id = ?').run(fullName, studentId, id);
  },

  verifyPassword(user, password) {
    return bcrypt.compareSync(password, user.password_hash);
  },

  verifyPasswordAsync(user, password) {
    return bcrypt.compare(password, user.password_hash);
  },

  // MSSV đã có tài khoản khác dùng. Thành viên do đội trưởng nhập tay (chưa có tài khoản) vẫn đăng ký được;
  // khi vào đúng đội đó, dòng cũ được nhận lại (Member.addUser).
  isStudentIdTaken(studentId) {
    return !!db.prepare('SELECT 1 FROM users WHERE student_id = ? COLLATE NOCASE').get(studentId);
  },

  listContestantAccounts() {
    return db.prepare(`SELECT u.id, u.email, u.full_name, u.student_id, u.created_at,
        COALESCE(owned.id, joined.id) AS team_id,
        COALESCE(owned.name, joined.name) AS team_name,
        CASE WHEN owned.id IS NOT NULL THEN 1 ELSE 0 END AS is_captain
      FROM users u
      LEFT JOIN teams owned ON owned.user_id = u.id
      LEFT JOIN members m ON m.user_id = u.id
      LEFT JOIN teams joined ON joined.id = m.team_id
      WHERE u.role = 'contestant'
      ORDER BY u.created_at DESC, u.id DESC`).all();
  },

  deleteContestant(id) {
    return db.transaction(() => {
      const account = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'contestant'").get(id);
      if (!account) return false;
      const owned = db.prepare('SELECT id FROM teams WHERE user_id = ?').get(id);
      if (owned) {
        const successor = db.prepare(`SELECT m.id, m.user_id FROM members m JOIN users u ON u.id = m.user_id
          WHERE m.team_id = ? AND m.user_id != ? AND u.role = 'contestant'
            AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.user_id = m.user_id)
          ORDER BY m.position, m.id LIMIT 1`).get(owned.id, id);
        if (successor) {
          db.prepare("UPDATE teams SET user_id = ?, updated_at = datetime('now') WHERE id = ?").run(successor.user_id, owned.id);
          db.prepare('UPDATE members SET is_leader = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE team_id = ?').run(successor.id, owned.id);
        } else {
          db.prepare('DELETE FROM teams WHERE id = ?').run(owned.id);
        }
      }
      db.prepare("DELETE FROM users WHERE id = ? AND role = 'contestant'").run(id);
      return true;
    }).immediate();
  },

  countContestants() {
    return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'contestant'").get().n;
  },
};

module.exports = User;
