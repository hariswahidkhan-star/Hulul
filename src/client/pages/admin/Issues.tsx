import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { hasCap } from '@shared/access';
import { useSession } from '../../lib/session';
import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Download, FileSpreadsheet, Info, MapPin, MessageSquare, RefreshCw, Search, Send, Wrench } from 'lucide-react';
import { api, invalidateModuleData } from '../../lib/api';
import { Empty, Loader, Panel, Segmented, Select, toast } from '../../components/ui';
import { fmtWhen } from './DataSources';

type Severity = 'error' | 'warning' | 'note';
type Status = 'open' | 'in_progress' | 'resolved' | 'accepted';

interface Issue {
  key: string;
  moduleId: string;
  workbook: string;
  fileName: string;
  version: number | null;
  severity: Severity;
  category: string;
  title: string;
  problem: string;
  location: string;
  items: { ref: string; note: string }[];
  expected: number | string | null;
  actual: number | string | null;
  difference: number | null;
  fix: string[];
  impact: string;
  status: Status;
  assignee: string | null;
  firstSeenAt: string;
  updatedAt: string | null;
  updatedBy: string | null;
  notes: { at: string; user: string; text: string }[];
}
interface Register {
  issues: Issue[];
  cleared: { key: string; workbook: string; title: string; clearedBy: string; status: Status }[];
  checkedAt: string;
}

const STATUS: { value: Status; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'resolved', label: 'Fixed in file' },
  { value: 'accepted', label: 'Accepted (no change)' },
];
const SEV: Record<Severity, { label: string; cls: string; icon: JSX.Element }> = {
  error: { label: 'Error', cls: 'bad', icon: <AlertOctagon size={14} /> },
  warning: { label: 'Warning', cls: 'warn', icon: <AlertTriangle size={14} /> },
  note: { label: 'Note', cls: 'info', icon: <Info size={14} /> },
};
const statusBadge = (s: Status) => {
  const cls = s === 'open' ? 'badge-bad' : s === 'in_progress' ? 'badge-warn' : s === 'resolved' ? 'badge-good' : 'badge-info';
  return <span className={`badge ${cls}`}>{STATUS.find((x) => x.value === s)!.label}</span>;
};
const fmtVal = (v: number | string | null) => (v == null || v === '' ? '—' : typeof v === 'number' ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v);

