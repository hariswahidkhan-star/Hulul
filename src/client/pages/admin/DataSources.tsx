import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Download, Eye, FileUp, History, Trash2, UploadCloud } from 'lucide-react';
import type { DatasetMeta, ValidationReport } from '@shared/types';
import { MODULES } from '@shared/modules';
import { api, ApiError, invalidateModuleData } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Alert, Empty, Loader, Modal, Panel, ValidationBadge, toast } from '../../components/ui';
import { ValidationReportView } from '../../components/ValidationReportView';
import { ModuleIcon } from '../../components/Shell';

export const fmtBytes = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
export const fmtWhen = (s: string | null) => (s ? new Date(s).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export function StatusBadge({ status }: { status: DatasetMeta['status'] }) {
  const cls = status === 'published' ? 'badge-good' : status === 'draft' ? 'badge-accent' : 'badge-info';
  return <span className={`badge ${cls}`}>{status === 'published' ? 'Live' : status === 'draft' ? 'Draft' : 'Archived'}</span>;
}

export default function DataSources() {
  const [params, setParams] = useSearchParams();
  const moduleId = params.get('module') ?? MODULES[0].id;
  const mod = MODULES.find((m) => m.id === moduleId) ?? MODULES[0];
  const [list, setList] = useState<DatasetMeta[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [notes, setNotes] = useState('');
  const [rejected, setRejected] = useState<{ message: string; report?: ValidationReport } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DatasetMeta | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const { refresh } = useSession();

  const load = useCallback(() => {
    setList(null);
    api.get<{ datasets: DatasetMeta[] }>(`/api/admin/datasets?module=${mod.id}`).then((r) => setList(r.datasets)).catch((e) => toast(e.message, true));
  }, [mod.id]);
  useEffect(load, [load]);

  const upload = async (file: File) => {
    setRejected(null);
    if (!/\.(xlsx|xlsm)$/i.test(file.name)) return setRejected({ message: 'Only .xlsx and .xlsm workbooks are accepted.' });
    const form = new FormData();
    form.append('moduleId', mod.id);
    form.append('notes', notes);
    form.append('file', file);
    setUploading(true);
    try {
      const r = await api.upload<{ meta: DatasetMeta; report: ValidationReport }>('/api/admin/datasets', form);
      toast(`Version ${r.meta.version} uploaded — validation ${r.report.status}`);
      setNotes('');
      nav(`/admin/data/${r.meta.id}`);
    } catch (e) {
      const err = e as ApiError;
      setRejected({ message: err.message, report: err.body?.report as ValidationReport | undefined });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const publish = async (d: DatasetMeta) => {
    try {
      await api.send('POST', `/api/admin/datasets/${d.id}/publish`, { acknowledgeFailures: false });
      invalidateModuleData(d.moduleId);
      toast(d.status === 'archived' ? `Rolled back to version ${d.version}` : `Version ${d.version} is now live`);
      load();
      refresh();
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409) nav(`/admin/data/${d.id}`);
      else toast(err.message, true);
    }
  };

  const remove = async (d: DatasetMeta) => {
    try {
      await api.send('DELETE', `/api/admin/datasets/${d.id}`);
      toast(`Version ${d.version} deleted`);
      setConfirmDelete(null);
      load();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1 className="page-title">Data sources</h1>
          <div className="page-sub">Upload source workbooks, review validation and reconciliation, then publish. Every version is kept for audit and rollback.</div>
        </div>
      </div>
      <div className="seg" style={{ marginBottom: 16, flexWrap: 'wrap' }} role="tablist">
        {MODULES.map((m) => (
          <button key={m.id} role="tab" aria-selected={m.id === mod.id} className={m.id === mod.id ? 'on' : ''} onClick={() => setParams({ module: m.id })} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 30 }}>
            <ModuleIcon name={m.icon} size={14} /> {m.shortTitle}
          </button>
        ))}
      </div>

      <div className="grid grid-12">
        <Panel className="span-12" title={`Upload — ${mod.title}`} sub="New uploads are saved as drafts. Nothing changes for users until you publish.">
          <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <div
            className={`upload-zone ${drag ? 'drag' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) upload(f); }}
            onClick={() => fileRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && fileRef.current?.click()}
            aria-label="Choose a workbook to upload"
          >
            {uploading ? (
              <Loader label="Reading workbook, validating and reconciling…" />
            ) : (
              <>
                <UploadCloud size={28} color="var(--accent)" />
                <div style={{ fontWeight: 600, marginTop: 8 }}>Drop workbook here or click to browse</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>.xlsx or .xlsm · up to 60 MB</div>
              </>
            )}
            <input ref={fileRef} type="file" accept=".xlsx,.xlsm" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          </div>
          <div>
          <label className="field">
            <span className="field-label">Version notes (optional)</span>
            <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. October 2026 month-end close" maxLength={1000} />
          </label>
          <div className="muted" style={{ fontSize: 12, marginTop: 12, lineHeight: 1.5 }}>
            <b>Expected source:</b> {mod.sourceHint}
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 8, lineHeight: 1.5 }}>
            Each upload is parsed, validated and reconciled against the workbook's own report sheets. Review the report, preview the dashboard, then publish. The previous live version is archived and can be restored at any time.
          </div>
          </div>
          </div>
          {rejected && (
            <div style={{ marginTop: 12 }} className="stack">
              <Alert kind="bad"><b>Upload rejected.</b> {rejected.message}</Alert>
              {rejected.report && <ValidationReportView report={rejected.report} />}
            </div>
          )}
        </Panel>

        <Panel className="span-12" title="Version history" sub={`${mod.title} · the live version feeds the dashboard`} flush
          actions={<Link className="btn btn-sm" to={`/d/${mod.id}`}><Eye size={14} /> Open dashboard</Link>}>
          {!list ? <Loader /> : !list.length ? (
            <Empty title="No versions uploaded yet" icon={<FileUp size={20} />}>Upload the source workbook to create the first version.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="dt">
                <thead><tr><th>Version</th><th>Source file</th><th>Period</th><th>Uploaded</th><th>Status</th><th className="num">Actions</th></tr></thead>
                <tbody>
                  {list.map((d) => (
                    <tr key={d.id}>
                      <td><Link to={`/admin/data/${d.id}`} className="cell-strong">v{d.version}</Link></td>
                      <td className="wrap"><span className="cell-strong">{d.fileName}</span><span className="cell-sub">{fmtBytes(d.fileSize)} · {d.rowCount.toLocaleString()} records{d.notes ? ` · ${d.notes}` : ''}</span></td>
                      <td className="nowrap">{d.periodLabel}</td>
                      <td className="nowrap"><span>{fmtWhen(d.uploadedAt)}</span><span className="cell-sub">{d.uploadedBy}</span></td>
                      <td><div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}><StatusBadge status={d.status} /><ValidationBadge status={d.validationStatus} /></div></td>
                      <td className="num">
                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          {d.status !== 'published' && (
                            <button className="btn btn-sm btn-primary" onClick={() => publish(d)} title={d.status === 'archived' ? 'Restore this version' : 'Publish'}>
                              {d.status === 'archived' ? <><History size={13} /> Restore</> : 'Publish'}
                            </button>
                          )}
                          <Link className="btn btn-sm" to={`/admin/data/${d.id}`}>Review</Link>
                          <a className="icon-btn" href={`/api/admin/datasets/${d.id}/source`} title="Download source workbook" aria-label="Download source workbook"><Download size={15} /></a>
                          {d.status !== 'published' && (
                            <button className="icon-btn" onClick={() => setConfirmDelete(d)} title="Delete version" aria-label="Delete version"><Trash2 size={15} color="var(--critical)" /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title={`Delete version ${confirmDelete?.version}?`}
        footer={<><button className="btn" onClick={() => setConfirmDelete(null)}>Cancel</button><button className="btn btn-danger" onClick={() => confirmDelete && remove(confirmDelete)}>Delete permanently</button></>}>
        <p style={{ margin: 0 }}>This removes <b>{confirmDelete?.fileName}</b> and its validation report. The action is recorded in the audit log and cannot be undone.</p>
      </Modal>
    </>
  );
}
