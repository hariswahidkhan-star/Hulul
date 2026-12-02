/**
 * Browser speech helpers for the assistant: speech-to-text (Web Speech API SpeechRecognition)
 * and text-to-speech (speechSynthesis). Both run in the browser; no audio leaves the device
 * except through the browser's own recognition service.
 */

/* Minimal typings — the Web Speech recognition API is not in TypeScript's DOM lib. */
export interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

type RecognitionCtor = new () => Recognition;

export function recognitionCtor(): RecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const canListen = () => typeof window !== 'undefined' && !!recognitionCtor();
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

export const LANGS = [
  { value: 'en-US', label: 'English' },
  { value: 'ar-SA', label: 'العربية' },
] as const;
export type Lang = (typeof LANGS)[number]['value'];

/** Pick the most natural-sounding installed voice for a language. */
export function pickVoice(lang: string): SpeechSynthesisVoice | null {
  if (!canSpeak()) return null;
  const all = speechSynthesis.getVoices();
  const base = lang.slice(0, 2).toLowerCase();
  const same = all.filter((v) => v.lang.toLowerCase().startsWith(base));
  if (!same.length) return null;
  const score = (v: SpeechSynthesisVoice) =>
    (/natural|neural|premium|enhanced/i.test(v.name) ? 8 : 0) +
    (/google/i.test(v.name) ? 4 : 0) +
    (/samantha|aria|jenny|guy|daniel|serena|ava|zira|maged|hoda|naayf/i.test(v.name) ? 2 : 0) +
    (v.lang.toLowerCase() === lang.toLowerCase() ? 2 : 0) +
    (v.localService ? 0 : 1);
  return [...same].sort((a, b) => score(b) - score(a))[0];
}

/** Ensure voices are loaded (Chrome loads them asynchronously). */
export function voicesReady(): Promise<void> {
  if (!canSpeak() || speechSynthesis.getVoices().length) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { speechSynthesis.removeEventListener('voiceschanged', done); resolve(); };
    speechSynthesis.addEventListener('voiceschanged', done);
    setTimeout(done, 1500);
  });
}

/** Strip markdown so text reads naturally aloud. */
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|?[-:| ]+\|?\s*$/gm, ' ')
    .replace(/\|/g, ', ')
    .replace(/[*_`#>]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\bSAR\s*([\d.,]+)\s*(bn|b|m|k)?\b/gi, (_m, n: string, u?: string) => `${n}${u ? ' ' + ({ bn: 'billion', b: 'billion', m: 'million', k: 'thousand' } as Record<string, string>)[u.toLowerCase()] : ''} riyals`)
    .replace(/\bSAR\b/g, 'riyals')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Speaks streamed text sentence by sentence so the reply starts playing before the answer is
 * complete. `push` adds streamed text, `end` flushes the rest; `onIdle` fires once everything
 * queued has been spoken after `end`.
 */
export class Speaker {
  private buf = '';
  private pending = 0;
  private ended = false;
  private stopped = false;
  constructor(private lang: string, private rate: number, private onIdle: () => void, private onStart?: () => void) {}

  push(text: string) {
    if (this.stopped) return;
    this.buf += text;
    // Speak complete sentences (., !, ?, Arabic ؟, or line breaks).
    const re = /([\s\S]*?[.!?؟\n])(\s+|$)/;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.buf)) && m[0].length < this.buf.length) {
      const chunk = m[1];
      // Avoid splitting decimals such as 12.4
      if (/\d\.$/.test(chunk) && /^\d/.test(this.buf.slice(m[1].length))) break;
      this.buf = this.buf.slice(m[0].length);
      this.say(chunk);
    }
  }

  end() {
    if (this.stopped) return;
    if (this.buf.trim()) this.say(this.buf);
    this.buf = '';
    this.ended = true;
    if (!this.pending) this.onIdle();
  }

  stop() {
    this.stopped = true;
    this.buf = '';
    if (canSpeak()) speechSynthesis.cancel();
  }

  private say(raw: string) {
    const text = speakable(raw);
    if (!text || !canSpeak()) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = this.lang;
    u.rate = this.rate;
    const v = pickVoice(this.lang);
    if (v) u.voice = v;
    this.pending++;
    u.onstart = () => this.onStart?.();
    const fin = () => {
      this.pending--;
      if (!this.stopped && this.ended && this.pending <= 0) this.onIdle();
    };
    u.onend = fin;
    u.onerror = fin;
    speechSynthesis.speak(u);
  }
}
