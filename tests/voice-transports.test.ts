/**
 * Browser voice transports against fake WebSocket / WebRTC: each provider's transport sends the setup message,
 * streams microphone audio in the provider's format, plays audio, reports transcripts, turns tool calls into
 * callbacks, returns tool results in the provider's shape and clears playback on barge-in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const played: number[] = [];
let cleared = 0;
let micChunk: ((pcm: Int16Array) => void) | null = null;

vi.mock('../src/client/assistant/voice/pcm', () => ({
  b64FromBytes: (u8: Uint8Array) => Buffer.from(u8).toString('base64'),
  bytesFromB64: (b64: string) => new Uint8Array(Buffer.from(b64, 'base64')),
  startCapture: async (_rate: number, onChunk: (pcm: Int16Array) => void) => { micChunk = onChunk; return { stop: () => undefined, setMuted: () => undefined }; },
  Player: class {
    onIdle: (() => void) | null = null;
    onStart: (() => void) | null = null;
    play(p: Int16Array) { played.push(p.length); }
    playBytes(u8: Uint8Array) { played.push(u8.length / 2); }
    clear() { cleared++; }
    close() { /* noop */ }
  },
}));

class FakeWS {
  static last: FakeWS;
  sent: unknown[] = [];
  readyState = 1;
  binaryType = '';
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string, public protocols?: string[]) { FakeWS.last = this; setTimeout(() => this.onopen?.(), 0); }
  send(d: unknown) { this.sent.push(typeof d === 'string' ? JSON.parse(d) : d); }
  close() { this.readyState = 3; }
  emit(obj: unknown) { this.onmessage?.({ data: obj instanceof ArrayBuffer ? obj : JSON.stringify(obj) }); }
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWS;

const { transportFor } = await import('../src/client/assistant/voice/transports');

const session = (provider: string, extra: object = {}) => ({
  sessionId: 1, provider, transport: 'websocket', url: 'wss://x/y', clientSecret: null, protocols: ['p1'], setup: { type: 'setup-msg' },
  audio: { inRate: 16000, outRate: 24000, encoding: 'pcm16' }, model: 'm', voice: null, expiresAt: '', maxSeconds: 600, continueAfterTool: true, ...extra,
}) as never;

function cbs() {
  const log: { states: string[]; user: string[]; bot: string[]; tools: { id: string; name: string; args: unknown }[]; errors: string[] } = { states: [], user: [], bot: [], tools: [], errors: [] };
  return {
    log,
    cb: {
      onState: (s: string) => log.states.push(s),
      onUserText: (t: string, f: boolean) => f && log.user.push(t),
      onAssistantText: (t: string, f: boolean) => f && log.bot.push(t),
      onToolCall: (c: { id: string; name: string; args: unknown }) => log.tools.push(c),
      onError: (m: string) => log.errors.push(m),
      onClose: () => undefined,
    },
  };
}

const pcm = new Int16Array([1, 2, 3, 4]);
const b64 = (n: number) => Buffer.from(new Int16Array(n).buffer).toString('base64');

beforeEach(() => { played.length = 0; cleared = 0; micChunk = null; });

