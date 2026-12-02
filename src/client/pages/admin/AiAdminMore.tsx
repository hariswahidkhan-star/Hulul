import { useEffect, useRef, useState } from 'react';
import { RefreshCw, RotateCcw, Save, Trash2, UploadCloud } from 'lucide-react';
import { api } from '../../lib/api';
import { Chart, useChartTokens } from '../../components/Chart';
import { trendOption } from '../../lib/charts';
import { Loader, Panel, Toggle, toast } from '../../components/ui';
import { fmtBytes, fmtWhen } from './DataSources';

type Send = (method: 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown, ok?: string) => Promise<boolean>;

const SWITCHES: { key: string; label: string; help: string }[] = [
  { key: 'aiEnabled', label: 'AI assistant on', help: 'The orb and chat for every user.' },
  { key: 'aiAdminAgent', label: 'Admin agent', help: 'Admin mode with admin read tools and Approve cards, for users with administration rights.' },
  { key: 'aiAgentActions', label: 'Agent actions', help: 'Proposed changes with Confirm cards (issues, payment comments/review/return; admin: dashboards, settings, re-check).' },
  { key: 'aiAttachments', label: 'File attachments in chat', help: 'Decision D1: off until confirmed — attached files are sent to the AI provider.' },
  { key: 'aiDictation', label: 'Dictation', help: 'Microphone → text (provider, else the browser).' },
  { key: 'aiReadAloud', label: 'Read-aloud', help: 'Answer → speech (provider, else the browser).' },
  { key: 'aiVoiceCalls', label: 'Live voice calls', help: 'Two-way calls (realtime provider, else the browser).' },
];

export function AssistantSettings({ config, send }: { config: Record<string, string>; send: Send }) {
  const [c, setC] = useState(config);
  useEffect(() => setC(config), [config]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Panel title="Switches" sub="Which assistant features are on.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {SWITCHES.map((s) => (
            <div key={s.key} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <Toggle label={s.label} on={c[s.key] !== 'false'} onChange={(v) => setC({ ...c, [s.key]: v ? 'true' : 'false' })} />
              <div><b style={{ fontSize: 13.5 }}>{s.label}</b><div className="muted" style={{ fontSize: 12 }}>{s.help}</div></div>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="Rules and periods">
        <div className="form-grid">
          <label className="field"><span className="field-label">Maximum call length (minutes)</span><input className="input" inputMode="numeric" value={c.aiCallMaxMinutes} onChange={(e) => setC({ ...c, aiCallMaxMinutes: e.target.value })} /></label>
          <label className="field"><span className="field-label">Keep conversations (days)</span><input className="input" inputMode="numeric" value={c.aiRetentionDays} onChange={(e) => setC({ ...c, aiRetentionDays: e.target.value })} /></label>
          <label className="field"><span className="field-label">Reporting time zone</span><input className="input" value={c.aiTimezone} onChange={(e) => setC({ ...c, aiTimezone: e.target.value })} /></label>
          <label className="field"><span className="field-label">Fiscal year starts (month 1–12)</span><input className="input" inputMode="numeric" value={c.aiFiscalYearStart} onChange={(e) => setC({ ...c, aiFiscalYearStart: e.target.value })} /></label>
          <label className="field full"><span className="field-label">Disclaimer (shown under answers)</span><input className="input" value={c.aiDisclaimer} onChange={(e) => setC({ ...c, aiDisclaimer: e.target.value })} /></label>
        </div>
      </Panel>
      <div><button className="btn btn-primary" onClick={() => void send('PUT', '/api/admin/ai/config', c, 'Assistant settings saved')}><Save size={15} /> Save assistant settings</button></div>
    </div>
  );
}

interface InstrState { current: { version: number; text: string; author: string; createdAt: string } | null; history: { version: number; text: string; author: string; createdAt: string }[] }

