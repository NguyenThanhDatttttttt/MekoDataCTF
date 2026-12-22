PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'contestant' CHECK (role IN ('contestant', 'admin')),
  -- Mỗi thí sinh tự khai khi đăng ký; admin để trống.
  full_name     TEXT    NOT NULL DEFAULT '',
  student_id    TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS teams (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Tài khoản đội trưởng (người tạo đội).
  user_id     INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  school      TEXT    NOT NULL DEFAULT '',
  phone       TEXT    NOT NULL DEFAULT '',
  -- Token đội: cấp khi tạo đội; thành viên nhập token để vào đội, website dùng token để nộp flag (khớp ForcAD).
  token       TEXT,
  -- Tên đội tương ứng trên ForcAD (để trống = trùng tên đội); dùng khi đồng bộ token.
  forcad_name TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS members (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  -- Tài khoản của thành viên; NULL với thành viên do đội trưởng nhập tay trước khi có tài khoản cá nhân.
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
  full_name   TEXT    NOT NULL,
  student_id  TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  is_leader   INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contents (
  key        TEXT NOT NULL,
  lang       TEXT NOT NULL CHECK (lang IN ('vi', 'en')),
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (key, lang)
);

-- Bài nộp writeup của đội (tệp nén). Tệp lưu trên đĩa ở data/writeups/<team_id>/<stored_name>;
-- bảng này chỉ giữ metadata. Xóa đội -> xóa metadata (tệp do admin dọn bằng "xóa"/"xóa tất cả").
CREATE TABLE IF NOT EXISTS writeups (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id       INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  original_name TEXT    NOT NULL,
  stored_name   TEXT    NOT NULL,
  size          INTEGER NOT NULL DEFAULT 0,
  kind          TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS writeups_team_idx ON writeups(team_id);

-- Incident history survives deletion of a team/user; ownership never transfers by name.
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  team_name TEXT NOT NULL,
  reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reporter_name TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  service TEXT NOT NULL DEFAULT '',
  impact TEXT NOT NULL,
  detected_at TEXT NOT NULL,
  context_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','acknowledged','investigating','waiting','resolved','closed')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high')),
  assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
  first_response_at TEXT,
  resolved_at TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS incident_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0 CHECK(internal IN (0,1)),
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS incident_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER REFERENCES incident_events(id) ON DELETE CASCADE,
  incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS incidents_team_idx ON incidents(team_id,updated_at);
CREATE INDEX IF NOT EXISTS incidents_status_idx ON incidents(status,updated_at);
CREATE INDEX IF NOT EXISTS incident_events_incident_idx ON incident_events(incident_id,id);
CREATE INDEX IF NOT EXISTS incident_attachments_incident_idx ON incident_attachments(incident_id);
