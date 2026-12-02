/**
 * Authentication: scrypt password hashing, opaque session tokens (only their SHA-256 is
 * stored), httpOnly cookies, role-based guards and basic login throttling.
 */
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { audit, db, getSettings, nowIso } from './db';
import { hasAnyCap, hasCap, LEGACY_PERMISSIONS, normalisePermissions, type Capability, type Permissions } from '../shared/access';

export type Role = 'admin' | 'viewer';
export interface SessionUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  mustChangePassword: boolean;
  permissions: Permissions;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: SessionUser;
  }
}

export const COOKIE = 'hfi_session';

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, saltB64, hashB64] = stored.split('$');
  if (alg !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = scryptSync(pw, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(expected, actual);
}

export function validatePasswordStrength(pw: string): string | null {
  if (typeof pw !== 'string' || pw.length < 10) return 'Password must be at least 10 characters.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Password must contain letters and numbers.';
  return null;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function createSession(userId: number): { token: string; expires: Date } {
  const token = randomBytes(32).toString('base64url');
  const hours = Number(getSettings().sessionHours) || 12;
  const expires = new Date(Date.now() + hours * 3600_000);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(token), userId, nowIso(), expires.toISOString());
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
  return { token, expires };
}

export function destroySession(token: string) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function sessionToken(req: Request): string | null {
  return readCookie(req, COOKIE);
}

export function setSessionCookie(res: Response, token: string, expires: Date) {
  const secure = process.env.COOKIE_SECURE === 'true' || (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false');
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secure ? '; Secure' : ''}`);
}

export function clearSessionCookie(res: Response) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

/** Populates req.user from the session cookie (if valid). */
export function loadUser(req: Request, _res: Response, next: NextFunction) {
  const token = sessionToken(req);
  if (token) {
    const row = db
      .prepare(
        `SELECT u.id, u.email, u.name, u.role, u.must_change_password AS mcp, u.permissions_json AS pj FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
      )
      .get(sha(token), nowIso()) as { id: number; email: string; name: string; role: Role; mcp: number; pj: string | null } | undefined;
    if (row) req.user = { id: row.id, email: row.email, name: row.name, role: row.role, mustChangePassword: !!row.mcp, permissions: parsePermissions(row.pj) };
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  next();
}

export function parsePermissions(json: string | null): Permissions {
  if (json == null) return LEGACY_PERMISSIONS;
  try {
    return normalisePermissions(JSON.parse(json));
  } catch {
    return normalisePermissions({});
  }
}

/** Requires a full administrator or the given capability. */
export function requireCap(cap: Capability) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
    if (!hasCap(req.user, cap)) return res.status(403).json({ error: 'You do not have permission for this action.' });
    next();
  };
}

/** Requires a full administrator or any administrative capability. */
export function requireAnyCap(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  if (!hasAnyCap(req.user)) return res.status(403).json({ error: 'Administrator access required.' });
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Administrator access required.' });
  next();
}

// --- Login throttling (per email+IP): 8 failures per 10 minutes.
const failures = new Map<string, number[]>();
export function isThrottled(key: string): boolean {
  const now = Date.now();
  const list = (failures.get(key) ?? []).filter((t) => now - t < 600_000);
  failures.set(key, list);
  return list.length >= 8;
}
export function recordFailure(key: string) {
  const list = failures.get(key) ?? [];
  list.push(Date.now());
  failures.set(key, list);
}
export function clearFailures(key: string) {
  failures.delete(key);
}

/** Creates the first administrator if no users exist. */
export function bootstrapAdmin(): { email: string; password: string; generated: boolean } | null {
  const count = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  if (count > 0) return null;
  const email = process.env.HULUL_ADMIN_EMAIL ?? 'admin@hulul.local';
  const envPw = process.env.HULUL_ADMIN_PASSWORD;
  const password = envPw ?? `Hulul-${randomBytes(6).toString('base64url')}9`;
  db.prepare('INSERT INTO users (email, name, role, password_hash, active, must_change_password, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(
    email, 'Platform Administrator', 'admin', hashPassword(password), !envPw || process.env.HULUL_ADMIN_MUST_CHANGE === 'true' ? 1 : 0, nowIso(),
  );
  audit(null, 'user.bootstrap', email, 'Initial administrator created');
  return { email, password, generated: !envPw };
}
