/**
 * AI owner administration: provider keys, routing, models, prices, limits, alerts and a usage summary.
 * Every route requires the "AI owner" right (or, while nobody holds it, a full administrator).
 * Keys are write-only from the browser's point of view: no response ever contains a key.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { audit, db, getSettings } from '../db';
import { deleteKey, listKeys, saveKey, testKey } from '../ai/keys';
import { getProvider, PROVIDERS, type Feature, type ProviderId } from '../ai/providers';
import { candidates, FEATURES, getRouting, modelFor, setModel, setRouting } from '../ai/routing';
import { keyFingerprint, secretsAvailable } from '../ai/secrets';
import { reportingDay } from '../ai/store';
import { aiOwnerIds, clearAlert, limits, openAlerts, spendToday } from '../ai/usage';
import multer from 'multer';
import { AI_BOOLEAN_KEYS, AI_DEFAULTS, aiConfig, type AiConfigKey } from '../ai/config';
import { currentInstructions, INSTR_SURFACES, instructionHistory, restoreInstructions, saveInstructions, type InstrSurface } from '../ai/instructions';
import { addKbDoc, KbError, listKbDocs, reindexKbDoc, removeKbDoc } from '../ai/knowledge';
import { activeCalls } from '../ai/voice';

export const aiAdmin = Router();

/** AI owner = holder of the ai_owner right; while nobody holds it, full administrators. */
export function isAiOwner(u: NonNullable<Request['user']>): boolean {
  if (u.permissions.capabilities.includes('ai_owner')) return true;
  return u.role === 'admin' && aiOwnerIds().includes(u.id);
}

aiAdmin.use((req: Request, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  if (!isAiOwner(req.user)) return res.status(403).json({ error: 'Only the AI owner can manage AI providers and spend.' });
  next();
});

const h = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isProvider = (p: unknown): p is ProviderId => PROVIDERS.some((x) => x.id === p);
const isFeature = (f: unknown): f is Feature => FEATURES.some((x) => x.id === f);

function overview() {
  const keys = listKeys();
  const routing = getRouting();
  const day = reportingDay();
  const byProvider = db.prepare(`SELECT provider, feature, COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cached_tokens) AS cached,
      SUM(audio_seconds) AS audio, ROUND(SUM(COALESCE(cost_usd,0)), 4) AS cost, SUM(status = 'error') AS errors, SUM(cost_usd IS NULL AND status != 'error') AS unpriced
    FROM ai_usage WHERE day = ? GROUP BY provider, feature ORDER BY cost DESC`).all(day);
  const month = db.prepare(`SELECT ROUND(SUM(COALESCE(cost_usd,0)), 4) AS cost, COUNT(*) AS calls FROM ai_usage WHERE substr(day,1,7) = ?`).get(day.slice(0, 7));
  return {
    secrets: { available: secretsAvailable(), fingerprint: keyFingerprint() },
    providers: PROVIDERS.map((p) => ({
      id: p.id, label: p.label, features: p.features, keyHint: p.keyHint, needsBaseUrl: !!p.needsBaseUrl, docs: p.docs, keysPage: p.keysPage,
      envKey: !!(p.envVar && process.env[p.envVar]),
      key: keys.find((k) => k.provider === p.id) ?? null,
      models: Object.fromEntries(p.features.map((f) => [f, modelFor(p.id, f)])),
    })),
    features: FEATURES,
    routing: routing.map((r) => ({ ...r, active: candidates(r.feature).map((c) => `${getProvider(c.provider).label} · ${c.model}`) })),
    limits: { ...limits(), spentToday: spendToday(), day },
    month,
    usageToday: byProvider,
    prices: db.prepare('SELECT provider, model, input_per_mtok AS inputPerMtok, output_per_mtok AS outputPerMtok, cached_per_mtok AS cachedPerMtok, audio_per_minute AS audioPerMinute, per_million_chars AS perMillionChars, source, updated_by AS updatedBy, updated_at AS updatedAt FROM ai_prices ORDER BY provider, model').all(),
    alerts: openAlerts(),
    settings: { aiEnabled: getSettings().aiEnabled !== 'false' },
    config: aiConfig(),
    voiceSettings: Object.fromEntries(Object.entries(getSettings()).filter(([k]) => k.startsWith('aiVoice_'))),
  };
}