describe('OpenAI-compatible WebSocket (xAI, Inworld)', () => {
  it('setup, audio both ways, transcripts, tool round trip, barge-in', async () => {
    const { log, cb } = cbs();
    const t = transportFor(session('xai'), cb as never);
    await t.connect();
    const ws = FakeWS.last;
    expect(ws.protocols).toEqual(['p1']);
    expect(ws.sent[0]).toEqual({ type: 'setup-msg' });
    micChunk!(pcm);
    expect(ws.sent[1]).toEqual({ type: 'input_audio_buffer.append', audio: Buffer.from(pcm.buffer).toString('base64') });
    ws.emit({ type: 'response.output_audio.delta', delta: b64(240) });
    expect(played).toEqual([240]);
    ws.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'What is AP?' });
    ws.emit({ type: 'response.output_audio_transcript.delta', delta: 'AP is ' });
    ws.emit({ type: 'response.output_audio_transcript.delta', delta: 'SAR 200.' });
    ws.emit({ type: 'response.output_audio_transcript.done' });
    expect(log.user).toEqual(['What is AP?']);
    expect(log.bot).toEqual(['AP is SAR 200.']);
    ws.emit({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'get_dashboard', arguments: '{"dashboard":"ap-aging"}' });
    expect(log.tools).toEqual([{ id: 'c1', name: 'get_dashboard', args: '{"dashboard":"ap-aging"}' }]);
    t.sendToolResult('c1', 'get_dashboard', 'RESULT');
    expect(ws.sent.slice(-2)).toEqual([{ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'c1', output: 'RESULT' } }, { type: 'response.create' }]);
    ws.emit({ type: 'input_audio_buffer.speech_started' });
    expect(cleared).toBe(1);
    t.interrupt();
    expect(ws.sent.at(-1)).toEqual({ type: 'response.cancel' });
  });
  it('Inworld does not send response.create when the provider continues by itself', async () => {
    const t = transportFor(session('inworld', { continueAfterTool: false }), cbs().cb as never);
    await t.connect();
    t.sendToolResult('c1', 'x', 'r');
    expect(FakeWS.last.sent.at(-1)).toMatchObject({ type: 'conversation.item.create' });
  });
});

describe('Gemini Live', () => {
  it('waits for setupComplete, sends 16 kHz PCM, plays inline audio, answers toolCall, clears on interrupted', async () => {
    const { log, cb } = cbs();
    const t = transportFor(session('gemini'), cb as never);
    const p = t.connect();
    await new Promise((r) => setTimeout(r, 1));
    const ws = FakeWS.last;
    expect(ws.sent[0]).toEqual({ type: 'setup-msg' });
    ws.emit({ setupComplete: {} });
    await p;
    micChunk!(pcm);
    expect(ws.sent[1]).toEqual({ realtimeInput: { audio: { data: Buffer.from(pcm.buffer).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
    ws.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { data: b64(100) } }] }, outputTranscription: { text: 'Hello' } } });
    ws.emit({ serverContent: { turnComplete: true } });
    expect(played).toEqual([100]);
    expect(log.bot).toEqual(['Hello']);
    ws.emit({ toolCall: { functionCalls: [{ id: 'f1', name: 'get_dashboard', args: { dashboard: 'ap-aging' } }] } });
    expect(log.tools[0]).toEqual({ id: 'f1', name: 'get_dashboard', args: { dashboard: 'ap-aging' } });
    t.sendToolResult('f1', 'get_dashboard', 'R');
    expect(ws.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'f1', name: 'get_dashboard', response: { result: 'R' } }] } });
    ws.emit({ serverContent: { interrupted: true } });
    expect(cleared).toBe(1);
  });
});

describe('ElevenLabs Agents', () => {
  it('sends the override, user_audio_chunk frames, answers ping and client tools, clears on interruption', async () => {
    const { log, cb } = cbs();
    const t = transportFor(session('elevenlabs', { audio: { inRate: 16000, outRate: 16000, encoding: 'pcm16' } }), cb as never);
    await t.connect();
    const ws = FakeWS.last;
    expect(ws.sent[0]).toEqual({ type: 'setup-msg' });
    micChunk!(pcm);
    expect(ws.sent[1]).toEqual({ user_audio_chunk: Buffer.from(pcm.buffer).toString('base64') });
    ws.emit({ type: 'ping', ping_event: { event_id: 7 } });
    expect(ws.sent.at(-1)).toEqual({ type: 'pong', event_id: 7 });
    ws.emit({ type: 'audio', audio_event: { audio_base_64: b64(50) } });
    expect(played).toEqual([50]);
    ws.emit({ type: 'user_transcript', user_transcription_event: { user_transcript: 'Hi' } });
    ws.emit({ type: 'client_tool_call', client_tool_call: { tool_call_id: 't9', tool_name: 'list_dashboards', parameters: {} } });
    expect(log.user).toEqual(['Hi']);
    expect(log.tools[0]).toMatchObject({ id: 't9', name: 'list_dashboards' });
    t.sendToolResult('t9', 'list_dashboards', 'R');
    expect(ws.sent.at(-1)).toEqual({ type: 'client_tool_result', tool_call_id: 't9', result: 'R', is_error: false });
    ws.emit({ type: 'interruption', interruption_event: { event_id: 1 } });
    expect(cleared).toBe(1);
  });
});