export function Instructions() {
  const [data, setData] = useState<Record<'user' | 'admin', InstrState> | null>(null);
  const [surface, setSurface] = useState<'user' | 'admin'>('user');
  const [text, setText] = useState('');
  const load = () => api.get<Record<'user' | 'admin', InstrState>>('/api/admin/ai/instructions').then((d) => { setData(d); setText(d[surface].current?.text ?? ''); });
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data) setText(data[surface].current?.text ?? ''); }, [surface, data]);
  if (!data) return <Loader />;
  const cur = data[surface];
  return (
    <Panel title="Owner instructions" sub="Tone, house rules, facts and things to avoid. Appended after the fixed safety core, which always wins. Every save is a new version.">
      <div className="pay-tabs" style={{ marginBottom: 10 }}>
        {(['user', 'admin'] as const).map((s) => <button key={s} className={`pay-tab ${surface === s ? 'on' : ''}`} onClick={() => setSurface(s)}>{s === 'user' ? 'User assistant' : 'Admin agent'}</button>)}
      </div>
      <textarea className="input" rows={10} style={{ width: '100%', fontFamily: 'inherit' }} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Use British English. Always round amounts to SAR thousands unless asked. Our fiscal year closes in December. Do not discuss individual salaries." />
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <button className="btn btn-primary btn-sm" onClick={async () => { await api.send('PUT', `/api/admin/ai/instructions/${surface}`, { text }); toast('Saved as a new version'); void load(); }}><Save size={13} /> Save version</button>
        {cur.current && <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>Current: v{cur.current.version} by {cur.current.author}, {fmtWhen(cur.current.createdAt)}</span>}
      </div>
      {cur.history.length > 1 && (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="dt"><thead><tr><th>Version</th><th>By</th><th>When</th><th>Text</th><th /></tr></thead>
            <tbody>{cur.history.map((h) => <tr key={h.version}><td>v{h.version}</td><td>{h.author}</td><td className="nowrap">{fmtWhen(h.createdAt)}</td><td style={{ maxWidth: 420 }}><span className="cell-sub" style={{ whiteSpace: 'pre-wrap' }}>{h.text.slice(0, 200)}{h.text.length > 200 ? '…' : ''}</span></td>
              <td>{h.version !== cur.current?.version && <button className="btn btn-sm" onClick={async () => { await api.send('POST', `/api/admin/ai/instructions/${surface}/restore/${h.version}`); toast(`Restored v${h.version} as a new version`); void load(); }}><RotateCcw size={13} /> Restore</button>}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

interface KbDoc { id: number; title: string; fileName: string; size: number; status: string; error: string | null; pages: number | null; chunks: number | null; embedProvider: string | null; embedModel: string | null; uploadedBy: string; createdAt: string; indexedAt: string | null }

export function KnowledgeBase() {
  const [docs, setDocs] = useState<KbDoc[] | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const load = () => api.get<{ documents: KbDoc[] }>('/api/admin/ai/knowledge').then((r) => setDocs(r.documents));
  useEffect(() => {
    void load();
    const i = setInterval(() => { if (docs?.some((d) => d.status === 'queued' || d.status === 'processing')) void load(); }, 3000);
    return () => clearInterval(i);
  }, [docs?.map((d) => d.status).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const up = async (f: File) => {
    setBusy(true);
    const fd = new FormData();
    fd.append('file', f, f.name);
    fd.append('title', title);
    try { const r = await api.upload<{ documents: KbDoc[] }>('/api/admin/ai/knowledge', fd); setDocs(r.documents); setTitle(''); toast('Uploaded — indexing in the background'); } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  };
  return (
    <Panel title="Knowledge base" sub="Manuals, policies and methodology documents the assistant can search and cite (with page). Text is extracted, split and indexed by a background worker. PDF (text), Word, Excel/CSV, text; 25 MB each." flush>
      <div style={{ display: 'flex', gap: 8, padding: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field" style={{ minWidth: 240, flex: 1 }}><span className="field-label">Title (optional)</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Credit policy 2026" /></label>
        <button className="btn btn-primary" disabled={busy} onClick={() => ref.current?.click()}><UploadCloud size={15} /> {busy ? 'Uploading…' : 'Upload document'}</button>
        <input ref={ref} type="file" hidden accept=".pdf,.docx,.xlsx,.xlsm,.csv,.txt,.md" onChange={(e) => { const f = e.target.files?.[0]; if (f) void up(f); e.target.value = ''; }} />
      </div>
      {!docs ? <Loader /> : (
        <div className="table-wrap">
          <table className="dt">
            <thead><tr><th>Document</th><th>Status</th><th className="num">Pages</th><th className="num">Passages</th><th>Search</th><th>Uploaded</th><th /></tr></thead>
            <tbody>
              {!docs.length && <tr><td colSpan={7} className="muted">No documents yet.</td></tr>}
              {docs.map((d) => (
                <tr key={d.id}>
                  <td><b>{d.title}</b><span className="cell-sub">{d.fileName} · {fmtBytes(d.size)}</span></td>
                  <td>{d.status === 'ready' ? <span className="badge badge-good">Ready</span> : d.status === 'failed' ? <span className="badge badge-bad" title={d.error ?? ''}>Failed</span> : <span className="badge badge-info">{d.status}…</span>}{d.error && <span className="cell-sub">{d.error}</span>}</td>
                  <td className="num">{d.pages ?? '—'}</td>
                  <td className="num">{d.chunks ?? '—'}</td>
                  <td>{d.embedModel ? <span className="cell-sub">full-text + {d.embedProvider} {d.embedModel}</span> : d.status === 'ready' ? <span className="cell-sub">full-text (no embeddings provider)</span> : '—'}</td>
                  <td className="nowrap">{d.uploadedBy}<span className="cell-sub">{fmtWhen(d.createdAt)}</span></td>
                  <td className="nowrap">
                    <button className="icon-btn" title="Re-index" aria-label="Re-index" onClick={async () => { const r = await api.send<{ documents: KbDoc[] }>('POST', `/api/admin/ai/knowledge/${d.id}/reindex`); setDocs(r.documents); }}><RefreshCw size={14} /></button>
                    <button className="icon-btn" title="Delete" aria-label="Delete" onClick={async () => { if (confirm(`Delete ${d.title}?`)) { const r = await api.send<{ documents: KbDoc[] }>('DELETE', `/api/admin/ai/knowledge/${d.id}`); setDocs(r.documents); } }}><Trash2 size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

const VOICE_FIELDS: { key: string; label: string; help: string }[] = [
  { key: 'aiVoice_openai_realtime', label: 'OpenAI call voice', help: 'e.g. marin or cedar' },
  { key: 'aiVoice_xai_realtime', label: 'xAI call voice', help: 'e.g. Eve' },
  { key: 'aiVoice_gemini_realtime', label: 'Gemini call voice', help: 'e.g. Kore' },
  { key: 'aiVoice_gemini', label: 'Gemini read-aloud voice', help: 'e.g. Kore' },
  { key: 'aiVoice_elevenlabs_agent', label: 'ElevenLabs agent id (calls)', help: 'Create an agent in ElevenLabs with client tools named like ours and prompt overrides enabled' },
  { key: 'aiVoice_elevenlabs', label: 'ElevenLabs read-aloud voice id', help: 'Voice id from your ElevenLabs voices' },
  { key: 'aiVoice_elevenlabs_ar', label: 'ElevenLabs voice id for Arabic', help: 'Optional native voice' },
  { key: 'aiVoice_elevenlabs_ur', label: 'ElevenLabs voice id for Urdu', help: 'Optional native voice' },
  { key: 'aiVoice_elevenlabs_hi', label: 'ElevenLabs voice id for Hindi', help: 'Optional native voice' },
  { key: 'aiVoice_inworld', label: 'Inworld read-aloud voice', help: 'e.g. Ashley' },
  { key: 'aiVoice_inworld_realtime', label: 'Inworld call voice', help: 'e.g. Clive' },
  { key: 'aiVoice_deepgram', label: 'Deepgram read-aloud voice model', help: 'e.g. aura-2-thalia-en' },
  { key: 'aiVoice_deepgram_speak', label: 'Deepgram call voice model', help: 'e.g. aura-2-thalia-en' },
  { key: 'aiVoice_deepgram_think', label: 'Deepgram call LLM (JSON)', help: '{"type":"open_ai","model":"…"} — see Deepgram Voice Agent docs' },
];

export function VoiceSettings({ values, send }: { values: Record<string, string>; send: Send }) {
  const [v, setV] = useState(values);
  useEffect(() => setV(values), [values]);
  return (
    <Panel title="Voices" sub="Voices and agent ids per provider. Leave blank to use the provider default. Speech uses a native voice for the language of the text when one is set (Arabic, Urdu, Hindi).">
      <div className="form-grid">
        {VOICE_FIELDS.map((f) => <label key={f.key} className="field"><span className="field-label">{f.label}</span><input className="input" value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} placeholder={f.help} /></label>)}
      </div>
      <button className="btn btn-primary btn-sm" style={{ marginTop: 10 }} onClick={() => void send('PUT', '/api/admin/ai/voice-settings', Object.fromEntries(VOICE_FIELDS.map((f) => [f.key, v[f.key] ?? ''])), 'Voice settings saved')}><Save size={13} /> Save voices</button>
    </Panel>
  );
}

interface Mon {
  byDay: { day: string; cost: number; calls: number; errors: number }[];
  byProvider: { provider: string; cost: number; calls: number }[];
  byFeature: { feature: string; cost: number; calls: number; minutes: number }[];
  byModel: { provider: string; model: string; cost: number; calls: number; input: number; output: number }[];
  topUsers: { name: string; email: string; cost: number; calls: number }[];
  errors: { at: string; provider: string; model: string; feature: string; error: string }[];
  latency: { provider: string; feature: string; avgMs: number; maxMs: number; calls: number }[];
  liveCalls: { id: number; provider: string; model: string; startedAt: string; name: string }[];
}

export function Monitoring() {
  const [m, setM] = useState<Mon | null>(null);
  const t = useChartTokens();
  useEffect(() => { const load = () => void api.get<Mon>('/api/admin/ai/monitoring').then(setM); load(); const i = setInterval(load, 15000); return () => clearInterval(i); }, []);
  if (!m) return <Loader />;
  const usd = (n: number) => `USD ${(n ?? 0).toFixed(2)}`;
  const tbl = (head: string[], rows: (string | number)[][]) => (
    <div className="table-wrap"><table className="dt"><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.length ? rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={typeof c === 'number' ? 'num' : ''}>{c}</td>)}</tr>) : <tr><td colSpan={head.length} className="muted">Nothing yet.</td></tr>}</tbody></table></div>
  );
  return (
    <div className="grid grid-12">
      <Panel className="span-12" title="Spend per day (last 30 days)">
        {m.byDay.length ? <Chart height={220} ariaLabel="AI spend per day" option={trendOption(t, m.byDay.map((d) => d.day.slice(5)), [{ name: 'Spend (USD)', values: m.byDay.map((d) => d.cost), area: true }], { currency: 'USD' })} /> : <div className="muted">No usage yet.</div>}
      </Panel>
      <Panel className="span-6" title="This month by provider" flush>{tbl(['Provider', 'Calls', 'Spend'], m.byProvider.map((r) => [r.provider, r.calls, usd(r.cost)]))}</Panel>
      <Panel className="span-6" title="This month by feature" flush>{tbl(['Feature', 'Calls', 'Audio min', 'Spend'], m.byFeature.map((r) => [r.feature, r.calls, r.minutes ?? 0, usd(r.cost)]))}</Panel>
      <Panel className="span-6" title="By model" flush>{tbl(['Provider', 'Model', 'Calls', 'In tok.', 'Out tok.', 'Spend'], m.byModel.map((r) => [r.provider, r.model, r.calls, r.input ?? 0, r.output ?? 0, usd(r.cost)]))}</Panel>
      <Panel className="span-6" title="Top users this month" flush>{tbl(['User', 'Calls', 'Spend'], m.topUsers.map((r) => [r.name, r.calls, usd(r.cost)]))}</Panel>
      <Panel className="span-6" title="Latency today" flush>{tbl(['Provider', 'Feature', 'Calls', 'Avg ms', 'Max ms'], m.latency.map((r) => [r.provider, r.feature, r.calls, r.avgMs, r.maxMs]))}</Panel>
      <Panel className="span-6" title="Live calls" flush>{tbl(['User', 'Provider', 'Model', 'Started'], m.liveCalls.map((r) => [r.name, r.provider, r.model, fmtWhen(r.startedAt)]))}</Panel>
      <Panel className="span-12" title="Recent errors" flush>{tbl(['When', 'Provider', 'Model', 'Feature', 'Error'], m.errors.map((r) => [fmtWhen(r.at), r.provider, r.model, r.feature, r.error]))}</Panel>
    </div>
  );
}