/** Monitoring: spend by day / provider / feature / model, top users, errors, latency, live calls. */
function monitoring() {
  const day = reportingDay();
  const since30 = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  return {
    byDay: db.prepare(`SELECT day, ROUND(SUM(COALESCE(cost_usd,0)),4) AS cost, COUNT(*) AS calls, SUM(status='error') AS errors FROM ai_usage WHERE day >= ? GROUP BY day ORDER BY day`).all(since30),
    byProvider: db.prepare(`SELECT provider, ROUND(SUM(COALESCE(cost_usd,0)),4) AS cost, COUNT(*) AS calls FROM ai_usage WHERE substr(day,1,7) = ? GROUP BY provider ORDER BY cost DESC`).all(day.slice(0, 7)),
    byFeature: db.prepare(`SELECT feature, ROUND(SUM(COALESCE(cost_usd,0)),4) AS cost, COUNT(*) AS calls, ROUND(SUM(audio_seconds)/60,1) AS minutes FROM ai_usage WHERE substr(day,1,7) = ? GROUP BY feature ORDER BY cost DESC`).all(day.slice(0, 7)),
    byModel: db.prepare(`SELECT provider, model, ROUND(SUM(COALESCE(cost_usd,0)),4) AS cost, COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output FROM ai_usage WHERE substr(day,1,7) = ? GROUP BY provider, model ORDER BY cost DESC`).all(day.slice(0, 7)),
    topUsers: db.prepare(`SELECT u.name, u.email, ROUND(SUM(COALESCE(a.cost_usd,0)),4) AS cost, COUNT(*) AS calls FROM ai_usage a JOIN users u ON u.id = a.user_id WHERE substr(a.day,1,7) = ? GROUP BY a.user_id ORDER BY cost DESC LIMIT 10`).all(day.slice(0, 7)),
    errors: db.prepare(`SELECT at, provider, model, feature, error FROM ai_usage WHERE status = 'error' ORDER BY id DESC LIMIT 25`).all(),
    latency: db.prepare(`SELECT provider, feature, ROUND(AVG(latency_ms)) AS avgMs, MAX(latency_ms) AS maxMs, COUNT(*) AS calls FROM ai_usage WHERE day = ? AND latency_ms IS NOT NULL AND status != 'error' GROUP BY provider, feature`).all(day),
    liveCalls: activeCalls(),
  };
}

aiAdmin.get('/', (_req, res) => res.json(overview()));

aiAdmin.put('/keys/:provider', h(async (req, res) => {
  const p = req.params.provider;
  if (!isProvider(p)) return res.status(404).json({ error: 'Unknown provider.' });
  const key = typeof req.body?.key === 'string' ? req.body.key : '';
  try {
    await saveKey(p, key, { baseUrl: str(req.body?.baseUrl, 500) || null, label: str(req.body?.label, 80) || null }, req.user!.email);
  } catch (e) {
    return res.status(400).json({ error: (e as Error).message });
  }
  audit(req.user!.email, 'ai.key-saved', p, 'key replaced (value not logged)');
  const t = await testKey(p);
  res.json({ ...overview(), test: t });
}));

aiAdmin.post('/keys/:provider/test', h(async (req, res) => {
  const p = req.params.provider;
  if (!isProvider(p)) return res.status(404).json({ error: 'Unknown provider.' });
  const t = await testKey(p);
  audit(req.user!.email, 'ai.key-tested', p, t.ok ? 'ok' : t.message);
  res.json({ ...overview(), test: t });
}));

aiAdmin.delete('/keys/:provider', (req, res) => {
  const p = req.params.provider;
  if (!isProvider(p)) return res.status(404).json({ error: 'Unknown provider.' });
  deleteKey(p);
  clearAlert(`provider:${p}`);
  audit(req.user!.email, 'ai.key-deleted', p);
  res.json(overview());
});

