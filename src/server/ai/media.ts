/**
 * Embeddings, speech-to-text (dictation) and text-to-speech (read-aloud) on the routed provider.
 * Protocol details from each provider's documentation (read 2026-12-02); URLs next to each call.
 * The browser's own speech is the last fallback for dictation and read-aloud (handled in the client when the
 * server reports no provider).
 */
import { getSettings } from '../db';
import { withRouting } from './routing';
import type { ProviderId } from './providers';

class HttpError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

async function ok(res: Response): Promise<Response> {
  if (res.ok) return res;
  let msg = `HTTP ${res.status}`;
  try { const j = (await res.json()) as { error?: { message?: string } | string; detail?: { message?: string } | string; message?: string }; msg = (typeof j.error === 'string' ? j.error : j.error?.message) ?? (typeof j.detail === 'string' ? j.detail : j.detail?.message) ?? j.message ?? msg; } catch { /* binary */ }
  throw new HttpError(msg, res.status);
}

const T = (ms: number) => AbortSignal.timeout(ms);

// ------------------------------------------------------------------ embeddings

async function embedWith(provider: ProviderId, model: string, key: string, baseUrl: string | null, texts: string[]): Promise<{ vectors: number[][]; tokens: number }> {
  if (provider === 'openai' || provider === 'compatible') {
    // POST /v1/embeddings {model, input[], encoding_format} — https://developers.openai.com/api/docs/guides/embeddings
    const base = provider === 'openai' ? 'https://api.openai.com/v1' : (baseUrl ?? '');
    const r = await ok(await fetch(`${base}/embeddings`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: texts, encoding_format: 'float' }), signal: T(60_000) }));
    const j = (await r.json()) as { data: { index: number; embedding: number[] }[]; usage?: { prompt_tokens?: number } };
    return { vectors: j.data.sort((a, b) => a.index - b.index).map((d) => d.embedding), tokens: j.usage?.prompt_tokens ?? 0 };
  }
  if (provider === 'gemini') {
    // POST models/{model}:batchEmbedContents {requests:[{model, content:{parts:[{text}]}}]} — https://aistudio.google.com/api-reference/embeddings/batch-embed-contents.md
    const m = model.startsWith('models/') ? model : `models/${model}`;
    const r = await ok(await fetch(`https://generativelanguage.googleapis.com/v1beta/${m}:batchEmbedContents`, {
      method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: texts.map((t) => ({ model: m, content: { parts: [{ text: t }] }, outputDimensionality: 768 })) }), signal: T(60_000),
    }));
    const j = (await r.json()) as { embeddings: { values: number[] }[] };
    return { vectors: j.embeddings.map((e) => e.values), tokens: 0 };
  }
  throw new HttpError(`${provider} has no embeddings adapter.`, 400);
}

export async function embed(texts: string[], userId: number | null): Promise<{ vectors: number[][]; provider: string; model: string }> {
  const r = await withRouting('embeddings', { userId }, async (c) => {
    const out = await embedWith(c.provider, c.model, c.key, c.baseUrl, texts);
    return { value: out.vectors, usage: { inputTokens: out.tokens, characters: texts.reduce((a, t) => a + t.length, 0) } };
  });
  return { vectors: r.value, provider: r.provider, model: r.model };
}

// ------------------------------------------------------------------ speech-to-text

