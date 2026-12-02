/**
 * Data gateway: the assistant reads data ONLY by calling the platform's own GET routes with the signed-in
 * person's own session, so every existing rule applies unchanged (dashboard access levels, summary redaction,
 * payment-request visibility, admin rights). There is no superuser path.
 *
 *  - Allowlist of read routes (GET only), split into user routes and admin routes (admin agent only).
 *  - Never download/binary routes (files, exports, source workbooks).
 *  - Paths are validated strictly: no "..", backslashes, percent-encoding, double slashes or unknown query keys.
 *  - Secret-looking fields and IP addresses are removed from every result; results are capped and paged.
 * Calls go to this same server over loopback with the user's session cookie.
 */
import { gunzipSync } from 'node:zlib';
import { COOKIE } from '../auth';

let BASE = '';
export const setGatewayBase = (url: string) => { BASE = url.replace(/\/+$/, ''); };
export const gatewayBase = () => BASE;

export type Surface = 'user' | 'admin';

export interface Caller {
  /** Raw session token of the signed-in person (from their own cookie). */
  token: string;
  surface: Surface;
}

interface RouteRule { pattern: RegExp; surface: Surface; query: string[]; describe: string }

const MODULE = '(ap-aging|ar-aging|financial-kpis|cash-flow|unbilled-revenue|projects-poc)';

export const ROUTES: RouteRule[] = [
  { pattern: /^\/api\/platform$/, surface: 'user', query: [], describe: 'Dashboards you can open, with your access level and the live data version.' },
  { pattern: new RegExp(`^/api/modules/${MODULE}/data$`), surface: 'user', query: [], describe: 'Published dataset of a dashboard (as your access level allows).' },
  { pattern: new RegExp(`^/api/modules/${MODULE}/validation$`), surface: 'user', query: [], describe: 'Validation report of a dashboard’s published data.' },
  { pattern: /^\/api\/issues\/mine$/, surface: 'user', query: [], describe: 'Data issues assigned to you.' },
  { pattern: /^\/api\/payments$/, surface: 'user', query: [], describe: 'Payment requests you may see (your own, or all for finance reviewers).' },
  { pattern: /^\/api\/payments\/\d{1,9}$/, surface: 'user', query: [], describe: 'One payment request with its files list and timeline.' },
  { pattern: /^\/api\/notifications$/, surface: 'user', query: [], describe: 'Your notifications.' },
  { pattern: /^\/api\/people$/, surface: 'user', query: [], describe: 'Names of platform users (for assigning and mentioning).' },
  // Admin agent only — each still enforces the caller's own admin rights.
  { pattern: /^\/api\/admin\/overview$/, surface: 'admin', query: [], describe: 'Control centre overview.' },
  { pattern: /^\/api\/admin\/consistency$/, surface: 'admin', query: [], describe: 'Cross-dashboard consistency checks.' },
  { pattern: /^\/api\/admin\/issues$/, surface: 'admin', query: [], describe: 'Data issues register.' },
  { pattern: /^\/api\/admin\/datasets$/, surface: 'admin', query: ['module'], describe: 'Dataset versions.' },
  { pattern: /^\/api\/admin\/datasets\/\d{1,9}$/, surface: 'admin', query: [], describe: 'One dataset version with its validation report.' },
  { pattern: /^\/api\/admin\/dashboards$/, surface: 'admin', query: [], describe: 'Dashboard configuration.' },
  { pattern: /^\/api\/admin\/users$/, surface: 'admin', query: [], describe: 'Users and their access (within your rights).' },
  { pattern: /^\/api\/admin\/audit$/, surface: 'admin', query: ['q', 'limit'], describe: 'Audit log.' },
  { pattern: /^\/api\/admin\/settings$/, surface: 'admin', query: [], describe: 'Platform settings.' },
  { pattern: /^\/api\/admin\/ai$/, surface: 'admin', query: [], describe: 'AI providers, routing, spend (AI owner only).' },
];

export class GatewayError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

