import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Sparkles, Square } from 'lucide-react';
import { api } from '../lib/api';
import type { Strings } from './i18n';
import { readAloud, type Msg } from './Assistant';
import { recognitionCtor, type Lang } from './speech';
import { transportFor, type CallState, type RealtimeTransport, type VoiceSession } from './voice/transports';

interface Props {
  status: { features: { voiceCalls: string[]; readAloud: boolean }; callMaxMinutes: number };
  lang: Lang;
  t: Strings;
  page: string | null;
  onEnd: (transcript: Msg[], conversationId?: number) => void;
  onUi: (u: Record<string, unknown>) => void;
}

const SECRET = /\b(?:\d[ -]?){12,18}\d\b|\b(pass(word|code)?|pin|otp|cvv|one[- ]time code|verification code)\b/i;

/** Live two-way voice call: a realtime provider when one is configured, otherwise the browser's own speech. */
export function VoiceCall({ status, lang, t, page, onEnd, onUi }: Props) {
  const [state, setState] = useState<CallState | 'ended'>('connecting');
  const [userText, setUserText] = useState('');
  const [botText, setBotText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [left, setLeft] = useState(status.callMaxMinutes * 60);
  const transcript = useRef<Msg[]>([]);
  const transport = useRef<RealtimeTransport | null>(null);
  const session = useRef<VoiceSession | null>(null);
  const started = useRef(Date.now());
  const ended = useRef(false);
  const fallback = useRef<{ stop(): void } | null>(null);
  const convRef = useRef<number | null>(null);

  const finish = async () => {
    if (ended.current) return;
    ended.current = true;
    transport.current?.close();
    fallback.current?.stop();
    setState('ended');
    let conv: number | undefined;
    if (session.current) {
      try {
        const r = await api.send<{ conversationId?: number }>('POST', '/api/assistant/voice/end', { sessionId: session.current.sessionId, seconds: (Date.now() - started.current) / 1000, transcript: transcript.current.map((m) => ({ role: m.role, text: m.content })) });
        conv = r.conversationId;
      } catch { /* ignore */ }
    } else conv = convRef.current ?? undefined;
    onEnd(transcript.current, conv);
  };

  useEffect(() => {
    let cancelled = false;
    const hint = lang !== 'en-US' ? lang : null; // only send a language when the person chose one
    (async () => {
      if (status.features.voiceCalls.length) {
        try {
          const s = await api.send<VoiceSession>('POST', '/api/assistant/voice/session', { language: hint, page });
          if (cancelled) return;
          session.current = s;
          setLeft(s.maxSeconds);
          const tr = transportFor(s, {
            onState: (x) => !ended.current && setState(x),
            onUserText: (text, final) => {
              if (final && SECRET.test(text)) {
                tr.interrupt();
                setUserText('');
                setNotice('That sounded like a password, code or card number — it was discarded. Never say secrets aloud.');
                return;
              }
              setUserText(text);
              if (final && text.trim()) transcript.current.push({ role: 'user', content: text, voice: true });
            },
            onAssistantText: (text, final) => {
              setBotText(text);
              if (final && text.trim()) transcript.current.push({ role: 'assistant', content: text, voice: true });
            },
            onToolCall: async (c) => {
              const r = await api.send<{ content: string; isError?: boolean; ui?: Record<string, unknown> }>('POST', '/api/assistant/voice/tool', { sessionId: s.sessionId, name: c.name, input: c.args }).catch((e) => ({ content: `Tool failed: ${(e as Error).message}`, isError: true, ui: undefined }));
              if (r.ui) onUi(r.ui);
              tr.sendToolResult(c.id, c.name, r.content);
            },
            onError: (m) => setError(m),
            onClose: () => void finish(),
          });
          transport.current = tr;
          await tr.connect();
          started.current = Date.now();
          return;
        } catch (e) {
          if (cancelled) return;
          setError(`${(e as Error).message} — switching to the browser’s voice.`);
          transport.current?.close();
          transport.current = null;
          session.current = null;
        }
      }
      startBrowserLoop(hint);
    })();
    return () => { cancelled = true; void finish(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Server-enforced maximum length, mirrored in the UI.
  useEffect(() => {
    const i = setInterval(() => {
      const max = session.current?.maxSeconds ?? status.callMaxMinutes * 60;
      const rem = Math.max(0, Math.round(max - (Date.now() - started.current) / 1000));
      setLeft(rem);
      if (rem <= 0) void finish();
    }, 1000);
    return () => clearInterval(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Browser fallback: speech recognition → chat (voice style) → read-aloud → listen again. */
  function startBrowserLoop(hint: string | null) {
    const C = recognitionCtor();
    if (!C) { setError('Voice calls need a configured voice provider, or a browser with speech recognition (Chrome, Edge, Safari).'); setState('ended'); return; }
    let stopped = false;
    let stopAudio: (() => void) | null = null;
    fallback.current = { stop: () => { stopped = true; stopAudio?.(); } };
    const listen = () => {
      if (stopped || ended.current) return;
      const rec = new C();
      if (hint) rec.lang = hint;
      rec.interimResults = true;
      rec.continuous = false;
      let final = '';
      rec.onresult = (e) => { let interim = ''; final = ''; for (let i = 0; i < e.results.length; i++) { if (e.results[i].isFinal) final += e.results[i][0].transcript; else interim += e.results[i][0].transcript; } setUserText((final + ' ' + interim).trim()); };
      rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'audio-capture') { setError('Microphone access was blocked.'); stopped = true; } };
      rec.onend = async () => {
        if (stopped || ended.current) return;
        const q = final.trim();
        if (!q) { setTimeout(listen, 250); return; }
        if (SECRET.test(q)) { setNotice('That sounded like a password, code or card number — it was discarded.'); setTimeout(listen, 250); return; }
        transcript.current.push({ role: 'user', content: q, voice: true });
        setState('thinking');
        let answer = '';
        try {
          const res = await fetch('/api/assistant/chat', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: q, voice: true, page, conversationId: convRef.current }) });
          if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? 'The assistant could not answer.');
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf('\n\n')) >= 0) {
              const d = buf.slice(0, i).replace(/^data:\s*/gm, '');
              buf = buf.slice(i + 2);
              const ev = JSON.parse(d) as { type: string; text?: string; id?: number; ui?: Record<string, unknown>; message?: string };
              if (ev.type === 'conversation') convRef.current = ev.id ?? null;
              if (ev.type === 'text') { answer += ev.text; setBotText(answer); }
              if (ev.type === 'ui' && ev.ui) onUi(ev.ui);
              if (ev.type === 'error') answer = ev.message ?? answer;
            }
          }
        } catch (e) { answer = (e as Error).message; }
        transcript.current.push({ role: 'assistant', content: answer, voice: true });
        setBotText(answer);
        setState('speaking');
        stopAudio = await readAloud(answer, lang, status.features.readAloud, () => { setUserText(''); setState('listening'); listen(); });
      };
      setState('listening');
      try { rec.start(); } catch { /* already started */ }
    };
    started.current = Date.now();
    listen();
  }

  const label = error && state === 'ended' ? t.ended : muted ? t.muted : state === 'listening' ? t.listening : state === 'thinking' ? t.thinking : state === 'speaking' ? t.speaking : state === 'ended' ? t.ended : t.connecting;
  const mm = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  return (
    <div className="ai-call">
      <button className={`ai-orb ai-orb-${muted || state === 'ended' ? 'idle' : state}`} onClick={() => state === 'speaking' && transport.current?.interrupt()} aria-label={state === 'speaking' ? t.interrupt : label}>
        <span className="ai-orb-core">{state === 'listening' ? <Mic size={34} /> : <Sparkles size={34} />}</span>
      </button>
      <div className="ai-phase" aria-live="polite">{label}</div>
      <div className="quiet" style={{ fontSize: 12 }}>{session.current ? `${session.current.provider} · ` : ''}{mm}</div>
      {error && <div className="ai-call-error">{error}</div>}
      {notice && <div className="ai-notice">{notice}</div>}
      <div className="ai-heard">{userText}</div>
      {botText && <div className="ai-call-answer">{botText}</div>}
      <div className="ai-call-controls">
        <button className={`ai-ctl ${muted ? 'on' : ''}`} onClick={() => { const m = !muted; setMuted(m); transport.current?.setMuted(m); }} aria-label={muted ? t.unmute : t.mute} title={muted ? t.unmute : t.mute}>{muted ? <MicOff size={20} /> : <Mic size={20} />}</button>
        <button className="ai-ctl ai-ctl-end" onClick={() => void finish()} aria-label={t.end} title={t.end}><PhoneOff size={20} /></button>
        <button className="ai-ctl" onClick={() => transport.current?.interrupt()} disabled={state !== 'speaking'} aria-label={t.interrupt} title={t.interrupt}><Square size={18} /></button>
      </div>
      <div className="ai-call-note">Read-only in calls: to make a change, type it in the chat. The transcript is saved to your conversations.</div>
    </div>
  );
}