export default function IssuesAdmin() {
  const { user, platform } = useSession();
  const full = !!user && hasCap(user, 'data');
  const teams = full && platform?.settings.teamsConfigured === 'true';
  const [params] = useSearchParams();
  const focus = params.get('focus');
  const [people, setPeople] = useState<{ name: string; email: string }[]>([]);
  const [reg, setReg] = useState<Register | null>(null);
  const [wbF, setWbF] = useState('all');
  const [sevF, setSevF] = useState<'all' | Severity>('all');
  const [stF, setStF] = useState<'active' | 'all' | Status>('active');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    void api.get<Register>(full ? '/api/admin/issues' : '/api/issues/mine').then((r) => {
      setReg(r);
      if (focus && r.issues.some((i) => i.key === focus)) {
        setOpen(new Set([focus]));
        setStF('all');
        setTimeout(() => document.getElementById(`issue-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
      } else setOpen(new Set(r.issues.filter((i) => i.severity !== 'note').slice(0, 1).map((i) => i.key)));
    });
    void api.get<{ people: { name: string; email: string }[] }>('/api/people').then((r) => setPeople(r.people)).catch(() => undefined);
  }, [full, focus]);

  const numbered = useMemo(() => new Map((reg?.issues ?? []).map((i, n) => [i.key, n + 1])), [reg]);
  const shown = useMemo(() => {
    if (!reg) return [];
    const s = q.trim().toLowerCase();
    return reg.issues.filter((i) =>
      (wbF === 'all' || i.workbook === wbF) &&
      (sevF === 'all' || i.severity === sevF) &&
      (stF === 'all' || (stF === 'active' ? i.status === 'open' || i.status === 'in_progress' : i.status === stF)) &&
      (!s || [i.title, i.problem, i.location, i.workbook, i.fileName, ...i.items.map((x) => x.ref + ' ' + x.note)].join(' ').toLowerCase().includes(s)));
  }, [reg, wbF, sevF, stF, q]);

  if (!reg) return <Loader />;
  const active = reg.issues.filter((i) => i.status === 'open' || i.status === 'in_progress');
  const books = Array.from(new Set(reg.issues.map((i) => i.workbook)));

  const recheck = async () => {
    setBusy(true);
    try {
      setReg(await api.send<Register>('POST', '/api/admin/issues/recheck'));
      invalidateModuleData();
      toast('Source workbooks re-checked');
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const save = async (key: string, patch: { status?: Status; assignee?: string; note?: string }) => {
    try {
      setReg(await api.send<Register>('PATCH', `/api/issues/${encodeURIComponent(key)}`, patch));
      toast('Issue updated');
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    }
  };
  const share = async (key: string, message: string) => {
    try {
      setReg(await api.send<Register>('POST', `/api/admin/issues/${encodeURIComponent(key)}/teams`, { message }));
      toast('Posted to the Teams channel');
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    }
  };
  const toggle = (k: string) => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1 className="page-title">{full ? 'Data issues' : 'My data issues'}</h1>
          <div className="page-sub">{full ? '' : 'Issues in the source files assigned to you. '}Problems found in the source Excel files — exactly where they are and how to correct them. Fix the file, upload it in <Link to="/admin/data">Data sources</Link> and publish; resolved findings clear automatically.</div>
        </div>
        {full && <div className="head-actions">
          <button className="btn" onClick={recheck} disabled={busy}><RefreshCw size={15} className={busy ? 'spin' : ''} /> {busy ? 'Checking…' : 'Re-check files'}</button>
          <a className="btn btn-export" href="/api/admin/issues/export" download><Download size={16} /> Download issue log (Excel)</a>
        </div>}
      </div>

      <div className="grid grid-kpi" style={{ marginBottom: 16 }}>
        <div className="panel kpi"><div className="kpi-label"><AlertOctagon size={14} /> Errors &amp; warnings to fix</div><div className="kpi-value">{active.filter((i) => i.severity !== 'note').length}<span className="unit">open</span></div></div>
        <div className="panel kpi"><div className="kpi-label"><Info size={14} /> Notes to review</div><div className="kpi-value">{active.filter((i) => i.severity === 'note').length}<span className="unit">open</span></div></div>
        <div className="panel kpi"><div className="kpi-label"><CheckCircle2 size={14} /> Fixed or accepted</div><div className="kpi-value">{reg.issues.length - active.length}<span className="unit">of {reg.issues.length}</span></div></div>
        <div className="panel kpi"><div className="kpi-label"><FileSpreadsheet size={14} /> Cleared by new uploads</div><div className="kpi-value">{reg.cleared.length}</div></div>
      </div>

      <Panel flush>
        <div className="issue-filters">
          <Select label="Workbook" value={wbF} onChange={setWbF} options={[{ value: 'all', label: 'All workbooks' }, ...books.map((b) => ({ value: b, label: b }))]} />
          <Segmented<'all' | Severity> label="Severity" value={sevF} onChange={setSevF} options={[{ value: 'all', label: 'All' }, { value: 'error', label: 'Errors' }, { value: 'warning', label: 'Warnings' }, { value: 'note', label: 'Notes' }]} />
          <Select<'active' | 'all' | Status> label="Status" value={stF} onChange={setStF} options={[{ value: 'active', label: 'Open & in progress' }, { value: 'all', label: 'All statuses' }, ...STATUS]} />
          <label className="field" style={{ flex: 1, minWidth: 200 }}>
            <span className="field-label">Search</span>
            <span className="issue-search"><Search size={14} /><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cell, sheet, customer, project…" /></span>
          </label>
        </div>
      </Panel>

      <div className="issue-list">
        {!shown.length && <Panel><Empty title={reg.issues.length ? 'No issues match the filters' : full ? 'No issues found' : 'Nothing assigned to you'}>{reg.issues.length ? 'Change the filters to see more.' : full ? 'The published source workbooks passed every check.' : 'When a data administrator assigns you an issue in a source file, it appears here and you are notified.'}</Empty></Panel>}
        {shown.map((i) => (
          <IssueCard key={i.key} i={i} n={numbered.get(i.key)!} open={open.has(i.key)} onToggle={() => toggle(i.key)} onSave={save} full={full} onShare={teams ? share : undefined} />
        ))}
      </div>

      <datalist id="issue-people">{people.map((p) => <option key={p.email} value={`${p.name} <${p.email}>`} />)}</datalist>
      {reg.cleared.length > 0 && (
        <Panel title="Cleared by corrected uploads" sub="Findings that no longer occur in the currently published workbooks." flush>
          <div className="table-wrap">
            <table className="dt">
              <thead><tr><th>Workbook</th><th>Check</th><th>Cleared by</th><th>Last status</th></tr></thead>
              <tbody>{reg.cleared.map((c) => <tr key={c.key}><td>{c.workbook}</td><td>{c.title}</td><td>{c.clearedBy}</td><td>{statusBadge(c.status)}</td></tr>)}</tbody>
            </table>
          </div>
        </Panel>
      )}
      <div className="quiet" style={{ fontSize: 12, marginTop: 10 }}>Checked {fmtWhen(reg.checkedAt)} against the published version of each workbook.</div>
    </>
  );
}

function IssueCard({ i, n, open, onToggle, onSave, full, onShare }: { i: Issue; n: number; open: boolean; onToggle: () => void; onSave: (k: string, p: { status?: Status; assignee?: string; note?: string }) => Promise<boolean>; full: boolean; onShare?: (k: string, message: string) => Promise<boolean> }) {
  const [assignee, setAssignee] = useState(i.assignee ?? '');
  const [note, setNote] = useState('');
  const [allCells, setAllCells] = useState(false);
  useEffect(() => setAssignee(i.assignee ?? ''), [i.assignee]);
  const sev = SEV[i.severity];
  const cells = allCells ? i.items : i.items.slice(0, 8);
  const hasFigures = i.expected != null || i.actual != null || i.difference != null;
  return (
    <article className={`issue issue-${sev.cls}`} id={`issue-${i.key}`}>
      <button className="issue-head" onClick={onToggle} aria-expanded={open}>
        <span className="issue-no">#{n}</span>
        <span className={`badge badge-${sev.cls} issue-sev`}>{sev.icon} {sev.label}</span>
        <span className="issue-title">
          <b>{i.title}</b>
          <span className="cell-sub">{i.workbook} · {i.fileName}{i.version != null ? ` (v${i.version})` : ''}{i.items.length ? ` · ${i.items.length} cell${i.items.length > 1 ? 's/rows' : '/row'} to check` : ''}</span>
        </span>
        <span className="issue-right">{statusBadge(i.status)}{i.assignee && <span className="cell-sub">→ {i.assignee.replace(/\s*<[^>]+>\s*$/, '')}</span>}</span>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
      {open && (
        <div className="issue-body">
          <section>
            <h4><AlertTriangle size={14} /> What is wrong</h4>
            <p>{i.problem || '—'}</p>
            {hasFigures && (
              <div className="issue-figs">
                <div><span>Workbook / expected</span><b>{fmtVal(i.expected)}</b></div>
                <div><span>Platform / actual</span><b>{fmtVal(i.actual)}</b></div>
                {i.difference != null && <div><span>Difference</span><b>{fmtVal(i.difference)}</b></div>}
              </div>
            )}
          </section>
          <section>
            <h4><MapPin size={14} /> Where in the file</h4>
            <p>{i.location}</p>
            {i.items.length > 0 && (
              <div className="table-wrap issue-cells">
                <table className="dt">
                  <thead><tr><th>Sheet / cell / row</th><th>What to check</th></tr></thead>
                  <tbody>{cells.map((c, k) => <tr key={k}><td className="nowrap"><code>{c.ref}</code></td><td>{c.note}</td></tr>)}</tbody>
                </table>
                {i.items.length > 8 && <button className="btn btn-sm btn-ghost" onClick={() => setAllCells(!allCells)}>{allCells ? 'Show fewer' : `Show all ${i.items.length}`}</button>}
              </div>
            )}
          </section>
          <section>
            <h4><Wrench size={14} /> How to fix</h4>
            <ol className="issue-fix">{i.fix.map((f, k) => <li key={k}>{f}</li>)}</ol>
            <p className="muted" style={{ fontSize: 12.5 }}><b>Impact:</b> {i.impact}</p>
          </section>
          <section className="issue-track">
            <div className="issue-track-row">
              <Select<Status> label="Status" value={i.status} onChange={(s) => void onSave(i.key, { status: s })} options={STATUS} />
              <label className="field">
                <span className="field-label">Assigned to</span>
                <input className="input" list="issue-people" disabled={!full} value={assignee} onChange={(e) => setAssignee(e.target.value)} onBlur={() => assignee !== (i.assignee ?? '') && void onSave(i.key, { assignee })} placeholder="Pick a user (they are notified) or type a team" />
              </label>
            </div>
            <label className="field">
              <span className="field-label">Message the team</span>
              <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Write an update or question. Type @ and a name to notify someone, e.g. @Sara Ahmed" />
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-sm btn-primary" disabled={!note.trim()} onClick={async () => { if (await onSave(i.key, { note })) setNote(''); }}><MessageSquare size={14} /> Post update</button>
              {onShare && <button className="btn btn-sm" onClick={async () => { if (await onShare(i.key, note.trim())) setNote(''); }} title="Post this issue (and your message, if any) to the Microsoft Teams channel"><Send size={14} /> Share to Teams</button>}
            </div>
            {i.notes.length > 0 && (
              <ul className="issue-history">
                {[...i.notes].reverse().map((x, k) => <li key={k}><span className="quiet">{fmtWhen(x.at)} · {x.user}</span> {x.text}</li>)}
              </ul>
            )}
            <div className="quiet" style={{ fontSize: 12 }}>First found {fmtWhen(i.firstSeenAt)}</div>
          </section>
        </div>
      )}
    </article>
  );
}
