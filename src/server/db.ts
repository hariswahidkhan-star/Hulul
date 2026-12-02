/**
 * Persistence layer (SQLite via Node's built-in node:sqlite — no native build step).
 * Holds users, sessions, dashboard configuration, versioned datasets (with the original
 * source workbook for traceability), platform settings and the audit log.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { MODULES } from '../shared/modules';

// node:sqlite prints an ExperimentalWarning on load; silence only that warning.
const origEmit = process.emitWarning;
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const msg = typeof warning === 'string' ? warning : warning?.message;
  if (msg && msg.includes('SQLite is an experimental feature')) return;
  return (origEmit as (...a: unknown[]) => void).call(process, warning, ...rest);
}) as typeof process.emitWarning;
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export const DATA_DIR = resolve(process.env.HULUL_DATA_DIR ?? 'data');
const DB_PATH = process.env.HULUL_DB_PATH ?? resolve(DATA_DIR, 'hulul.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db: DatabaseSyncType = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','viewer')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dashboards (
  module_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS datasets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','published','archived')),
  period_label TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  published_at TEXT,
  published_by TEXT,
  validation_status TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  data_gz BLOB NOT NULL,
  source_gz BLOB NOT NULL,
  notes TEXT,
  headline_json TEXT NOT NULL DEFAULT '[]',
  crosscheck_json TEXT NOT NULL DEFAULT '[]',
  UNIQUE (module_id, version)
);
CREATE INDEX IF NOT EXISTS idx_datasets_module ON datasets(module_id, status);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_email TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS issue_state (
  issue_key TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'open',
  assignee TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_dataset INTEGER,
  updated_at TEXT,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS issue_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_key TEXT NOT NULL,
  at TEXT NOT NULL,
  user_email TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS issue_notes_key ON issue_notes(issue_key);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Lightweight migrations for databases created by earlier versions.
const userCols = new Set((db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name));
if (!userCols.has('permissions_json')) db.exec("ALTER TABLE users ADD COLUMN permissions_json TEXT");
const datasetCols = new Set((db.prepare('PRAGMA table_info(datasets)').all() as { name: string }[]).map((c) => c.name));
for (const [col, ddl] of [['headline_json', "TEXT NOT NULL DEFAULT '[]'"], ['crosscheck_json', "TEXT NOT NULL DEFAULT '[]'"]] as const) {
  if (!datasetCols.has(col)) db.exec(`ALTER TABLE datasets ADD COLUMN ${col} ${ddl}`);
}

// Ensure every registered module has a dashboard configuration row.
const insertDash = db.prepare('INSERT OR IGNORE INTO dashboards (module_id, title, description, enabled, sort_order) VALUES (?, ?, ?, 1, ?)');
MODULES.forEach((m, i) => insertDash.run(m.id, m.title, m.description, i + 1));

export const DEFAULT_SETTINGS: Record<string, string> = {
  companyName: 'Hulul',
  platformName: 'Financial Intelligence',
  reportingCurrency: 'SAR',
  sessionHours: '12',
  aiEnabled: 'true',
  aiVoiceEnabled: 'true',
  teamsWebhookUrl: '',
  teamsNotifyIssues: 'true',
  teamsNotifyPayments: 'true',
  publicUrl: '',
};
const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);

export const nowIso = () => new Date().toISOString();

export function audit(userEmail: string | null, action: string, target?: string, detail?: string) {
  db.prepare('INSERT INTO audit_log (at, user_email, action, target, detail) VALUES (?, ?, ?, ?, ?)').run(nowIso(), userEmail, action, target ?? null, detail ?? null);
}

export function getSettings(): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  return { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}
