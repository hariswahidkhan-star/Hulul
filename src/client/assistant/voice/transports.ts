/**
 * One `RealtimeTransport` per live-voice provider behind a single interface. The server already minted the
 * short-lived credential and built the provider's setup message; here we only move audio and events.
 * Protocol references are in src/server/ai/voice.ts.
 */
import { b64FromBytes, bytesFromB64, Player, startCapture, type Capture } from './pcm';

export interface VoiceSession {
  sessionId: number;
  provider: 'openai' | 'xai' | 'gemini' | 'elevenlabs' | 'deepgram' | 'inworld';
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

export type CallState = 'connecting' | 'listening' | 'thinking' | 'speaking';

export interface Callbacks {
  onState(s: CallState): void;
  onUserText(text: string, final: boolean): void;
  onAssistantText(text: string, final: boolean): void;
  onToolCall(c: { id: string; name: string; args: unknown }): void;
  onError(message: string): void;
  onClose(): void;
}

export interface RealtimeTransport {
  connect(): Promise<void>;
  sendToolResult(id: string, name: string, output: string): void;
  interrupt(): void;
  setMuted(m: boolean): void;
  close(): void;
}

const json = (d: unknown) => JSON.stringify(d);

// ------------------------------------------------------------------ OpenAI Realtime over WebRTC

export function openaiWebRTC(s: VoiceSession, cb: Callbacks): RealtimeTransport {
  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;
  let mic: MediaStream | null = null;
  const audio = new Audio();
  audio.autoplay = true;
  let assistant = '';
  return {
    async connect() {
      pc = new RTCPeerConnection();
      pc.ontrack = (e) => { audio.srcObject = e.streams[0]; };
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      mic.getTracks().forEach((t) => pc!.addTrack(t, mic!));
      dc = pc.createDataChannel('oai-events');
      dc.onmessage = (m) => {
        const e = JSON.parse(m.data) as Record<string, unknown> & { type: string };
        switch (e.type) {
          case 'input_audio_buffer.speech_started': cb.onState('listening'); break;
          case 'input_audio_buffer.speech_stopped': cb.onState('thinking'); break;
          case 'conversation.item.input_audio_transcription.completed': cb.onUserText(String(e.transcript ?? ''), true); break;
          case 'response.output_audio_transcript.delta': assistant += String(e.delta ?? ''); cb.onAssistantText(assistant, false); break;
          case 'response.output_audio_transcript.done': cb.onAssistantText(assistant, true); assistant = ''; break;
          case 'output_audio_buffer.started': cb.onState('speaking'); break;
          case 'output_audio_buffer.stopped': case 'output_audio_buffer.cleared': cb.onState('listening'); break;
          case 'response.function_call_arguments.done': cb.onState('thinking'); cb.onToolCall({ id: String(e.call_id), name: String(e.name), args: e.arguments }); break;
          case 'error': cb.onError(String((e.error as { message?: string })?.message ?? 'Voice error')); break;
        }
      };
      pc.onconnectionstatechange = () => { if (pc && ['failed', 'closed', 'disconnected'].includes(pc.connectionState)) cb.onClose(); };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const r = await fetch(s.url, { method: 'POST', body: offer.sdp, headers: { Authorization: `Bearer ${s.clientSecret}`, 'Content-Type': 'application/sdp' } });
      if (!r.ok) throw new Error(`The voice service refused the call (HTTP ${r.status}).`);
      await pc.setRemoteDescription({ type: 'answer', sdp: await r.text() });
      cb.onState('listening');
    },
    sendToolResult(id, _name, output) {
      dc?.send(json({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output } }));
      dc?.send(json({ type: 'response.create' }));
    },
    interrupt() { dc?.send(json({ type: 'response.cancel' })); dc?.send(json({ type: 'output_audio_buffer.clear' })); cb.onState('listening'); },
    setMuted(m) { mic?.getAudioTracks().forEach((t) => (t.enabled = !m)); },
    close() { dc?.close(); pc?.close(); mic?.getTracks().forEach((t) => t.stop()); audio.srcObject = null; },
  };
}

// ------------------------------------------------------------------ OpenAI-Realtime-compatible WebSocket (xAI, Inworld)

