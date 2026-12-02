/**
 * Live two-way voice calls behind ONE contract (`createSession`), for every provider that supports them.
 * The server mints a short-lived browser credential (ephemeral token / client secret / signed URL / session token);
 * the provider's long-lived key never reaches the browser. The browser connects directly and sends the `setup`
 * message, if any. Tools in calls are read-only (writes are refused in voice: "type it in the chat") and are executed
 * here, as the signed-in person, through the same tools as the chat. Calls have a server-enforced maximum length,
 * per-user limits and are recorded in the usage ledger per minute.
 *
 * Protocol details from each provider's documentation (read 2026-12-02):
 *  OpenAI Realtime  — https://developers.openai.com/api/docs/guides/realtime-webrtc ,
 *                     https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create
 *  xAI voice agent  — https://docs.grok.com/developers/model-capabilities/audio/ephemeral-tokens , https://docs.x.ai/voice-realtime.ws.json
 *  Gemini Live      — https://aistudio.google.com/docs/live-api/ephemeral-tokens , https://aistudio.google.com/api-reference/live
 *  ElevenLabs Agents— https://elevenlabs.io/docs/agents-platform/api-reference/conversations/get-signed-url ,
 *                     https://elevenlabs.io/docs/agents-platform/api-reference/agents-platform/websocket
 *  Deepgram Agent   — https://developers.deepgram.com/docs/token-based-authentication , https://developers.deepgram.com/docs/configure-voice-agent
 *  Inworld Realtime — https://docs.inworld.ai/portal/session-tokens , https://docs.inworld.ai/realtime/connect/websocket ,
 *                     https://docs.inworld.ai/realtime/openai-migration
 */
import type { Request } from 'express';
import { db, getSettings, nowIso, audit } from '../db';
import { sessionToken } from '../auth';
import { systemFor, toolsFor } from '../assistant';
import { aiConfig } from './config';
import { getKey } from './keys';
import { candidates } from './routing';
import { getProvider, type ProviderId } from './providers';
import { checkSpend, providerFailed, recordUsage } from './usage';
import type { ToolDef } from './tools';
import { isAiOwner } from '../routes/aiAdmin';
import { addMessage, createConversation } from './conversations';
import { scrub } from './safety';

db.exec(`
CREATE TABLE IF NOT EXISTS ai_voice_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ended_at TEXT,
  seconds REAL,
  tool_calls INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ai_voice_user ON ai_voice_sessions(user_id, started_at);
`);

export const REALTIME_PROVIDERS: ProviderId[] = ['openai', 'xai', 'gemini', 'elevenlabs', 'deepgram', 'inworld'];

/** Seed realtime models (owner-editable on the AI page). */
const REALTIME_DEFAULT: Partial<Record<ProviderId, string>> = {
  openai: 'gpt-realtime-2.1', // example model in the OpenAI Realtime docs
  xai: 'grok-voice-latest',
  gemini: 'models/gemini-3.8-live', // example model in the Gemini Live WebSocket guide
  elevenlabs: 'agent', // the ElevenLabs agent (configured in ElevenLabs) decides the model
  deepgram: 'flux-general-en',
  inworld: 'openai/gpt-4o-mini', // Inworld routes to an LLM named in session.update (docs example)
};

export interface VoiceSession {
  sessionId: number;
  provider: ProviderId;
  transport: 'webrtc' | 'websocket';
  url: string;
  clientSecret: string | null;
  protocols: string[];
  setup: unknown | null;
  audio: { inRate: number; outRate: number; encoding: 'pcm16' | 'webrtc' };
  model: string;
  voice: string | null;
  expiresAt: string;
  maxSeconds: number;
  continueAfterTool: boolean;
}

class VoiceError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

export function realtimeProviders(): ProviderId[] {
  return candidates('realtime').map((c) => c.provider).filter((p) => REALTIME_PROVIDERS.includes(p) && (p !== 'elevenlabs' || !!getSettings().aiVoice_elevenlabs_agent));
}

const setting = (k: string, d = '') => getSettings()[k] || d;

async function call(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000), redirect: 'error' });
  const text = await res.text();
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string }; msg = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? msg; } catch { /* not JSON */ }
    throw new VoiceError(msg, res.status);
  }
  return text ? JSON.parse(text) : {};
}

const fnTools = (tools: ToolDef[]) => tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema }));

