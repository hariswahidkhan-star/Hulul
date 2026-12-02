/**
 * Phase 2 — AI providers: key encryption, SSRF guard, key validation and testing, routing with fallback,
 * usage ledger, cost estimate, spend guard and alerts. Runs against a throw-away SQLite database.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

process.env.HULUL_DATA_DIR = mkdtempSync(join(tmpdir(), 'hulul-ai-'));
process.env.HULUL_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
delete process.env.ANTHROPIC_API_KEY;

type Mods = {
  db: typeof import('../src/server/db');
  secrets: typeof import('../src/server/ai/secrets');
  net: typeof import('../src/server/ai/netguard');
  keys: typeof import('../src/server/ai/keys');
  routing: typeof import('../src/server/ai/routing');
  usage: typeof import('../src/server/ai/usage');
};
let m: Mods;

beforeAll(async () => {
  m = {
    db: await import('../src/server/db'),
    secrets: await import('../src/server/ai/secrets'),
    net: await import('../src/server/ai/netguard'),
    keys: await import('../src/server/ai/keys'),
    routing: await import('../src/server/ai/routing'),
    usage: await import('../src/server/ai/usage'),
  };
  await import('../src/server/ai/store');
  m.db.db.prepare("INSERT INTO users (email, name, role, password_hash, created_at) VALUES ('a@x', 'A', 'admin', 'x', 'now'), ('u@x', 'U', 'viewer', 'x', 'now')").run();
});
afterEach(() => vi.unstubAllGlobals());

const ANTHROPIC = 'sk-ant-api03-' + 'a'.repeat(40) + 'WXYZ';
const OPENAI = 'sk-proj-' + 'b'.repeat(40) + '1234';
const setting = (k: string, v: string) => m.db.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const okFetch = () => vi.stubGlobal('fetch', vi.fn(async () => new Response('{"data":[]}', { status: 200 })));

describe('envelope encryption', () => {
  it('round-trips and never repeats a ciphertext', () => {
    const a = m.secrets.encryptSecret('secret-value', 'provider:x');
    const b = m.secrets.encryptSecret('secret-value', 'provider:x');
    expect(a.encValue).not.toEqual(b.encValue);
    expect(m.secrets.decryptSecret(a, 'provider:x')).toBe('secret-value');
  });
  it('refuses a tampered ciphertext or a ciphertext moved to another provider', () => {
    const a = m.secrets.encryptSecret('secret-value', 'provider:x');
    const buf = Buffer.from(a.encValue, 'base64');
    buf[buf.length - 1] ^= 1;
    expect(() => m.secrets.decryptSecret({ ...a, encValue: buf.toString('base64') }, 'provider:x')).toThrow();
    expect(() => m.secrets.decryptSecret(a, 'provider:y')).toThrow();
  });
});

describe('custom endpoint guard (SSRF)', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1'])('blocks %s', (ip) => {
    expect(m.net.addressBlocked(ip)).toBe(true);
  });
  it('allows public addresses', () => {
    expect(m.net.addressBlocked('8.8.8.8')).toBe(false);
    expect(m.net.addressBlocked('2606:4700:4700::1111')).toBe(false);
  });
  it.each([
    ['http://api.example.com/v1', /https/],
    ['https://user:pw@api.example.com/v1', /user name or password/],
    ['https://localhost/v1', /Local and internal/],
    ['https://metadata.google.internal/', /Local and internal/],
    ['https://169.254.169.254/latest', /private, local or metadata/],
    ['https://[::1]/v1', /private, local or metadata/],
    ['not a url', /valid URL/],
  ])('refuses %s', async (url, msg) => {
    await expect(m.net.assertSafeUrl(url)).rejects.toThrow(msg);
  });
  it('accepts a public https address', async () => {
    await expect(m.net.assertSafeUrl('https://8.8.8.8/v1')).resolves.toBeInstanceOf(URL);
  });
});

describe('provider keys', () => {
  it('validates the key shape per provider', async () => {
    await expect(m.keys.saveKey('anthropic', 'sk-something-else-entirely-1234567890', {}, 'a@x')).rejects.toThrow(/does not look like/);
    await expect(m.keys.saveKey('openai', 'short', {}, 'a@x')).rejects.toThrow(/does not look like/);
    await expect(m.keys.saveKey('openai', 'sk-with space-' + 'x'.repeat(30), {}, 'a@x')).rejects.toThrow(/spaces/);
    await expect(m.keys.saveKey('compatible', 'abcdefgh12345', { baseUrl: 'http://127.0.0.1:8080' }, 'a@x')).rejects.toThrow(/https/);
  });
  it('stores keys encrypted and exposes only the last four characters', async () => {
    const info = await m.keys.saveKey('anthropic', ANTHROPIC, {}, 'a@x');
    expect(info.last4).toBe('WXYZ');
    expect(JSON.stringify(m.keys.listKeys())).not.toContain(ANTHROPIC);
    const row = m.db.db.prepare('SELECT * FROM ai_provider_keys WHERE provider = ?').get('anthropic');
    expect(JSON.stringify(row)).not.toContain(ANTHROPIC.slice(10, 30));
    expect(m.keys.getKey('anthropic')?.key).toBe(ANTHROPIC);
  });
  it('tests a key against the provider and records the result', async () => {
    const f = vi.fn(async (_url: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${ANTHROPIC}`);
      return new Response('{}', { status: 401 });
    });
    vi.stubGlobal('fetch', f);
    const r = await m.keys.testKey('anthropic');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/refused the key/);
    expect(String(f.mock.calls[0][0])).toBe('https://api.anthropic.com/v1/models?limit=1');
    okFetch();
    expect((await m.keys.testKey('anthropic')).ok).toBe(true);
    expect(m.keys.listKeys().find((k) => k.provider === 'anthropic')?.lastTestOk).toBe(true);
  });
});

describe('routing and fallback', () => {
  it('Automatic picks the best provider that has a key', () => {
    expect(m.routing.candidates('chat').map((c) => c.provider)).toEqual(['anthropic']);
    expect(m.routing.candidates('chat')[0].model).toBe('claude-opus-5-5');
    expect(m.routing.candidates('stt')).toEqual([]);
  });
  it('uses the named provider, then the fallback, and records both attempts', async () => {
    await m.keys.saveKey('openai', OPENAI, {}, 'a@x');
    m.routing.setModel('openai', 'chat', 'test-model-x');
    m.routing.setRouting('chat', 'openai', 'anthropic', null, 'a@x');
    expect(m.routing.candidates('chat').map((c) => c.provider)).toEqual(['openai', 'anthropic']);
    const seen: string[] = [];
    const r = await m.routing.withRouting('chat', { userId: 2 }, async (c) => {
      seen.push(c.provider);
      if (c.provider === 'openai') throw Object.assign(new Error('quota exceeded'), { status: 429 });
      return { value: 'answer', usage: { inputTokens: 1000, outputTokens: 100 } };
    });
    expect(seen).toEqual(['openai', 'anthropic']);
    expect(r).toMatchObject({ value: 'answer', provider: 'anthropic' });
    const rows = m.db.db.prepare("SELECT provider, status FROM ai_usage WHERE feature = 'chat' ORDER BY id").all();
    expect(rows).toEqual([{ provider: 'openai', status: 'error' }, { provider: 'anthropic', status: 'fallback' }]);
    expect(m.usage.openAlerts().map((a) => (a as { key: string }).key)).toContain('provider:openai');
  });
  it('does not fall back on errors caused by the request itself', async () => {
    await expect(m.routing.withRouting('chat', { userId: 2 }, async (c) => {
      if (c.provider === 'openai') throw Object.assign(new Error('bad request'), { status: 400 });
      return { value: 'x' };
    })).rejects.toThrow('bad request');
  });
  it('clears the provider alert when the provider recovers', async () => {
    await m.routing.withRouting('chat', { userId: 2 }, async () => ({ value: 'ok' }));
    expect(m.usage.openAlerts().map((a) => (a as { key: string }).key)).not.toContain('provider:openai');
    m.routing.setRouting('chat', 'auto', null, null, 'a@x');
  });
  it('reports clearly when no provider can serve a feature', async () => {
    await expect(m.routing.withRouting('tts', { userId: 2 }, async () => ({ value: 1 }))).rejects.toThrow(/No AI provider is configured for read-aloud/);
  });
  it('refuses a provider that does not support the feature', () => {
    expect(() => m.routing.setRouting('stt', 'anthropic', null, null, 'a@x')).toThrow(/does not support/);
  });
});

describe('usage ledger and spend guard', () => {
  it('estimates cost from the price table (Opus 5.5: $4 in / $20 out / $0.20 cached per MTok)', () => {
    expect(m.usage.estimateCost({ feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', userId: 1, inputTokens: 1_000_000, outputTokens: 500_000, cachedTokens: 1_000_000, status: 'ok' })).toBeCloseTo(14.2, 6);
    expect(m.usage.estimateCost({ feature: 'chat', provider: 'openai', model: 'unknown', userId: 1, inputTokens: 10, status: 'ok' })).toBeNull();
  });
  it('pauses a user at their daily limit, and everyone at the platform limit, with alerts', () => {
    setting('aiUserDailyLimitUsd', '1');
    setting('aiDailyLimitUsd', '3');
    m.usage.recordUsage({ feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', userId: 2, outputTokens: 60_000, status: 'ok' }); // $1.20
    expect(() => m.usage.checkSpend(2, 'chat')).toThrow(/your AI usage limit for today/);
    expect(() => m.usage.checkSpend(1, 'chat')).not.toThrow();
    m.usage.recordUsage({ feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', userId: 1, outputTokens: 50_000, status: 'ok' }); // total $2.20 → 73 %
    m.usage.recordUsage({ feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', userId: 1, outputTokens: 5_000, status: 'ok' }); // $2.30 → 77 %
    m.usage.recordUsage({ feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', userId: 1, outputTokens: 10_000, status: 'ok' }); // $2.50 → 83 %
    expect(m.usage.openAlerts().some((a) => (a as { key: string }).key.startsWith('spend80'))).toBe(true);
    m.usage.recordUsage({ feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', userId: 1, outputTokens: 30_000, status: 'ok' }); // $3.10
    expect(() => m.usage.checkSpend(1, 'chat')).toThrow(/today’s usage limit/);
    expect(m.usage.openAlerts().some((a) => (a as { key: string }).key.startsWith('spend100'))).toBe(true);
    // Alerts notify the AI owners (no AI-owner right held → full administrators).
    const n = m.db.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = 1 AND title LIKE 'AI alert:%'").get() as { n: number };
    expect(n.n).toBeGreaterThanOrEqual(2);
  });
  it('the kill switch stops every call', () => {
    setting('aiDailyLimitUsd', '1000');
    setting('aiUserDailyLimitUsd', '1000');
    setting('aiKillSwitch', 'true');
    expect(() => m.usage.checkSpend(1, 'chat')).toThrow(/paused by the administrator/);
    setting('aiKillSwitch', 'false');
    expect(() => m.usage.checkSpend(1, 'chat')).not.toThrow();
  });
  it('limits questions per hour', () => {
    setting('aiUserHourlyMessages', '2');
    const now = new Date().toISOString();
    m.db.db.prepare("INSERT INTO audit_log (at, user_email, action) VALUES (?, 'u@x', 'ai.chat'), (?, 'u@x', 'ai.voice')").run(now, now);
    setting('aiUserDailyLimitUsd', '1000');
    expect(() => m.usage.checkSpend(2, 'chat', { countQuestion: true })).toThrow(/2 questions per hour/);
    expect(() => m.usage.checkSpend(2, 'chat')).not.toThrow();
  });
});

describe('platform key change', () => {
  it('treats an undecryptable key as missing and alerts, without throwing', async () => {
    const row = m.db.db.prepare("SELECT enc_value FROM ai_provider_keys WHERE provider = 'openai'").get() as { enc_value: string };
    const bad = Buffer.from(row.enc_value, 'base64');
    bad[20] ^= 0xff;
    m.db.db.prepare("UPDATE ai_provider_keys SET enc_value = ? WHERE provider = 'openai'").run(bad.toString('base64'));
    expect(m.keys.getKey('openai')).toBeNull();
    expect(m.keys.configuredProviders()).not.toContain('openai');
    expect(m.keys.listKeys().find((k) => k.provider === 'openai')?.readable).toBe(false);
    expect(m.usage.openAlerts().map((a) => (a as { key: string }).key)).toContain('undecryptable:openai');
    await m.keys.saveKey('openai', OPENAI, {}, 'a@x');
    expect(m.keys.getKey('openai')?.key).toBe(OPENAI);
    expect(m.usage.openAlerts().map((a) => (a as { key: string }).key)).not.toContain('undecryptable:openai');
  });
});