export function openaiStyleWS(s: VoiceSession, cb: Callbacks): RealtimeTransport {
  let ws: WebSocket | null = null;
  let cap: Capture | null = null;
  const player = new Player(s.audio.outRate);
  player.onStart = () => cb.onState('speaking');
  player.onIdle = () => cb.onState('listening');
  let assistant = '';
  return {
    connect: () => new Promise((resolve, reject) => {
      ws = new WebSocket(s.url, s.protocols);
      ws.onopen = async () => {
        if (s.setup) ws!.send(json(s.setup));
        try {
          cap = await startCapture(s.audio.inRate, (pcm) => { if (ws?.readyState === 1) ws.send(json({ type: 'input_audio_buffer.append', audio: b64FromBytes(new Uint8Array(pcm.buffer)) })); });
          cb.onState('listening');
          resolve();
        } catch (e) { reject(e); }
      };
      ws.onerror = () => reject(new Error('Could not connect to the voice service.'));
      ws.onclose = () => cb.onClose();
      ws.onmessage = (m) => {
        const e = JSON.parse(String(m.data)) as Record<string, unknown> & { type: string };
        switch (e.type) {
          case 'input_audio_buffer.speech_started': player.clear(); cb.onState('listening'); break; // barge-in
          case 'input_audio_buffer.speech_stopped': cb.onState('thinking'); break;
          case 'conversation.item.input_audio_transcription.completed': cb.onUserText(String(e.transcript ?? ''), true); break;
          case 'response.output_audio.delta': case 'response.audio.delta': player.playBytes(bytesFromB64(String(e.delta ?? ''))); break;
          case 'response.output_audio_transcript.delta': assistant += String(e.delta ?? ''); cb.onAssistantText(assistant, false); break;
          case 'response.output_audio_transcript.done': cb.onAssistantText(assistant, true); assistant = ''; break;
          case 'response.function_call_arguments.done': cb.onState('thinking'); cb.onToolCall({ id: String(e.call_id), name: String(e.name), args: e.arguments }); break;
          case 'error': cb.onError(String((e.error as { message?: string })?.message ?? 'Voice error')); break;
        }
      };
    }),
    sendToolResult(id, _name, output) {
      ws?.send(json({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output } }));
      if (s.continueAfterTool) ws?.send(json({ type: 'response.create' }));
    },
    interrupt() { player.clear(); ws?.send(json({ type: 'response.cancel' })); cb.onState('listening'); },
    setMuted(m) { cap?.setMuted(m); },
    close() { cap?.stop(); player.close(); ws?.close(); },
  };
}

// ------------------------------------------------------------------ Gemini Live

export function geminiWS(s: VoiceSession, cb: Callbacks): RealtimeTransport {
  let ws: WebSocket | null = null;
  let cap: Capture | null = null;
  const player = new Player(s.audio.outRate);
  player.onStart = () => cb.onState('speaking');
  player.onIdle = () => cb.onState('listening');
  let user = '';
  let assistant = '';
  return {
    connect: () => new Promise((resolve, reject) => {
      ws = new WebSocket(s.url);
      ws.onopen = () => ws!.send(json(s.setup));
      ws.onerror = () => reject(new Error('Could not connect to the voice service.'));
      ws.onclose = (e) => { if (e.code !== 1000 && e.reason) cb.onError(e.reason); cb.onClose(); };
      ws.onmessage = async (m) => {
        const text = typeof m.data === 'string' ? m.data : await (m.data as Blob).text();
        const e = JSON.parse(text) as { setupComplete?: unknown; serverContent?: { modelTurn?: { parts?: { inlineData?: { data?: string } }[] }; interrupted?: boolean; turnComplete?: boolean; inputTranscription?: { text?: string }; outputTranscription?: { text?: string } }; toolCall?: { functionCalls?: { id: string; name: string; args: unknown }[] } };
        if (e.setupComplete) {
          try {
            cap = await startCapture(s.audio.inRate, (pcm) => { if (ws?.readyState === 1) ws.send(json({ realtimeInput: { audio: { data: b64FromBytes(new Uint8Array(pcm.buffer)), mimeType: `audio/pcm;rate=${s.audio.inRate}` } } })); });
            cb.onState('listening');
            resolve();
          } catch (err) { reject(err); }
          return;
        }
        const sc = e.serverContent;
        if (sc?.interrupted) { player.clear(); cb.onState('listening'); }
        for (const p of sc?.modelTurn?.parts ?? []) if (p.inlineData?.data) player.playBytes(bytesFromB64(p.inlineData.data));
        if (sc?.inputTranscription?.text) { user += sc.inputTranscription.text; cb.onUserText(user, false); }
        if (sc?.outputTranscription?.text) { assistant += sc.outputTranscription.text; cb.onAssistantText(assistant, false); }
        if (sc?.turnComplete) { if (user) cb.onUserText(user, true); if (assistant) cb.onAssistantText(assistant, true); user = assistant = ''; }
        for (const c of e.toolCall?.functionCalls ?? []) { cb.onState('thinking'); cb.onToolCall({ id: c.id, name: c.name, args: c.args }); }
      };
    }),
    sendToolResult(id, name, output) { ws?.send(json({ toolResponse: { functionResponses: [{ id, name, response: { result: output } }] } })); },
    interrupt() { player.clear(); cb.onState('listening'); }, // the server interrupts on speech; no client cancel message exists
    setMuted(m) { cap?.setMuted(m); },
    close() { cap?.stop(); player.close(); ws?.close(1000); },
  };
}

// ------------------------------------------------------------------ ElevenLabs Agents

