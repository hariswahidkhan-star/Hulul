/**
 * Knowledge base and attachments.
 *  - The AI owner uploads documents (PDF, Word, Excel/CSV, text). A background worker — never the upload
 *    request — extracts the text, splits it into passages with their page, embeds them (routed embeddings
 *    provider, when one is configured) and indexes them in SQLite FTS5.
 *  - `search_knowledge(query)` combines full-text (BM25) and vector similarity and returns passages with their
 *    document and page so answers can cite them.
 *  - Chat attachments (when the owner enables them, decision D1) go through the same extraction worker; images are
 *    read by the routed chat provider's vision (OCR) in the worker.
 * Jobs live in SQLite with a lease lock, so only one instance runs them.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { audit, DATA_DIR, db, nowIso } from '../db';
import { asData } from './safety';
import { tryLock } from './store';
import type { ToolDef } from './tools';
import { embed } from './media';
import { scrub } from './safety';

db.exec(`
CREATE TABLE IF NOT EXISTS ai_kb_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  stored_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  pages INTEGER,
  chunks INTEGER,
  embed_provider TEXT,
  embed_model TEXT,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  indexed_at TEXT
);
CREATE TABLE IF NOT EXISTS ai_kb_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL REFERENCES ai_kb_docs(id) ON DELETE CASCADE,
  page INTEGER,
  seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  vector BLOB
);
CREATE INDEX IF NOT EXISTS ai_kb_chunks_doc ON ai_kb_chunks(doc_id);
CREATE VIRTUAL TABLE IF NOT EXISTS ai_kb_fts USING fts5(text, content='', tokenize='unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS ai_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  stored_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  text TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  ref_id INTEGER,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  run_after TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_jobs_queue ON ai_jobs(status, run_after);
`);

const KB_DIR = join(DATA_DIR, 'ai-files');
export const KB_MAX_MB = 25;
export const ATTACH_MAX_MB = 10;
export const KB_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
};
export const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

export class KbError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

function store(buf: Buffer, ext: string): string {
  mkdirSync(KB_DIR, { recursive: true });
  const name = `${randomUUID()}.${ext}`;
  writeFileSync(join(KB_DIR, name), buf);
  return name;
}

function queue(kind: 'kb' | 'attachment' | 'purge', refId: number | null) {
  db.prepare('INSERT INTO ai_jobs (kind, ref_id, run_after, created_at) VALUES (?, ?, ?, ?)').run(kind, refId, nowIso(), nowIso());
}

function checkFile(name: string, buf: Buffer, maxMb: number, images: boolean): { ext: string; mime: string } {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  const mime = KB_TYPES[ext] ?? (images ? IMAGE_TYPES[ext] : undefined);
  if (!mime) throw new KbError(`"${name}" is not an accepted type (${[...Object.keys(KB_TYPES), ...(images ? Object.keys(IMAGE_TYPES) : [])].join(', ')}).`);
  if (buf.length > maxMb * 1024 * 1024) throw new KbError(`"${name}" is larger than ${maxMb} MB.`);
  if (!buf.length) throw new KbError(`"${name}" is empty.`);
  if (ext === 'pdf' && buf.subarray(0, 4).toString('latin1') !== '%PDF') throw new KbError(`"${name}" is not a valid PDF.`);
  if (['docx', 'xlsx', 'xlsm'].includes(ext) && !(buf[0] === 0x50 && buf[1] === 0x4b)) throw new KbError(`"${name}" is not a valid Office file.`);
  return { ext, mime };
}

// ------------------------------------------------------------------ knowledge base admin

export function addKbDoc(title: string, fileName: string, buf: Buffer, user: string) {
  const { ext, mime } = checkFile(fileName, buf, KB_MAX_MB, false);
  const id = Number(db.prepare('INSERT INTO ai_kb_docs (title, file_name, mime, size, stored_name, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run((title || fileName).slice(0, 200), fileName.slice(0, 200), mime, buf.length, store(buf, ext), user, nowIso()).lastInsertRowid);
  queue('kb', id);
  audit(user, 'ai.kb-upload', fileName);
  return id;
}

export function listKbDocs() {
  return db.prepare('SELECT id, title, file_name AS fileName, size, status, error, pages, chunks, embed_provider AS embedProvider, embed_model AS embedModel, uploaded_by AS uploadedBy, created_at AS createdAt, indexed_at AS indexedAt FROM ai_kb_docs ORDER BY id DESC').all();
}

export function removeKbDoc(id: number, user: string) {
  const d = db.prepare('SELECT stored_name, file_name FROM ai_kb_docs WHERE id = ?').get(id) as { stored_name: string; file_name: string } | undefined;
  if (!d) throw new KbError('Document not found.', 404);
  for (const c of db.prepare('SELECT id FROM ai_kb_chunks WHERE doc_id = ?').all(id) as { id: number }[]) db.prepare('DELETE FROM ai_kb_fts WHERE rowid = ?').run(c.id);
  db.prepare('DELETE FROM ai_kb_docs WHERE id = ?').run(id);
  rmSync(join(KB_DIR, d.stored_name), { force: true });
  audit(user, 'ai.kb-delete', d.file_name);
}

export function reindexKbDoc(id: number) {
  db.prepare("UPDATE ai_kb_docs SET status = 'queued', error = NULL WHERE id = ?").run(id);
  queue('kb', id);
}

// ------------------------------------------------------------------ attachments

export function addAttachment(userId: number, fileName: string, buf: Buffer) {
  const { ext, mime } = checkFile(fileName, buf, ATTACH_MAX_MB, true);
  const id = Number(db.prepare('INSERT INTO ai_attachments (user_id, file_name, mime, size, stored_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, fileName.slice(0, 200), mime, buf.length, store(buf, ext), nowIso()).lastInsertRowid);
  queue('attachment', id);
  return id;
}

export function attachmentStatus(userId: number, id: number) {
  return (db.prepare('SELECT id, file_name AS fileName, status, error, LENGTH(text) AS chars FROM ai_attachments WHERE id = ? AND user_id = ?').get(id, userId) as never) ?? null;
}

/** Extracted text of the person's own ready attachments, wrapped as data, for the next turn. */
export function attachmentText(userId: number, ids: number[]): { text: string; names: string[] } {
  const rows = ids.slice(0, 5).map((id) => db.prepare("SELECT file_name, text FROM ai_attachments WHERE id = ? AND user_id = ? AND status = 'ready'").get(id, userId) as { file_name: string; text: string } | undefined).filter(Boolean) as { file_name: string; text: string }[];
  return { text: rows.map((r) => asData(`attachment:${r.file_name}`, r.text.slice(0, 40_000))).join('\n'), names: rows.map((r) => r.file_name) };
}

