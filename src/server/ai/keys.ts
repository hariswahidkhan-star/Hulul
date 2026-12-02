/**
 * Provider keys: validated, encrypted at rest, never logged and never returned to a browser — the API only exposes
 * "••••last4", who changed it and when, and the last test result.
 */
import { db, nowIso } from '../db';
import { assertSafeUrl } from './netguard';
import { getProvider, PROVIDERS, type ProviderId } from './providers';
import { decryptSecret, encryptSecret } from './secrets';
import { clearAlert, raiseAlert } from './usage';

export interface KeyInfo {
  provider: ProviderId;
  label: string | null;
  last4: string;
  baseUrl: string | null;
  updatedBy: string;
  updatedAt: string;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  readable?: boolean;
}

interface Row {
  provider: ProviderId; enc_dek: string; enc_value: string; last4: string; base_url: string | null; label: string | null; updated_by: string; updated_at: string;
  last_test_at: string | null; last_test_ok: number | null; last_test_message: string | null;
}

const toInfo = (r: Row): KeyInfo => ({
  provider: r.provider, label: r.label, last4: r.last4, baseUrl: r.base_url, updatedBy: r.updated_by, updatedAt: r.updated_at,
  lastTestAt: r.last_test_at, lastTestOk: r.last_test_ok == null ? null : !!r.last_test_ok, lastTestMessage: r.last_test_message,
});

export function listKeys(): KeyInfo[] {
  return (db.prepare('SELECT * FROM ai_provider_keys').all() as unknown as Row[]).map((r) => ({ ...toInfo(r), readable: keyReadable(r.provider) }));
}

export const hasKey = (p: ProviderId) => !!db.prepare('SELECT 1 FROM ai_provider_keys WHERE provider = ?').get(p);

/** True when the stored key can be decrypted with the current platform key. */
export function keyReadable(p: ProviderId): boolean {
  const r = db.prepare('SELECT * FROM ai_provider_keys WHERE provider = ?').get(p) as Row | undefined;
  if (!r) return false;
  try { decryptSecret({ encDek: r.enc_dek, encValue: r.enc_value }, `provider:${p}`); return true; } catch { return false; }
}

/** The provider key, decrypted for a server-side call only. Falls back to the legacy environment variable. */
export function getKey(p: ProviderId): { key: string; baseUrl: string | null } | null {
  const r = db.prepare('SELECT * FROM ai_provider_keys WHERE provider = ?').get(p) as Row | undefined;
  if (r) {
    try {
      return { key: decryptSecret({ encDek: r.enc_dek, encValue: r.enc_value }, `provider:${p}`), baseUrl: r.base_url };
    } catch {
      // Platform key changed or missing (e.g. database restored without HULUL_SECRETS_KEY): the key is unusable
      // until it is pasted again. Never let this break the rest of the platform.
      raiseAlert(`undecryptable:${p}`, 'critical', `The stored ${getProvider(p).label} key cannot be decrypted with the current platform key. Paste the key again.`);
      const env = getProvider(p).envVar;
      return env && process.env[env] ? { key: process.env[env]!, baseUrl: null } : null;
    }
  }
  const env = getProvider(p).envVar;
  if (env && process.env[env]) return { key: process.env[env]!, baseUrl: null };
  return null;
}

/** Providers with a usable key (stored, or the legacy environment variable). */
export function configuredProviders(): ProviderId[] {
  return PROVIDERS.filter((p) => (hasKey(p.id) && keyReadable(p.id)) || !!(p.envVar && process.env[p.envVar])).map((p) => p.id);
}

export async function saveKey(p: ProviderId, rawKey: string, opts: { baseUrl?: string | null; label?: string | null }, user: string): Promise<KeyInfo> {
  const def = getProvider(p);
  const key = rawKey.trim();
  if (/\s/.test(key)) throw new Error('The key must not contain spaces or line breaks.');
  if (!def.keyPattern.test(key)) throw new Error(`This does not look like a ${def.label} key (${def.keyHint}).`);
  let baseUrl: string | null = null;
  if (def.needsBaseUrl) {
    if (!opts.baseUrl) throw new Error('Enter the base URL of the endpoint.');
    baseUrl = (await assertSafeUrl(opts.baseUrl)).toString().replace(/\/+$/, '');
  }
  const sealed = encryptSecret(key, `provider:${p}`);
  db.prepare(`INSERT INTO ai_provider_keys (provider, enc_dek, enc_value, last4, base_url, label, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET enc_dek = excluded.enc_dek, enc_value = excluded.enc_value, last4 = excluded.last4, base_url = excluded.base_url,
      label = excluded.label, updated_by = excluded.updated_by, updated_at = excluded.updated_at, last_test_at = NULL, last_test_ok = NULL, last_test_message = NULL`)
    .run(p, sealed.encDek, sealed.encValue, key.slice(-4), baseUrl, opts.label?.slice(0, 80) || null, user, nowIso());
  clearAlert(`undecryptable:${p}`);
  return listKeys().find((k) => k.provider === p)!;
}

export function deleteKey(p: ProviderId): boolean {
  return db.prepare('DELETE FROM ai_provider_keys WHERE provider = ?').run(p).changes > 0;
}

/** Calls the provider's cheapest read-only endpoint with the stored key and records the result. */
export async function testKey(p: ProviderId): Promise<{ ok: boolean; message: string }> {
  const k = getKey(p);
  if (!k) return { ok: false, message: 'No key stored.' };
  const def = getProvider(p);
  let result: { ok: boolean; message: string };
  try {
    if (k.baseUrl) await assertSafeUrl(k.baseUrl);
    result = await def.test(k.key, k.baseUrl);
  } catch (e) {
    result = { ok: false, message: (e as Error).name === 'TimeoutError' ? 'The provider did not answer in time.' : `Could not reach the provider: ${(e as Error).message}` };
  }
  db.prepare('UPDATE ai_provider_keys SET last_test_at = ?, last_test_ok = ?, last_test_message = ? WHERE provider = ?').run(nowIso(), result.ok ? 1 : 0, result.message.slice(0, 300), p);
  return result;
}
