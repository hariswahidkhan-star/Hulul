/**
 * Content-Security-Policy for the app's pages. connect-src lists only this site plus the voice hosts of the
 * live-voice providers that are actually configured (the browser talks to them directly during a call);
 * media-src allows blob: for played-back audio.
 */
import { realtimeProviders } from './voice';
import type { ProviderId } from './providers';

const VOICE_HOSTS: Partial<Record<ProviderId, string[]>> = {
  openai: ['https://api.openai.com'],
  xai: ['wss://api.x.ai'],
  gemini: ['wss://generativelanguage.googleapis.com'],
  elevenlabs: ['wss://api.elevenlabs.io', 'wss://api.us.elevenlabs.io', 'wss://api.eu.residency.elevenlabs.io'],
  deepgram: ['wss://agent.deepgram.com'],
  inworld: ['wss://api.inworld.ai'],
};

let cache: { at: number; value: string } | null = null;

export function pageCsp(): string {
  if (cache && Date.now() - cache.at < 30_000) return cache.value;
  let hosts: string[] = [];
  try { hosts = realtimeProviders().flatMap((p) => VOICE_HOSTS[p] ?? []); } catch { /* database not ready */ }
  const value = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${hosts.join(' ')}`.trim(),
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
  cache = { at: Date.now(), value };
  return value;
}
