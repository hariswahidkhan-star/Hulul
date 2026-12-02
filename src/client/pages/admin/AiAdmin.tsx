import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ExternalLink, KeyRound, Plug, Power, RefreshCw, Save, Trash2, XCircle } from 'lucide-react';
import { api } from '../../lib/api';
import { Alert, Loader, Modal, Panel, Toggle, toast } from '../../components/ui';
import { fmtWhen } from './DataSources';
import { AssistantSettings, Instructions, KnowledgeBase, Monitoring, VoiceSettings } from './AiAdminMore';

type Feature = 'chat' | 'explain' | 'stt' | 'tts' | 'realtime' | 'embeddings';
interface KeyInfo { readable?: boolean; label: string | null; last4: string; baseUrl: string | null; updatedBy: string; updatedAt: string; lastTestAt: string | null; lastTestOk: boolean | null; lastTestMessage: string | null }
interface ProviderView { id: string; label: string; features: Feature[]; keyHint: string; needsBaseUrl: boolean; docs: string; keysPage: string; envKey: boolean; key: KeyInfo | null; models: Record<string, string | null> }
interface Route { feature: Feature; provider: string; fallback: string | null; model: string | null; updatedBy: string | null; updatedAt: string | null; active: string[] }
interface Price { provider: string; model: string; inputPerMtok: number | null; outputPerMtok: number | null; cachedPerMtok: number | null; audioPerMinute: number | null; perMillionChars: number | null; source: string | null; updatedBy: string | null; updatedAt: string | null }
interface Overview {
  secrets: { available: boolean; fingerprint: string | null };
  providers: ProviderView[];
  features: { id: Feature; label: string; description: string }[];
  routing: Route[];
  limits: { killSwitch: boolean; platformDailyUsd: number; userDailyUsd: number; userHourlyMessages: number; spentToday: number; day: string };
  month: { cost: number | null; calls: number };
  usageToday: { provider: string; feature: string; calls: number; input: number; output: number; cached: number; audio: number; cost: number; errors: number; unpriced: number }[];
  prices: Price[];
  alerts: { id: number; key: string; level: string; message: string; openedAt: string; count: number }[];
  config: Record<string, string>;
  voiceSettings: Record<string, string>;
}

