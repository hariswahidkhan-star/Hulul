/**
 * Payment requests: procurement submits a request with its supporting files (invoice, PO, GRN,
 * contract extract…); finance reviews, approves or rejects, returns it for more information, and
 * marks it paid. Every step is recorded on the request's timeline and the people involved are
 * notified in the platform (and in the Teams channel, when configured).
 *
 * Workflow:
 *   submitted ──► under_review ──► approved ──► paid
 *        │              │   └──► rejected
 *        │              └──► returned ──(requester edits / adds files)──► submitted
 *        └──► cancelled (by the requester while submitted or returned)
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { hasCap } from '../shared/access';
import type { SessionUser } from './auth';
import { audit, DATA_DIR, db, nowIso } from './db';
import { notify, postTeams, type TeamsCard } from './notify';

export type PayStatus = 'submitted' | 'under_review' | 'returned' | 'approved' | 'rejected' | 'paid' | 'cancelled';
export const PAY_STATUSES: PayStatus[] = ['submitted', 'under_review', 'returned', 'approved', 'rejected', 'paid', 'cancelled'];
export const PAY_STATUS_LABEL: Record<PayStatus, string> = {
  submitted: 'Submitted', under_review: 'Under review', returned: 'Returned for information', approved: 'Approved', rejected: 'Rejected', paid: 'Paid', cancelled: 'Cancelled',
};
export const PAY_CATEGORIES = ['Supplier invoice', 'Subcontractor invoice', 'Advance payment', 'Retention release', 'Progress payment', 'Other'];

export class PayError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

export interface PaymentFile { id: number; fileName: string; mime: string; size: number; uploadedAt: string; uploadedBy: string }
export interface PaymentEvent { id: number; at: string; user: string; action: string; text: string | null }
export interface PaymentRequest {
  id: number;
  ref: string;
  createdAt: string;
  createdBy: string;
  createdByName: string;
  vendor: string;
  vendorCode: string;
  invoiceNo: string;
  poNo: string;
  amount: number;
  currency: string;
  dueDate: string | null;
  priority: 'normal' | 'urgent';
  category: string;
  description: string;
  status: PayStatus;
  reviewer: string | null;
  paymentRef: string | null;
  paidDate: string | null;
  updatedAt: string;
  fileCount: number;
  files?: PaymentFile[];
  events?: PaymentEvent[];
}

db.exec(`
CREATE TABLE IF NOT EXISTS payment_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  created_by_id INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  vendor TEXT NOT NULL,
  vendor_code TEXT NOT NULL DEFAULT '',
  invoice_no TEXT NOT NULL DEFAULT '',
  po_no TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'SAR',
  due_date TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  category TEXT NOT NULL DEFAULT 'Supplier invoice',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'submitted',
  reviewer TEXT,
  payment_ref TEXT,
  paid_date TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES payment_requests(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  uploaded_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES payment_requests(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  user_email TEXT NOT NULL,
  action TEXT NOT NULL,
  text TEXT
);
CREATE INDEX IF NOT EXISTS payment_files_req ON payment_files(request_id);
CREATE INDEX IF NOT EXISTS payment_events_req ON payment_events(request_id);
`);

const FILE_DIR = join(DATA_DIR, 'payment-files');
export const MAX_FILE_MB = 20;
export const MAX_FILES = 10;
const ALLOWED: Record<string, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  msg: 'application/vnd.ms-outlook',
  eml: 'message/rfc822',
};
export const ALLOWED_EXT = Object.keys(ALLOWED);

// ------------------------------------------------------------------ access

const canReview = (u: SessionUser) => hasCap(u, 'pay_review');
const canSubmit = (u: SessionUser) => hasCap(u, 'pay_submit');
export const canUsePayments = (u: SessionUser) => canReview(u) || canSubmit(u);

function visible(u: SessionUser, r: { created_by_id: number }) {
  return canReview(u) || r.created_by_id === u.id;
}

// ------------------------------------------------------------------ read

interface Row {
  id: number; ref: string; created_at: string; created_by_id: number; created_by: string; created_by_name: string; vendor: string; vendor_code: string;
  invoice_no: string; po_no: string; amount: number; currency: string; due_date: string | null; priority: 'normal' | 'urgent'; category: string; description: string;
  status: PayStatus; reviewer: string | null; payment_ref: string | null; paid_date: string | null; updated_at: string; file_count?: number;
}

const toReq = (r: Row): PaymentRequest => ({
  id: r.id, ref: r.ref, createdAt: r.created_at, createdBy: r.created_by, createdByName: r.created_by_name, vendor: r.vendor, vendorCode: r.vendor_code,
  invoiceNo: r.invoice_no, poNo: r.po_no, amount: r.amount, currency: r.currency, dueDate: r.due_date, priority: r.priority, category: r.category,
  description: r.description, status: r.status, reviewer: r.reviewer, paymentRef: r.payment_ref, paidDate: r.paid_date, updatedAt: r.updated_at, fileCount: r.file_count ?? 0,
});

export function listRequests(u: SessionUser): PaymentRequest[] {
  const sql = `SELECT p.*, (SELECT COUNT(*) FROM payment_files f WHERE f.request_id = p.id) AS file_count FROM payment_requests p ${canReview(u) ? '' : 'WHERE p.created_by_id = ?'} ORDER BY p.id DESC`;
  const rows = (canReview(u) ? db.prepare(sql).all() : db.prepare(sql).all(u.id)) as unknown as Row[];
  return rows.map(toReq);
}

function rowById(id: number): Row | undefined {
  return db.prepare('SELECT p.*, (SELECT COUNT(*) FROM payment_files f WHERE f.request_id = p.id) AS file_count FROM payment_requests p WHERE p.id = ?').get(id) as Row | undefined;
}

export function getRequest(u: SessionUser, id: number): PaymentRequest {
  const r = rowById(id);
  if (!r || !visible(u, r)) throw new PayError('Payment request not found.', 404);
  const files = db.prepare('SELECT id, file_name AS fileName, mime, size, uploaded_at AS uploadedAt, uploaded_by AS uploadedBy FROM payment_files WHERE request_id = ? ORDER BY id').all(id) as unknown as PaymentFile[];
  const events = db.prepare('SELECT id, at, user_email AS user, action, text FROM payment_events WHERE request_id = ? ORDER BY id').all(id) as unknown as PaymentEvent[];
  return { ...toReq(r), files, events };
}

export function getFile(u: SessionUser, id: number, fileId: number): { name: string; mime: string; buf: Buffer } {
  const r = rowById(id);
  if (!r || !visible(u, r)) throw new PayError('Payment request not found.', 404);
  const f = db.prepare('SELECT file_name, mime, stored_name FROM payment_files WHERE id = ? AND request_id = ?').get(fileId, id) as { file_name: string; mime: string; stored_name: string } | undefined;
  const path = f && join(FILE_DIR, String(id), f.stored_name);
  if (!f || !path || !existsSync(path)) throw new PayError('File not found.', 404);
  return { name: f.file_name, mime: f.mime, buf: readFileSync(path) };
}

// ------------------------------------------------------------------ write

export interface UploadedFile { originalname: string; buffer: Buffer; size: number }

function checkFiles(files: UploadedFile[]) {
  if (files.length > MAX_FILES) throw new PayError(`Attach at most ${MAX_FILES} files at a time.`);
  for (const f of files) {
    const ext = (f.originalname.split('.').pop() ?? '').toLowerCase();
    if (!ALLOWED[ext]) throw new PayError(`"${f.originalname}" is not an accepted file type. Accepted: ${ALLOWED_EXT.join(', ')}.`);
    if (f.size > MAX_FILE_MB * 1024 * 1024) throw new PayError(`"${f.originalname}" is larger than ${MAX_FILE_MB} MB.`);
    if (!f.size) throw new PayError(`"${f.originalname}" is empty.`);
    if (ext === 'pdf' && f.buffer.subarray(0, 4).toString('latin1') !== '%PDF') throw new PayError(`"${f.originalname}" is not a valid PDF.`);
  }
}

function storeFiles(requestId: number, files: UploadedFile[], user: string) {
  const dir = join(FILE_DIR, String(requestId));
  mkdirSync(dir, { recursive: true });
  const ins = db.prepare('INSERT INTO payment_files (request_id, file_name, mime, size, sha256, stored_name, uploaded_at, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const f of files) {
    const ext = (f.originalname.split('.').pop() ?? '').toLowerCase();
    const stored = `${randomUUID()}.${ext}`;
    writeFileSync(join(dir, stored), f.buffer);
    const safeName = f.originalname.replace(/[\\/\r\n"]/g, '_').slice(0, 180);
    ins.run(requestId, safeName, ALLOWED[ext], f.size, createHash('sha256').update(f.buffer).digest('hex'), stored, nowIso(), user);
  }
}

const event = (id: number, user: string, action: string, text?: string | null) =>
  db.prepare('INSERT INTO payment_events (request_id, at, user_email, action, text) VALUES (?, ?, ?, ?, ?)').run(id, nowIso(), user, action, text ?? null);

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

interface Fields { vendor: string; vendorCode: string; invoiceNo: string; poNo: string; amount: number; currency: string; dueDate: string | null; priority: 'normal' | 'urgent'; category: string; description: string }

function readFields(b: Record<string, unknown>): Fields {
  const vendor = str(b.vendor, 200);
  const amount = Number(String(b.amount ?? '').replace(/,/g, ''));
  const dueDate = str(b.dueDate, 10) || null;
  if (!vendor) throw new PayError('Enter the vendor (payee) name.');
  if (!Number.isFinite(amount) || amount <= 0) throw new PayError('Enter the amount to pay (a positive number).');
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new PayError('The due date is not valid.');
  const category = PAY_CATEGORIES.includes(str(b.category, 60)) ? str(b.category, 60) : 'Supplier invoice';
  return {
    vendor, vendorCode: str(b.vendorCode, 60), invoiceNo: str(b.invoiceNo, 100), poNo: str(b.poNo, 100), amount: Math.round(amount * 100) / 100,
    currency: (str(b.currency, 3) || 'SAR').toUpperCase(), dueDate, priority: b.priority === 'urgent' ? 'urgent' : 'normal', category, description: str(b.description, 4000),
  };
}

const fmtAmt = (r: { amount: number; currency: string }) => `${r.currency} ${r.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function reviewers(): number[] {
  const rows = db.prepare('SELECT id, role, permissions_json AS pj FROM users WHERE active = 1').all() as { id: number; role: string; pj: string | null }[];
  return rows.filter((r) => r.role === 'admin' || (r.pj && (JSON.parse(r.pj).capabilities ?? []).includes('pay_review'))).map((r) => r.id);
}

function card(r: PaymentRequest, headline: string, extra?: string): TeamsCard {
  return {
    title: headline,
    subtitle: `${r.ref} · ${r.category}${r.priority === 'urgent' ? ' · URGENT' : ''}`,
    text: extra,
    facts: [
      { title: 'Vendor', value: `${r.vendor}${r.vendorCode ? ` (${r.vendorCode})` : ''}` },
      { title: 'Amount', value: fmtAmt(r) },
      { title: 'Invoice / PO', value: [r.invoiceNo, r.poNo].filter(Boolean).join(' / ') },
      { title: 'Due date', value: r.dueDate ?? '' },
      { title: 'Requested by', value: r.createdByName },
      { title: 'Files', value: String(r.fileCount) },
      { title: 'Status', value: PAY_STATUS_LABEL[r.status] },
    ],
    link: `/payments?open=${r.id}`,
    linkTitle: 'Open the payment request',
    accent: r.status === 'rejected' ? 'attention' : r.status === 'approved' || r.status === 'paid' ? 'good' : r.priority === 'urgent' ? 'warning' : 'accent',
  };
}

export function createRequest(u: SessionUser, body: Record<string, unknown>, files: UploadedFile[]): PaymentRequest {
  if (!canSubmit(u)) throw new PayError('You do not have the right to submit payment requests.', 403);
  const f = readFields(body);
  if (!files.length) throw new PayError('Attach at least one supporting file (e.g. the invoice).');
  checkFiles(files);
  const year = new Date().getFullYear();
  const n = ((db.prepare("SELECT COUNT(*) AS n FROM payment_requests WHERE ref LIKE ?").get(`PR-${year}-%`) as { n: number }).n ?? 0) + 1;
  const ref = `PR-${year}-${String(n).padStart(4, '0')}`;
  const now = nowIso();
  const info = db.prepare(`INSERT INTO payment_requests (ref, created_at, created_by_id, created_by, created_by_name, vendor, vendor_code, invoice_no, po_no, amount, currency, due_date, priority, category, description, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)`).run(ref, now, u.id, u.email, u.name, f.vendor, f.vendorCode, f.invoiceNo, f.poNo, f.amount, f.currency, f.dueDate, f.priority, f.category, f.description, now);
  const id = Number(info.lastInsertRowid);
  storeFiles(id, files, u.email);
  event(id, u.email, 'submitted', `${files.length} file(s) attached`);
  audit(u.email, 'payment.submit', ref, `${f.vendor} ${f.currency} ${f.amount}`);
  const r = getRequest(u, id);
  notify(reviewers(), u.id, { title: `New payment request ${ref}${f.priority === 'urgent' ? ' (urgent)' : ''}: ${f.vendor} — ${fmtAmt(r)}`, body: f.description.slice(0, 200), link: `/payments?open=${id}` });
  void postTeams('payments', card(r, `New payment request from ${u.name}`, f.description.slice(0, 500) || undefined));
  return r;
}

export function editRequest(u: SessionUser, id: number, body: Record<string, unknown>): PaymentRequest {
  const r = rowById(id);
  if (!r || !visible(u, r)) throw new PayError('Payment request not found.', 404);
  if (r.created_by_id !== u.id) throw new PayError('Only the requester can edit the request.', 403);
  if (r.status !== 'submitted' && r.status !== 'returned') throw new PayError('The request can only be edited while it is submitted or returned for information.');
  const f = readFields({ ...body });
  db.prepare('UPDATE payment_requests SET vendor=?, vendor_code=?, invoice_no=?, po_no=?, amount=?, currency=?, due_date=?, priority=?, category=?, description=?, updated_at=? WHERE id=?')
    .run(f.vendor, f.vendorCode, f.invoiceNo, f.poNo, f.amount, f.currency, f.dueDate, f.priority, f.category, f.description, nowIso(), id);
  event(id, u.email, 'edited', null);
  audit(u.email, 'payment.edit', r.ref);
  return getRequest(u, id);
}

export function addFiles(u: SessionUser, id: number, files: UploadedFile[]): PaymentRequest {
  const r = rowById(id);
  if (!r || !visible(u, r)) throw new PayError('Payment request not found.', 404);
  if (['paid', 'cancelled', 'rejected'].includes(r.status)) throw new PayError('Files cannot be added to a closed request.');
  if (!files.length) throw new PayError('Choose at least one file.');
  checkFiles(files);
  const existing = r.file_count ?? 0;
  if (existing + files.length > 30) throw new PayError('A request can hold at most 30 files.');
  storeFiles(id, files, u.email);
  db.prepare('UPDATE payment_requests SET updated_at = ? WHERE id = ?').run(nowIso(), id);
  event(id, u.email, 'files', files.map((f) => f.originalname).join(', '));
  audit(u.email, 'payment.files', r.ref, `${files.length} file(s)`);
  const others = r.created_by_id === u.id ? reviewers() : [r.created_by_id];
  notify(others, u.id, { title: `${u.name} added ${files.length} file(s) to ${r.ref}`, body: files.map((f) => f.originalname).join(', '), link: `/payments?open=${id}` });
  return getRequest(u, id);
}

export function removeFile(u: SessionUser, id: number, fileId: number): PaymentRequest {
  const r = rowById(id);
  if (!r || !visible(u, r)) throw new PayError('Payment request not found.', 404);
  const f = db.prepare('SELECT file_name, stored_name, uploaded_by FROM payment_files WHERE id = ? AND request_id = ?').get(fileId, id) as { file_name: string; stored_name: string; uploaded_by: string } | undefined;
  if (!f) throw new PayError('File not found.', 404);
  if (f.uploaded_by.toLowerCase() !== u.email.toLowerCase() || (r.status !== 'submitted' && r.status !== 'returned')) throw new PayError('Only the person who uploaded a file can remove it, and only while the request is submitted or returned.', 403);
  if ((r.file_count ?? 0) <= 1) throw new PayError('A request must keep at least one file.');
  db.prepare('DELETE FROM payment_files WHERE id = ?').run(fileId);
  rmSync(join(FILE_DIR, String(id), f.stored_name), { force: true });
  event(id, u.email, 'file-removed', f.file_name);
  audit(u.email, 'payment.file-removed', r.ref, f.file_name);
  return getRequest(u, id);
}

export type PayAction = 'review' | 'approve' | 'reject' | 'return' | 'pay' | 'cancel' | 'resubmit' | 'comment';

const TRANSITIONS: Record<Exclude<PayAction, 'comment'>, { from: PayStatus[]; to: PayStatus; who: 'review' | 'owner'; label: string }> = {
  review: { from: ['submitted'], to: 'under_review', who: 'review', label: 'started reviewing' },
  approve: { from: ['submitted', 'under_review'], to: 'approved', who: 'review', label: 'approved' },
  reject: { from: ['submitted', 'under_review'], to: 'rejected', who: 'review', label: 'rejected' },
  return: { from: ['submitted', 'under_review'], to: 'returned', who: 'review', label: 'returned for information' },
  pay: { from: ['approved'], to: 'paid', who: 'review', label: 'marked as paid' },
  cancel: { from: ['submitted', 'returned'], to: 'cancelled', who: 'owner', label: 'cancelled' },
  resubmit: { from: ['returned'], to: 'submitted', who: 'owner', label: 'resubmitted' },
};

export function act(u: SessionUser, id: number, action: PayAction, body: Record<string, unknown>): PaymentRequest {
  const r = rowById(id);
  if (!r || !visible(u, r)) throw new PayError('Payment request not found.', 404);
  const note = str(body.note, 2000);
  if (action === 'comment') {
    if (!note) throw new PayError('Write a comment first.');
    event(id, u.email, 'comment', note);
    db.prepare('UPDATE payment_requests SET updated_at = ? WHERE id = ?').run(nowIso(), id);
    const others = new Set<number>([r.created_by_id, ...(r.reviewer ? reviewerIdsByEmail(r.reviewer) : reviewers())]);
    notify(others, u.id, { title: `${u.name} commented on ${r.ref} (${r.vendor})`, body: note.slice(0, 300), link: `/payments?open=${id}` });
    audit(u.email, 'payment.comment', r.ref);
    return getRequest(u, id);
  }
  const t = TRANSITIONS[action];
  if (!t) throw new PayError('Unknown action.');
  if (t.who === 'review' && !canReview(u)) throw new PayError('Only finance reviewers can do this.', 403);
  if (t.who === 'owner' && r.created_by_id !== u.id) throw new PayError('Only the requester can do this.', 403);
  if (!t.from.includes(r.status)) throw new PayError(`A request that is "${PAY_STATUS_LABEL[r.status]}" cannot be ${t.label}.`);
  if ((action === 'reject' || action === 'return') && !note) throw new PayError('Give the reason, so the requester knows what to do.');
  let paymentRef: string | null = r.payment_ref, paidDate: string | null = r.paid_date;
  if (action === 'pay') {
    paymentRef = str(body.paymentRef, 100);
    paidDate = str(body.paidDate, 10) || new Date().toISOString().slice(0, 10);
    if (!paymentRef) throw new PayError('Enter the payment reference (bank transfer / cheque / SAP payment document).');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) throw new PayError('The payment date is not valid.');
  }
  const reviewer = t.who === 'review' ? u.email : r.reviewer;
  db.prepare('UPDATE payment_requests SET status = ?, reviewer = ?, payment_ref = ?, paid_date = ?, updated_at = ? WHERE id = ?').run(t.to, reviewer, paymentRef, paidDate, nowIso(), id);
  event(id, u.email, t.to, [action === 'pay' ? `Payment ref ${paymentRef}, paid ${paidDate}` : '', note].filter(Boolean).join(' — ') || null);
  audit(u.email, `payment.${action}`, r.ref, note || undefined);
  const updated = getRequest(u, id);
  const title = `${r.ref} (${r.vendor}, ${fmtAmt(r)}) was ${t.label} by ${u.name}`;
  if (t.who === 'review') notify([r.created_by_id], u.id, { title, body: note, link: `/payments?open=${id}` });
  else notify(r.reviewer ? reviewerIdsByEmail(r.reviewer) : reviewers(), u.id, { title, body: note, link: `/payments?open=${id}` });
  if (action !== 'review') void postTeams('payments', card(updated, `Payment request ${t.label} by ${u.name}`, note || undefined));
  return updated;
}

function reviewerIdsByEmail(email: string): number[] {
  const r = db.prepare('SELECT id FROM users WHERE email = ? AND active = 1').get(email) as { id: number } | undefined;
  return r ? [r.id] : reviewers();
}

// ------------------------------------------------------------------ Excel register

export async function paymentsWorkbook(u: SessionUser, company: string): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default;
  const rows = listRequests(u);
  const wb = new ExcelJS.Workbook();
  wb.creator = `${company} Financial Intelligence`;
  const ws = wb.addWorksheet('Payment requests', { views: [{ state: 'frozen', ySplit: 3 }] });
  ws.getCell('A1').value = `${company} — Payment requests register`;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = `Generated ${new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} by ${u.email}`;
  const cols = [
    ['Reference', 14], ['Status', 22], ['Priority', 10], ['Category', 20], ['Vendor', 32], ['Vendor code', 13], ['Invoice no.', 16], ['PO no.', 14],
    ['Currency', 9], ['Amount', 16], ['Due date', 12], ['Requested by', 22], ['Submitted', 18], ['Reviewer', 24], ['Payment ref', 18], ['Paid date', 12], ['Files', 7], ['Description', 50],
  ] as const;
  ws.getRow(3).values = cols.map((c) => c[0]);
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[1]; });
  const hr = ws.getRow(3);
  hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  hr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D1320' } }; });
  for (const r of rows) {
    const row = ws.addRow([r.ref, PAY_STATUS_LABEL[r.status], r.priority === 'urgent' ? 'Urgent' : 'Normal', r.category, r.vendor, r.vendorCode, r.invoiceNo, r.poNo, r.currency, r.amount,
      r.dueDate ? new Date(r.dueDate) : null, r.createdByName, new Date(r.createdAt), r.reviewer ?? '', r.paymentRef ?? '', r.paidDate ? new Date(r.paidDate) : null, r.fileCount, r.description]);
    row.getCell(10).numFmt = '#,##0.00';
    for (const c of [11, 16]) row.getCell(c).numFmt = 'dd-mmm-yyyy';
    row.getCell(13).numFmt = 'dd-mmm-yyyy hh:mm';
    row.alignment = { vertical: 'top', wrapText: true };
  }
  const last = ws.rowCount;
  const tot = ws.addRow(['Total', '', '', '', '', '', '', '', '', { formula: `SUBTOTAL(9,J4:J${last})`, result: rows.reduce((a, r) => a + r.amount, 0) }]);
  tot.font = { bold: true };
  tot.getCell(10).numFmt = '#,##0.00';
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: cols.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
