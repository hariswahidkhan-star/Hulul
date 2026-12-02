import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { Copy, Mic, MicOff, Phone, PhoneOff, RotateCcw, Send, Sparkles, Square, Volume2, X } from 'lucide-react';
import { useSession } from '../lib/session';
import { toast } from '../components/ui';
import { Markdown } from './Markdown';
import { canListen, canSpeak, LANGS, recognitionCtor, Speaker, voicesReady, type Lang, type Recognition } from './speech';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  steps?: string[];
  error?: boolean;
  voice?: boolean;
}

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';

const SUGGESTIONS: Record<string, string[]> = {
  _: ['Give me an executive summary across all dashboards', 'What are the biggest risks in working capital right now?', 'How is cash flow tracking against forecast?'],
  'ap-aging': ['Summarise AP aging this month vs last month', 'Which vendors are most overdue beyond 90 days?', 'How much of AP is over 180 days?'],
  'ar-aging': ['Summarise receivables and retention this month', 'Who are the top 10 customers by balance?', 'How has the AR balance trended this year?'],
  'financial-kpis': ['Explain the KPIs for the latest YTD period', 'How do DSO and DPO compare with last year?', 'Which channels are behind budget?'],
  'cash-flow': ['What is the closing cash forecast for the year?', 'Which months have negative net cash flow?', 'Compare actual receipts with forecast'],
  'unbilled-revenue': ['Summarise unbilled revenue by age', 'Which customers have the most unbilled revenue over a year old?', 'Which projects carry the largest unbilled balance?'],
  'projects-poc': ['Summarise the project portfolio', 'Which projects are over budget on cost?', 'How is revenue tracking against budget in the income statement?'],
};

/** Read the assistant's NDJSON stream. */
async function streamChat(
  messages: { role: 'user' | 'assistant'; content: string }[],
  opts: { voice: boolean; page: string | null; signal: AbortSignal },
  on: { text: (t: string) => void; tool: (label: string) => void },
) {
  const res = await fetch('/api/assistant/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, voice: opts.voice, page: opts.page }),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    let msg = `The assistant could not answer (${res.status}).`;
    try { msg = (await res.json()).error ?? msg; } catch { /* not JSON */ }
    if (res.status === 401) window.dispatchEvent(new CustomEvent('hfi:unauthorized'));
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line) as { type: string; text?: string; label?: string; message?: string };
      if (ev.type === 'text' && ev.text) on.text(ev.text);
      else if (ev.type === 'tool' && ev.label) on.tool(ev.label);
      else if (ev.type === 'error') throw new Error(ev.message ?? 'The assistant could not answer.');
    }
  }
}