type Tab = 'providers' | 'routing' | 'spend' | 'assistant' | 'instructions' | 'knowledge' | 'voice' | 'monitoring';
const TABS: [Tab, string][] = [['providers', 'Providers & keys'], ['routing', 'Routing & models'], ['spend', 'Limits, prices & usage'], ['monitoring', 'Monitoring'], ['assistant', 'Assistant settings'], ['instructions', 'Instructions'], ['knowledge', 'Knowledge base'], ['voice', 'Voices']];
const usd = (n: number | null | undefined) => `USD ${(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function AiAdmin() {
  const [o, setO] = useState<Overview | null>(null);
  const [tab, setTab] = useState<Tab>('providers');
  const [keyFor, setKeyFor] = useState<ProviderView | null>(null);
  useEffect(() => void api.get<Overview>('/api/admin/ai').then(setO).catch((e) => toast((e as Error).message, true)), []);
  if (!o) return <Loader />;
  const send = async (method: 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown, ok = 'Saved') => {
    try {
      const r = await api.send<Overview & { test?: { ok: boolean; message: string } }>(method, url, body);
      setO(r);
      if (r.test) toast(r.test.ok ? `Connection works — ${r.test.message}` : `Test failed — ${r.test.message}`, !r.test.ok);
      else toast(ok);
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    }
  };
  const withKey = o.providers.filter((p) => p.key || p.envKey);
  const pct = o.limits.platformDailyUsd ? Math.min(100, (o.limits.spentToday / o.limits.platformDailyUsd) * 100) : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration · AI owner</div>
          <h1 className="page-title">AI providers &amp; spend</h1>
          <div className="page-sub">Provider keys (encrypted, never shown again), which provider each feature uses, daily limits and costs.</div>
        </div>
        <div className="head-actions">
          <button className={`btn ${o.limits.killSwitch ? 'btn-export' : 'btn-danger'}`} onClick={() => void send('PUT', '/api/admin/ai/limits', { aiKillSwitch: !o.limits.killSwitch }, o.limits.killSwitch ? 'Assistant resumed' : 'Assistant paused')}>
            <Power size={15} /> {o.limits.killSwitch ? 'Resume assistant' : 'Pause assistant (kill switch)'}
          </button>
        </div>
      </div>

      {!o.secrets.available && <Alert kind="bad">The server has no platform encryption key (<code>HULUL_SECRETS_KEY</code>), so provider keys cannot be stored. Set it in the host environment and keep a copy outside the host.</Alert>}
      {o.alerts.map((a) => (
        <Alert key={a.id} kind={a.level === 'critical' ? 'bad' : 'warn'}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <span><b>{a.message}</b> <span className="quiet">· since {fmtWhen(a.openedAt)}{a.count > 1 ? ` · ${a.count}×` : ''}</span></span>
            <button className="btn btn-sm" onClick={() => void send('POST', `/api/admin/ai/alerts/${a.id}/clear`, undefined, 'Alert cleared')}>Dismiss</button>
          </div>
        </Alert>
      ))}

      <div className="grid grid-kpi" style={{ margin: '16px 0' }}>
        <div className="panel kpi"><div className="kpi-label"><Plug size={14} /> Providers with a key</div><div className="kpi-value">{withKey.length}<span className="unit">of {o.providers.length}</span></div></div>
        <div className="panel kpi"><div className="kpi-label">Spend today ({o.limits.day})</div><div className="kpi-value">{usd(o.limits.spentToday)}</div><div className="ai-meter" aria-label={`${Math.round(pct)} % of the daily limit`}><span style={{ width: `${pct}%`, background: pct >= 100 ? 'var(--critical)' : pct >= 80 ? 'var(--warning-mark)' : 'var(--accent)' }} /></div><div className="kpi-foot">limit {usd(o.limits.platformDailyUsd)}</div></div>
        <div className="panel kpi"><div className="kpi-label">This month</div><div className="kpi-value">{usd(o.month.cost)}</div><div className="kpi-foot">{o.month.calls} model calls</div></div>
        <div className="panel kpi"><div className="kpi-label">Platform key</div><div className="kpi-value" style={{ fontSize: 18 }}>{o.secrets.fingerprint ? <code>{o.secrets.fingerprint}</code> : '—'}</div><div className="kpi-foot">Fingerprint — compare with your off-host backup</div></div>
      </div>

      <div className="pay-tabs" role="tablist" style={{ marginBottom: 12 }}>
        {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={`pay-tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
      </div>

      {tab === 'providers' && (
        <div className="ai-prov-grid">
          {o.providers.map((p) => (
            <Panel key={p.id} title={p.label} sub={p.features.map((f) => o.features.find((x) => x.id === f)?.label).join(' · ')} actions={<a className="icon-btn" href={p.docs} target="_blank" rel="noopener noreferrer" title="Provider documentation"><ExternalLink size={15} /></a>}>
              {p.key ? (
                <div className="ai-key">
                  <div><KeyRound size={14} /> <code>••••{p.key.last4}</code>{p.key.baseUrl && <span className="cell-sub">{p.key.baseUrl}</span>}</div>
                  {p.key.readable === false && <div className="ai-test bad"><XCircle size={14} /> Cannot be decrypted with the current platform key — paste the key again.</div>}
                  <div className="quiet" style={{ fontSize: 12 }}>Saved by {p.key.updatedBy} · {fmtWhen(p.key.updatedAt)}</div>
                  {p.key.lastTestAt && <div className={p.key.lastTestOk ? 'ai-test ok' : 'ai-test bad'}>{p.key.lastTestOk ? <CheckCircle2 size={14} /> : <XCircle size={14} />} {p.key.lastTestMessage} <span className="quiet">· {fmtWhen(p.key.lastTestAt)}</span></div>}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                    <button className="btn btn-sm" onClick={() => void send('POST', `/api/admin/ai/keys/${p.id}/test`)}><RefreshCw size={13} /> Test connection</button>
                    <button className="btn btn-sm" onClick={() => setKeyFor(p)}>Replace key</button>
                    <button className="btn btn-sm btn-danger" onClick={() => { if (confirm(`Delete the ${p.label} key? Features using it fall back to another provider.`)) void send('DELETE', `/api/admin/ai/keys/${p.id}`, undefined, 'Key deleted'); }}><Trash2 size={13} /> Delete</button>
                  </div>
                </div>
              ) : (
                <div className="ai-key">
                  <div className="muted" style={{ fontSize: 13 }}>{p.envKey ? 'Using the key from the server environment (legacy). Add it here to manage it on this page.' : 'No key.'}</div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                    <button className="btn btn-sm btn-primary" disabled={!o.secrets.available} onClick={() => setKeyFor(p)}><KeyRound size={13} /> Add key</button>
                    <a className="btn btn-sm btn-ghost" href={p.keysPage} target="_blank" rel="noopener noreferrer">Get a key <ExternalLink size={12} /></a>
                  </div>
                </div>
              )}
            </Panel>
          ))}
        </div>
      )}

      {tab === 'routing' && (
        <Panel flush title="Which provider each feature uses" sub="Automatic picks the best provider that has a key. If the chosen provider fails (quota, outage, refused key) the fallback is used and an alert is raised.">
          <div className="table-wrap">
            <table className="dt">
              <thead><tr><th>Feature</th><th>Provider</th><th>Fallback</th><th>Model (blank = provider default)</th><th>Effective order</th></tr></thead>
              <tbody>
                {o.routing.map((r) => <RouteRow key={r.feature} r={r} o={o} onSave={(b) => send('PUT', `/api/admin/ai/routing/${r.feature}`, b, 'Routing saved')} />)}
              </tbody>
            </table>
          </div>
          <div className="quiet" style={{ fontSize: 12, padding: '10px 14px' }}>Chat: Anthropic, OpenAI, xAI, Gemini, OpenAI-compatible. Dictation: OpenAI, ElevenLabs, Deepgram. Read-aloud: ElevenLabs, Inworld, Gemini, Deepgram (OpenAI’s speech models shut down on 2027-01-06). Live calls: OpenAI, xAI, Gemini, ElevenLabs, Deepgram, Inworld. Document search: OpenAI, Gemini, OpenAI-compatible. Without a provider, dictation and read-aloud use the browser.</div>
        </Panel>
      )}

      {tab === 'spend' && <Spend o={o} send={send} />}
      {tab === 'assistant' && <AssistantSettings config={o.config} send={send} />}
      {tab === 'instructions' && <Instructions />}
      {tab === 'knowledge' && <KnowledgeBase />}
      {tab === 'voice' && <VoiceSettings values={o.voiceSettings} send={send} />}
      {tab === 'monitoring' && <Monitoring />}

      {keyFor && <KeyModal p={keyFor} onClose={() => setKeyFor(null)} onSave={async (b) => { if (await send('PUT', `/api/admin/ai/keys/${keyFor.id}`, b)) setKeyFor(null); }} />}
    </>
  );
}

