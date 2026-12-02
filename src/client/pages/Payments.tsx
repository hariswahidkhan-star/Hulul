import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Ban, Check, CheckCircle2, Clock, Download, Eye, FileText, Paperclip, Plus, RotateCcw, Search, Send, Trash2, UploadCloud, Wallet, X } from 'lucide-react';
import { hasCap } from '@shared/access';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { Alert, Drawer, Empty, Loader, Modal, Panel, Select, toast } from '../components/ui';
import { fmtBytes, fmtWhen } from './admin/DataSources';

type PayStatus = 'submitted' | 'under_review' | 'returned' | 'approved' | 'rejected' | 'paid' | 'cancelled';
interface PFile { id: number; fileName: string; mime: string; size: number; uploadedAt: string; uploadedBy: string }
interface PEvent { id: number; at: string; user: string; action: string; text: string | null }
interface PReq {
  id: number; ref: string; createdAt: string; createdBy: string; createdByName: string; vendor: string; vendorCode: string; invoiceNo: string; poNo: string;
  amount: number; currency: string; dueDate: string | null; priority: 'normal' | 'urgent'; category: string; description: string; status: PayStatus;
  reviewer: string | null; paymentRef: string | null; paidDate: string | null; updatedAt: string; fileCount: number; files?: PFile[]; events?: PEvent[];
}
interface ListResp { requests: PReq[]; categories: string[]; maxFileMb: number; maxFiles: number }