aiAdmin.put('/routing/:feature', (req, res) => {
  const f = req.params.feature;
  if (!isFeature(f)) return res.status(404).json({ error: 'Unknown feature.' });
  const provider = req.body?.provider === 'auto' ? 'auto' : req.body?.provider;
  const fallback = req.body?.fallback || null;
  if (provider !== 'auto' && !isProvider(provider)) return res.status(400).json({ error: 'Unknown provider.' });
  if (fallback && !isProvider(fallback)) return res.status(400).json({ error: 'Unknown fallback provider.' });
  try {
    setRouting(f, provider, fallback, str(req.body?.model, 120) || null, req.user!.email);
  } catch (e) {
    return res.status(400).json({ error: (e as Error).message });
  }
  audit(req.user!.email, 'ai.routing', f, `${provider}${fallback ? ` → ${fallback}` : ''}${req.body?.model ? ` (${str(req.body.model, 120)})` : ''}`);
  res.json(overview());
});

aiAdmin.put('/models/:provider/:feature', (req, res) => {
  const { provider: p, feature: f } = req.params;
  if (!isProvider(p) || !isFeature(f) || !getProvider(p).features.includes(f)) return res.status(404).json({ error: 'Unknown provider or feature.' });
  const model = str(req.body?.model, 120);
  if (model && !/^[\w.:/@-]+$/.test(model)) return res.status(400).json({ error: 'The model name contains characters that are not allowed.' });
  setModel(p, f, model || null);
  audit(req.user!.email, 'ai.model', `${p}/${f}`, model || '(default)');
  res.json(overview());
});