function RouteRow({ r, o, onSave }: { r: Route; o: Overview; onSave: (b: object) => Promise<boolean> }) {
  const [p, setP] = useState(r.provider);
  const [fb, setFb] = useState(r.fallback ?? '');
  const [m, setM] = useState(r.model ?? '');
  const able = o.providers.filter((x) => x.features.includes(r.feature));
  const dirty = p !== r.provider || fb !== (r.fallback ?? '') || m !== (r.model ?? '');
  const f = o.features.find((x) => x.id === r.feature)!;
  return (
    <tr>
      <td><b>{f.label}</b><span className="cell-sub">{f.description}</span></td>
      <td><select className="select" value={p} onChange={(e) => setP(e.target.value)} aria-label={`${f.label} provider`}><option value="auto">Automatic</option>{able.map((x) => <option key={x.id} value={x.id}>{x.label}{x.key || x.envKey ? '' : ' (no key)'}</option>)}</select></td>
      <td><select className="select" value={fb} onChange={(e) => setFb(e.target.value)} aria-label={`${f.label} fallback`}><option value="">None</option>{able.map((x) => <option key={x.id} value={x.id}>{x.label}{x.key || x.envKey ? '' : ' (no key)'}</option>)}</select></td>
      <td><input className="input" value={m} onChange={(e) => setM(e.target.value)} placeholder={p !== 'auto' ? o.providers.find((x) => x.id === p)?.models[r.feature] ?? '' : ''} disabled={p === 'auto'} aria-label={`${f.label} model`} />
        {dirty && <button className="btn btn-sm btn-primary" style={{ marginTop: 6 }} onClick={() => void onSave({ provider: p, fallback: fb || null, model: m })}><Save size={13} /> Save</button>}</td>
      <td>{r.active.length ? <ol className="ai-order">{r.active.map((a) => <li key={a}>{a}</li>)}</ol> : <span className="badge badge-warn"><AlertTriangle size={12} /> No provider with a key</span>}</td>
    </tr>
  );
}