describe('Deepgram Voice Agent', () => {
  it('sends Settings after Welcome, binary audio after SettingsApplied, FunctionCallResponse, clears on UserStartedSpeaking', async () => {
    const { log, cb } = cbs();
    const t = transportFor(session('deepgram'), cb as never);
    const p = t.connect();
    await new Promise((r) => setTimeout(r, 1));
    const ws = FakeWS.last;
    expect(ws.protocols).toEqual(['p1']);
    ws.emit({ type: 'Welcome' });
    expect(ws.sent[0]).toEqual({ type: 'setup-msg' });
    ws.emit({ type: 'SettingsApplied' });
    await p;
    micChunk!(pcm);
    expect(ws.sent[1]).toBeInstanceOf(ArrayBuffer);
    ws.emit(new Int16Array(60).buffer);
    expect(played).toEqual([60]);
    ws.emit({ type: 'ConversationText', role: 'assistant', content: 'Done' });
    ws.emit({ type: 'FunctionCallRequest', functions: [{ id: 'd1', name: 'calculate', arguments: '{}', client_side: true }, { id: 'd2', name: 'server_fn', arguments: '{}', client_side: false }] });
    expect(log.bot).toEqual(['Done']);
    expect(log.tools.map((x) => x.id)).toEqual(['d1']);
    t.sendToolResult('d1', 'calculate', '3');
    expect(ws.sent.at(-1)).toEqual({ type: 'FunctionCallResponse', id: 'd1', name: 'calculate', content: '3' });
    ws.emit({ type: 'UserStartedSpeaking' });
    expect(cleared).toBe(1);
  });
});

describe('OpenAI Realtime over WebRTC', () => {
  it('posts the SDP offer with the ephemeral secret, applies the answer and uses the oai-events channel', async () => {
    const sent: string[] = [];
    let dcOnMessage: ((m: { data: string }) => void) | null = null;
    class FakePC {
      ontrack = null; onconnectionstatechange = null; connectionState = 'new';
      remote: unknown = null;
      addTrack() { /* noop */ }
      createDataChannel(name: string) { expect(name).toBe('oai-events'); const dc = { send: (d: string) => sent.push(d), close() {}, set onmessage(f: (m: { data: string }) => void) { dcOnMessage = f; } }; return dc; }
      async createOffer() { return { type: 'offer', sdp: 'v=0 offer' }; }
      async setLocalDescription() { /* noop */ }
      async setRemoteDescription(d: unknown) { this.remote = d; }
      close() { /* noop */ }
    }
    const g = globalThis as unknown as Record<string, unknown>;
    g.RTCPeerConnection = FakePC;
    g.Audio = class { autoplay = false; srcObject = null; };
    Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }], getAudioTracks: () => [] }) } }, configurable: true });
    const calls: { url: string; init: RequestInit }[] = [];
    g.fetch = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('v=0 answer', { status: 200 }); });
    const { log, cb } = cbs();
    const t = transportFor(session('openai', { transport: 'webrtc', url: 'https://api.openai.com/v1/realtime/calls', clientSecret: 'ek_1' }), cb as never);
    await t.connect();
    expect(calls[0].url).toBe('https://api.openai.com/v1/realtime/calls');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer ek_1');
    expect((calls[0].init.headers as Record<string, string>)['Content-Type']).toBe('application/sdp');
    expect(calls[0].init.body).toBe('v=0 offer');
    dcOnMessage!({ data: JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'o1', name: 'get_dashboard', arguments: '{}' }) });
    expect(log.tools[0]).toMatchObject({ id: 'o1' });
    t.sendToolResult('o1', 'get_dashboard', 'R');
    expect(sent.map((s) => JSON.parse(s).type)).toEqual(['conversation.item.create', 'response.create']);
    t.interrupt();
    expect(sent.slice(-2).map((s) => JSON.parse(s).type)).toEqual(['response.cancel', 'output_audio_buffer.clear']);
  });
});