export function elevenlabsWS(s: VoiceSession, cb: Callbacks): RealtimeTransport {
  let ws: WebSocket | null = null;
  let cap: Capture | null = null;
  let player = new Player(s.audio.outRate);
  const wire = () => { player.onStart = () => cb.onState('speaking'); player.onIdle = () => cb.onState('listening'); };
  wire();
  return {
    connect: () => new Promise((resolve, reject) => {
      ws = new WebSocket(s.url);
      ws.onopen = async () => {
        if (s.setup) ws!.send(json(s.setup));
        try {
          cap = await startCapture(s.audio.inRate, (pcm) => { if (ws?.readyState === 1) ws.send(json({ user_audio_chunk: b64FromBytes(new Uint8Array(pcm.buffer)) })); });
          cb.onState('listening');
          resolve();
        } catch (e) { reject(e); }
      };
      ws.onerror = () => reject(new Error('Could not connect to the voice service.'));
      ws.onclose = () => cb.onClose();
      ws.onmessage = (m) => {
        const e = JSON.parse(String(m.data)) as Record<string, Record<string, unknown>> & { type: string };
        switch (e.type) {
          case 'conversation_initiation_metadata': {
            const fmt = String(e.conversation_initiation_metadata_event?.agent_output_audio_format ?? '');
            const rate = Number(/pcm_(\d+)/.exec(fmt)?.[1]);
            if (rate && rate !== s.audio.outRate) { player.close(); player = new Player(rate); wire(); }
            break;
          }
          case 'audio': player.playBytes(bytesFromB64(String(e.audio_event?.audio_base_64 ?? ''))); break;
          case 'ping': ws?.send(json({ type: 'pong', event_id: e.ping_event?.event_id })); break;
          case 'user_transcript': cb.onUserText(String(e.user_transcription_event?.user_transcript ?? ''), true); break;
          case 'agent_response': cb.onAssistantText(String(e.agent_response_event?.agent_response ?? ''), true); break;
          case 'interruption': player.clear(); cb.onState('listening'); break;
          case 'client_tool_call': cb.onState('thinking'); cb.onToolCall({ id: String(e.client_tool_call?.tool_call_id), name: String(e.client_tool_call?.tool_name), args: e.client_tool_call?.parameters }); break;
          case 'client_error': cb.onError(String(e.error_event?.message ?? 'Voice error')); break;
        }
      };
    }),
    sendToolResult(id, _name, output) { ws?.send(json({ type: 'client_tool_result', tool_call_id: id, result: output, is_error: false })); },
    interrupt() { player.clear(); cb.onState('listening'); },
    setMuted(m) { cap?.setMuted(m); },
    close() { cap?.stop(); player.close(); ws?.close(); },
  };
}

// ------------------------------------------------------------------ Deepgram Voice Agent

export function deepgramWS(s: VoiceSession, cb: Callbacks): RealtimeTransport {
  let ws: WebSocket | null = null;
  let cap: Capture | null = null;
  const player = new Player(s.audio.outRate);
  player.onStart = () => cb.onState('speaking');
  player.onIdle = () => cb.onState('listening');
  return {
    connect: () => new Promise((resolve, reject) => {
      ws = new WebSocket(s.url, s.protocols);
      ws.binaryType = 'arraybuffer';
      ws.onerror = () => reject(new Error('Could not connect to the voice service.'));
      ws.onclose = () => cb.onClose();
      ws.onmessage = async (m) => {
        if (m.data instanceof ArrayBuffer) { player.playBytes(new Uint8Array(m.data)); return; }
        const e = JSON.parse(String(m.data)) as Record<string, unknown> & { type: string };
        switch (e.type) {
          case 'Welcome': ws!.send(json(s.setup)); break;
          case 'SettingsApplied':
            try {
              cap = await startCapture(s.audio.inRate, (pcm) => { if (ws?.readyState === 1) ws.send(pcm.buffer); });
              cb.onState('listening');
              resolve();
            } catch (err) { reject(err); }
            break;
          case 'UserStartedSpeaking': player.clear(); cb.onState('listening'); break;
          case 'AgentThinking': cb.onState('thinking'); break;
          case 'ConversationText': (e.role === 'user' ? cb.onUserText : cb.onAssistantText)(String(e.content ?? ''), true); break;
          case 'FunctionCallRequest':
            for (const f of (e.functions as { id: string; name: string; arguments: string; client_side?: boolean }[]) ?? []) if (f.client_side !== false) cb.onToolCall({ id: f.id, name: f.name, args: f.arguments });
            break;
          case 'Error': cb.onError(String(e.description ?? 'Voice error')); break;
        }
      };
    }),
    sendToolResult(id, name, output) { ws?.send(json({ type: 'FunctionCallResponse', id, name, content: output })); },
    interrupt() { player.clear(); cb.onState('listening'); },
    setMuted(m) { cap?.setMuted(m); },
    close() { cap?.stop(); player.close(); ws?.close(); },
  };
}

export function transportFor(s: VoiceSession, cb: Callbacks): RealtimeTransport {
  switch (s.provider) {
    case 'openai': return openaiWebRTC(s, cb);
    case 'xai': case 'inworld': return openaiStyleWS(s, cb);
    case 'gemini': return geminiWS(s, cb);
    case 'elevenlabs': return elevenlabsWS(s, cb);
    case 'deepgram': return deepgramWS(s, cb);
  }
}
