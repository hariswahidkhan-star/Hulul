import { useEffect, useState } from 'react';
import { Save, Send } from 'lucide-react';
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
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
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
      <Panel className="ai-settings" title="Microsoft Teams channel" sub="Post data-issue assignments and payment requests to a Teams channel, with a button that opens the item in the platform.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          <Alert kind="info">In Teams: open the channel → <b>⋯</b> → <b>Workflows</b> → “Post to a channel when a webhook request is received” → copy the URL it gives you and paste it below. Treat the URL like a password: anyone who has it can post to the channel.</Alert>
          <label className="field">
            <span className="field-label">Teams webhook URL</span>
            <input className="input" type="password" autoComplete="off" value={s.teamsWebhookUrl ?? ''} onChange={(e) => setS({ ...s, teamsWebhookUrl: e.target.value })} placeholder="https://….webhook.office.com/… or https://….logic.azure.com/…" />
          </label>
          <label className="field">
            <span className="field-label">Platform address (for “Open” buttons in Teams)</span>
            <input className="input" value={s.publicUrl ?? ''} onChange={(e) => setS({ ...s, publicUrl: e.target.value })} placeholder="https://hulul-financial-intelligence-ucaj.onrender.com (filled in automatically on Render)" />
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Toggle label="Post data issues" on={s.teamsNotifyIssues !== 'false'} onChange={(v) => setS({ ...s, teamsNotifyIssues: v ? 'true' : 'false' })} /><span>Post data-issue assignments and resolutions</span></div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Toggle label="Post payment requests" on={s.teamsNotifyPayments !== 'false'} onChange={(v) => setS({ ...s, teamsNotifyPayments: v ? 'true' : 'false' })} /><span>Post new payment requests and decisions</span></div>
          <div><button className="btn btn-sm" onClick={async () => { try { if (!(await save())) return; await api.send('POST', '/api/admin/settings/teams-test'); toast('Test message posted to Teams'); } catch (e) { toast((e as Error).message, true); } }}><Send size={14} /> Save and send a test message</button></div>
        </div>
      </Panel>
      <Panel className="ai-settings" title="AI assistant" sub="Chat and voice assistant that answers from the published dashboards. It only sees the dashboards, and the level of detail, that each user has been granted.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          {platform?.ai && !platform.ai.configured && (
            <Alert kind="warn">No chat provider key is configured yet. The AI owner adds keys under <b>Administration → AI providers &amp; spend</b>.</Alert>
          )}
          {platform?.ai?.configured && <Alert kind="good">A chat provider is configured. Keys, routing and spend limits are managed under AI providers &amp; spend.</Alert>}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Toggle label="Enable the AI assistant for all users" on={s.aiEnabled !== 'false'} onChange={(v) => setS({ ...s, aiEnabled: v ? 'true' : 'false' })} /><span>Enable the AI assistant for all users</span></div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Toggle label="Allow voice conversations and dictation" on={s.aiVoiceEnabled !== 'false'} onChange={(v) => setS({ ...s, aiVoiceEnabled: v ? 'true' : 'false' })} /><span>Allow voice conversations and dictation</span></div>
          <span className="muted" style={{ fontSize: 12 }}>Every question is recorded in the audit log (action ai.chat / ai.voice). Save settings to apply.</span>
        </div>
      </Panel>
    </>
  );
}
