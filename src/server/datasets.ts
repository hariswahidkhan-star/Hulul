/**
 * Dataset lifecycle: upload → parse & validate → draft → publish (previous published
 * version is archived, never deleted) → rollback by re-publishing an archived version.
 */
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { CrossCheck, DatasetMeta, ModuleId, ValidationReport } from '../shared/types';
import { summarise } from '../shared/types';
import { audit, db, nowIso } from './db';
import { loadWorkbook } from './excel';
import { getModule, runParser } from './modules/registry';
import { ParseError } from './modules/checks';

interface DatasetRow {
  id: number;
  module_id: ModuleId;
  version: number;
  file_name: string;
  file_size: number;
  status: DatasetMeta['status'];
  period_label: string;
  row_count: number;
  uploaded_by: string;
  uploaded_at: string;
  published_at: string | null;
  published_by: string | null;
  validation_status: DatasetMeta['validationStatus'];
  notes: string | null;
  headline_json: string;
}

const META_COLS = 'id, module_id, version, file_name, file_size, status, period_label, row_count, uploaded_by, uploaded_at, published_at, published_by, validation_status, notes, headline_json';

export function toMeta(r: DatasetRow): DatasetMeta {
  return {
    id: r.id, moduleId: r.module_id, version: r.version, fileName: r.file_name, fileSize: r.file_size, status: r.status,
    periodLabel: r.period_label, rowCount: r.row_count, uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at,
    publishedAt: r.published_at, publishedBy: r.published_by, validationStatus: r.validation_status, notes: r.notes,
    headline: JSON.parse(r.headline_json || '[]'),
  };
}

export class UploadError extends Error {
  constructor(message: string, public readonly status = 400, public readonly report?: ValidationReport) {
    super(message);
  }
}

// Serialise parsing so large workbooks never run concurrently (memory safety).
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

