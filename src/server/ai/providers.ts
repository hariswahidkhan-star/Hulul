/**
 * AI provider registry. Each provider declares its features, key format check, the cheapest read-only request
 * that proves a key works, and seed model names (owner-editable settings — never relied on as constants).
 *
 * Protocol details were read from each provider's official documentation on 2026-12-02; the URL is next to
 * each detail. Re-check them when a provider changes its API.
 */
export type Feature = 'chat' | 'explain' | 'stt' | 'tts' | 'realtime' | 'embeddings';
export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'xai' | 'compatible' | 'elevenlabs' | 'deepgram' | 'inworld';

export interface ProviderDef {
  id: ProviderId;
  label: string;
  features: Feature[];
  keyPattern: RegExp;
  keyHint: string;
  needsBaseUrl?: boolean;
  /** Legacy environment variable still honoured when no key is stored. */
  envVar?: string;
  defaultModels: Partial<Record<Feature, string>>;
  docs: string;
  keysPage: string;
  test: (key: string, baseUrl: string | null) => Promise<{ ok: boolean; message: string }>;
}

/** Keys of providers that do not document a prefix: printable, no spaces, long enough to be a real key. */
const GENERIC_KEY = /^[A-Za-z0-9_\-.:+/=]{20,512}$/;

async function probe(url: string, headers: Record<string, string>, opts: { badKeyStatuses?: number[]; check?: (body: unknown) => string | null } = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000), redirect: 'error' });
  const bad = opts.badKeyStatuses ?? [401, 403];
  if (res.ok) {
    let body: unknown = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    const problem = opts.check?.(body);
    if (problem) return { ok: false, message: problem };
    return { ok: true, message: `HTTP ${res.status} from ${new URL(url).host}` };
  }
  if (bad.includes(res.status)) return { ok: false, message: `The provider refused the key (HTTP ${res.status}).` };
  if (res.status === 429) return { ok: false, message: 'The key was accepted but the account is rate-limited or out of quota (HTTP 429).' };
  return { ok: false, message: `Unexpected response HTTP ${res.status}.` };
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    features: ['chat', 'explain'],
    // Only documented hint: CLI sample `export ANTHROPIC_API_KEY=sk-ant-...` — https://platform.claude.com/docs/en/manage-claude/api-keys
    keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
    keyHint: 'starts with sk-ant-',
    envVar: 'ANTHROPIC_API_KEY',
    defaultModels: { chat: 'claude-opus-5-5', explain: 'claude-opus-5-5' },
    docs: 'https://platform.claude.com/docs/en/api/overview',
    keysPage: 'https://platform.claude.com/settings/keys',
    // GET /v1/models, `Authorization: Bearer` (x-api-key is the legacy header) + `anthropic-version`
    // — https://platform.claude.com/docs/en/api/overview , https://platform.claude.com/docs/en/api/models/list
    // 401 authentication_error / 403 permission_error — https://platform.claude.com/docs/en/api/errors
    test: (key) => probe('https://api.anthropic.com/v1/models?limit=1', { Authorization: `Bearer ${key}`, 'anthropic-version': '2026-10-21' }),
  },
  {
    id: 'openai',
    label: 'OpenAI',
    // No 'tts': every /v1/audio/speech model shuts down on 2027-01-06 (https://developers.openai.com/api/reference/resources/audio).
    features: ['chat', 'explain', 'stt', 'realtime', 'embeddings'],
    keyPattern: GENERIC_KEY,
    keyHint: 'the secret key from the OpenAI dashboard',
    envVar: 'OPENAI_API_KEY',
    // https://developers.openai.com/api/docs/models ; transcription: gpt-transcribe ; embeddings: text-embedding-3-small
    defaultModels: { chat: 'gpt-6.2-sol', explain: 'gpt-6.2-astra', stt: 'gpt-transcribe', embeddings: 'text-embedding-3-small' },
    docs: 'https://developers.openai.com/api/reference/overview',
    keysPage: 'https://platform.openai.com/api-keys',
    // GET /v1/models, Bearer — https://developers.openai.com/api/reference/resources/models/methods/list
    // 401 bad key; 403 unsupported region — https://developers.openai.com/api/docs/guides/error-codes
    test: (key) => probe('https://api.openai.com/v1/models', { Authorization: `Bearer ${key}` }, { badKeyStatuses: [401] }),
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    features: ['chat', 'explain', 'tts', 'realtime', 'embeddings'],
    keyPattern: GENERIC_KEY,
    keyHint: 'the API key from Google AI Studio',
    envVar: 'GEMINI_API_KEY',
    // https://aistudio.google.com/docs/openai (chat), /docs/embeddings, /docs/speech-generation
    defaultModels: { chat: 'gemini-4-hydrogen', explain: 'gemini-4-hydrogen', embeddings: 'gemini-embedding-2', tts: 'gemini-3.8-flash-tts' },
    docs: 'https://aistudio.google.com/docs/api-key',
    keysPage: 'https://aistudio.google.com/apikey',
    // `x-goog-api-key` header — https://aistudio.google.com/docs/api-key ; GET /v1beta/models — https://aistudio.google.com/api-reference/models
    // 401 invalid / 403 permission denied — https://aistudio.google.com/docs/api-errors
    test: (key) => probe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': key }),
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    features: ['chat', 'explain', 'realtime'],
    keyPattern: GENERIC_KEY,
    keyHint: 'the API key from the xAI console',
    envVar: 'XAI_API_KEY',
    // Voice model names from https://docs.grok.com/developers/rest-api-reference/inference/voice.md
    defaultModels: { chat: 'grok-4.7', explain: 'grok-4.7', realtime: 'grok-voice-latest' }, // https://docs.grok.com/developers/models.md
    docs: 'https://docs.grok.com/docs/api-reference',
    keysPage: 'https://console.x.ai',
    // GET /v1/api-key reports blocked/disabled keys — https://docs.grok.com/developers/rest-api-reference/inference/other.md
    // A wrong key may return 400 as well as 401 — https://docs.grok.com/developers/debugging.md
    test: (key) => probe('https://api.x.ai/v1/api-key', { Authorization: `Bearer ${key}` }, {
      badKeyStatuses: [400, 401, 403],
      check: (b) => {
        const x = b as { api_key_blocked?: boolean; api_key_disabled?: boolean } | null;
        return x?.api_key_blocked ? 'The key is blocked.' : x?.api_key_disabled ? 'The key is disabled.' : null;
      },
    }),
  },
  {
    id: 'compatible',
    label: 'OpenAI-compatible endpoint',
    features: ['chat', 'explain', 'embeddings'],
    keyPattern: /^[A-Za-z0-9_\-.:+/=]{8,512}$/,
    keyHint: 'the endpoint’s bearer key',
    needsBaseUrl: true,
    defaultModels: {},
    docs: 'https://developers.openai.com/api/reference/overview',
    keysPage: 'https://developers.openai.com/api/reference/overview',
    // Same shape as OpenAI: GET {base}/models with Bearer.
    test: (key, base) => probe(`${base}/models`, { Authorization: `Bearer ${key}` }),
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    features: ['stt', 'tts', 'realtime'],
    keyPattern: GENERIC_KEY,
    keyHint: 'the API key from your ElevenLabs profile',
    envVar: 'ELEVENLABS_API_KEY',
    // https://elevenlabs.io/docs/overview/models
    defaultModels: { stt: 'scribe_v3', tts: 'eleven_flash_v2_5' },
    docs: 'https://elevenlabs.io/docs/api-reference/authentication',
    keysPage: 'https://elevenlabs.io/app/settings/api-keys',
    // `xi-api-key` — https://elevenlabs.io/docs/api-reference/authentication ; GET /v1/user — https://elevenlabs.io/docs/api-reference/user/get
    // Bad-key status not documented: treat 401/403 as refused.
    test: (key) => probe('https://api.elevenlabs.io/v1/user', { 'xi-api-key': key }),
  },
  {
    id: 'deepgram',
    label: 'Deepgram',
    features: ['stt', 'tts', 'realtime'],
    keyPattern: GENERIC_KEY,
    keyHint: 'the API key from the Deepgram console',
    envVar: 'DEEPGRAM_API_KEY',
    // https://developers.deepgram.com/docs/tts-models (voice = model, English default; other languages have their own voices)
    defaultModels: { stt: 'nova-3', tts: 'aura-2-thalia-en' },
    docs: 'https://developers.deepgram.com/reference/authentication',
    keysPage: 'https://console.deepgram.com',
    // `Authorization: Token <key>` — https://developers.deepgram.com/reference/authentication
    // GET /v1/projects — https://developers.deepgram.com/reference/manage/projects/list.md ; 401 INVALID_AUTH — https://developers.deepgram.com/docs/errors.md
    test: (key) => probe('https://api.deepgram.com/v1/projects', { Authorization: `Token ${key}` }),
  },
  {
    id: 'inworld',
    label: 'Inworld',
    features: ['tts', 'realtime'],
    // The portal key is already base64(key_id:secret) and is sent as-is — https://docs.inworld.ai/portal/api-key-auth.md
    keyPattern: /^[A-Za-z0-9+/=]{20,512}$/,
    keyHint: 'the Base64 key copied from the Inworld portal',
    envVar: 'INWORLD_API_KEY',
    // https://docs.inworld.ai/tts/tts-models.md
    defaultModels: { tts: 'inworld-tts-2' },
    docs: 'https://docs.inworld.ai/portal/api-key-auth.md',
    keysPage: 'https://platform.inworld.ai',
    // GET /tts/v1/voices with `Authorization: Basic <key>` — https://docs.inworld.ai/api-reference/ttsAPI/texttospeech/list-voices.md
    // A "Realtime-only" key cannot call TTS endpoints (https://docs.inworld.ai/portal/api-keys.md): the message says so.
    test: async (key) => {
      const r = await probe('https://api.inworld.ai/tts/v1/voices', { Authorization: `Basic ${key}` });
      return r.ok || !/refused/.test(r.message) ? r : { ok: false, message: `${r.message} If this is a Realtime-only key, it cannot be tested with the voices list; it will be checked when a voice call starts.` };
    },
  },
];

export function getProvider(id: ProviderId): ProviderDef {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown provider ${id}`);
  return p;
}