const STATUS: Record<PayStatus, { label: string; cls: string }> = {
  submitted: { label: 'Submitted', cls: 'badge-accent' },
  under_review: { label: 'Under review', cls: 'badge-warn' },
  returned: { label: 'Returned for info', cls: 'badge-bad' },
  approved: { label: 'Approved', cls: 'badge-good' },
  rejected: { label: 'Rejected', cls: 'badge-bad' },
  paid: { label: 'Paid', cls: 'badge-good' },
  cancelled: { label: 'Cancelled', cls: 'badge-info' },
};
const TABS: { key: string; label: string; match: (s: PayStatus) => boolean }[] = [
  { key: 'open', label: 'Awaiting action', match: (s) => s === 'submitted' || s === 'under_review' || s === 'returned' },
  { key: 'approved', label: 'Approved – to pay', match: (s) => s === 'approved' },
  { key: 'paid', label: 'Paid', match: (s) => s === 'paid' },
  { key: 'closed', label: 'Rejected / cancelled', match: (s) => s === 'rejected' || s === 'cancelled' },
  { key: 'all', label: 'All', match: () => true },
];
const ACTION_LABEL: Record<string, string> = { submitted: 'Submitted', under_review: 'Review started', returned: 'Returned for information', approved: 'Approved', rejected: 'Rejected', paid: 'Marked as paid', cancelled: 'Cancelled', edited: 'Details edited', files: 'Files added', 'file-removed': 'File removed', comment: 'Comment' };
const money = (r: { amount: number; currency: string }) => `${r.currency} ${r.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const statusBadge = (s: PayStatus) => <span className={`badge ${STATUS[s].cls}`}>{STATUS[s].label}</span>;
const ACCEPT = '.pdf,.xlsx,.xlsm,.xls,.csv,.docx,.doc,.png,.jpg,.jpeg,.msg,.eml';

export default function Payments() {
  const { user } = useSession();
  const canSubmit = !!user && hasCap(user, 'pay_submit');
  const canReview = !!user && hasCap(user, 'pay_review');
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState<ListResp | null>(null);
  const [tab, setTab] = useState('open');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const openId = Number(params.get('open')) || null;

  const load = useCallback(() => api.get<ListResp>('/api/payments').then(setList), []);
  useEffect(() => { if (canSubmit || canReview) void load(); }, [load, canSubmit, canReview]);

  const rows = useMemo(() => {
    if (!list) return [];
    const t = TABS.find((x) => x.key === tab)!;
    const s = q.trim().toLowerCase();
    return list.requests.filter((r) => t.match(r.status) && (!s || [r.ref, r.vendor, r.vendorCode, r.invoiceNo, r.poNo, r.createdByName, r.description].join(' ').toLowerCase().includes(s)));
  }, [list, tab, q]);

  if (!canSubmit && !canReview) return <Panel><Empty title="No access to payment requests">Ask an administrator for the “Submit payment requests” (procurement) or “Review &amp; approve payments” (finance) right.</Empty></Panel>;
  if (!list) return <Loader />;
  const count = (k: string) => list.requests.filter((r) => TABS.find((x) => x.key === k)!.match(r.status)).length;
  const sum = (k: string) => list.requests.filter((r) => TABS.find((x) => x.key === k)!.match(r.status) && r.currency === 'SAR').reduce((a, r) => a + r.amount, 0);
  const open = (id: number | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('open', String(id)); else n.delete('open'); return n; });

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Procurement · Finance</div>
          <h1 className="page-title">Payment requests</h1>
          <div className="page-sub">{canReview ? 'Requests submitted by procurement with their supporting files. Review, approve or return them, and record payment.' : 'Submit payment requests with the invoice and supporting files, and follow their approval and payment.'}</div>
        </div>
        <div className="head-actions">
          <a className="btn" href="/api/payments/export" download><Download size={15} /> Excel register</a>
          {canSubmit && <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={15} /> New payment request</button>}
        </div>
      </div>

      <div className="grid grid-kpi" style={{ marginBottom: 16 }}>
        <div className="panel kpi"><div className="kpi-label"><Clock size={14} /> Awaiting action</div><div className="kpi-value">{count('open')}<span className="unit">SAR {Math.round(sum('open')).toLocaleString('en-US')}</span></div></div>
        <div className="panel kpi"><div className="kpi-label"><CheckCircle2 size={14} /> Approved – to pay</div><div className="kpi-value">{count('approved')}<span className="unit">SAR {Math.round(sum('approved')).toLocaleString('en-US')}</span></div></div>
        <div className="panel kpi"><div className="kpi-label"><Wallet size={14} /> Paid</div><div className="kpi-value">{count('paid')}<span className="unit">SAR {Math.round(sum('paid')).toLocaleString('en-US')}</span></div></div>
        <div className="panel kpi"><div className="kpi-label"><RotateCcw size={14} /> Returned for information</div><div className="kpi-value">{list.requests.filter((r) => r.status === 'returned').length}</div></div>
      </div>

      <Panel flush>
        <div className="pay-toolbar">
          <div className="pay-tabs" role="tablist">
            {TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} className={`pay-tab ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>{t.label} <span>{count(t.key)}</span></button>)}
          </div>
          <span className="issue-search pay-search"><Search size={14} /><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Reference, vendor, invoice, PO…" aria-label="Search payment requests" /></span>
        </div>
        {!rows.length ? (
          <Empty title={list.requests.length ? 'No requests here' : 'No payment requests yet'}>{list.requests.length ? 'Try another tab or search.' : canSubmit ? 'Use “New payment request” to submit the first one with its invoice.' : 'Requests submitted by procurement will appear here.'}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="dt pay-table">
              <thead><tr><th>Reference</th><th>Vendor</th><th>Invoice / PO</th><th className="num">Amount</th><th>Due</th><th>Status</th><th>Requested by</th><th className="num">Files</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => open(r.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && open(r.id)}>
                    <td className="nowrap"><b>{r.ref}</b>{r.priority === 'urgent' && <span className="badge badge-bad" style={{ marginLeft: 6 }}>Urgent</span>}<span className="cell-sub">{r.category}</span></td>
                    <td>{r.vendor}{r.vendorCode && <span className="cell-sub">{r.vendorCode}</span>}</td>
                    <td className="nowrap">{r.invoiceNo || '—'}<span className="cell-sub">{r.poNo || ''}</span></td>
                    <td className="num nowrap">{money(r)}</td>
                    <td className="nowrap">{r.dueDate ? new Date(r.dueDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</td>
                    <td>{statusBadge(r.status)}</td>
                    <td>{r.createdByName}<span className="cell-sub">{fmtWhen(r.createdAt)}</span></td>
                    <td className="num"><Paperclip size={12} /> {r.fileCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {creating && <NewRequest categories={list.categories} maxFileMb={list.maxFileMb} maxFiles={list.maxFiles} onClose={() => setCreating(false)} onCreated={(r) => { setCreating(false); void load(); open(r.id); toast(`${r.ref} submitted — finance has been notified`); }} />}
      {openId && <RequestDrawer id={openId} canReview={canReview} meEmail={user!.email} categories={list.categories} maxFiles={list.maxFiles} onClose={() => open(null)} onChanged={() => void load()} />}
    </>
  );
}

function FileDrop({ files, setFiles, maxFiles, maxFileMb }: { files: File[]; setFiles: (f: File[]) => void; maxFiles: number; maxFileMb: number }) {
  const ref = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (f.size > maxFileMb * 1024 * 1024) { toast(`${f.name} is larger than ${maxFileMb} MB`, true); continue; }
      if (!next.some((x) => x.name === f.name && x.size === f.size)) next.push(f);
    }
    if (next.length > maxFiles) toast(`At most ${maxFiles} files at a time`, true);
    setFiles(next.slice(0, maxFiles));
  };
  return (
    <div>
      <div className={`dropzone pay-drop ${drag ? 'drag' : ''}`} onClick={() => ref.current?.click()} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e: DragEvent) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && ref.current?.click()}>
        <UploadCloud size={22} />
        <div><b>Drop files here or click to choose</b><div className="muted" style={{ fontSize: 12 }}>Invoice, PO, GRN, contract extract… PDF, Excel, Word, images or emails · up to {maxFileMb} MB each · {maxFiles} per upload</div></div>
        <input ref={ref} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      </div>
      {files.length > 0 && (
        <ul className="pay-files">
          {files.map((f, i) => <li key={i}><FileText size={14} /> <span>{f.name}</span> <span className="muted">{fmtBytes(f.size)}</span><button className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X size={14} /></button></li>)}
        </ul>
      )}
    </div>
  );
}

