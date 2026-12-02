/**
 * Guard for owner-entered provider base URLs (OpenAI-compatible endpoints): https only, no credentials in the URL,
 * and the host must resolve only to public addresses — loopback, private, link-local, CGNAT, multicast and cloud
 * metadata addresses are refused. Checked when the URL is saved AND again before every call (DNS can change).
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const BLOCKED_NAMES = /^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata\.google\.internal|metadata)$/i;

function v4Blocked(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

function v6Blocked(ip: string): boolean {
  const x = ip.toLowerCase();
  if (x === '::' || x === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
  if (mapped) return v4Blocked(mapped[1]);
  return /^(fc|fd)/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2001:db8');
}

export function addressBlocked(ip: string): boolean {
  const v = isIP(ip);
  return v === 4 ? v4Blocked(ip) : v === 6 ? v6Blocked(ip) : true;
}

/** Throws a readable error when the URL may not be called. */
export async function assertSafeUrl(raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('The address is not a valid URL.');
  }
  if (u.protocol !== 'https:') throw new Error('Only https:// addresses are allowed.');
  if (u.username || u.password) throw new Error('The address must not contain a user name or password — put the key in the key field.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_NAMES.test(host)) throw new Error('Local and internal host names are not allowed.');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true }).catch(() => { throw new Error(`The host "${host}" could not be resolved.`); });
  if (!addrs.length || addrs.some((a) => addressBlocked(a.address))) throw new Error('The address points to a private, local or metadata network and is not allowed.');
  return u;
}
