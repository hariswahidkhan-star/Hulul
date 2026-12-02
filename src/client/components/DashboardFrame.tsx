import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Eye, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import type { DatasetMeta, ValidationReport } from '@shared/types';
import { api } from '../lib/api';
import type { LoadState } from '../lib/useModuleData';
import { AccessCtx, useCaps } from '../lib/access';
import { LEVELS } from '@shared/access';
import { Alert, Drawer, Empty, Loader, ValidationBadge } from './ui';
import { ValidationReportView } from './ValidationReportView';

const SlotCtx = createContext<HTMLElement | null>(null);

/** Renders children into the dashboard header's action area (e.g. the Download Excel button). */
export function HeaderActions({ children }: { children: ReactNode }) {
  const el = useContext(SlotCtx);
  return el ? createPortal(children, el) : null;
}

/** Handles loading / empty / error states and renders the dashboard header with data provenance. */
export function DashboardFrame<T>(props: {
  moduleId: string;
  title: string;
  eyebrow: string;
  state: LoadState<T>;
  actions?: (v: { data: T; meta: DatasetMeta }) => ReactNode;
  children: (v: { data: T; meta: DatasetMeta }) => ReactNode;
}) {
  const caps = useCaps();
  const [reportOpen, setReportOpen] = useState(false);
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const s = props.state;

  if (s.status === 'loading') return <Loader label="Loading dashboard data…" />;
  if (s.status === 'empty' || s.status === 'error')
    return (
      <>
        <div className="page-head">
          <div>
            <div className="eyebrow">{props.eyebrow}</div>
            <h1 className="page-title">{props.title}</h1>
          </div>
        </div>
        <div className="panel">
          <Empty
            title={s.status === 'empty' ? 'No published data yet' : 'This dashboard could not be loaded'}
            icon={<FileSpreadsheet size={20} />}
            action={
              caps.can('data') && s.status === 'empty' ? (
                <Link className="btn btn-primary" to={`/admin/data?module=${props.moduleId}`}>
                  Upload source workbook
                </Link>
              ) : undefined
            }
          >
            {s.status === 'empty' ? (caps.can('data') ? 'Upload and publish the source workbook from the admin panel to activate this dashboard.' : 'An administrator has not published data for this dashboard yet.') : s.message}
          </Empty>
        </div>
      </>
    );

  const { data, meta } = s.value;
  const openReport = async () => {
    setReportOpen(true);
    if (!report) {
      const r = s.preview
        ? await api.get<{ report: ValidationReport }>(`/api/admin/datasets/${meta.id}`)
        : await api.get<{ report: ValidationReport }>(`/api/modules/${props.moduleId}/validation`);
      setReport(r.report);
    }
  };

  return (
    <>
      {s.preview && (
        <div style={{ marginBottom: 14 }}>
          <Alert kind="warn">
            <strong>Preview of version {meta.version} ({meta.status}).</strong> Only administrators can see this view.{' '}
            <Link to={`/admin/data/${meta.id}`}>Back to version detail</Link>
          </Alert>
        </div>
      )}
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="eyebrow">{props.eyebrow}</div>
          <h1 className="page-title">{props.title}</h1>
          <div className="page-sub">
            <span>
              Source v{meta.version} · {meta.fileName}
            </span>
            <span aria-hidden>·</span>
            <span>Uploaded {new Date(meta.uploadedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</span>
            <button className="btn-link" onClick={openReport} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }} title="View reconciliation report">
              <ValidationBadge status={meta.validationStatus} />
            </button>
          </div>
        </div>
        <div className="head-actions">
          <span ref={setSlot} style={{ display: 'contents' }} />
          {s.value.access !== 'export' && <span className="badge badge-info" title={LEVELS.find((l) => l.value === s.value.access)?.description}>Access: {LEVELS.find((l) => l.value === s.value.access)?.label}</span>}
          {s.preview && (
            <span className="badge badge-warn">
              <Eye size={12} /> Preview
            </span>
          )}
          {props.actions?.({ data, meta })}
        </div>
      </div>
      <AccessCtx.Provider value={s.value.access}>
        <SlotCtx.Provider value={slot}>{props.children({ data, meta })}</SlotCtx.Provider>
      </AccessCtx.Provider>
      <Drawer
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        title="Data validation & reconciliation"
        sub={`${meta.fileName} · version ${meta.version}`}
        actions={<ShieldCheck size={18} color="var(--good)" />}
      >
        {report ? <ValidationReportView report={report} /> : <Loader />}
      </Drawer>
    </>
  );
}