const ALLOWED = /\.(xlsx|xlsm)$/i;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export async function ingest(moduleId: string, fileName: string, buf: Buffer, user: string, notes?: string): Promise<{ meta: DatasetMeta; report: ValidationReport }> {
  const mod = getModule(moduleId);
  if (!mod) throw new UploadError(`Unknown module "${moduleId}".`, 404);
  if (!ALLOWED.test(fileName)) throw new UploadError('Only .xlsx and .xlsm workbooks are accepted.');
  if (buf.length < 4 || !buf.subarray(0, 4).equals(ZIP_MAGIC)) throw new UploadError('The file is not a valid Excel workbook (.xlsx/.xlsm).');

  return serial(async () => {
    let outcome;
    try {
      outcome = await runParser(mod, buf, async (b) => {
        try {
          return await loadWorkbook(b);
        } catch (e) {
          throw new UploadError(`The workbook could not be read: ${(e as Error).message}`);
        }
      });
    } catch (e) {
      if (e instanceof ParseError) throw new UploadError(e.message, 422, summarise(e.checks));
      if (e instanceof UploadError) throw e;
      if (/zip|end of central directory|corrupt/i.test((e as Error).message)) throw new UploadError(`The workbook could not be read: ${(e as Error).message}`);
      throw e;
    }
    const report = summarise(outcome.checks);
    const sha = createHash('sha256').update(buf).digest('hex');
    const version = ((db.prepare('SELECT MAX(version) AS v FROM datasets WHERE module_id = ?').get(mod.id) as { v: number | null }).v ?? 0) + 1;
    const info = db
      .prepare(
        `INSERT INTO datasets (module_id, version, file_name, file_size, file_sha256, status, period_label, row_count, uploaded_by, uploaded_at,
          validation_status, validation_json, data_gz, source_gz, notes, headline_json, crosscheck_json)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        mod.id, version, fileName, buf.length, sha, outcome.periodLabel, outcome.rowCount, user, nowIso(), report.status,
        JSON.stringify(report), gzipSync(JSON.stringify(outcome.data)), gzipSync(buf), notes ?? null, JSON.stringify(outcome.headline), JSON.stringify(outcome.crossChecks ?? []),
      );
    audit(user, 'dataset.upload', `${mod.id} v${version}`, `${fileName} — validation ${report.status} (${report.summary.pass} pass, ${report.summary.warn} warn, ${report.summary.fail} fail)`);
    return { meta: getMeta(Number(info.lastInsertRowid))!, report };
  });
}

export function getMeta(id: number): DatasetMeta | null {
  const r = db.prepare(`SELECT ${META_COLS} FROM datasets WHERE id = ?`).get(id) as DatasetRow | undefined;
  return r ? toMeta(r) : null;
}

export function listDatasets(moduleId?: string): DatasetMeta[] {
  const rows = (moduleId
    ? db.prepare(`SELECT ${META_COLS} FROM datasets WHERE module_id = ? ORDER BY version DESC`).all(moduleId)
    : db.prepare(`SELECT ${META_COLS} FROM datasets ORDER BY uploaded_at DESC`).all()) as unknown as DatasetRow[];
  return rows.map(toMeta);
}

export function getReport(id: number): ValidationReport | null {
  const r = db.prepare('SELECT validation_json FROM datasets WHERE id = ?').get(id) as { validation_json: string } | undefined;
  return r ? (JSON.parse(r.validation_json) as ValidationReport) : null;
}

export function getDataGz(id: number): Buffer | null {
  const r = db.prepare('SELECT data_gz FROM datasets WHERE id = ?').get(id) as { data_gz: Uint8Array } | undefined;
  return r ? Buffer.from(r.data_gz) : null;
}

export function getData<T>(id: number): T | null {
  const gz = getDataGz(id);
  return gz ? (JSON.parse(gunzipSync(gz).toString('utf8')) as T) : null;
}

export function getSource(id: number): { fileName: string; buf: Buffer } | null {
  const r = db.prepare('SELECT file_name, source_gz FROM datasets WHERE id = ?').get(id) as { file_name: string; source_gz: Uint8Array } | undefined;
  return r ? { fileName: r.file_name, buf: gunzipSync(Buffer.from(r.source_gz)) } : null;
}

export function publishedFor(moduleId: string): DatasetMeta | null {
  const r = db.prepare(`SELECT ${META_COLS} FROM datasets WHERE module_id = ? AND status = 'published'`).get(moduleId) as DatasetRow | undefined;
  return r ? toMeta(r) : null;
}

export function publish(id: number, user: string, acknowledgeFailures: boolean): DatasetMeta {
  const meta = getMeta(id);
  if (!meta) throw new UploadError('Dataset not found.', 404);
  if (meta.status === 'published') return meta;
  if (meta.validationStatus === 'fail' && !acknowledgeFailures) {
    throw new UploadError('This dataset has failed validation checks. Review the report and confirm to publish anyway.', 409);
  }
  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE datasets SET status = 'archived' WHERE module_id = ? AND status = 'published'`).run(meta.moduleId);
    db.prepare(`UPDATE datasets SET status = 'published', published_at = ?, published_by = ? WHERE id = ?`).run(nowIso(), user, id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  audit(user, meta.status === 'archived' ? 'dataset.rollback' : 'dataset.publish', `${meta.moduleId} v${meta.version}`, acknowledgeFailures && meta.validationStatus === 'fail' ? 'Published with acknowledged validation failures' : undefined);
  return getMeta(id)!;
}

/** Cross-dashboard figures from every published dataset. */
export function publishedCrossChecks(): (CrossCheck & { moduleId: string; version: number })[] {
  const rows = db.prepare("SELECT module_id, version, crosscheck_json FROM datasets WHERE status = 'published'").all() as { module_id: string; version: number; crosscheck_json: string }[];
  return rows.flatMap((r) => (JSON.parse(r.crosscheck_json || '[]') as CrossCheck[]).map((c) => ({ ...c, moduleId: r.module_id, version: r.version })));
}

export function unpublish(id: number, user: string): DatasetMeta {
  const meta = getMeta(id);
  if (!meta) throw new UploadError('Dataset not found.', 404);
  if (meta.status !== 'published') throw new UploadError('Only the published version can be withdrawn.', 409);
  db.prepare(`UPDATE datasets SET status = 'archived' WHERE id = ?`).run(id);
  audit(user, 'dataset.unpublish', `${meta.moduleId} v${meta.version}`);
  return getMeta(id)!;
}

export function remove(id: number, user: string) {
  const meta = getMeta(id);
  if (!meta) throw new UploadError('Dataset not found.', 404);
  if (meta.status === 'published') throw new UploadError('Withdraw or replace the published version before deleting it.', 409);
  db.prepare('DELETE FROM datasets WHERE id = ?').run(id);
  audit(user, 'dataset.delete', `${meta.moduleId} v${meta.version}`, meta.fileName);
}

/**
 * Re-run validation on the stored source workbook of a dataset (e.g. after the validation rules were
 * improved). Only the validation report and cross-check figures are refreshed; the published data is
 * left untouched.
 */
export async function revalidate(id: number, user: string): Promise<ValidationReport | null> {
  const meta = getMeta(id);
  const src = getSource(id);
  const mod = meta && getModule(meta.moduleId);
  if (!meta || !src || !mod) return null;
  return serial(async () => {
    const outcome = await runParser(mod, src.buf, loadWorkbook);
    const report = summarise(outcome.checks);
    db.prepare('UPDATE datasets SET validation_json = ?, validation_status = ?, crosscheck_json = ? WHERE id = ?').run(JSON.stringify(report), report.status, JSON.stringify(outcome.crossChecks ?? []), id);
    audit(user, 'dataset.revalidate', `${meta.moduleId} v${meta.version}`, `validation ${report.status}`);
    return report;
  });
}
