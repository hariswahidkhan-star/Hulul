import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Database, FileClock, LayoutDashboard, Users } from 'lucide-react';
import type { DatasetMeta, ModuleMeta } from '@shared/types';
import { MODULES } from '@shared/modules';
import { api } from '../../lib/api';
import { Loader, Panel, ValidationBadge } from '../../components/ui';
import { ModuleIcon } from '../../components/Shell';
import { fmtWhen, StatusBadge } from './DataSources';

interface Overview {
  modules: (ModuleMeta & { enabled: boolean; title: string; published: DatasetMeta | null; versions: number })[];
  users: { n: number; a: number };
  recent: { id: number; at: string; user_email: string | null; action: string; target: string | null; detail: string | null }[];
}

interface Consistency {
  groups: { key: string; label: string; period: string; spread: number; status: 'agree' | 'differ' | 'single'; items: { moduleId: string; version: number; value: number; source: string }[] }[];
}

export default function AdminOverview() {
  const [o, setO] = useState<Overview | null>(null);
  const [c, setC] = useState<Consistency | null>(null);
  useEffect(() => {
    api.get<Overview>('/api/admin/overview').then(setO);
    api.get<Consistency>('/api/admin/consistency').then(setC).catch(() => setC({ groups: [] }));
  }, []);
  if (!o) return <Loader />;
  const live = o.modules.filter((m) => m.published).length;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1 className="page-title">Control centre</h1>
          <div className="page-sub">Manage data sources, dashboards, users and platform settings.</div>
        </div>
      </div>
      <div className="grid grid-kpi" style={{ marginBottom: 16 }}>
        <Link to="/admin/data" className="panel kpi" style={{ color: 'inherit', textDecoration: 'none' }}><div className="kpi-label"><Database size={14} /> Live data sources</div><div className="kpi-value">{live}<span className="unit">of {o.modules.length}</span></div></Link>
        <Link to="/admin/dashboards" className="panel kpi" style={{ color: 'inherit', textDecoration: 'none' }}><div className="kpi-label"><LayoutDashboard size={14} /> Enabled dashboards</div><div className="kpi-value">{o.modules.filter((m) => m.enabled).length}<span className="unit">of {o.modules.length}</span></div></Link>
        <Link to="/admin/users" className="panel kpi" style={{ color: 'inherit', textDecoration: 'none' }}><div className="kpi-label"><Users size={14} /> Active users</div><div className="kpi-value">{o.users.a ?? 0}<span className="unit">of {o.users.n}</span></div></Link>
        <Link to="/admin/issues" className="panel kpi" style={{ color: 'inherit', textDecoration: 'none' }}><div className="kpi-label"><FileClock size={14} /> Cross-checks</div><div className="kpi-value">{c ? c.groups.filter((g) => g.status === 'differ').length : '…'}<span className="unit">{c ? `differ of ${c.groups.filter((g) => g.status !== 'single').length} shared figures` : ''}</span></div><div className="kpi-foot">Open the data issues register →</div></Link>
      </div>
      <div className="grid grid-12">
        <Panel className="span-7" title="Data sources" sub="Live version per dashboard" flush>
          <div className="table-wrap">
            <table className="dt">
              <thead><tr><th>Dashboard</th><th>Live version</th><th>Period</th><th>Validation</th><th className="num">Versions</th><th /></tr></thead>
              <tbody>
                {o.modules.map((m) => (
                  <tr key={m.id}>
                    <td className="nowrap"><span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><ModuleIcon name={m.icon} size={15} /><b>{m.shortTitle}</b></span>{!m.enabled && <span className="cell-sub">Disabled</span>}</td>
                    <td className="nowrap">{m.published ? <><span>v{m.published.version} <StatusBadge status="published" /></span><span className="cell-sub">{fmtWhen(m.published.publishedAt)}</span></> : <span className="muted">No live data</span>}</td>
                    <td className="nowrap">{m.published?.periodLabel ?? '—'}</td>
                    <td>{m.published ? <ValidationBadge status={m.published.validationStatus} /> : '—'}</td>
                    <td className="num">{m.versions}</td>
                    <td className="num"><Link className="btn btn-sm" to={`/admin/data?module=${m.id}`}>Manage</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel className="span-5" title="Recent activity" actions={<Link to="/admin/audit" className="btn btn-sm btn-ghost">View all</Link>}>
          {o.recent.map((r) => (
            <div key={r.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--hairline)', fontSize: 13 }}>
              <div><b>{r.action}</b> {r.target && <span className="muted">· {r.target}</span>}</div>
              <div className="quiet" style={{ fontSize: 12 }}>{r.user_email ?? 'system'} · {fmtWhen(r.at)}</div>
            </div>
          ))}
        </Panel>
        <Panel id="consistency" className="span-12" title="Cross-dashboard consistency" sub="The same figure reported by different source workbooks (published versions). Differences, with fix guidance, are listed in Data issues." actions={<Link to="/admin/issues" className="btn btn-sm">Data issues</Link>} flush>
          {!c ? <Loader /> : !c.groups.length ? <div className="muted" style={{ padding: 18 }}>No shared figures among the published datasets yet.</div> : (
            <div className="table-wrap">
              <table className="dt">
                <thead><tr><th>Figure</th><th>Period</th><th>Reported by</th><th className="num">Value</th><th className="num">Spread</th><th>Status</th></tr></thead>
                <tbody>
                  {c.groups.flatMap((g) => g.items.map((it, i) => (
                    <tr key={g.key + i} style={i === 0 ? { borderTop: '2px solid var(--border)' } : undefined}>
                      {i === 0 && <td rowSpan={g.items.length}><b>{g.label}</b></td>}
                      {i === 0 && <td rowSpan={g.items.length}>{g.period}</td>}
                      <td>{MODULES.find((m) => m.id === it.moduleId)?.shortTitle ?? it.moduleId} v{it.version}<span className="cell-sub">{it.source}</span></td>
                      <td className="num">{it.value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      {i === 0 && <td rowSpan={g.items.length} className="num">{g.items.length > 1 ? g.spread.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}</td>}
                      {i === 0 && <td rowSpan={g.items.length}>{g.status === 'agree' ? <span className="badge badge-good">Agree</span> : g.status === 'differ' ? <span className="badge badge-warn">Differ</span> : <span className="badge badge-info">Single source</span>}</td>}
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
