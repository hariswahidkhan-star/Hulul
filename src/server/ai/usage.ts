/**
 * Usage ledger, spend guard and alerts.
 *  - Every model call is recorded (feature, provider, model, tokens, audio, latency, status, user, estimated cost).
 *  - Before every call `checkSpend` refuses when the kill switch is on or today's platform / per-user spend
 *    (estimated from the price table) has reached its limit; alerts are raised at 80 % and 100 %.
 *  - Provider errors open an alert per provider; the next successful call clears it.
 * AI owners are notified in the platform when an alert opens.
 */
import { db, getSettings, nowIso } from '../db';
import { notify } from '../notify';
import { reportingDay } from './store';

export type UsageStatus = 'ok' | 'error' | 'fallback' | 'limited';

export interface UsageRecord {
  feature: string;
  surface?: 'user' | 'admin' | 'public';
  provider: string;
  model: string;
  userId: number | null;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  audioSeconds?: number;
  characters?: number;
  latencyMs?: number;
  status: UsageStatus;
  error?: string;
}

interface Price { input_per_mtok: number | null; output_per_mtok: number | null; cached_per_mtok: number | null; audio_per_minute: number | null; per_million_chars: number | null }

export function estimateCost(r: UsageRecord): number | null {
  const p = db.prepare('SELECT * FROM ai_prices WHERE provider = ? AND model = ?').get(r.provider, r.model) as Price | undefined;
  if (!p) return null;
  let c = 0;
  let known = false;
  const add = (qty: number | undefined, rate: number | null, per: number) => {
    if (!qty) return;
    if (rate == null) return;
    known = true;
    c += (qty / per) * rate;
  };
  add(r.inputTokens, p.input_per_mtok, 1e6);
  add(r.outputTokens, p.output_per_mtok, 1e6);
  add(r.cachedTokens, p.cached_per_mtok ?? p.input_per_mtok, 1e6);
  add(r.audioSeconds, p.audio_per_minute, 60);
  add(r.characters, p.per_million_chars, 1e6);
  return known ? Math.round(c * 1e6) / 1e6 : null;
}

