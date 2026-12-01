import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, Eye, History, Undo2 } from 'lucide-react';
import type { DatasetMeta, ValidationReport } from '@shared/types';
import { MODULES } from '@shared/modules';
import { api, invalidateModuleData } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Alert, Loader, Modal, Panel, ValidationBadge, toast } from '../../components/ui';
import { ValidationReportView } from '../../components/ValidationReportView';
import { fmtBytes, fmtWhen, StatusBadge } from './DataSources';

export default function DatasetDetail() {
  const { id } = useParams();
  const { refresh } = useSession();
  const [d, setD] = useState<{ meta: DatasetMeta; report: ValidationReport } | null>(null);
  const [ack, setAck] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const load = useCallback(() => {
    api.get<{ meta: DatasetMeta; report: ValidationReport }>(`/api/admin/datasets/${id}`).then(setD).catch((e) => toast(e.message, true));
  }, [id]);
  useEffect(load, [load]);
  if (!d) return <Loader />;
  const { meta, report } = d;
  const mod = MODULES.find((m) => m.id === meta.moduleId)!;

  const publish = async () => {
    try {
      await api.send('POST', `/api/admin/datasets/${meta.id}/publish`, { acknowledgeFailures: ack });
      invalidateModuleData(meta.moduleId);
      toast(`Version ${meta.version} is now live`);
      setConfirm(false);
      load();
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const withdraw = async () => {
    try {
      await api.send('POST', `/api/admin/datasets/${meta.id}/unpublish`);
      invalidateModuleData(meta.moduleId);
      toast('Version withdrawn — the dashboard now shows no data until another version is published');
      load();
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <Link to={`/admin/data?module=${meta.moduleId}`} className="muted" style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}><ArrowLeft size={13} /> {mod.title} versions</Link>
          <h1 className="page-title" style={{ marginTop: 6 }}>Version {meta.version} · {meta.fileName}</h1>
          <div className="page-sub"><StatusBadge status={meta.status} /><ValidationBadge status={meta.validationStatus} /><span>{meta.periodLabel}</span></div>
        </div>
        <div className="head-actions">
          <Link className="btn" to={`/d/${meta.moduleId}?preview=${meta.id}`}><Eye size={15} /> Preview dashboard</Link>
          <a className="btn" href={`/api/admin/datasets/${meta.id}/source`}><Download size={15} /> Source workbook</a>
          {meta.status === 'published' ? (
            <button className="btn btn-danger" onClick={withdraw}><Undo2 size={15} /> Withdraw</button>
          ) : (
            <button className="btn btn-primary" onClick={() => setConfirm(true)}>{meta.status === 'archived' ? <><History size={15} /> Restore this version</> : 'Publish to dashboard'}</button>
          )}
        </div>
      </div>

      <div className="grid grid-12">
        <div className="span-4 stack">
          <Panel title="Version details">
            <dl className="stat-list">
              <dt>Dashboard</dt><dd>{mod.title}</dd>
              <dt>File size</dt><dd>{fmtBytes(meta.fileSize)}</dd>
              <dt>Records ingested</dt><dd>{meta.rowCount.toLocaleString()}</dd>
              <dt>Uploaded</dt><dd>{fmtWhen(meta.uploadedAt)}</dd>
              <dt>Uploaded by</dt><dd>{meta.uploadedBy}</dd>
              <dt>Published</dt><dd>{fmtWhen(meta.publishedAt)}</dd>
              <dt>Published by</dt><dd>{meta.publishedBy ?? '—'}</dd>
            </dl>
            {meta.notes && <><div className="divider" style={{ margin: '12px 0' }} /><div className="muted" style={{ fontSize: 13 }}>{meta.notes}</div></>}
          </Panel>
          {meta.headline.length > 0 && (
            <Panel title="Headline figures" sub="As calculated by the platform from this version">
              <dl className="stat-list">
                {meta.headline.map((h) => (
                  <div key={h.label} style={{ display: 'contents' }}>
                    <dt>{h.label}<span className="cell-sub">{h.caption}</span></dt>
                    <dd>{h.value == null ? '—' : h.format === 'pct' ? `${(h.value * 100).toFixed(2)}%` : h.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}</dd>
                  </div>
                ))}
              </dl>
            </Panel>
          )}
        </div>
        <Panel className="span-8" title="Validation & reconciliation report" sub="Platform calculations reconciled to the figures inside the uploaded workbook">
          {meta.validationStatus === 'fail' && <div style={{ marginBottom: 12 }}><Alert kind="bad">This version has failed checks. Review them before publishing; publishing will require explicit confirmation.</Alert></div>}
          <ValidationReportView report={report} />
        </Panel>
      </div>

      <Modal open={confirm} onClose={() => setConfirm(false)} title={meta.status === 'archived' ? `Restore version ${meta.version}?` : `Publish version ${meta.version}?`}
        footer={<><button className="btn" onClick={() => setConfirm(false)}>Cancel</button><button className="btn btn-primary" disabled={meta.validationStatus === 'fail' && !ack} onClick={publish}>Confirm</button></>}>
        <p style={{ margin: 0 }}>The <b>{mod.title}</b> dashboard will switch to this version for all users. The currently live version will be archived and can be restored at any time.</p>
        {meta.validationStatus === 'warn' && <Alert kind="warn">This version reconciles but has notes in the validation report.</Alert>}
        {meta.validationStatus === 'fail' && (
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} style={{ marginTop: 3 }} />
            I have reviewed the failed checks and accept publishing this version. (Recorded in the audit log.)
          </label>
        )}
      </Modal>
    </>
  );
}