/** Validate a requested path against the allowlist. Returns the normalised path + query string. */
export function checkPath(raw: string, surface: Surface): { path: string; query: URLSearchParams; rule: RouteRule } {
  if (typeof raw !== 'string' || raw.length > 300) throw new GatewayError('Invalid path.', 400);
  // Reject anything that could be decoded or normalised into another route.
  if (/[\\%\u0000-\u001f\s#]|\.\.|\/\/|\/\.\/|\/$/.test(raw.split('?')[0]) || !raw.startsWith('/api/')) throw new GatewayError('This path is not allowed.', 403);
  const u = new URL(raw, 'http://gateway.invalid');
  if (u.pathname !== raw.split('?')[0]) throw new GatewayError('This path is not allowed.', 403);
  const rule = ROUTES.find((r) => r.pattern.test(u.pathname) && (r.surface === 'user' || surface === 'admin'));
  if (!rule) throw new GatewayError('This path is not on the assistant’s list of readable pages.', 403);
  for (const k of u.searchParams.keys()) if (!rule.query.includes(k)) throw new GatewayError(`Query parameter "${k}" is not allowed here.`, 403);
  return { path: u.pathname, query: u.searchParams, rule };
}

const SECRET_KEY = /pass(word|wd)?|hash|token|secret|api[_-]?key|^enc_|otp|totp|pin$|cookie|session|webhook|private|signature|credential/i;
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi;

/** Remove secret-looking fields and IP addresses everywhere in a result. */
export function redactSecrets(v: unknown): unknown {
  if (typeof v === 'string') return v.replace(IP, '[ip removed]');
  if (Array.isArray(v)) return v.map(redactSecrets);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = SECRET_KEY.test(k) ? '[removed]' : redactSecrets(x);
    return o;
  }
  return v;
}

async function call(caller: Caller, path: string, query: URLSearchParams): Promise<Response> {
  if (!BASE) throw new GatewayError('Data gateway not ready.', 503);
  const qs = query.toString();
  const res = await fetch(`${BASE}${path}${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    headers: { Cookie: `${COOKIE}=${encodeURIComponent(caller.token)}`, 'X-Hulul-Gateway': caller.surface, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not JSON */ }
    throw new GatewayError(msg, res.status);
  }
  return res;
}

export const PAGE_CHARS = 24_000;

/** Read an allowlisted route as text for the model (redacted, capped, paged). */
export async function readJson(caller: Caller, rawPath: string, page = 1): Promise<{ text: string; page: number; pages: number }> {
  const { path, query, rule } = checkPath(rawPath, caller.surface);
  if (/\/data$/.test(path)) throw new GatewayError('Use the dashboard tool for dashboard figures.', 400);
  const res = await call(caller, path, query);
  const body = redactSecrets(await res.json());
  const text = JSON.stringify(body);
  const pages = Math.max(1, Math.ceil(text.length / PAGE_CHARS));
  const p = Math.min(Math.max(1, Math.floor(page)), pages);
  void rule;
  return { text: text.slice((p - 1) * PAGE_CHARS, p * PAGE_CHARS), page: p, pages };
}

/** Dashboard dataset exactly as the browser receives it for this person (redaction and 403 applied by the route). */
export async function readDataset<T>(caller: Caller, moduleId: string): Promise<{ data: T; access: 'summary' | 'detail' | 'export'; meta: { id: number; version: number; fileName: string; periodLabel: string | null; publishedAt: string | null; validationStatus: string } }> {
  const { path } = checkPath(`/api/modules/${moduleId}/data`, 'user');
  const res = await call(caller, path, new URLSearchParams());
  const buf = Buffer.from(await res.arrayBuffer());
  // fetch normally decompresses; tolerate a raw gzip body too.
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return {
    data: JSON.parse(text) as T,
    access: (res.headers.get('X-Access-Level') ?? 'summary') as 'summary',
    meta: JSON.parse(decodeURIComponent(res.headers.get('X-Dataset-Meta') ?? '%7B%7D')),
  };
}

/** Dashboards visible to this person (from their own /api/platform). */
export async function readPlatform(caller: Caller): Promise<{ dashboards: { moduleId: string; title: string; shortTitle: string; access: 'summary' | 'detail' | 'export'; enabled: boolean; dataset: { version: number; periodLabel: string | null; validationStatus: string } | null }[]; user: { id: number; name: string; role: string; permissions: { capabilities: string[] } }; settings: Record<string, string> }> {
  const res = await call(caller, '/api/platform', new URLSearchParams());
  return res.json() as never;
}