// ------------------------------------------------------------------ extraction

export interface Extracted { pages: { page: number | null; text: string }[] }

export async function extract(buf: Buffer, mime: string): Promise<Extracted> {
  if (mime === 'application/pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: false });
    return { pages: text.map((t, i) => ({ page: i + 1, text: t })) };
  }
  if (mime.includes('wordprocessingml')) {
    const mammoth = (await import('mammoth')).default;
    const r = await mammoth.extractRawText({ buffer: buf });
    return { pages: [{ page: null, text: r.value }] };
  }
  if (mime.includes('spreadsheetml') || mime.includes('macroEnabled')) {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    const pages: Extracted['pages'] = [];
    wb.eachSheet((ws, i) => {
      const lines: string[] = [`Sheet: ${ws.name}`];
      ws.eachRow({ includeEmpty: false }, (row) => {
        if (lines.length > 5000) return;
        const vals = (row.values as unknown[]).slice(1).map((v) => (v && typeof v === 'object' ? ((v as { result?: unknown; text?: unknown }).result ?? (v as { text?: unknown }).text ?? '') : v ?? '')).map(String);
        if (vals.some((x) => x.trim())) lines.push(vals.join(' | '));
      });
      pages.push({ page: i, text: lines.join('\n') });
    });
    return { pages };
  }
  return { pages: [{ page: null, text: buf.toString('utf8') }] };
}

