/**
 * AI configuration and accounting tables: encrypted provider keys, per-feature routing, the usage ledger, the
 * owner-editable price table and alerts. Everything shared lives in SQLite (no process-local state), so limits and
 * alerts hold even if the platform runs more than one instance.
 */
import { db, nowIso } from '../db';

db.exec(`
CREATE TABLE IF NOT EXISTS ai_provider_keys (
  provider TEXT PRIMARY KEY,
  enc_dek TEXT NOT NULL,
  enc_value TEXT NOT NULL,
  last4 TEXT NOT NULL,
  base_url TEXT,
  label TEXT,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_test_at TEXT,
  last_test_ok INTEGER,
  last_test_message TEXT
);
CREATE TABLE IF NOT EXISTS ai_routing (
  feature TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'auto',
  fallback TEXT,
  model TEXT,
  updated_by TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS ai_models (
  provider TEXT NOT NULL,
  feature TEXT NOT NULL,
  model TEXT NOT NULL,
  PRIMARY KEY (provider, feature)
);
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  feature TEXT NOT NULL,
  surface TEXT NOT NULL DEFAULT 'user',
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  user_id INTEGER,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  audio_seconds REAL NOT NULL DEFAULT 0,
  characters INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  status TEXT NOT NULL,
  error TEXT,
  cost_usd REAL
);
CREATE INDEX IF NOT EXISTS ai_usage_day ON ai_usage(day);
CREATE INDEX IF NOT EXISTS ai_usage_user_day ON ai_usage(user_id, day);
CREATE TABLE IF NOT EXISTS ai_prices (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_per_mtok REAL,
  output_per_mtok REAL,
  cached_per_mtok REAL,
  audio_per_minute REAL,
  per_million_chars REAL,
  source TEXT,
  updated_by TEXT,
  updated_at TEXT,
  PRIMARY KEY (provider, model)
);
CREATE TABLE IF NOT EXISTS ai_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  cleared_at TEXT,
  count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ai_alerts_open ON ai_alerts(key, cleared_at);
CREATE TABLE IF NOT EXISTS ai_locks (
  name TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
`);

// Known list price (Anthropic, cached 2026-11-03 in the Claude API reference): Claude Opus 5.5 $4 / $20 per MTok,
// cache reads $0.20. The owner edits or adds prices on the AI page; unknown prices are shown as "no price".
db.prepare(`INSERT OR IGNORE INTO ai_prices (provider, model, input_per_mtok, output_per_mtok, cached_per_mtok, source, updated_by, updated_at)
  VALUES ('anthropic', 'claude-opus-5-5', 4, 20, 0.2, 'https://platform.claude.com/docs/en/about-claude/pricing', 'system', ?)`).run(nowIso());

/** Reporting day for limits (Asia/Riyadh, decision D7). */
export function reportingDay(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: process.env.HULUL_TIMEZONE || 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Simple lease lock in SQLite, for scheduled jobs (only one instance runs a job at a time). */
export function tryLock(name: string, holder: string, ttlMs: number): boolean {
  const now = Date.now();
  db.prepare('DELETE FROM ai_locks WHERE name = ? AND expires_at < ?').run(name, now);
  const r = db.prepare('INSERT OR IGNORE INTO ai_locks (name, holder, expires_at) VALUES (?, ?, ?)').run(name, holder, now + ttlMs);
  if (r.changes) return true;
  const cur = db.prepare('SELECT holder FROM ai_locks WHERE name = ?').get(name) as { holder: string } | undefined;
  if (cur?.holder === holder) {
    db.prepare('UPDATE ai_locks SET expires_at = ? WHERE name = ?').run(now + ttlMs, name);
    return true;
  }
  return false;
}