const emptyForm = { vendor: '', vendorCode: '', invoiceNo: '', poNo: '', amount: '', currency: 'SAR', dueDate: '', priority: 'normal', category: 'Supplier invoice', description: '' };

function RequestFields({ f, set, categories }: { f: typeof emptyForm; set: (f: typeof emptyForm) => void; categories: string[] }) {
  const field = (k: keyof typeof emptyForm, label: string, props: Record<string, unknown> = {}) => (
    <label className="field"><span className="field-label">{label}</span><input className="input" value={f[k]} onChange={(e) => set({ ...f, [k]: e.target.value })} {...props} /></label>
  );
  return (
    <div className="form-grid pay-form">
      {field('vendor', 'Vendor / payee *', { required: true, placeholder: 'Legal name of the payee' })}
      {field('vendorCode', 'Vendor code (SAP)')}
      {field('invoiceNo', 'Invoice no.')}
      {field('poNo', 'PO / contract no.')}
      {field('amount', 'Amount to pay *', { inputMode: 'decimal', placeholder: '0.00' })}
      <Select label="Currency" value={f.currency} onChange={(v) => set({ ...f, currency: v })} options={['SAR', 'USD', 'EUR', 'AED', 'GBP'].map((c) => ({ value: c, label: c }))} />
      {field('dueDate', 'Payment due date', { type: 'date' })}
      <Select label="Category" value={f.category} onChange={(v) => set({ ...f, category: v })} options={categories.map((c) => ({ value: c, label: c }))} />
      <Select label="Priority" value={f.priority} onChange={(v) => set({ ...f, priority: v })} options={[{ value: 'normal', label: 'Normal' }, { value: 'urgent', label: 'Urgent' }]} />
      <label className="field full"><span className="field-label">Description / justification</span><textarea className="input" rows={3} value={f.description} onChange={(e) => set({ ...f, description: e.target.value })} placeholder="What is being paid, project / cost centre, anything finance should know" /></label>
    </div>
  );
}

function NewRequest({ categories, maxFileMb, maxFiles, onClose, onCreated }: { categories: string[]; maxFileMb: number; maxFiles: number; onClose: () => void; onCreated: (r: PReq) => void }) {
  const [f, setF] = useState(emptyForm);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setErr(null);
    if (!f.vendor.trim() || !f.amount.trim()) return setErr('Vendor and amount are required.');
    if (!files.length) return setErr('Attach at least one supporting file (e.g. the invoice).');
    setBusy(true);
    const fd = new FormData();
    for (const [k, v] of Object.entries(f)) fd.append(k, v);
    for (const x of files) fd.append('files', x, x.name);
    try {
      onCreated(await api.upload<PReq>('/api/payments', fd));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer open onClose={onClose} title="New payment request" sub="Finance reviewers are notified as soon as you submit."
      actions={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={submit} disabled={busy}><Send size={15} /> {busy ? 'Submitting…' : 'Submit request'}</button></>}>
      {err && <Alert kind="bad">{err}</Alert>}
      <RequestFields f={f} set={setF} categories={categories} />
      <div><div className="field-label" style={{ marginBottom: 6 }}>Supporting files *</div><FileDrop files={files} setFiles={setFiles} maxFiles={maxFiles} maxFileMb={maxFileMb} /></div>
    </Drawer>
  );
}