export function chunkText(pages: Extracted['pages'], size = 1200, overlap = 150): { page: number | null; text: string }[] {
  const out: { page: number | null; text: string }[] = [];
  for (const p of pages) {
    const t = p.text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    for (let i = 0; i < t.length; i += size - overlap) {
      const piece = t.slice(i, i + size).trim();
      if (piece.length > 20) out.push({ page: p.page, text: piece });
      if (i + size >= t.length) break;
    }
  }
  return out;
}

const toBlob = (v: number[]) => Buffer.from(new Float32Array(v).buffer);
const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);

async function indexDoc(id: number) {
  const d = db.prepare('SELECT * FROM ai_kb_docs WHERE id = ?').get(id) as { stored_name: string; mime: string } | undefined;
  if (!d) return;
  db.prepare("UPDATE ai_kb_docs SET status = 'processing', error = NULL WHERE id = ?").run(id);
  const ex = await extract(readFileSync(join(KB_DIR, d.stored_name)), d.mime);
  const chunks = chunkText(ex.pages.map((p) => ({ ...p, text: scrub(p.text).text })));
  if (!chunks.length) throw new Error('No text could be extracted (scanned PDFs need OCR — upload a text PDF or Word file).');
  let vectors: number[][] | null = null;
  let provider: string | null = null;
  let model: string | null = null;
  try {
    for (let i = 0; i < chunks.length; i += 64) {
      const r = await embed(chunks.slice(i, i + 64).map((c) => c.text), null);
      vectors = [...(vectors ?? []), ...r.vectors];
      provider = r.provider;
      model = r.model;
    }
  } catch {
    vectors = null; // no embeddings provider: full-text search only
    provider = model = null;
  }
  for (const c of db.prepare('SELECT id FROM ai_kb_chunks WHERE doc_id = ?').all(id) as { id: number }[]) db.prepare('DELETE FROM ai_kb_fts WHERE rowid = ?').run(c.id);
  db.prepare('DELETE FROM ai_kb_chunks WHERE doc_id = ?').run(id);
  const ins = db.prepare('INSERT INTO ai_kb_chunks (doc_id, page, seq, text, vector) VALUES (?, ?, ?, ?, ?)');
  const fts = db.prepare('INSERT INTO ai_kb_fts (rowid, text) VALUES (?, ?)');
  chunks.forEach((c, i) => {
    const rid = Number(ins.run(id, c.page, i, c.text, vectors ? toBlob(vectors[i]) : null).lastInsertRowid);
    fts.run(rid, c.text);
  });
  db.prepare("UPDATE ai_kb_docs SET status = 'ready', pages = ?, chunks = ?, embed_provider = ?, embed_model = ?, indexed_at = ? WHERE id = ?")
    .run(ex.pages.length, chunks.length, provider, model, nowIso(), id);
}

/** Image → text with the routed chat provider's vision (OCR). Only when attachments are enabled by the owner. */
async function ocr(buf: Buffer, mime: string): Promise<string> {
  const { withRouting } = await import('./routing');
  const r = await withRouting('chat', { userId: null }, async (c) => {
    const prompt = 'Transcribe all text in this image exactly (tables as rows separated by " | "). Output only the text.';
    if (c.provider === 'anthropic') {
      const Anthropic = (await import('@anthropic-ai/sdk')).default;
      const m = await new Anthropic({ apiKey: c.key }).messages.create({ model: c.model, max_tokens: 8000, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mime as 'image/png', data: buf.toString('base64') } }, { type: 'text', text: prompt }] }] });
      return { value: m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n'), usage: { inputTokens: m.usage.input_tokens, outputTokens: m.usage.output_tokens } };
    }
    if (c.provider === 'openai' || c.provider === 'xai') {
      // Responses API image input: {type:"input_image", image_url:"data:…"} — https://developers.openai.com/api/reference/resources/responses
      const base = c.provider === 'openai' ? 'https://api.openai.com/v1' : 'https://api.x.ai/v1';
      const res = await fetch(`${base}/responses`, { method: 'POST', headers: { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: c.model, store: false, input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }, { type: 'input_image', image_url: `data:${mime};base64,${buf.toString('base64')}` }] }] }), signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const j = (await res.json()) as { output?: { content?: { type: string; text?: string }[] }[]; usage?: { input_tokens?: number; output_tokens?: number } };
      return { value: (j.output ?? []).flatMap((o) => o.content ?? []).filter((x) => x.type === 'output_text').map((x) => x.text).join('\n'), usage: { inputTokens: j.usage?.input_tokens, outputTokens: j.usage?.output_tokens } };
    }
    throw Object.assign(new Error(`${c.provider} cannot read images here.`), { status: 503 });
  });
  return r.value;
}