function KeyModal({ p, onClose, onSave }: { p: ProviderView; onClose: () => void; onSave: (b: object) => Promise<void> }) {
  const [key, setKey] = useState('');
  const [base, setBase] = useState(p.key?.baseUrl ?? '');
  const [label, setLabel] = useState(p.key?.label ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title={`${p.key ? 'Replace' : 'Add'} ${p.label} key`} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!key.trim() || busy || (p.needsBaseUrl && !base.trim())} onClick={async () => { setBusy(true); await onSave({ key, baseUrl: base, label }); setBusy(false); }}>{busy ? 'Saving and testing…' : 'Save and test'}</button></>}>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>The key is encrypted on the server and never shown again — only its last four characters. Expected format: {p.keyHint}.</p>
      {p.needsBaseUrl && <label className="field"><span className="field-label">Base URL (https)</span><input className="input" value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://api.example.com/v1" /></label>}
      <label className="field"><span className="field-label">API key</span><input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></label>
      <label className="field"><span className="field-label">Label (optional)</span><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Finance workspace key" /></label>
    </Modal>
  );
}

function Spend({ o, send }: { o: Overview; send: (m: 'PUT', u: string, b: unknown, ok?: string) => Promise<boolean> }) {
  const [l, setL] = useState({ aiDailyLimitUsd: String(o.limits.platformDailyUsd), aiUserDailyLimitUsd: String(o.limits.userDailyUsd), aiUserHourlyMessages: String(o.limits.userHourlyMessages) });
  const [np, setNp] = useState({ provider: o.providers[0].id, model: '', inputPerMtok: '', outputPerMtok: '', cachedPerMtok: '', audioPerMinute: '', perMillionChars: '', source: '' });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Panel title="Daily limits" sub="Checked before every model call. Alerts at 80 % and 100 % of the platform limit. Limits reset at midnight Riyadh time.">
        <div className="form-grid">
          <label className="field"><span className="field-label">Platform limit per day (USD)</span><input className="input" inputMode="decimal" value={l.aiDailyLimitUsd} onChange={(e) => setL({ ...l, aiDailyLimitUsd: e.target.value })} /></label>
          <label className="field"><span className="field-label">Per-user limit per day (USD)</span><input className="input" inputMode="decimal" value={l.aiUserDailyLimitUsd} onChange={(e) => setL({ ...l, aiUserDailyLimitUsd: e.target.value })} /></label>
          <label className="field"><span className="field-label">Questions per user per hour</span><input className="input" inputMode="numeric" value={l.aiUserHourlyMessages} onChange={(e) => setL({ ...l, aiUserHourlyMessages: e.target.value })} /></label>
        </div>
        <button className="btn btn-primary btn-sm" style={{ marginTop: 10 }} onClick={() => void send('PUT', '/api/admin/ai/limits', l, 'Limits saved')}><Save size={13} /> Save limits</button>
      </Panel>
      <Panel flush title="Usage today" sub="Estimated cost from the price table. Calls without a price are counted but not costed.">
        <div className="table-wrap">
          <table className="dt">
            <thead><tr><th>Provider</th><th>Feature</th><th className="num">Calls</th><th className="num">Input tok.</th><th className="num">Output tok.</th><th className="num">Cached</th><th className="num">Audio s</th><th className="num">Errors</th><th className="num">Cost</th></tr></thead>
            <tbody>
              {!o.usageToday.length && <tr><td colSpan={9} className="muted">No AI calls today.</td></tr>}
              {o.usageToday.map((u, i) => <tr key={i}><td>{o.providers.find((p) => p.id === u.provider)?.label ?? u.provider}</td><td>{u.feature}</td><td className="num">{u.calls}</td><td className="num">{(u.input ?? 0).toLocaleString()}</td><td className="num">{(u.output ?? 0).toLocaleString()}</td><td className="num">{(u.cached ?? 0).toLocaleString()}</td><td className="num">{Math.round(u.audio ?? 0)}</td><td className="num">{u.errors}</td><td className="num">{usd(u.cost)}{u.unpriced > 0 && <span className="cell-sub">{u.unpriced} unpriced</span>}</td></tr>)}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel flush title="Price table" sub="USD list prices used for cost estimates. Check them against each provider’s pricing page.">
        <div className="table-wrap">
          <table className="dt">
            <thead><tr><th>Provider</th><th>Model</th><th className="num">Input / MTok</th><th className="num">Output / MTok</th><th className="num">Cached / MTok</th><th className="num">Audio / min</th><th className="num">Per M chars</th><th>Source</th><th /></tr></thead>
            <tbody>
              {o.prices.map((p) => <tr key={p.provider + p.model}><td>{p.provider}</td><td><code>{p.model}</code></td><td className="num">{p.inputPerMtok ?? '—'}</td><td className="num">{p.outputPerMtok ?? '—'}</td><td className="num">{p.cachedPerMtok ?? '—'}</td><td className="num">{p.audioPerMinute ?? '—'}</td><td className="num">{p.perMillionChars ?? '—'}</td><td>{p.source ? <a href={p.source} target="_blank" rel="noopener noreferrer">link</a> : '—'}<span className="cell-sub">{p.updatedBy}</span></td><td><button className="icon-btn" aria-label="Remove price" onClick={() => void send('PUT', '/api/admin/ai/prices', { provider: p.provider, model: p.model, remove: true }, 'Price removed')}><Trash2 size={14} /></button></td></tr>)}
              <tr>
                <td><select className="select" value={np.provider} onChange={(e) => setNp({ ...np, provider: e.target.value })} aria-label="Provider">{o.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></td>
                <td><input className="input" value={np.model} onChange={(e) => setNp({ ...np, model: e.target.value })} placeholder="model id" aria-label="Model" /></td>
                {(['inputPerMtok', 'outputPerMtok', 'cachedPerMtok', 'audioPerMinute', 'perMillionChars'] as const).map((k) => <td key={k}><input className="input" style={{ width: 80 }} inputMode="decimal" value={np[k]} onChange={(e) => setNp({ ...np, [k]: e.target.value })} aria-label={k} /></td>)}
                <td><input className="input" value={np.source} onChange={(e) => setNp({ ...np, source: e.target.value })} placeholder="pricing page URL" aria-label="Source" /></td>
                <td><button className="btn btn-sm btn-primary" disabled={!np.model.trim()} onClick={async () => { if (await send('PUT', '/api/admin/ai/prices', np, 'Price saved')) setNp({ ...np, model: '', inputPerMtok: '', outputPerMtok: '', cachedPerMtok: '', audioPerMinute: '', perMillionChars: '', source: '' }); }}>Add</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

export { Toggle };
