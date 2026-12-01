import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Loader, Panel, toast } from '../../components/ui';

const FIELDS: { key: string; label: string; help: string; type?: string }[] = [
  { key: 'companyName', label: 'Company name', help: 'Shown in navigation and on every exported workbook.' },
  { key: 'platformName', label: 'Platform name', help: 'Subtitle shown beneath the company name.' },
  { key: 'reportingCurrency', label: 'Reporting currency label', help: 'Display label for headline figures (source data currency is kept per dataset).' },
  { key: 'sessionHours', label: 'Session length (hours)', help: 'How long users stay signed in (1–168).', type: 'number' },
];

export default function SettingsAdmin() {
  const [s, setS] = useState<Record<string, string> | null>(null);
  const { refresh } = useSession();
  useEffect(() => void api.get<{ settings: Record<string, string> }>('/api/admin/settings').then((r) => setS(r.settings)), []);
  if (!s) return <Loader />;
  const save = async () => {
    try {
      const r = await api.send<{ settings: Record<string, string> }>('PUT', '/api/admin/settings', { settings: s });
      setS(r.settings);
      toast('Settings saved');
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
          <h1 className="page-title">Settings</h1>
          <div className="page-sub">Platform identity and security preferences.</div>
        </div>
        <div className="head-actions"><button className="btn btn-primary" onClick={save}><Save size={15} /> Save settings</button></div>
      </div>
      <Panel>
        <div className="form-grid" style={{ paddingTop: 8 }}>
          {FIELDS.map((f) => (
            <label key={f.key} className="field">
              <span className="field-label">{f.label}</span>
              <input className="input" type={f.type ?? 'text'} value={s[f.key] ?? ''} onChange={(e) => setS({ ...s, [f.key]: e.target.value })} />
              <span className="muted" style={{ fontSize: 12 }}>{f.help}</span>
            </label>
          ))}
        </div>
      </Panel>
    </>
  );
}