export async function mint(provider: ProviderId, model: string, key: string, instructions: string, tools: ToolDef[], language: string | null): Promise<Omit<VoiceSession, 'sessionId' | 'expiresAt' | 'maxSeconds'> & { expiresAt?: string }> {
  switch (provider) {
    case 'openai': {
      const voice = setting('aiVoice_openai_realtime', 'marin');
      const j = (await call('https://api.openai.com/v1/realtime/client_secrets', {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expires_after: { anchor: 'created_at', seconds: 120 },
          session: {
            type: 'realtime', model, instructions,
            audio: {
              // Patient listening: semantic turn detection with low eagerness; far-field noise reduction for laptop/phone mics.
              input: { turn_detection: { type: 'semantic_vad', eagerness: 'low' }, noise_reduction: { type: 'far_field' }, transcription: { model: 'gpt-transcribe', ...(language ? { language: language.slice(0, 2) } : {}) } },
              output: { voice },
            },
            tools: fnTools(tools), tool_choice: 'auto',
          },
        }),
      })) as { value: string; expires_at: number };
      return { provider, transport: 'webrtc', url: 'https://api.openai.com/v1/realtime/calls', clientSecret: j.value, protocols: [], setup: null, audio: { inRate: 0, outRate: 0, encoding: 'webrtc' }, model, voice, continueAfterTool: true, expiresAt: new Date(j.expires_at * 1000).toISOString() };
    }
    case 'xai': {
      const j = (await call('https://api.x.ai/v1/realtime/client_secrets', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ expires_after: { seconds: 120 } }) })) as { value: string; expires_at: number };
      const voice = setting('aiVoice_xai_realtime', 'Eve');
      return {
        provider, transport: 'websocket', url: `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(model)}`, clientSecret: null, protocols: [`xai-client-secret.${j.value}`],
        setup: { type: 'session.update', session: { voice, instructions, turn_detection: { type: 'server_vad' }, audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, ...(language ? { transcription: { language_hint: language.slice(0, 2) } } : {}) }, output: { format: { type: 'audio/pcm', rate: 24000 } } }, tools: fnTools(tools) } },
        audio: { inRate: 24000, outRate: 24000, encoding: 'pcm16' }, model, voice, continueAfterTool: true, expiresAt: new Date(j.expires_at * 1000).toISOString(),
      };
    }
    case 'gemini': {
      const m = model.startsWith('models/') ? model : `models/${model}`;
      const exp = new Date(Date.now() + 30 * 60_000).toISOString();
      const j = (await call('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
        method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ uses: 1, expireTime: exp, newSessionExpireTime: new Date(Date.now() + 60_000).toISOString(), liveConnectConstraints: { model: m } }),
      })) as { name: string };
      const voice = setting('aiVoice_gemini_realtime', 'Kore');
      return {
        provider, transport: 'websocket',
        url: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(j.name)}`,
        clientSecret: null, protocols: [],
        setup: { setup: {
          model: m,
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
          systemInstruction: { parts: [{ text: instructions }] },
          tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema })) }],
          // Patient listening: low end-of-speech sensitivity and a longer silence before the turn ends.
          realtimeInputConfig: { automaticActivityDetection: { disabled: false, startOfSpeechSensitivity: 'START_SENSITIVITY_LOW', endOfSpeechSensitivity: 'END_SENSITIVITY_LOW', silenceDurationMs: 800 }, activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' },
          inputAudioTranscription: {}, outputAudioTranscription: {},
        } },
        audio: { inRate: 16000, outRate: 24000, encoding: 'pcm16' }, model: m, voice, continueAfterTool: false, expiresAt: exp,
      };
    }
    case 'elevenlabs': {
      const agent = setting('aiVoice_elevenlabs_agent');
      if (!agent) throw new VoiceError('No ElevenLabs agent id is set (AI page → voice settings).', 503);
      const j = (await call(`https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agent)}`, { headers: { 'xi-api-key': key } })) as { signed_url: string };
      return {
        provider, transport: 'websocket', url: j.signed_url, clientSecret: null, protocols: [],
        // Overrides must be enabled in the agent's Security settings; tools are configured on the agent as client tools with the same names.
        setup: { type: 'conversation_initiation_client_data', conversation_config_override: { agent: { prompt: { prompt: instructions }, ...(language ? { language: language.slice(0, 2) } : {}) } } },
        audio: { inRate: 16000, outRate: 16000, encoding: 'pcm16' }, model: 'agent', voice: null, continueAfterTool: false, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      };
    }
    case 'deepgram': {
      const j = (await call('https://api.deepgram.com/v1/auth/grant', { method: 'POST', headers: { Authorization: `Token ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl_seconds: 60 }) })) as { access_token: string; expires_in: number };
      const think = (() => { try { return JSON.parse(setting('aiVoice_deepgram_think', '{"type":"open_ai","model":"gpt-4o-mini"}')); } catch { return { type: 'open_ai', model: 'gpt-4o-mini' }; } })();
      const speakModel = setting('aiVoice_deepgram_speak', 'aura-2-thalia-en');
      return {
        provider, transport: 'websocket', url: 'wss://agent.deepgram.com/v1/agent/converse', clientSecret: null,
        protocols: ['bearer', j.access_token], // JWT in Sec-WebSocket-Protocol (bearer scheme per token-based auth docs)
        setup: { type: 'Settings', audio: { input: { encoding: 'linear16', sample_rate: 16000 }, output: { encoding: 'linear16', sample_rate: 24000, container: 'none' } },
          agent: { listen: { provider: { type: 'deepgram', model, version: 'v2', eot_threshold: 0.8, eot_timeout_ms: 5000 } }, think: { provider: think, prompt: instructions, functions: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.input_schema })) }, speak: { provider: { type: 'deepgram', model: speakModel } } } },
        audio: { inRate: 16000, outRate: 24000, encoding: 'pcm16' }, model, voice: speakModel, continueAfterTool: false, expiresAt: new Date(Date.now() + j.expires_in * 1000).toISOString(),
      };
    }
    case 'inworld': {
      const j = (await call('https://api.inworld.ai/v1/sessionTokens/token:generate', { method: 'POST', headers: { Authorization: `Basic ${key}`, 'Content-Type': 'application/json' }, body: '{}' })) as { token: string; expirationTime: string; sessionId: string };
      const voice = setting('aiVoice_inworld_realtime', 'Clive');
      return {
        provider, transport: 'websocket', url: `wss://api.inworld.ai/api/v1/realtime/session?key=${encodeURIComponent(j.sessionId)}&protocol=realtime`, clientSecret: null, protocols: [`bearer_${j.token}`],
        setup: { type: 'session.update', session: { type: 'realtime', model, instructions, output_modalities: ['audio', 'text'],
          audio: { input: { turn_detection: { type: 'semantic_vad', eagerness: 'low', create_response: true, interrupt_response: true } }, output: { voice, model: setting('aiVoice_inworld_tts', 'inworld-tts-2') } },
          tools: fnTools(tools), tool_choice: 'auto', providerData: { auto_tool_response: false } } },
        audio: { inRate: 24000, outRate: 24000, encoding: 'pcm16' }, model, voice, continueAfterTool: true, expiresAt: j.expirationTime,
      };
    }
  }
  throw new VoiceError(`${getProvider(provider).label} does not offer live voice calls here.`, 400);
}

