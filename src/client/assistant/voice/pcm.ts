/**
 * Shared PCM16 microphone capture and playback for WebSocket voice providers.
 * Capture asks the browser for echo cancellation, noise suppression and automatic gain (far-field microphones).
 * Playback schedules chunks back-to-back; `clear()` stops everything instantly (barge-in).
 * Uses ScriptProcessorNode (no AudioWorklet module, so the page's strict script CSP is unchanged).
 */
export const b64FromBytes = (u8: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
export const bytesFromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export interface Capture { stop(): void; setMuted(m: boolean): void }

export async function startCapture(rate: number, onChunk: (pcm: Int16Array) => void): Promise<Capture> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const ctx = new AudioContext({ sampleRate: rate });
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(2048, 1, 1);
  let muted = false;
  proc.onaudioprocess = (e) => {
    if (muted) return;
    const f = e.inputBuffer.getChannelData(0);
    const out = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) out[i] = Math.max(-1, Math.min(1, f[i])) * 0x7fff;
    onChunk(out);
  };
  src.connect(proc);
  proc.connect(ctx.destination);
  return {
    stop() { proc.disconnect(); src.disconnect(); stream.getTracks().forEach((t) => t.stop()); void ctx.close(); },
    setMuted(m) { muted = m; stream.getAudioTracks().forEach((t) => (t.enabled = !m)); },
  };
}

export class Player {
  private ctx: AudioContext;
  private next = 0;
  private sources = new Set<AudioBufferSourceNode>();
  onIdle: (() => void) | null = null;
  onStart: (() => void) | null = null;
  constructor(private rate: number) { this.ctx = new AudioContext({ sampleRate: rate }); }
  play(pcm: Int16Array) {
    if (!pcm.length) return;
    const buf = this.ctx.createBuffer(1, pcm.length, this.rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.connect(this.ctx.destination);
    const at = Math.max(this.ctx.currentTime + 0.02, this.next);
    if (!this.sources.size) this.onStart?.();
    s.start(at);
    this.next = at + buf.duration;
    this.sources.add(s);
    s.onended = () => { this.sources.delete(s); if (!this.sources.size) this.onIdle?.(); };
  }
  playBytes(u8: Uint8Array) { this.play(new Int16Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + (u8.byteLength & ~1)))); }
  clear() {
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
    this.sources.clear();
    this.next = 0;
  }
  get playing() { return this.sources.size > 0; }
  close() { this.clear(); void this.ctx.close(); }
}