async function extractAttachment(id: number) {
  const a = db.prepare('SELECT * FROM ai_attachments WHERE id = ?').get(id) as { stored_name: string; mime: string } | undefined;
  if (!a) return;
  db.prepare("UPDATE ai_attachments SET status = 'processing' WHERE id = ?").run(id);
  const buf = readFileSync(join(KB_DIR, a.stored_name));
  const text = a.mime.startsWith('image/') ? await ocr(buf, a.mime) : (await extract(buf, a.mime)).pages.map((p) => (p.page ? `[page ${p.page}]\n${p.text}` : p.text)).join('\n\n');
  db.prepare("UPDATE ai_attachments SET status = 'ready', text = ? WHERE id = ?").run(scrub(text).text.slice(0, 200_000), id);
  rmSync(join(KB_DIR, a.stored_name), { force: true }); // keep only the extracted text
}

// ------------------------------------------------------------------ search

export async function searchKnowledge(query: string, userId: number, k = 6) {
  const q = query.trim().slice(0, 300);
  if (!q) return [];
  const terms = q.replace(/["*:^()]/g, ' ').split(/\s+/).filter((w) => w.length > 1).slice(0, 12);
  const ranked = new Map<number, number>();
  if (terms.length) {
    const rows = db.prepare('SELECT rowid AS id FROM ai_kb_fts WHERE ai_kb_fts MATCH ? ORDER BY bm25(ai_kb_fts) LIMIT 20').all(terms.map((t) => `"${t}"`).join(' OR ')) as { id: number }[];
    rows.forEach((r, i) => ranked.set(r.id, (ranked.get(r.id) ?? 0) + 1 / (60 + i)));
  }
  const models = db.prepare("SELECT DISTINCT embed_provider AS p, embed_model AS m FROM ai_kb_docs WHERE status = 'ready' AND embed_model IS NOT NULL").all() as { p: string; m: string }[];
  if (models.length) {
    try {
      const e = await embed([q], userId);
      const qv = Float32Array.from(e.vectors[0]);
      const qn = Math.hypot(...qv);
      const cands = db.prepare('SELECT c.id, c.vector FROM ai_kb_chunks c JOIN ai_kb_docs d ON d.id = c.doc_id WHERE d.embed_provider = ? AND d.embed_model = ? AND c.vector IS NOT NULL').all(e.provider, e.model) as { id: number; vector: Uint8Array }[];
      const scored = cands.map((c) => {
        const v = fromBlob(c.vector);
        let dot = 0, n = 0;
        for (let i = 0; i < v.length && i < qv.length; i++) { dot += v[i] * qv[i]; n += v[i] * v[i]; }
        return { id: c.id, s: dot / (Math.sqrt(n) * qn || 1) };
      }).sort((a, b) => b.s - a.s).slice(0, 20);
      scored.forEach((r, i) => ranked.set(r.id, (ranked.get(r.id) ?? 0) + 1 / (60 + i)));
    } catch { /* embeddings unavailable: full-text only */ }
  }
  const top = [...ranked.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([id]) => id);
  return top.map((id) => db.prepare('SELECT c.text, c.page, d.title, d.file_name AS fileName, d.id AS docId FROM ai_kb_chunks c JOIN ai_kb_docs d ON d.id = c.doc_id WHERE c.id = ?').get(id) as { text: string; page: number | null; title: string; fileName: string; docId: number });
}

export function knowledgeTools(): ToolDef[] {
  const n = (db.prepare("SELECT COUNT(*) AS n FROM ai_kb_docs WHERE status = 'ready'").get() as { n: number }).n;
  if (!n) return [];
  return [{
    name: 'search_knowledge',
    description: 'Searches the company knowledge base (manuals, policies, methodology documents uploaded by the owner). Returns passages with their document and page — cite them as "(Document title, p. N)".',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    label: () => 'Searching the knowledge base',
    run: async (ctx, i) => {
      const hits = await searchKnowledge(String(i.query ?? ''), ctx.userId);
      if (!hits.length) return { content: 'No passage in the knowledge base matches this question.' };
      return {
        content: hits.map((h, k) => asData(`knowledge:${h.title}${h.page ? ` p.${h.page}` : ''}`, `[${k + 1}] ${h.title}${h.page ? `, page ${h.page}` : ''}\n${h.text}`)).join('\n'),
        ui: { sources: hits.map((h) => ({ label: `${h.title}${h.page ? `, p. ${h.page}` : ''}` })) },
      };
    },
  }];
}

// ------------------------------------------------------------------ worker

const HOLDER = `${process.pid}-${randomUUID().slice(0, 8)}`;
let running = false;

export async function runJobsOnce(): Promise<number> {
  if (running || !tryLock('ai-jobs', HOLDER, 120_000)) return 0;
  running = true;
  let done = 0;
  try {
    for (;;) {
      const j = db.prepare("SELECT * FROM ai_jobs WHERE status = 'queued' AND run_after <= ? ORDER BY id LIMIT 1").get(nowIso()) as { id: number; kind: string; ref_id: number | null; attempts: number } | undefined;
      if (!j) break;
      db.prepare("UPDATE ai_jobs SET status = 'running', attempts = attempts + 1 WHERE id = ?").run(j.id);
      try {
        if (j.kind === 'kb') await indexDoc(j.ref_id!);
        else if (j.kind === 'attachment') await extractAttachment(j.ref_id!);
        else if (j.kind === 'purge') {
          const { purgeOldConversations } = await import('./conversations');
          purgeOldConversations();
          db.prepare("DELETE FROM ai_attachments WHERE created_at < ?").run(new Date(Date.now() - 7 * 86400_000).toISOString());
          db.prepare("DELETE FROM ai_pending_actions WHERE created_at < ?").run(new Date(Date.now() - 30 * 86400_000).toISOString());
          db.prepare("DELETE FROM ai_jobs WHERE status IN ('done','failed') AND created_at < ?").run(new Date(Date.now() - 7 * 86400_000).toISOString());
        }
        db.prepare("UPDATE ai_jobs SET status = 'done' WHERE id = ?").run(j.id);
      } catch (e) {
        const msg = (e as Error).message.slice(0, 300);
        const retry = j.attempts + 1 < 3;
        db.prepare('UPDATE ai_jobs SET status = ?, last_error = ?, run_after = ? WHERE id = ?').run(retry ? 'queued' : 'failed', msg, new Date(Date.now() + 30_000 * (j.attempts + 1)).toISOString(), j.id);
        if (!retry) {
          if (j.kind === 'kb') db.prepare("UPDATE ai_kb_docs SET status = 'failed', error = ? WHERE id = ?").run(msg, j.ref_id);
          if (j.kind === 'attachment') db.prepare("UPDATE ai_attachments SET status = 'failed', error = ? WHERE id = ?").run(msg, j.ref_id);
        }
      }
      done++;
    }
  } finally {
    running = false;
  }
  return done;
}

export function startWorker() {
  const tick = () => void runJobsOnce().catch((e) => console.error('[ai-jobs]', (e as Error).message));
  setInterval(tick, 3000).unref();
  // Retention purge every 6 hours.
  const purge = () => { if (tryLock('ai-purge-schedule', HOLDER, 6 * 3600_000)) queue('purge', null); };
  setTimeout(purge, 60_000).unref();
  setInterval(purge, 6 * 3600_000).unref();
  tick();
}

export const kbFileExists = (stored: string) => existsSync(join(KB_DIR, stored));