export async function startVoiceSession(req: Request, o: { provider: string | null; language: string | null; page: string | null }): Promise<VoiceSession> {
  const user = req.user!;
  checkSpend(user.id, 'realtime');
  const recent = (db.prepare('SELECT COUNT(*) AS n FROM ai_voice_sessions WHERE user_id = ? AND started_at >= ?').get(user.id, new Date(Date.now() - 3600_000).toISOString()) as { n: number }).n;
  if (recent >= 10) throw new VoiceError('You have started many calls in the last hour. Please try again later.', 429);
  const list = candidates('realtime').filter((c) => REALTIME_PROVIDERS.includes(c.provider) && (!o.provider || c.provider === o.provider));
  if (!list.length) throw new VoiceError('No live-voice provider is configured. The AI owner can add one (OpenAI, xAI, Gemini, ElevenLabs, Deepgram or Inworld).', 404);
  const token = sessionToken(req)!;
  const turn = { user, token, surface: 'user' as const, aiOwner: isAiOwner(user), history: [], voice: true, page: o.page, screen: null, signal: new AbortController().signal };
  const sys = await systemFor(turn, { token, surface: 'user' });
  const instructions = `${sys.stable}\n\n${sys.dynamic}`;
  const tools = toolsFor('user', true);
  const maxSeconds = Math.max(60, Math.min(3600, (Number(aiConfig().aiCallMaxMinutes) || 15) * 60));
  let lastErr: unknown = null;
  for (const c of list) {
    const k = getKey(c.provider);
    if (!k) continue;
    const model = (c.model && c.model !== getProvider(c.provider).defaultModels.chat ? c.model : null) ?? REALTIME_DEFAULT[c.provider] ?? c.model;
    try {
      const s = await mint(c.provider, model, k.key, instructions, tools, o.language);
      const id = Number(db.prepare('INSERT INTO ai_voice_sessions (user_id, provider, model, started_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(user.id, c.provider, s.model, nowIso(), new Date(Date.now() + maxSeconds * 1000 + 30_000).toISOString()).lastInsertRowid);
      audit(user.email, 'ai.voice-call', c.provider, `session ${id}`);
      return { ...s, sessionId: id, maxSeconds, expiresAt: s.expiresAt ?? new Date(Date.now() + 120_000).toISOString() };
    } catch (e) {
      lastErr = e;
      recordUsage({ feature: 'realtime', provider: c.provider, model, userId: user.id, status: 'error', error: (e as Error).message });
      const st = (e as { status?: number }).status;
      if (st !== 400 && st !== 503) providerFailed(c.provider, (e as Error).message);
    }
  }
  throw lastErr ?? new VoiceError('No live-voice provider could start a call.', 502);
}

/** Execute a read tool requested by the voice model, as the signed-in person. */
export async function voiceToolCall(req: Request, sessionId: number, name: string, input: unknown): Promise<{ content: string; isError?: boolean; ui?: Record<string, unknown> }> {
  const user = req.user!;
  const s = db.prepare('SELECT * FROM ai_voice_sessions WHERE id = ? AND user_id = ?').get(sessionId, user.id) as { expires_at: string; ended_at: string | null } | undefined;
  if (!s || s.ended_at) return { content: 'This call has ended.', isError: true };
  if (s.expires_at < nowIso()) return { content: 'The maximum call length has been reached. Say goodbye and suggest continuing in the chat.', isError: true };
  const tools = toolsFor('user', true);
  const def = tools.find((t) => t.name === name);
  if (!def) return { content: name === 'propose_action' ? 'Changes cannot be made in a voice call. Ask the person to type it in the chat.' : `Unknown tool ${name}.`, isError: true };
  let args: Record<string, unknown> = {};
  if (typeof input === 'string') { try { args = JSON.parse(input); } catch { return { content: JSON.stringify({ INVALID_JSON: input }), isError: true }; } }
  else if (input && typeof input === 'object') args = input as Record<string, unknown>;
  db.prepare('UPDATE ai_voice_sessions SET tool_calls = tool_calls + 1 WHERE id = ?').run(sessionId);
  try {
    return await def.run({ caller: { token: sessionToken(req)!, surface: 'user' }, userId: user.id, user, aiOwner: isAiOwner(user), screen: null }, args);
  } catch (e) {
    return { content: `The tool failed: ${(e as Error).message}`, isError: true };
  }
}

export function endVoiceSession(userId: number, sessionId: number, seconds: number, transcript: unknown[]): number | undefined {
  const s = db.prepare('SELECT provider, model, started_at, ended_at FROM ai_voice_sessions WHERE id = ? AND user_id = ?').get(sessionId, userId) as { provider: string; model: string; started_at: string; ended_at: string | null } | undefined;
  if (!s || s.ended_at) return undefined;
  // Bill the shorter of what the browser reports and the wall-clock time since the session started.
  const wall = (Date.now() - new Date(s.started_at).getTime()) / 1000;
  const secs = Math.max(0, Math.min(seconds || wall, wall));
  db.prepare('UPDATE ai_voice_sessions SET ended_at = ?, seconds = ? WHERE id = ?').run(nowIso(), secs, sessionId);
  recordUsage({ feature: 'realtime', provider: s.provider, model: s.model, userId, audioSeconds: secs, status: 'ok' });
  // Save the call transcript (scrubbed) as a conversation the person can find in their history.
  const lines = (Array.isArray(transcript) ? transcript : []).slice(0, 400)
    .map((x) => x as { role?: string; text?: string })
    .filter((x) => (x.role === 'user' || x.role === 'assistant') && typeof x.text === 'string' && x.text.trim())
    .map((x) => ({ role: x.role as 'user' | 'assistant', text: scrub(String(x.text).slice(0, 4000)).text }));
  if (!lines.length) return undefined;
  const conv = createConversation(userId, 'user', `Voice call ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
  for (const l of lines) addMessage(conv, l.role, l.text, { voiceCall: sessionId }, true);
  return conv;
}

export const activeCalls = () => db.prepare("SELECT v.id, v.provider, v.model, v.started_at AS startedAt, u.name FROM ai_voice_sessions v JOIN users u ON u.id = v.user_id WHERE v.ended_at IS NULL AND v.expires_at > ? ORDER BY v.id DESC").all(nowIso());
