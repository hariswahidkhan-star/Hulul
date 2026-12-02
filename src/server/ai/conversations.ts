/**
 * Conversation history and notes — the person's own records only (every query is scoped by user_id).
 * Message bodies are stored after the secret scrubber ran. Retention: conversations not updated for
 * `aiRetentionDays` (default 90) are deleted by the retention job.
 */
import { db, getSettings, nowIso } from '../db';

db.exec(`
CREATE TABLE IF NOT EXISTS ai_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  surface TEXT NOT NULL DEFAULT 'user',
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_conv_user ON ai_conversations(user_id, updated_at);
CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  meta_json TEXT,
  voice INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_msg_conv ON ai_messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS ai_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source_message_id INTEGER,
  created_at TEXT NOT NULL
);
`);

export interface StoredMessage { id: number; role: 'user' | 'assistant'; content: string; meta: Record<string, unknown> | null; voice: boolean; createdAt: string }

export function listConversations(userId: number, q?: string) {
  if (q) {
    const like = `%${q.slice(0, 100)}%`;
    return db.prepare(`SELECT c.id, c.title, c.surface, c.updated_at AS updatedAt FROM ai_conversations c WHERE c.user_id = ? AND (c.title LIKE ? OR EXISTS (SELECT 1 FROM ai_messages m WHERE m.conversation_id = c.id AND m.content LIKE ?)) ORDER BY c.updated_at DESC LIMIT 100`).all(userId, like, like);
  }
  return db.prepare('SELECT id, title, surface, updated_at AS updatedAt FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100').all(userId);
}

export function ownConversation(userId: number, id: number): { id: number; title: string; surface: string } | null {
  return (db.prepare('SELECT id, title, surface FROM ai_conversations WHERE id = ? AND user_id = ?').get(id, userId) as never) ?? null;
}

export function getMessages(userId: number, id: number): StoredMessage[] | null {
  if (!ownConversation(userId, id)) return null;
  return (db.prepare('SELECT id, role, content, meta_json AS meta, voice, created_at AS createdAt FROM ai_messages WHERE conversation_id = ? ORDER BY id').all(id) as { id: number; role: 'user' | 'assistant'; content: string; meta: string | null; voice: number; createdAt: string }[])
    .map((m) => ({ ...m, meta: m.meta ? JSON.parse(m.meta) : null, voice: !!m.voice }));
}

export function createConversation(userId: number, surface: string, title: string): number {
  const now = nowIso();
  return Number(db.prepare('INSERT INTO ai_conversations (user_id, surface, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(userId, surface, title.slice(0, 120) || 'New conversation', now, now).lastInsertRowid);
}

export function addMessage(convId: number, role: 'user' | 'assistant', content: string, meta?: Record<string, unknown> | null, voice = false): number {
  const now = nowIso();
  db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE id = ?').run(now, convId);
  return Number(db.prepare('INSERT INTO ai_messages (conversation_id, role, content, meta_json, voice, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(convId, role, content, meta ? JSON.stringify(meta) : null, voice ? 1 : 0, now).lastInsertRowid);
}

/** Remove a message and everything after it (for edit-and-resend / regenerate). */
export function truncateFrom(userId: number, convId: number, messageId: number) {
  if (!ownConversation(userId, convId)) return;
  db.prepare('DELETE FROM ai_messages WHERE conversation_id = ? AND id >= ?').run(convId, messageId);
}

export function renameConversation(userId: number, id: number, title: string) {
  return db.prepare('UPDATE ai_conversations SET title = ? WHERE id = ? AND user_id = ?').run(title.slice(0, 120), id, userId).changes > 0;
}

export function deleteConversation(userId: number, id: number) {
  return db.prepare('DELETE FROM ai_conversations WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

export function exportConversation(userId: number, id: number): string | null {
  const c = ownConversation(userId, id);
  const msgs = getMessages(userId, id);
  if (!c || !msgs) return null;
  return [`# ${c.title}`, '', ...msgs.map((m) => `**${m.role === 'user' ? 'You' : 'Hulul AI'}** (${m.createdAt.slice(0, 16).replace('T', ' ')})\n\n${m.content}\n`)].join('\n');
}

export function listNotes(userId: number) {
  return db.prepare('SELECT id, title, content, created_at AS createdAt FROM ai_notes WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(userId);
}
export function addNote(userId: number, title: string, content: string, sourceMessageId?: number) {
  return Number(db.prepare('INSERT INTO ai_notes (user_id, title, content, source_message_id, created_at) VALUES (?, ?, ?, ?, ?)').run(userId, title.slice(0, 120), content.slice(0, 20000), sourceMessageId ?? null, nowIso()).lastInsertRowid);
}
export function deleteNote(userId: number, id: number) {
  return db.prepare('DELETE FROM ai_notes WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

/** Retention: delete conversations idle for longer than the retention period. */
export function purgeOldConversations(): number {
  const days = Math.max(1, Number(getSettings().aiRetentionDays) || 90);
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  return Number(db.prepare('DELETE FROM ai_conversations WHERE updated_at < ?').run(cutoff).changes);
}

/** Erasure (GDPR): every AI record keyed to a user. */
export function eraseUserAiData(userId: number) {
  db.prepare('DELETE FROM ai_conversations WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM ai_notes WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM ai_pending_actions WHERE user_id = ?').run(userId);
  db.prepare('UPDATE ai_usage SET user_id = NULL WHERE user_id = ?').run(userId);
  try { db.prepare('DELETE FROM ai_attachments WHERE user_id = ?').run(userId); } catch { /* table added in phase 5 */ }
  try { db.prepare('DELETE FROM ai_voice_sessions WHERE user_id = ?').run(userId); } catch { /* table added in phase 7 */ }
}