function load(key: string): Msg[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function Assistant() {
  const { user, platform } = useSession();
  const loc = useLocation();
  const page = /^\/d\/([^/]+)/.exec(loc.pathname)?.[1] ?? null;
  const storeKey = `hfi-ai-${user?.id ?? 0}`;
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>(() => load(storeKey));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<Lang>(() => { try { return (localStorage.getItem('hfi-ai-lang') as Lang) || 'en-US'; } catch { return 'en-US'; } });
  const [dictating, setDictating] = useState(false);
  const [call, setCall] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [heard, setHeard] = useState('');
  const [muted, setMuted] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  const msgsRef = useRef(msgs);
  msgsRef.current = msgs;
  const abortRef = useRef<AbortController | null>(null);
  const recRef = useRef<Recognition | null>(null);
  const speakerRef = useRef<Speaker | null>(null);
  const callRef = useRef({ active: false, muted: false, lang: lang as string, page });
  callRef.current.lang = lang;
  callRef.current.page = page;
  callRef.current.muted = muted;
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { try { sessionStorage.setItem(storeKey, JSON.stringify(msgs.slice(-40))); } catch { /* storage unavailable */ } }, [msgs, storeKey]);
  useEffect(() => { try { localStorage.setItem('hfi-ai-lang', lang); } catch { /* storage unavailable */ } }, [lang]);
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); }, [msgs, open, call]);
  useEffect(() => { if (open && !call) setTimeout(() => inputRef.current?.focus(), 50); }, [open, call]);
  useEffect(() => () => { callRef.current.active = false; abortRef.current?.abort(); recRef.current?.abort(); speakerRef.current?.stop(); }, []);

  /** Send a question; streams the answer into the transcript. Returns when the stream ends. */
  const ask = useCallback(async (text: string, voice: boolean, speaker?: Speaker) => {
    const q = text.trim();
    if (!q) return;
    const history = [...msgsRef.current.filter((m) => !m.error && m.content.trim()), { role: 'user' as const, content: q }].map(({ role, content }) => ({ role, content }));
    setMsgs((m) => [...m, { role: 'user', content: q, voice }, { role: 'assistant', content: '', steps: [], voice }]);
    setBusy(true);
    const ac = new AbortController();
    abortRef.current = ac;
    const patch = (f: (m: Msg) => Msg) => setMsgs((all) => { const c = [...all]; c[c.length - 1] = f(c[c.length - 1]); return c; });
    try {
      await streamChat(history, { voice, page: callRef.current.page, signal: ac.signal }, {
        text: (t) => { patch((m) => ({ ...m, content: m.content + t })); speaker?.push(t); },
        tool: (label) => patch((m) => ({ ...m, steps: [...(m.steps ?? []), label] })),
      });
    } catch (e) {
      if (ac.signal.aborted) {
        patch((m) => ({ ...m, content: m.content || '_Stopped._' }));
      } else {
        const msg = (e as Error).message;
        patch((m) => ({ ...m, content: msg, error: true }));
        speaker?.push(msg);
      }
    } finally {
      setBusy(false);
      if (abortRef.current === ac) abortRef.current = null;
      speaker?.end();
    }
  }, []);

  const submit = () => {
    if (busy || !input.trim()) return;
    const t = input;
    setInput('');
    void ask(t, false);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };

  // ---------------------------------------------------------------- dictation (text mode)
  const dictate = () => {
    if (dictating) { recRef.current?.stop(); return; }
    const C = recognitionCtor();
    if (!C) return toast('Voice input is not supported in this browser. Use Chrome, Edge or Safari.', true);
    const rec = new C();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    const base = input ? input.trimEnd() + ' ' : '';
    rec.onresult = (e) => {
      let t = '';
      for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
      setInput(base + t);
    };
    rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Microphone access was blocked. Allow it in the browser to use voice.', true); };
    rec.onend = () => { setDictating(false); recRef.current = null; inputRef.current?.focus(); };
    recRef.current = rec;
    setDictating(true);
    rec.start();
  };

  // ---------------------------------------------------------------- voice call
  const listen = useCallback(() => {
    const c = callRef.current;
    if (!c.active) return;
    if (c.muted) { setPhase('idle'); return; }
    const C = recognitionCtor();
    if (!C) return;
    const rec = new C();
    rec.lang = c.lang;
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = '';
    let fatal = false;
    rec.onresult = (e) => {
      let interim = '';
      finalText = '';
      for (let i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      setHeard((finalText + ' ' + interim).trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
        fatal = true;
        setCallError(e.error === 'audio-capture' ? 'No microphone was found.' : 'Microphone access was blocked. Allow microphone access for this site and start the call again.');
      }
    };
    rec.onend = () => {
      if (recRef.current === rec) recRef.current = null;
      if (!callRef.current.active || fatal) { if (fatal) { callRef.current.active = false; setPhase('idle'); } return; }
      const q = finalText.trim();
      if (q) {
        setPhase('thinking');
        const sp = new Speaker(callRef.current.lang, 1.03, () => { setHeard(''); listen(); }, () => setPhase('speaking'));
        speakerRef.current = sp;
        void ask(q, true, sp);
      } else {
        setTimeout(() => { if (callRef.current.active && !recRef.current && !speakerRef.current) listen(); }, 200);
      }
    };
    speakerRef.current = null;
    recRef.current = rec;
    setPhase('listening');
    try { rec.start(); } catch { /* already started */ }
  }, [ask]);

  const startCall = async () => {
    if (!canListen() || !canSpeak()) return toast('Voice calls need Chrome, Edge or Safari (speech recognition is not available in this browser).', true);
    setCallError(null);
    setHeard('');
    setMuted(false);
    callRef.current.active = true;
    callRef.current.muted = false;
    setCall(true);
    await voicesReady();
    const first = (user?.name ?? '').split(/\s+/)[0];
    const hello = lang.startsWith('ar') ? `مرحباً ${first}. كيف يمكنني مساعدتك؟` : `Hi ${first}, I'm listening. What would you like to know?`;
    const sp = new Speaker(lang, 1.03, () => listen(), () => setPhase('speaking'));
    speakerRef.current = sp;
    setPhase('speaking');
    sp.push(hello);
    sp.end();
  };

  const interrupt = () => {
    abortRef.current?.abort();
    speakerRef.current?.stop();
    speakerRef.current = null;
    recRef.current?.abort();
    recRef.current = null;
    setHeard('');
    setTimeout(listen, 150);
  };

  const endCall = () => {
    callRef.current.active = false;
    abortRef.current?.abort();
    speakerRef.current?.stop();
    speakerRef.current = null;
    recRef.current?.abort();
    recRef.current = null;
    setCall(false);
    setPhase('idle');
    setHeard('');
  };

  const toggleMute = () => {
    const m = !muted;
    setMuted(m);
    callRef.current.muted = m;
    if (m) { recRef.current?.abort(); recRef.current = null; setPhase((p) => (p === 'listening' ? 'idle' : p)); }
    else if (phase === 'idle' || phase === 'listening') setTimeout(listen, 50);
  };

  const readAloud = (text: string) => {
    if (!canSpeak()) return;
    speechSynthesis.cancel();
    const sp = new Speaker(lang, 1.03, () => undefined);
    void voicesReady().then(() => { sp.push(text); sp.end(); });
  };

  const newChat = () => {
    if (call) endCall();
    abortRef.current?.abort();
    setMsgs([]);
  };

  if (!user || !platform || platform.ai?.enabled === false) return null;
  const configured = platform.ai?.configured !== false;
  const voiceOn = platform.ai?.voice !== false;
  const suggestions = SUGGESTIONS[page ?? '_'] ?? SUGGESTIONS._;
  const lastAnswer = [...msgs].reverse().find((m) => m.role === 'assistant');
  const phaseLabel = callError ? 'Call stopped' : muted ? 'Microphone muted' : phase === 'listening' ? 'Listening…' : phase === 'thinking' ? 'Looking at your data…' : phase === 'speaking' ? 'Speaking — tap to interrupt' : 'Connecting…';

  return (
    <>
      {!open && (
        <button className="ai-fab" onClick={() => setOpen(true)} aria-label="Open Hulul AI assistant">
          <Sparkles size={18} /> <span>Ask AI</span>
        </button>
      )}
      {open && (
        <aside className="ai-panel" role="dialog" aria-label="Hulul AI assistant">
          <header className="ai-head">
            <div className="ai-title">
              <span className="ai-logo"><Sparkles size={16} /></span>
              <div>
                <div className="ai-name">Hulul AI</div>
                <div className="ai-sub">Answers from the dashboards you can access</div>
              </div>
            </div>
            <div className="ai-head-actions">
              <select className="ai-lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label="Voice language">
                {LANGS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
              {voiceOn && configured && !call && (
                <button className="icon-btn ai-call-btn" onClick={startCall} title="Start a voice conversation" aria-label="Start voice call"><Phone size={16} /></button>
              )}
              <button className="icon-btn" onClick={newChat} title="New conversation" aria-label="New conversation"><RotateCcw size={16} /></button>
              <button className="icon-btn" onClick={() => { endCall(); setOpen(false); }} title="Close" aria-label="Close assistant"><X size={16} /></button>
            </div>
          </header>

          {call ? (
            <div className="ai-call">
              <button className={`ai-orb ai-orb-${callError ? 'idle' : muted ? 'idle' : phase}`} onClick={phase === 'speaking' || phase === 'thinking' ? interrupt : undefined} aria-label={phase === 'speaking' ? 'Interrupt' : phaseLabel}>
                <span className="ai-orb-core">{phase === 'listening' ? <Mic size={34} /> : <Sparkles size={34} />}</span>
              </button>
              <div className="ai-phase" aria-live="polite">{phaseLabel}</div>
              {callError && <div className="ai-call-error">{callError}</div>}
              <div className="ai-heard">{heard || (phase === 'listening' ? (lang.startsWith('ar') ? 'تحدث الآن…' : 'Go ahead, I’m listening…') : '')}</div>
              {lastAnswer && lastAnswer.content && phase !== 'listening' && (
                <div className="ai-call-answer">
                  {lastAnswer.steps && lastAnswer.steps.length > 0 && <div className="ai-steps">{lastAnswer.steps.map((s, i) => <span key={i}>{s}</span>)}</div>}
                  {lastAnswer.content}
                </div>
              )}
              <div className="ai-call-controls">
                <button className={`ai-ctl ${muted ? 'on' : ''}`} onClick={toggleMute} aria-label={muted ? 'Unmute microphone' : 'Mute microphone'} title={muted ? 'Unmute' : 'Mute'}>{muted ? <MicOff size={20} /> : <Mic size={20} />}</button>
                <button className="ai-ctl ai-ctl-end" onClick={endCall} aria-label="End call" title="End call"><PhoneOff size={20} /></button>
                <button className="ai-ctl" onClick={interrupt} disabled={phase === 'listening'} aria-label="Interrupt and listen" title="Interrupt"><Square size={18} /></button>
              </div>
              <div className="ai-call-note">Speech is recognised and spoken by your browser. The transcript is kept in the chat.</div>
            </div>
          ) : (
            <>
              <div className="ai-body" ref={scrollRef}>
                {!configured && (
                  <div className="alert alert-warn" style={{ margin: 0 }}>
                    <div>The AI assistant is not configured yet. An administrator must add an Anthropic API key as <code>ANTHROPIC_API_KEY</code> in the server environment.</div>
                  </div>
                )}
                {!msgs.length && configured && (
                  <div className="ai-empty">
                    <div className="ai-empty-title">Hello {user.name.split(/\s+/)[0]} 👋</div>
                    <div className="ai-empty-sub">Ask anything about your financial data — in English or Arabic, by typing, dictating, or starting a voice call. Answers use the same figures as the dashboards and only the dashboards you have access to.</div>
                    <div className="ai-suggest">
                      {suggestions.map((s) => <button key={s} className="ai-chip" onClick={() => void ask(s, false)}>{s}</button>)}
                    </div>
                  </div>
                )}
                {msgs.map((m, i) => (
                  <div key={i} className={`ai-msg ai-${m.role} ${m.error ? 'ai-error' : ''}`}>
                    {m.role === 'assistant' && m.steps && m.steps.length > 0 && (
                      <div className="ai-steps">{m.steps.map((s, j) => <span key={j}>{s}</span>)}</div>
                    )}
                    {m.role === 'assistant' ? (
                      m.content ? <Markdown text={m.content} /> : <div className="ai-typing" aria-label="Thinking"><i /><i /><i /></div>
                    ) : (
                      <div className="ai-user-text">{m.voice && <Mic size={12} style={{ marginRight: 4, verticalAlign: -1 }} />}{m.content}</div>
                    )}
                    {m.role === 'assistant' && m.content && !m.error && !(busy && i === msgs.length - 1) && (
                      <div className="ai-msg-actions">
                        <button className="icon-btn" title="Copy" aria-label="Copy answer" onClick={() => { void navigator.clipboard?.writeText(m.content); toast('Copied'); }}><Copy size={13} /></button>
                        {canSpeak() && <button className="icon-btn" title="Read aloud" aria-label="Read answer aloud" onClick={() => readAloud(m.content)}><Volume2 size={13} /></button>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <footer className="ai-foot">
                <textarea
                  ref={inputRef}
                  className="ai-input"
                  rows={1}
                  dir="auto"
                  placeholder={dictating ? 'Listening…' : 'Ask about AP, AR, cash flow, KPIs, projects…'}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={onKey}
                  disabled={!configured}
                />
                {canListen() && voiceOn && (
                  <button className={`icon-btn ai-mic ${dictating ? 'on' : ''}`} onClick={dictate} disabled={!configured} title={dictating ? 'Stop dictation' : 'Dictate'} aria-label={dictating ? 'Stop dictation' : 'Dictate question'}>
                    {dictating ? <MicOff size={17} /> : <Mic size={17} />}
                  </button>
                )}
                {busy ? (
                  <button className="btn btn-sm ai-send" onClick={() => abortRef.current?.abort()} aria-label="Stop answer"><Square size={14} /></button>
                ) : (
                  <button className="btn btn-primary btn-sm ai-send" onClick={submit} disabled={!input.trim() || !configured} aria-label="Send"><Send size={14} /></button>
                )}
              </footer>
            </>
          )}
        </aside>
      )}
    </>
  );
}
