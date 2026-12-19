PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS farms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  accent TEXT NOT NULL DEFAULT 'leaf',
  logo TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_farms (
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  farm_id TEXT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  PRIMARY KEY (username, farm_id)
);

CREATE TABLE IF NOT EXISTS configs (
  farm_id TEXT PRIMARY KEY REFERENCES farms(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  sync_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_records (
  farm_id TEXT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  date TEXT NOT NULL,
  polyhouse TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sync_at TEXT NOT NULL,
  PRIMARY KEY (farm_id,id)
);
CREATE INDEX IF NOT EXISTS idx_daily_farm_date ON daily_records(farm_id,date);
CREATE INDEX IF NOT EXISTS idx_daily_farm_sync ON daily_records(farm_id,sync_at);

CREATE TABLE IF NOT EXISTS packing_reports (
  farm_id TEXT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  date TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sync_at TEXT NOT NULL,
  PRIMARY KEY (farm_id,id)
);
CREATE INDEX IF NOT EXISTS idx_packing_farm_date ON packing_reports(farm_id,date);
CREATE INDEX IF NOT EXISTS idx_packing_farm_sync ON packing_reports(farm_id,sync_at);

CREATE TABLE IF NOT EXISTS dept_attendance (
  farm_id TEXT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  date TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sync_at TEXT NOT NULL,
  PRIMARY KEY (farm_id,id)
);
CREATE INDEX IF NOT EXISTS idx_dept_farm_date ON dept_attendance(farm_id,date);
CREATE INDEX IF NOT EXISTS idx_dept_farm_sync ON dept_attendance(farm_id,sync_at);

CREATE TABLE IF NOT EXISTS record_deletions (
  farm_id TEXT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  resource TEXT NOT NULL CHECK(resource IN ('daily','packing','dept')),
  record_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (farm_id,resource,record_id)
);
CREATE INDEX IF NOT EXISTS idx_deletions_farm_time ON record_deletions(farm_id,deleted_at);