aiAdmin.put('/prices', (req, res) => {
  const provider = req.body?.provider;
  const model = str(req.body?.model, 120);
  if (!isProvider(provider) || !model) return res.status(400).json({ error: 'Provider and model are required.' });
  const n = (v: unknown) => (v === '' || v == null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : NaN);
  const vals = ['inputPerMtok', 'outputPerMtok', 'cachedPerMtok', 'audioPerMinute', 'perMillionChars'].map((k) => n(req.body?.[k]));
  if (vals.some((v) => Number.isNaN(v))) return res.status(400).json({ error: 'Prices must be non-negative numbers.' });
  if (req.body?.remove) db.prepare('DELETE FROM ai_prices WHERE provider = ? AND model = ?').run(provider, model);
  else db.prepare(`INSERT INTO ai_prices (provider, model, input_per_mtok, output_per_mtok, cached_per_mtok, audio_per_minute, per_million_chars, source, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(provider, model) DO UPDATE SET input_per_mtok = excluded.input_per_mtok, output_per_mtok = excluded.output_per_mtok, cached_per_mtok = excluded.cached_per_mtok,
        audio_per_minute = excluded.audio_per_minute, per_million_chars = excluded.per_million_chars, source = excluded.source, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(provider, model, ...vals, str(req.body?.source, 300) || null, req.user!.email);
  audit(req.user!.email, 'ai.price', `${provider}/${model}`, req.body?.remove ? 'removed' : vals.join(' / '));
  res.json(overview());
});

aiAdmin.put('/limits', (req, res) => {
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const body = req.body ?? {};
  for (const [k, max] of [['aiDailyLimitUsd', 100000], ['aiUserDailyLimitUsd', 100000], ['aiUserHourlyMessages', 10000]] as const) {
    if (body[k] == null) continue;
    const v = Number(body[k]);
    if (!Number.isFinite(v) || v < 0 || v > max) return res.status(400).json({ error: `${k} must be a number between 0 and ${max}.` });
    set.run(k, String(v));
  }
  if (body.aiKillSwitch != null) set.run('aiKillSwitch', body.aiKillSwitch === true || body.aiKillSwitch === 'true' ? 'true' : 'false');
  audit(req.user!.email, 'ai.limits', undefined, JSON.stringify(body).slice(0, 300));
  res.json(overview());
});

aiAdmin.post('/alerts/:id/clear', (req, res) => {
  db.prepare("UPDATE ai_alerts SET cleared_at = datetime('now') WHERE id = ?").run(Number(req.params.id));
  audit(req.user!.email, 'ai.alert-cleared', req.params.id);
  res.json(overview());
});

// ------------------------------------------------------------------ switches, instructions, knowledge base, voice, monitoring

aiAdmin.get('/monitoring', (_req, res) => res.json(monitoring()));

aiAdmin.put('/config', (req, res) => {
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const body = (req.body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(AI_DEFAULTS) as AiConfigKey[]) {
    if (body[k] == null) continue;
    let v = String(body[k]).trim();
    if (AI_BOOLEAN_KEYS.includes(k)) v = v === 'false' ? 'false' : 'true';
    if (k === 'aiCallMaxMinutes') v = String(Math.min(60, Math.max(1, Number(v) || 15)));
    if (k === 'aiRetentionDays') v = String(Math.min(3650, Math.max(1, Number(v) || 90)));
    if (k === 'aiFiscalYearStart') v = String(Math.min(12, Math.max(1, Number(v) || 1))).padStart(2, '0');
    if (k === 'aiTimezone') { try { new Intl.DateTimeFormat('en', { timeZone: v }); } catch { return res.status(400).json({ error: 'Unknown time zone.' }); } }
    if (k === 'aiDisclaimer') v = v.slice(0, 300);
    set.run(k, v);
  }
  audit(req.user!.email, 'ai.config', undefined, Object.keys(body).join(', '));
  res.json(overview());
});

const VOICE_KEY = /^aiVoice_(openai|xai|gemini|elevenlabs|deepgram|inworld)(_(realtime|agent|think|speak|tts|en|ar|ur|hi))?$/;
aiAdmin.put('/voice-settings', (req, res) => {
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries((req.body ?? {}) as Record<string, unknown>)) {
    if (!VOICE_KEY.test(k)) return res.status(400).json({ error: `Unknown voice setting ${k}.` });
    set.run(k, String(v ?? '').trim().slice(0, 300));
  }
  audit(req.user!.email, 'ai.voice-settings', undefined, Object.keys(req.body ?? {}).join(', '));
  res.json(overview());
});

aiAdmin.get('/instructions', (_req, res) => res.json(Object.fromEntries(INSTR_SURFACES.map((s) => [s, { current: currentInstructions(s), history: instructionHistory(s) }]))));
aiAdmin.put('/instructions/:surface', (req, res) => {
  const s = req.params.surface as InstrSurface;
  if (!INSTR_SURFACES.includes(s)) return res.status(404).json({ error: 'Unknown surface.' });
  const v = saveInstructions(s, typeof req.body?.text === 'string' ? req.body.text : '', req.user!.email);
  audit(req.user!.email, 'ai.instructions', s, `version ${v}`);
  res.json({ version: v });
});
aiAdmin.post('/instructions/:surface/restore/:version', (req, res) => {
  const s = req.params.surface as InstrSurface;
  if (!INSTR_SURFACES.includes(s)) return res.status(404).json({ error: 'Unknown surface.' });
  try {
    const v = restoreInstructions(s, Number(req.params.version), req.user!.email);
    audit(req.user!.email, 'ai.instructions-restore', s, `version ${req.params.version} → ${v}`);
    res.json({ version: v });
  } catch (e) {
    res.status(404).json({ error: (e as Error).message });
  }
});

const kbUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 26 * 1024 * 1024, files: 1 } });
aiAdmin.get('/knowledge', (_req, res) => res.json({ documents: listKbDocs() }));
aiAdmin.post('/knowledge', kbUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file.' });
  try {
    addKbDoc(str(req.body?.title, 200), Buffer.from(req.file.originalname, 'latin1').toString('utf8'), req.file.buffer, req.user!.email);
    res.status(201).json({ documents: listKbDocs() });
  } catch (e) {
    if (e instanceof KbError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});
aiAdmin.post('/knowledge/:id/reindex', (req, res) => {
  reindexKbDoc(Number(req.params.id));
  res.json({ documents: listKbDocs() });
});
aiAdmin.delete('/knowledge/:id', (req, res) => {
  try {
    removeKbDoc(Number(req.params.id), req.user!.email);
    res.json({ documents: listKbDocs() });
  } catch (e) {
    if (e instanceof KbError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});
