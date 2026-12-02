/**
 * Per-feature routing: each feature is "Automatic" or a named provider, with a fallback provider. Automatic picks
 * the best provider that has a key, in the preference order below. `withRouting` runs a call on the first
 * candidate and falls back on provider failures (quota, outage, refused key), recording each attempt in the usage
 * ledger and raising / clearing provider alerts. Model names are settings (ai_routing.model / ai_models), never
 * constants in logic — the defaults in the provider registry are only seeds.
 */
import { db, nowIso } from '../db';
import { configuredProviders, getKey } from './keys';
import { getProvider, PROVIDERS, type Feature, type ProviderId } from './providers';
import { checkSpend, providerFailed, recordUsage } from './usage';

export const FEATURES: { id: Feature; label: string; description: string }[] = [
  { id: 'chat', label: 'Chat', description: 'Questions and answers in the assistant panel, with data tools.' },
  { id: 'explain', label: 'Explainer / long answers', description: 'Long explanations and reports.' },
  { id: 'stt', label: 'Dictation (speech-to-text)', description: 'Microphone → text.' },
  { id: 'tts', label: 'Read-aloud (text-to-speech)', description: 'Answer → speech.' },
  { id: 'realtime', label: 'Live voice calls', description: 'Two-way spoken conversation.' },
  { id: 'embeddings', label: 'Document search (embeddings)', description: 'Knowledge-base search.' },
];

/** Preference order for "Automatic". */
const AUTO: Record<Feature, ProviderId[]> = {
  chat: ['anthropic', 'openai', 'gemini', 'xai', 'compatible'],
  explain: ['anthropic', 'openai', 'gemini', 'xai', 'compatible'],
  stt: ['openai', 'deepgram', 'elevenlabs', 'gemini'],
  tts: ['elevenlabs', 'openai', 'inworld', 'deepgram', 'gemini'],
  realtime: ['openai', 'gemini', 'xai', 'elevenlabs', 'deepgram', 'inworld'],
  embeddings: ['openai', 'gemini', 'compatible'],
};

export interface Route { feature: Feature; provider: ProviderId | 'auto'; fallback: ProviderId | null; model: string | null; updatedBy: string | null; updatedAt: string | null }

export function getRouting(): Route[] {
  const rows = db.prepare('SELECT feature, provider, fallback, model, updated_by AS updatedBy, updated_at AS updatedAt FROM ai_routing').all() as unknown as Route[];
  return FEATURES.map((f) => rows.find((r) => r.feature === f.id) ?? { feature: f.id, provider: 'auto', fallback: null, model: null, updatedBy: null, updatedAt: null });
}

export function setRouting(feature: Feature, provider: ProviderId | 'auto', fallback: ProviderId | null, model: string | null, user: string) {
  if (!FEATURES.some((f) => f.id === feature)) throw new Error('Unknown feature.');
  for (const p of [provider, fallback]) if (p && p !== 'auto' && !getProvider(p as ProviderId).features.includes(feature)) throw new Error(`${getProvider(p as ProviderId).label} does not support ${feature}.`);
  db.prepare(`INSERT INTO ai_routing (feature, provider, fallback, model, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(feature) DO UPDATE SET provider = excluded.provider, fallback = excluded.fallback, model = excluded.model, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(feature, provider, fallback, model?.trim() || null, user, nowIso());
}

/** Model for a provider/feature: owner override → per-provider setting → registry default. */
export function modelFor(provider: ProviderId, feature: Feature, routeModel?: string | null): string | null {
  if (routeModel) return routeModel;
  const r = db.prepare('SELECT model FROM ai_models WHERE provider = ? AND feature = ?').get(provider, feature) as { model: string } | undefined;
  return r?.model ?? getProvider(provider).defaultModels[feature] ?? null;
}

export function setModel(provider: ProviderId, feature: Feature, model: string | null) {
  if (!model?.trim()) db.prepare('DELETE FROM ai_models WHERE provider = ? AND feature = ?').run(provider, feature);
  else db.prepare('INSERT INTO ai_models (provider, feature, model) VALUES (?, ?, ?) ON CONFLICT(provider, feature) DO UPDATE SET model = excluded.model').run(provider, feature, model.trim());
}

export interface Candidate { provider: ProviderId; model: string }

/** Ordered providers to try for a feature (only those with a key and a model). */
export function candidates(feature: Feature): Candidate[] {
  const r = getRouting().find((x) => x.feature === feature)!;
  const have = new Set(configuredProviders());
  const order: ProviderId[] = [];
  if (r.provider === 'auto') order.push(...AUTO[feature]);
  else order.push(r.provider);
  if (r.fallback) order.push(r.fallback);
  if (r.provider !== 'auto') order.push(...AUTO[feature]); // last resort: any other provider with a key
  const out: Candidate[] = [];
  for (const p of order) {
    if (!have.has(p) || out.some((c) => c.provider === p) || !getProvider(p).features.includes(feature)) continue;
    const model = modelFor(p, feature, r.provider === p ? r.model : null);
    if (model) out.push({ provider: p, model });
  }
  return out;
}

export class NoProvider extends Error {
  constructor(feature: Feature) { super(`No AI provider is configured for ${FEATURES.find((f) => f.id === feature)?.label.toLowerCase() ?? feature}. An AI owner must add a provider key.`); }
}

/** Errors that should move on to the next provider (quota, rate limit, outage, refused key, network). */
export function isProviderFailure(e: unknown): boolean {
  const status = (e as { status?: number }).status;
  if (status === 400 || status === 404 || status === 413 || status === 422) return false; // our request — another provider would fail too
  return true;
}

export interface CallResult<T> { value: T; usage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number; audioSeconds?: number; characters?: number } }

/**
 * Run `fn` with the routed provider, falling back on provider failures. Spend is checked before the first call.
 * Usage is recorded per attempt (status ok / fallback / error).
 */
export async function withRouting<T>(
  feature: Feature,
  ctx: { userId: number | null; surface?: 'user' | 'admin' | 'public' },
  fn: (c: Candidate & { key: string; baseUrl: string | null }) => Promise<CallResult<T>>,
): Promise<{ value: T; provider: ProviderId; model: string }> {
  checkSpend(ctx.userId, feature);
  const list = candidates(feature);
  if (!list.length) throw new NoProvider(feature);
  let lastErr: unknown = null;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const k = getKey(c.provider);
    if (!k) continue;
    const t0 = Date.now();
    try {
      const r = await fn({ ...c, key: k.key, baseUrl: k.baseUrl });
      recordUsage({ feature, surface: ctx.surface, provider: c.provider, model: c.model, userId: ctx.userId, ...r.usage, latencyMs: Date.now() - t0, status: i > 0 ? 'fallback' : 'ok' });
      return { value: r.value, provider: c.provider, model: c.model };
    } catch (e) {
      lastErr = e;
      const msg = (e as Error).message ?? String(e);
      recordUsage({ feature, surface: ctx.surface, provider: c.provider, model: c.model, userId: ctx.userId, latencyMs: Date.now() - t0, status: 'error', error: msg });
      if (!isProviderFailure(e)) throw e;
      providerFailed(c.provider, msg);
    }
  }
  throw lastErr ?? new NoProvider(feature);
}

export const providerList = () => PROVIDERS;
