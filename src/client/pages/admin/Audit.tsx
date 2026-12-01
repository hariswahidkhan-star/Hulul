import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { DataTable } from '../../components/DataTable';
import { Loader, Panel } from '../../components/ui';
import { fmtWhen } from './DataSources';

interface E { id: number; at: string; userEmail: string | null; action: string; target: string | null; detail: string | null }

export default function AuditLog() {
  const [rows, setRows] = useState<E[] | null>(null);
  useEffect(() => void api.get<{ entries: E[] }>('/api/admin/audit?limit=1000').then((r) => setRows(r.entries)), []);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1 className="page-title">Audit log</h1>
          <div className="page-sub">Sign-ins, uploads, publications, rollbacks, configuration and user changes (latest 1,000 events).</div>
        </div>
      </div>
      <Panel flush>
        {!rows ? <Loader /> : (
          <DataTable caption="Audit log" rows={rows} rowKey={(r) => String(r.id)} pageSize={50} initialSort={{ key: 'at', dir: 'desc' }} searchPlaceholder="Search action, user, target…"
            columns={[
              { key: 'at', header: 'When', value: (r) => r.at, render: (r) => fmtWhen(r.at) },
              { key: 'user', header: 'User', value: (r) => r.userEmail ?? 'system' },
              { key: 'action', header: 'Action', value: (r) => r.action, render: (r) => <span className="mono">{r.action}</span> },
              { key: 'target', header: 'Target', value: (r) => r.target ?? '' },
              { key: 'detail', header: 'Detail', value: (r) => r.detail ?? '', wrap: true },
            ]} />
        )}
      </Panel>
    </>
  );
}
