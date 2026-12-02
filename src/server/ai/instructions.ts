/**
 * Owner instructions per surface (user assistant, admin agent), versioned with history and restore.
 * They are appended AFTER the fixed safety core, which always wins.
 */
import { db, nowIso } from '../db';

db.exec(`
CREATE TABLE IF NOT EXISTS ai_instructions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  surface TEXT NOT NULL,
  version INTEGER NOT NULL,
  text TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (surface, version)
);
`);

export type InstrSurface = 'user' | 'admin';
export const INSTR_SURFACES: InstrSurface[] = ['user', 'admin'];

export function currentInstructions(surface: InstrSurface): { version: number; text: string; author: string; createdAt: string } | null {
  return (db.prepare('SELECT version, text, author, created_at AS createdAt FROM ai_instructions WHERE surface = ? ORDER BY version DESC LIMIT 1').get(surface) as never) ?? null;
}

export function instructionHistory(surface: InstrSurface) {
  return db.prepare('SELECT version, text, author, created_at AS createdAt FROM ai_instructions WHERE surface = ? ORDER BY version DESC LIMIT 50').all(surface);
}

export function saveInstructions(surface: InstrSurface, text: string, author: string) {
  const v = ((db.prepare('SELECT MAX(version) AS v FROM ai_instructions WHERE surface = ?').get(surface) as { v: number | null }).v ?? 0) + 1;
  db.prepare('INSERT INTO ai_instructions (surface, version, text, author, created_at) VALUES (?, ?, ?, ?, ?)').run(surface, v, text.slice(0, 8000), author, nowIso());
  return v;
}

export function restoreInstructions(surface: InstrSurface, version: number, author: string) {
  const r = db.prepare('SELECT text FROM ai_instructions WHERE surface = ? AND version = ?').get(surface, version) as { text: string } | undefined;
  if (!r) throw new Error('Version not found.');
  return saveInstructions(surface, r.text, author);
}