export function recordUsage(r: UsageRecord): void {
  const cost = estimateCost(r);
  db.prepare(`INSERT INTO ai_usage (at, day, feature, surface, provider, model, user_id, input_tokens, output_tokens, cached_tokens, audio_seconds, characters, latency_ms, status, error, cost_usd)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    nowIso(), reportingDay(), r.feature, r.surface ?? 'user', r.provider, r.model, r.userId, r.inputTokens ?? 0, r.outputTokens ?? 0, r.cachedTokens ?? 0,
    r.audioSeconds ?? 0, r.characters ?? 0, r.latencyMs ?? null, r.status, r.error?.slice(0, 300) ?? null, cost,
  );
  if (r.status === 'ok' || r.status === 'fallback') clearAlert(`provider:${r.provider}`);
  if (cost) checkThresholds();
}

// ------------------------------------------------------------------ limits

const num = (v: string | undefined, d: number) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

export function limits() {
  const s = getSettings();
  return {
    killSwitch: s.aiKillSwitch === 'true',
    platformDailyUsd: num(s.aiDailyLimitUsd, 50),
    userDailyUsd: num(s.aiUserDailyLimitUsd, 5),
    userHourlyMessages: num(s.aiUserHourlyMessages, 60),
  };
}

export function spendToday(userId?: number): number {
  const day = reportingDay();
  const r = (userId == null
    ? db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS c FROM ai_usage WHERE day = ?').get(day)
    : db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS c FROM ai_usage WHERE day = ? AND user_id = ?').get(day, userId)) as { c: number };
  return r.c;
}

export class SpendLimited extends Error {
  constructor(message: string, public readonly scope: 'kill' | 'platform' | 'user' | 'rate') { super(message); }
}

/** Called BEFORE every model call. Throws SpendLimited with a polite message. */
export function checkSpend(userId: number | null, _feature: string, opts: { countQuestion?: boolean } = {}): void {
  const l = limits();
  if (l.killSwitch) throw new SpendLimited('The AI assistant is paused by the administrator.', 'kill');
  if (spendToday() >= l.platformDailyUsd) throw new SpendLimited('The AI assistant has reached today’s usage limit and is paused until tomorrow.', 'platform');
  if (userId != null) {
    if (spendToday(userId) >= l.userDailyUsd) throw new SpendLimited('You have reached your AI usage limit for today. It resets tomorrow.', 'user');
    // Questions asked (one audit entry per question; a question can make several model calls).
    const since = new Date(Date.now() - 3600_000).toISOString();
    const n = opts.countQuestion
      ? (db.prepare("SELECT COUNT(*) AS n FROM audit_log a JOIN users u ON u.email = a.user_email WHERE u.id = ? AND a.at >= ? AND a.action IN ('ai.chat', 'ai.voice')").get(userId, since) as { n: number }).n
      : 0;
    if (opts.countQuestion && n >= l.userHourlyMessages) throw new SpendLimited(`You have reached the limit of ${l.userHourlyMessages} questions per hour. Please try again later.`, 'rate');
  }
}

// ------------------------------------------------------------------ alerts

/** Users to alert: holders of the AI owner right, or the full administrators when nobody holds it yet. */
export function aiOwnerIds(): number[] {
  const rows = db.prepare('SELECT id, role, permissions_json AS pj FROM users WHERE active = 1').all() as { id: number; role: string; pj: string | null }[];
  const owners = rows.filter((r) => r.pj && ((JSON.parse(r.pj) as { capabilities?: string[] }).capabilities ?? []).includes('ai_owner')).map((r) => r.id);
  return owners.length ? owners : rows.filter((r) => r.role === 'admin').map((r) => r.id);
}

export function raiseAlert(key: string, level: 'warning' | 'critical', message: string): void {
  const open = db.prepare('SELECT id FROM ai_alerts WHERE key = ? AND cleared_at IS NULL').get(key) as { id: number } | undefined;
  if (open) {
    db.prepare('UPDATE ai_alerts SET count = count + 1, message = ? WHERE id = ?').run(message, open.id);
    return;
  }
  db.prepare('INSERT INTO ai_alerts (key, level, message, opened_at) VALUES (?, ?, ?, ?)').run(key, level, message, nowIso());
  notify(aiOwnerIds(), null, { title: `AI alert: ${message}`, link: '/admin/ai' });
}

export function clearAlert(key: string): void {
  db.prepare('UPDATE ai_alerts SET cleared_at = ? WHERE key = ? AND cleared_at IS NULL').run(nowIso(), key);
}

export function openAlerts() {
  return db.prepare('SELECT id, key, level, message, opened_at AS openedAt, count FROM ai_alerts WHERE cleared_at IS NULL ORDER BY id DESC').all();
}

function checkThresholds() {
  const l = limits();
  const day = reportingDay();
  const spent = spendToday();
  if (spent >= l.platformDailyUsd) raiseAlert(`spend100:${day}`, 'critical', `Daily AI spend limit reached (USD ${spent.toFixed(2)} of ${l.platformDailyUsd}). The assistant is paused until tomorrow.`);
  else if (spent >= 0.8 * l.platformDailyUsd) raiseAlert(`spend80:${day}`, 'warning', `AI spend is at ${Math.round((spent / l.platformDailyUsd) * 100)} % of today’s limit (USD ${spent.toFixed(2)} of ${l.platformDailyUsd}).`);
  // Error-rate spike: more than half of the last 20 calls failed.
  const recent = db.prepare('SELECT status FROM ai_usage ORDER BY id DESC LIMIT 20').all() as { status: string }[];
  if (recent.length >= 10 && recent.filter((r) => r.status === 'error').length > recent.length / 2) raiseAlert('error-rate', 'critical', 'More than half of the recent AI calls failed.');
  else clearAlert('error-rate');
}

export function providerFailed(provider: string, error: string): void {
  raiseAlert(`provider:${provider}`, 'critical', `${provider} is failing: ${error.slice(0, 160)}`);
}
