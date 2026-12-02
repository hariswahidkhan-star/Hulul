import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Alert, Loader, Panel, toast, Toggle } from '../../components/ui';

const FIELDS: { key: string; label: string; help: string; type?: string }[] = [
  { key: 'companyName', label: 'Company name', help: 'Shown in navigation and on every exported workbook.' },
  { key: 'platformName', label: 'Platform name', help: 'Subtitle shown beneath the company name.' },
  { key: 'reportingCurrency', label: 'Reporting currency label', help: 'Display label for headline figures (source data currency is kept per dataset).' },
  { key: 'sessionHours', label: 'Session length (hours)', help: 'How long users stay signed in (1–168).', type: 'number' },
];

export default function SettingsAdmin() {
  const [s, setS] = useState<Record<string, string> | null>(null);
  const { refresh, platform } = useSession();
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
      <Panel className="ai-settings" title="AI assistant" sub="Chat and voice assistant that answers from the published dashboards. It only sees the dashboards, and the level of detail, that each user has been granted.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          {platform?.ai && !platform.ai.configured && (
            <Alert kind="warn">No AI service key is configured on the server. Add an Anthropic API key as the <code>ANTHROPIC_API_KEY</code> environment variable (on Render: service → Environment) and redeploy.</Alert>
          )}
          {platform?.ai?.configured && <Alert kind="good">AI service key detected on the server.</Alert>}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Toggle label="Enable the AI assistant for all users" on={s.aiEnabled !== 'false'} onChange={(v) => setS({ ...s, aiEnabled: v ? 'true' : 'false' })} /><span>Enable the AI assistant for all users</span></div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Toggle label="Allow voice conversations and dictation" on={s.aiVoiceEnabled !== 'false'} onChange={(v) => setS({ ...s, aiVoiceEnabled: v ? 'true' : 'false' })} /><span>Allow voice conversations and dictation</span></div>
          <span className="muted" style={{ fontSize: 12 }}>Every question is recorded in the audit log (action ai.chat / ai.voice). Save settings to apply.</span>
        </div>
      </Panel>
    </>
  );
}
