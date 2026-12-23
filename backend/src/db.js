const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_CONFIG = {
  polyhouses: Array.from({ length: 20 }, (_, i) => `PH${i + 1}`),
  departments: ['Packhouse Men','Packhouse Female','Maintenance','Irrigation','Electrician','Canteen','Security Day','Supervisor','Store','MP Men','MP Women'],
  varieties: ['Red','Avalanche','Revival','Jumeliya','Gold Strike','Blonde Beauty','Rockstar','Peach Avalanche','Hot Shot','Sweet Avalanche','Karanja','Purple'],
  pests: ['Thrips','Mites','Aphids','Caterpillar','Powdery Mildew','Botrytis'],
  pesticides: ['Abamectin','Spinosad','Imidacloprid','Sulphur','Mancozeb'],
  active_crop: 'Roses', blueberry_varieties: [], store_parties: [], store_catalog: [],
  store_issue_destinations: ['Packhouse','Maintenance'],
  targets: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`PH${i + 1}`, 900 + ((i * 137) % 700)]))
};

function openDb(filename) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new Database(filename);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS farms (
      id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
      accent TEXT DEFAULT 'leaf', location_name TEXT DEFAULT '', latitude REAL, longitude REAL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','editor','viewer')),
      areas_json TEXT, polyhouses_json TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_farms (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      farm_id TEXT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
      PRIMARY KEY(user_id, farm_id)
    );
    CREATE TABLE IF NOT EXISTS farm_config (
      farm_id TEXT PRIMARY KEY REFERENCES farms(id) ON DELETE CASCADE,
      data_json TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS records (
      farm_id TEXT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
      resource TEXT NOT NULL, item_id TEXT NOT NULL, data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL, deleted_at TEXT,
      PRIMARY KEY(farm_id, resource, item_id)
    );
    CREATE INDEX IF NOT EXISTS records_by_farm_resource ON records(farm_id, resource, deleted_at);
  `);
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!userColumns.includes('is_superadmin')) db.exec('ALTER TABLE users ADD COLUMN is_superadmin INTEGER NOT NULL DEFAULT 0');
  return db;
}

function now() { return new Date().toISOString(); }
function publicFarm(row) {
  return { id: row.id, code: row.code, name: row.name, accent: row.accent || 'leaf', location_name: row.location_name || '', latitude: row.latitude ?? null, longitude: row.longitude ?? null };
}
function parseJson(value, fallback = null) { try { return value == null ? fallback : JSON.parse(value); } catch { return fallback; } }
function makeId() { return crypto.randomUUID(); }

module.exports = { openDb, DEFAULT_CONFIG, now, publicFarm, parseJson, makeId };