export async function transcribe(audio: Buffer, mime: string, language: string | null, userId: number): Promise<{ text: string; language: string | null; provider: string }> {
  const ext = /ogg/.test(mime) ? 'ogg' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'webm';
  const seconds = Math.max(1, Math.round(audio.length / 16_000)); // ~128 kbit/s opus — estimate for the ledger
  const r = await withRouting('stt', { userId }, async (c) => {
    if (c.provider === 'openai') {
      // POST /v1/audio/transcriptions multipart {file, model, language?} — https://developers.openai.com/api/docs/guides/speech-to-text
      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `audio.${ext}`);
      fd.append('model', c.model);
      if (language) fd.append('language', language.slice(0, 2));
      const j = (await (await ok(await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${c.key}` }, body: fd, signal: T(120_000) }))).json()) as { text: string; languages?: { code: string }[] };
      return { value: { text: j.text, language: j.languages?.[0]?.code ?? language }, usage: { audioSeconds: seconds } };
    }
    if (c.provider === 'elevenlabs') {
      // POST /v1/speech-to-text multipart {model_id, file, language_code?} — https://elevenlabs.io/docs/api-reference/speech-to-text/convert
      const fd = new FormData();
      fd.append('model_id', c.model);
      fd.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `audio.${ext}`);
      if (language) fd.append('language_code', language.slice(0, 2));
      const j = (await (await ok(await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': c.key }, body: fd, signal: T(120_000) }))).json()) as { text: string; language_code?: string };
      return { value: { text: j.text, language: j.language_code ?? language }, usage: { audioSeconds: seconds } };
    }
    if (c.provider === 'deepgram') {
      // POST /v1/listen?model=&smart_format=true&detect_language=true|language= — https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded
      const q = new URLSearchParams({ model: c.model, smart_format: 'true' });
      if (language) q.set('language', language); else q.set('detect_language', 'true');
      const j = (await (await ok(await fetch(`https://api.deepgram.com/v1/listen?${q}`, { method: 'POST', headers: { Authorization: `Token ${c.key}`, 'Content-Type': mime }, body: new Uint8Array(audio), signal: T(120_000) }))).json()) as { results?: { channels?: { alternatives?: { transcript?: string }[]; detected_language?: string }[] } };
      const ch = j.results?.channels?.[0];
      return { value: { text: ch?.alternatives?.[0]?.transcript ?? '', language: ch?.detected_language ?? language }, usage: { audioSeconds: seconds } };
    }
    throw new HttpError(`${c.provider} has no speech-to-text adapter.`, 400);
  });
  return { ...r.value, provider: r.provider };
}

// ------------------------------------------------------------------ text-to-speech

/** Script → language for choosing a native voice (Urdu letters → Urdu, Devanagari → Hindi, Arabic → Arabic). */
export function detectScript(text: string): 'ur' | 'hi' | 'ar' | 'en' {
  if (/[ٹڈڑںھہےکگ]/.test(text)) return 'ur';
  if (/[ऀ-ॿ]/.test(text)) return 'hi';
  if (/[؀-ۿ]/.test(text)) return 'ar';
  return 'en';
}

const voiceSetting = (provider: ProviderId, lang: string) => {
  const s = getSettings();
  return s[`aiVoice_${provider}_${lang}`] || s[`aiVoice_${provider}`] || '';
};

export async function speak(text: string, userId: number): Promise<{ audio: Buffer; mime: string; provider: string }> {
  const input = text.slice(0, 2000);
  const lang = detectScript(input);
  const r = await withRouting('tts', { userId }, async (c) => {
    if (c.provider === 'elevenlabs') {
      // POST /v1/text-to-speech/{voice_id}?output_format=mp3_44100_128 {text, model_id} — https://elevenlabs.io/docs/api-reference/text-to-speech/convert
      const voice = voiceSetting('elevenlabs', lang);
      if (!voice) throw new HttpError('No ElevenLabs voice is set (AI page → voice settings).', 503);
      const res = await ok(await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, { method: 'POST', headers: { 'xi-api-key': c.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: input, model_id: c.model }), signal: T(60_000) }));
      return { value: { audio: Buffer.from(await res.arrayBuffer()), mime: 'audio/mpeg' }, usage: { characters: input.length } };
    }
    if (c.provider === 'inworld') {
      // POST /tts/v1/voice {text, voiceId, modelId, audioConfig{audioEncoding:MP3}} → {audioContent: base64} — https://docs.inworld.ai/api-reference/ttsAPI/texttospeech/synthesize-speech.md
      const voice = voiceSetting('inworld', lang) || 'Ashley';
      const j = (await (await ok(await fetch('https://api.inworld.ai/tts/v1/voice', { method: 'POST', headers: { Authorization: `Basic ${c.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: input, voiceId: voice, modelId: c.model, audioConfig: { audioEncoding: 'MP3' } }), signal: T(60_000) }))).json()) as { audioContent: string };
      return { value: { audio: Buffer.from(j.audioContent, 'base64'), mime: 'audio/mpeg' }, usage: { characters: input.length } };
    }
    if (c.provider === 'gemini') {
      // generateContent with responseModalities AUDIO → inlineData (WAV for 3.8 TTS models) — https://aistudio.google.com/docs/speech-generation.md
      const voice = voiceSetting('gemini', lang) || 'Kore';
      const j = (await (await ok(await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': c.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: input }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }), signal: T(60_000),
      }))).json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[] };
      const part = j.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!part?.data) throw new HttpError('Gemini returned no audio.', 502);
      return { value: { audio: Buffer.from(part.data, 'base64'), mime: part.mimeType?.startsWith('audio/wav') || !part.mimeType ? 'audio/wav' : part.mimeType }, usage: { characters: input.length } };
    }
    if (c.provider === 'deepgram') {
      // POST /v1/speak?model=…&encoding=mp3 {text} — https://developers.deepgram.com/reference/text-to-speech/speak-request
      const model = voiceSetting('deepgram', lang) || c.model;
      const res = await ok(await fetch(`https://api.deepgram.com/v1/speak?model=${encodeURIComponent(model)}&encoding=mp3`, { method: 'POST', headers: { Authorization: `Token ${c.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: input }), signal: T(60_000) }));
      return { value: { audio: Buffer.from(await res.arrayBuffer()), mime: 'audio/mpeg' }, usage: { characters: input.length } };
    }
    throw new HttpError(`${c.provider} has no text-to-speech adapter.`, 400);
  });
  return { ...r.value, provider: r.provider };
}