function RequestDrawer({ id, canReview, meEmail, categories, maxFiles, onClose, onChanged }: { id: number; canReview: boolean; meEmail: string; categories: string[]; maxFiles: number; onClose: () => void; onChanged: () => void }) {
  const [r, setR] = useState<PReq | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [payModal, setPayModal] = useState(false);
  const [payRef, setPayRef] = useState('');
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [editing, setEditing] = useState<typeof emptyForm | null>(null);
  useEffect(() => { setR(null); api.get<PReq>(`/api/payments/${id}`).then(setR).catch((e) => setErr((e as Error).message)); }, [id]);

  const run = async (fn: () => Promise<PReq>, ok: string) => {
    setBusy(true);
    try { setR(await fn()); onChanged(); toast(ok); return true; } catch (e) { toast((e as Error).message, true); return false; } finally { setBusy(false); }
  };
  const action = (a: string, extra: Record<string, string> = {}) => run(() => api.send<PReq>('POST', `/api/payments/${id}/actions`, { action: a, note, ...extra }), 'Request updated').then((ok) => ok && setNote(''));

  if (err) return <Drawer open onClose={onClose} title="Payment request"><Alert kind="bad">{err}</Alert></Drawer>;
  if (!r) return <Drawer open onClose={onClose} title="Payment request"><Loader /></Drawer>;
  const mine = r.createdBy.toLowerCase() === meEmail.toLowerCase();
  const openReq = !['paid', 'cancelled', 'rejected'].includes(r.status);
  const canEdit = mine && (r.status === 'submitted' || r.status === 'returned');

  return (
    <Drawer open onClose={onClose} title={<span style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>{r.ref} {statusBadge(r.status)}{r.priority === 'urgent' && <span className="badge badge-bad">Urgent</span>}</span>} sub={`${r.category} · requested by ${r.createdByName} on ${fmtWhen(r.createdAt)}`}
      actions={canEdit && !editing ? <button className="btn btn-sm" onClick={() => setEditing({ vendor: r.vendor, vendorCode: r.vendorCode, invoiceNo: r.invoiceNo, poNo: r.poNo, amount: String(r.amount), currency: r.currency, dueDate: r.dueDate ?? '', priority: r.priority, category: r.category, description: r.description })}>Edit details</button> : undefined}>
      {r.status === 'returned' && mine && <Alert kind="warn">Finance returned this request for more information — see the timeline. Update the details or add files, then click <b>Resubmit</b>.</Alert>}
      {editing ? (
        <Panel title="Edit details">
          <RequestFields f={editing} set={setEditing} categories={categories} />
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button className="btn btn-primary" disabled={busy} onClick={async () => { if (await run(() => api.send<PReq>('PATCH', `/api/payments/${id}`, editing), 'Details saved')) setEditing(null); }}>Save</button>
            <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </Panel>
      ) : (
        <div className="pay-summary">
          <div className="pay-amount">{money(r)}</div>
          <dl>
            <dt>Vendor</dt><dd>{r.vendor}{r.vendorCode && ` (${r.vendorCode})`}</dd>
            <dt>Invoice no.</dt><dd>{r.invoiceNo || '—'}</dd>
            <dt>PO / contract</dt><dd>{r.poNo || '—'}</dd>
            <dt>Due date</dt><dd>{r.dueDate ? new Date(r.dueDate).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : '—'}</dd>
            {r.reviewer && <><dt>Reviewer</dt><dd>{r.reviewer}</dd></>}
            {r.paymentRef && <><dt>Payment</dt><dd>{r.paymentRef} · {r.paidDate}</dd></>}
          </dl>
          {r.description && <p className="pay-desc">{r.description}</p>}
        </div>
      )}

      <Panel title={`Files (${r.files?.length ?? 0})`} flush>
        <ul className="pay-files pay-files-dl">
          {r.files?.map((f) => (
            <li key={f.id}>
              <FileText size={15} />
              <span className="pay-fname"><b>{f.fileName}</b><span className="cell-sub">{fmtBytes(f.size)} · {f.uploadedBy} · {fmtWhen(f.uploadedAt)}</span></span>
              {/pdf|image/.test(f.mime) && <a className="icon-btn" href={`/api/payments/${id}/files/${f.id}?inline=1`} target="_blank" rel="noreferrer" title="View" aria-label={`View ${f.fileName}`}><Eye size={15} /></a>}
              <a className="icon-btn" href={`/api/payments/${id}/files/${f.id}`} title="Download" aria-label={`Download ${f.fileName}`}><Download size={15} /></a>
              {canEdit && f.uploadedBy.toLowerCase() === meEmail.toLowerCase() && (r.files?.length ?? 0) > 1 && <button className="icon-btn" title="Remove" aria-label={`Remove ${f.fileName}`} onClick={() => void run(() => api.send<PReq>('DELETE', `/api/payments/${id}/files/${f.id}`), 'File removed')}><Trash2 size={15} /></button>}
            </li>
          ))}
        </ul>
        {openReq && (
          <div style={{ padding: '0 14px 14px' }}>
            <FileDrop files={newFiles} setFiles={setNewFiles} maxFiles={maxFiles} maxFileMb={20} />
            {newFiles.length > 0 && <button className="btn btn-sm btn-primary" style={{ marginTop: 8 }} disabled={busy} onClick={async () => { const fd = new FormData(); newFiles.forEach((x) => fd.append('files', x, x.name)); if (await run(() => api.upload<PReq>(`/api/payments/${id}/files`, fd), 'Files added')) setNewFiles([]); }}><UploadCloud size={14} /> Upload {newFiles.length} file(s)</button>}
          </div>
        )}
      </Panel>

      <Panel title="Timeline & messages">
        <ol className="pay-timeline">
          {r.events?.map((e) => (
            <li key={e.id} className={`pay-ev pay-ev-${e.action}`}>
              <div><b>{ACTION_LABEL[e.action] ?? e.action}</b> <span className="quiet">· {e.user} · {fmtWhen(e.at)}</span></div>
              {e.text && <div className="pay-ev-text">{e.text}</div>}
            </li>
          ))}
        </ol>
        <label className="field" style={{ marginTop: 10 }}>
          <span className="field-label">{canReview && openReq ? 'Message / reason (required to return or reject)' : 'Message'}</span>
          <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={canReview ? 'e.g. Please attach the signed GRN' : 'Reply to finance or add context'} />
        </label>
        <div className="pay-actions">
          <button className="btn btn-sm" disabled={busy || !note.trim()} onClick={() => void action('comment')}><Send size={14} /> Send message</button>
          {canReview && r.status === 'submitted' && <button className="btn btn-sm" disabled={busy} onClick={() => void action('review')}><Clock size={14} /> Start review</button>}
          {canReview && (r.status === 'submitted' || r.status === 'under_review') && (
            <>
              <button className="btn btn-sm" disabled={busy || !note.trim()} title={!note.trim() ? 'Write what is missing first' : ''} onClick={() => void action('return')}><RotateCcw size={14} /> Return for info</button>
              <button className="btn btn-sm btn-danger" disabled={busy || !note.trim()} title={!note.trim() ? 'Write the reason first' : ''} onClick={() => void action('reject')}><Ban size={14} /> Reject</button>
              <button className="btn btn-sm btn-export" disabled={busy} onClick={() => void action('approve')}><Check size={14} /> Approve</button>
            </>
          )}
          {canReview && r.status === 'approved' && <button className="btn btn-sm btn-export" disabled={busy} onClick={() => setPayModal(true)}><Wallet size={14} /> Mark as paid</button>}
          {mine && r.status === 'returned' && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void action('resubmit')}><Send size={14} /> Resubmit</button>}
          {mine && (r.status === 'submitted' || r.status === 'returned') && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => { if (confirm('Cancel this payment request?')) void action('cancel'); }}><X size={14} /> Cancel request</button>}
        </div>
      </Panel>

      <Modal open={payModal} onClose={() => setPayModal(false)} title={`Record payment — ${r.ref}`} footer={<><button className="btn" onClick={() => setPayModal(false)}>Cancel</button><button className="btn btn-export" disabled={!payRef.trim() || busy} onClick={async () => { await action('pay', { paymentRef: payRef, paidDate: payDate }); setPayModal(false); }}><Wallet size={14} /> Mark as paid</button></>}>
        <p className="muted" style={{ margin: 0 }}>{r.vendor} · {money(r)}</p>
        <label className="field"><span className="field-label">Payment reference *</span><input className="input" value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Bank transfer / cheque / SAP payment document no." /></label>
        <label className="field"><span className="field-label">Payment date</span><input className="input" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} /></label>
      </Modal>
    </Drawer>
  );
}
