/**
 * Envelope encryption for AI provider keys (AES-256-GCM).
 *
 *   platform key (KEK)  — HULUL_SECRETS_KEY: 32 random bytes, base64. Lives in the host's secret store (Render
 *                         environment) and MUST also be backed up outside the host by the owner; without it the
 *                         stored keys cannot be decrypted (they would have to be pasted again).
 *   data key (DEK)      — random 32 bytes per stored secret, encrypted with the KEK.
 *   value               — encrypted with the DEK.
 *
 * Every ciphertext carries a 12-byte random nonce and the GCM tag; the secret's identity (provider id) is bound as
 * additional authenticated data so a ciphertext cannot be swapped onto another provider's row.
 * Outside production, a development key is generated in the data directory so the feature works locally.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from '../db';

export class SecretsKeyMissing extends Error {
  constructor() {
    super('HULUL_SECRETS_KEY is not set on the server, so AI provider keys cannot be stored. Set it (32 random bytes, base64) in the host environment and keep a copy outside the host.');
  }
}

let kek: Buffer | null | undefined;

function loadKek(): Buffer | null {
  if (kek !== undefined) return kek;
  const env = process.env.HULUL_SECRETS_KEY;
  if (env) {
    const b = Buffer.from(env, 'base64');
    // 32 random bytes in base64 are used directly; any other secret string (e.g. a host-generated value)
    // is stretched to 32 bytes with SHA-256. It must be long enough to be a real secret.
    if (b.length === 32) return (kek = b);
    if (env.length < 32) throw new Error('HULUL_SECRETS_KEY is too short: use at least 32 random characters (preferably 32 random bytes in base64).');
    return (kek = createHash('sha256').update(env, 'utf8').digest());
  }
  if (process.env.NODE_ENV === 'production') return (kek = null);
  const file = join(DATA_DIR, 'dev-secrets.key');
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 });
    console.warn('[secrets] HULUL_SECRETS_KEY not set — generated a development key in the data directory (not for production).');
  }
  return (kek = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64'));
}

export const secretsAvailable = () => !!loadKek();

/** Short fingerprint of the platform key, shown to the owner so they can check their backup matches. */
export function keyFingerprint(): string | null {
  const k = loadKek();
  return k ? createHash('sha256').update(k).digest('hex').slice(0, 12) : null;
}

function seal(key: Buffer, plain: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

function open(key: Buffer, sealed: string, aad: string): Buffer {
  const b = Buffer.from(sealed, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

export interface Sealed { encDek: string; encValue: string }

export function encryptSecret(value: string, aad: string): Sealed {
  const k = loadKek();
  if (!k) throw new SecretsKeyMissing();
  const dek = randomBytes(32);
  try {
    return { encDek: seal(k, dek, `dek:${aad}`), encValue: seal(dek, Buffer.from(value, 'utf8'), `val:${aad}`) };
  } finally {
    dek.fill(0);
  }
}

export function decryptSecret(s: Sealed, aad: string): string {
  const k = loadKek();
  if (!k) throw new SecretsKeyMissing();
  const dek = open(k, s.encDek, `dek:${aad}`);
  try {
    return open(dek, s.encValue, `val:${aad}`).toString('utf8');
  } finally {
    dek.fill(0);
  }
}
