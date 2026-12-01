import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Save } from 'lucide-react';
import type { DashboardConfig } from '@shared/types';
import { MODULES } from '@shared/modules';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Loader, Panel, Toggle, toast } from '../../components/ui';
import { ModuleIcon } from '../../components/Shell';

export default function DashboardsAdmin() {
  const [items, setItems] = useState<DashboardConfig[] | null>(null);
  const [dirty, setDirty] = useState(false);
  const { refresh } = useSession();
  useEffect(() => void api.get<{ dashboards: DashboardConfig[] }>('/api/admin/dashboards').then((r) => setItems(r.dashboards)), []);
  if (!items) return <Loader />;
  const update = (i: number, patch: Partial<DashboardConfig>) => {
    setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    setDirty(true);
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...items];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    setItems(next.map((x, j) => ({ ...x, sortOrder: j + 1 })));
    setDirty(true);
  };
  const save = async () => {
    try {
      const r = await api.send<{ dashboards: DashboardConfig[] }>('PUT', '/api/admin/dashboards', { dashboards: items.map((x, j) => ({ ...x, sortOrder: j + 1 })) });
      setItems(r.dashboards);
      setDirty(false);
      toast('Dashboard configuration saved');
      refresh();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1 className="page-title">Dashboards</h1>
          <div className="page-sub">Control which dashboards users see, their names, descriptions and navigation order.</div>
        </div>
        <div className="head-actions"><button className="btn btn-primary" disabled={!dirty} onClick={save}><Save size={15} /> Save changes</button></div>
      </div>
      <Panel flush>
        <div className="table-wrap">
          <table className="dt">
            <thead><tr><th style={{ width: 70 }}>Order</th><th>Dashboard</th><th>Display title</th><th>Description</th><th>Visible to users</th></tr></thead>
            <tbody>
              {items.map((d, i) => {
                const m = MODULES.find((x) => x.id === d.moduleId)!;
                return (
                  <tr key={d.moduleId}>
                    <td>
                      <div style={{ display: 'flex', gap: 2 }}>
                        <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp size={14} /></button>
                        <button className="icon-btn" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown size={14} /></button>
                      </div>
                    </td>
                    <td><span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><ModuleIcon name={m.icon} size={15} /><span className="cell-strong">{m.shortTitle}</span></span><span className="cell-sub">{m.category}</span></td>
                    <td><input className="input" value={d.title} onChange={(e) => update(i, { title: e.target.value })} style={{ width: '100%', minWidth: 200 }} maxLength={80} aria-label={`${m.shortTitle} title`} /></td>
                    <td><input className="input" value={d.description} onChange={(e) => update(i, { description: e.target.value })} style={{ width: '100%', minWidth: 260 }} maxLength={300} aria-label={`${m.shortTitle} description`} /></td>
                    <td><Toggle on={d.enabled} onChange={(enabled) => update(i, { enabled })} label={`${m.shortTitle} visible`} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      <div className="muted" style={{ fontSize: 12, marginTop: 12 }}>Disabled dashboards are hidden from viewers; administrators can still open them to verify data before enabling.</div>
    </>
  );
}
