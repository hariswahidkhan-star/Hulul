import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Check, ChevronLeft, Copy, Download, FileText, History, Loader2, Mic, MicOff, Paperclip, Pencil, Phone, Plus, RefreshCw, Search, Send, ShieldCheck, Sparkles, Square, StickyNote, Trash2, Volume2, X,
} from 'lucide-react';
import { useSession } from '../lib/session';
import { api } from '../lib/api';
import { toast } from '../components/ui';
import { Markdown } from './Markdown';
import { ChartCard, tablesIn } from './ChartCard';
import { snapshot, fillForm } from './screen';
import { strings, type UiLang } from './i18n';
import { canListen, canSpeak, LANGS, recognitionCtor, Speaker, voicesReady, type Lang } from './speech';
import { VoiceCall } from './VoiceCall';

type UiEv = Record<string, unknown>;
export interface Msg { id?: number; role: 'user' | 'assistant'; content: string; steps?: string[]; ui?: UiEv[]; error?: boolean; voice?: boolean; notice?: string; streaming?: boolean; attachments?: string[] }
interface Status {
  enabled: boolean; configured: boolean; adminAgent: boolean;
  features: { attachments: boolean; dictation: boolean; readAloud: boolean; voiceCalls: string[]; browserSpeech: boolean; agentActions: boolean };
  disclaimer: string; callMaxMinutes: number;
}
interface Conv { id: number; title: string; surface: string; updatedAt: string }
interface Note { id: number; title: string; content: string; createdAt: string }

const SUGGESTIONS: Record<string, string[]> = {
  _: ['Give me an executive summary across all dashboards', 'What are the biggest working-capital risks right now?', 'How is cash flow tracking against forecast?'],
  'ap-aging': ['Summarise AP aging this month vs last month', 'Which vendors are most overdue beyond 90 days?', 'How much of AP is over 180 days?'],
  'ar-aging': ['Summarise receivables and retention this month', 'Who are the top 10 customers by balance?', 'How has the AR balance trended this year?'],
  'financial-kpis': ['Explain the KPIs for the latest YTD period', 'How do DSO and DPO compare with last year?', 'Which channels are behind budget?'],
  'cash-flow': ['What is the closing cash forecast for the year?', 'Which months have negative net cash flow?', 'Compare actual receipts with forecast'],
  'unbilled-revenue': ['Summarise unbilled revenue by age', 'Which customers have the most unbilled revenue over a year old?', 'Which projects carry the largest unbilled balance?'],
  'projects-poc': ['Summarise the project portfolio', 'Which projects are over budget on cost?', 'How is revenue tracking against budget?'],
  admin: ['What needs my attention in the control centre?', 'Which data issues are still open?', 'Show AI usage and spend this month'],
  payments: ['Which payment requests are waiting for review?', 'Summarise payment requests by status', 'What is the total of approved requests not yet paid?'],
  issues: ['Which data issues are open and what do I need to fix?', 'Explain how to fix the most important issue'],
};

/** Read the SSE stream of a chat turn. */
async function streamChat(body: object, signal: AbortSignal, on: (ev: Record<string, unknown>) => void) {
  const res = await fetch('/api/assistant/chat', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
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
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = chunk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
      if (data) on(JSON.parse(data));
    }
  }
}

/** Play read-aloud through the routed provider; fall back to the browser's speech. */
export async function readAloud(text: string, lang: string, preferServer: boolean, onEnd?: () => void): Promise<() => void> {
  if (preferServer) {
    try {
      const r = await fetch('/api/assistant/tts', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 2000) }) });
      if (r.ok) {
        const url = URL.createObjectURL(await r.blob());
        const a = new Audio(url);
        a.onended = () => { URL.revokeObjectURL(url); onEnd?.(); };
        await a.play();
        return () => { a.pause(); URL.revokeObjectURL(url); };
      }
    } catch { /* fall back */ }
  }
  if (!canSpeak()) { onEnd?.(); return () => undefined; }
  speechSynthesis.cancel();
  const sp = new Speaker(lang, 1.03, () => onEnd?.());
  await voicesReady();
  sp.push(text);
  sp.end();
  return () => sp.stop();
}

export function Assistant() {
  const { user, platform } = useSession();
  const loc = useLocation();
  const nav = useNavigate();
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'chat' | 'history' | 'notes'>('chat');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [convId, setConvId] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<Lang>(() => { try { return (localStorage.getItem('hfi-ai-lang') as Lang) || 'en-US'; } catch { return 'en-US'; } });
  const ui: UiLang = lang.startsWith('ar') ? 'ar' : 'en';
  const t = strings(ui);
  const onAdminPage = loc.pathname.startsWith('/admin');
  const [surfacePick, setSurfacePick] = useState<'auto' | 'user' | 'admin'>('auto');
  const surface: 'user' | 'admin' = status?.adminAgent && (surfacePick === 'admin' || (surfacePick === 'auto' && onAdminPage)) ? 'admin' : 'user';
  const [dictating, setDictating] = useState(false);
  const [attach, setAttach] = useState<{ id: number; fileName: string; status: string }[]>([]);
  const [call, setCall] = useState(false);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [q, setQ] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const [actionState, setActionState] = useState<Record<number, string>>({});
  const abortRef = useRef<AbortController | null>(null);
  const recRef = useRef<{ stop(): void } | null>(null);
  const stopAudioRef = useRef<(() => void) | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const page = /^\/d\/([^/]+)/.exec(loc.pathname)?.[1] ?? null;

  const loadStatus = useCallback(() => void api.get<Status>('/api/assistant/status').then(setStatus).catch(() => setStatus(null)), []);
  useEffect(() => { if (user) loadStatus(); }, [user, loadStatus, platform]);
  useEffect(() => { try { localStorage.setItem('hfi-ai-lang', lang); } catch { /* storage unavailable */ } }, [lang]);
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); }, [msgs, open, view]);
  useEffect(() => { if (open && view === 'chat' && !call) setTimeout(() => inputRef.current?.focus(), 50); }, [open, view, call]);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); }
      if (e.key === 'Escape' && open && !call) { setOpen(false); launcherRef.current?.focus(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, call]);
  useEffect(() => () => { abortRef.current?.abort(); recRef.current?.stop(); stopAudioRef.current?.(); }, []);

  const handleUi = useCallback((u: UiEv) => {
    if (typeof u.navigate === 'string') nav(u.navigate);
    if (Array.isArray(u.fillForm)) {
      const r = fillForm(u.fillForm as { label: string; value: string }[]);
      if (r.missing.length) toast(`Could not find: ${r.missing.join(', ')}`, true);
    }
  }, [nav]);

  /** Send a question (or regenerate / edit) and stream the answer. */
  const ask = useCallback(async (text: string, opts: { regenerate?: boolean; editMessageId?: number; voice?: boolean } = {}) => {
    const qtext = text.trim();
    if (!qtext && !opts.regenerate) return;
    const ready = attach.filter((a) => a.status === 'ready');
    setMsgs((m) => {
      let base = m;
      if (opts.regenerate) { const i = base.map((x) => x.role).lastIndexOf('assistant'); if (i >= 0) base = base.slice(0, i); }
      if (opts.editMessageId) { const i = base.findIndex((x) => x.id === opts.editMessageId); if (i >= 0) base = base.slice(0, i); }
      return [...base, ...(opts.regenerate ? [] : [{ role: 'user' as const, content: qtext, voice: opts.voice, attachments: ready.map((a) => a.fileName) }]), { role: 'assistant', content: '', steps: [], ui: [], streaming: true }];
    });
    setAttach([]);
    setBusy(true);
    const ac = new AbortController();
    abortRef.current = ac;
    const patch = (f: (m: Msg) => Msg) => setMsgs((all) => { const c = [...all]; c[c.length - 1] = f(c[c.length - 1]); return c; });
    try {
      await streamChat({ conversationId: convId, message: qtext, attachments: ready.map((a) => a.id), regenerate: opts.regenerate, editMessageId: opts.editMessageId, voice: !!opts.voice, page, surface, screen: snapshot() }, ac.signal, (ev) => {
        switch (ev.type) {
          case 'conversation': setConvId(Number(ev.id)); break;
          case 'notice': patch((m) => ({ ...m, notice: String(ev.message) })); break;
          case 'text': patch((m) => ({ ...m, content: m.content + String(ev.text) })); break;
          case 'tool': patch((m) => ({ ...m, steps: [...(m.steps ?? []), String(ev.label)] })); break;
          case 'ui': patch((m) => ({ ...m, ui: [...(m.ui ?? []), ev.ui as UiEv] })); handleUi(ev.ui as UiEv); break;
          case 'error': patch((m) => ({ ...m, content: m.content ? `${m.content}\n\n${String(ev.message)}` : String(ev.message), error: !m.content })); break;
          case 'saved': {
            const mid = Number(ev.messageId) || undefined;
            setMsgs((all) => {
              const c = [...all];
              c[c.length - 1] = { ...c[c.length - 1], id: mid, streaming: false };
              return c;
            });
            break;
          }
        }
      });
    } catch (e) {
      patch((m) => ac.signal.aborted ? { ...m, content: m.content || '_Stopped._', streaming: false } : { ...m, content: (e as Error).message, error: true, streaming: false });
    } finally {
      patch((m) => ({ ...m, streaming: false }));
      setBusy(false);
      if (abortRef.current === ac) abortRef.current = null;
    }
  }, [attach, convId, page, surface, handleUi]);

  const submit = () => {
    if (busy || (!input.trim())) return;
    if (attach.some((a) => a.status !== 'ready' && a.status !== 'failed')) return toast('Wait for the attachment to finish reading.', true);
    const x = input;
    setInput('');
    void ask(x);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } };

  // ---------------------------------------------------------------- dictation (provider, else browser)
  const dictate = async () => {
    if (dictating) { recRef.current?.stop(); return; }
    const base = input ? input.trimEnd() + ' ' : '';
    if (status?.features.dictation && typeof MediaRecorder !== 'undefined') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        const rec = new MediaRecorder(stream);
        const chunks: Blob[] = [];
        rec.ondataavailable = (e) => chunks.push(e.data);
        rec.onstop = async () => {
          stream.getTracks().forEach((x) => x.stop());
          setDictating(false);
          const fd = new FormData();
          fd.append('audio', new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), 'dictation.webm');
          try {
            const r = await api.upload<{ text: string; discarded?: boolean; message?: string }>('/api/assistant/stt', fd);
            if (r.discarded) toast(r.message ?? 'Discarded.', true);
            else setInput(base + r.text);
          } catch { browserDictate(base); return; }
          inputRef.current?.focus();
        };
        recRef.current = { stop: () => rec.state !== 'inactive' && rec.stop() };
        rec.start();
        setDictating(true);
        setTimeout(() => recRef.current?.stop(), 120_000);
        return;
      } catch { /* fall back to the browser */ }
    }
    browserDictate(base);
  };
  const browserDictate = (base: string) => {
    const C = recognitionCtor();
    if (!C) return toast('Voice input is not available in this browser.', true);
    const rec = new C();
    if (lang !== 'en-US') rec.lang = lang; // only when the person chose a language; otherwise the browser default
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => { let s = ''; for (let i = 0; i < e.results.length; i++) s += e.results[i][0].transcript; setInput(base + s); };
    rec.onerror = (e) => { if (e.error === 'not-allowed') toast('Microphone access was blocked.', true); };
    rec.onend = () => { setDictating(false); recRef.current = null; inputRef.current?.focus(); };
    recRef.current = rec;
    setDictating(true);
    rec.start();
  };

  // ---------------------------------------------------------------- attachments
  const pickFile = async (f: File) => {
    const fd = new FormData();
    fd.append('file', f, f.name);
    try {
      const a = await api.upload<{ id: number; fileName: string; status: string }>('/api/assistant/attachments', fd);
      setAttach((x) => [...x, a]);
      const poll = async () => {
        const s = await api.get<{ id: number; fileName: string; status: string; error?: string }>(`/api/assistant/attachments/${a.id}`);
        setAttach((x) => x.map((y) => (y.id === a.id ? s : y)));
        if (s.status === 'failed') toast(`${s.fileName}: ${s.error ?? 'could not be read'}`, true);
        else if (s.status !== 'ready') setTimeout(() => void poll(), 1500);
      };
      setTimeout(() => void poll(), 1000);
    } catch (e) { toast((e as Error).message, true); }
  };

  // ---------------------------------------------------------------- history & notes
  const loadConvs = useCallback((query = '') => void api.get<{ conversations: Conv[] }>(`/api/assistant/conversations${query ? `?q=${encodeURIComponent(query)}` : ''}`).then((r) => setConvs(r.conversations)), []);
  const openConv = async (id: number) => {
    const r = await api.get<{ messages: { id: number; role: 'user' | 'assistant'; content: string; meta: { tools?: string[]; ui?: UiEv[]; attachments?: string[] } | null; voice: boolean }[] }>(`/api/assistant/conversations/${id}`);
    setMsgs(r.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, steps: m.meta?.tools, ui: m.meta?.ui, voice: m.voice, attachments: m.meta?.attachments })));
    setConvId(id);
    setView('chat');
  };
  const newChat = () => { abortRef.current?.abort(); setMsgs([]); setConvId(null); setView('chat'); setAttach([]); };
  const loadNotes = () => void api.get<{ notes: Note[] }>('/api/assistant/notes').then((r) => setNotes(r.notes));
  const saveNote = async (m: Msg) => { try { const r = await api.send<{ notes: Note[] }>('POST', '/api/assistant/notes', { content: m.content, messageId: m.id }); setNotes(r.notes); toast('Saved to your notes'); } catch (e) { toast((e as Error).message, true); } };

  const decide = async (id: number, confirm: boolean) => {
    setActionState((s) => ({ ...s, [id]: 'running' }));
    try {
      if (confirm) {
        const r = await api.send<{ ok: boolean; message: string }>('POST', `/api/assistant/actions/${id}/confirm`);
        setActionState((s) => ({ ...s, [id]: r.ok ? 'done' : `failed: ${r.message}` }));
        if (r.ok) toast('Change made');
      } else {
        await api.send('POST', `/api/assistant/actions/${id}/cancel`);
        setActionState((s) => ({ ...s, [id]: 'cancelled' }));
      }
    } catch (e) {
      setActionState((s) => ({ ...s, [id]: `failed: ${(e as Error).message}` }));
    }
  };

  const speakMsg = async (text: string) => { stopAudioRef.current?.(); stopAudioRef.current = await readAloud(text.replace(/[#*_`|>-]/g, ' '), lang, !!status?.features.readAloud); };

  const suggestions = useMemo(() => {
    const key = surface === 'admin' ? 'admin' : loc.pathname.startsWith('/payments') ? 'payments' : loc.pathname.startsWith('/issues') ? 'issues' : page ?? '_';
    return SUGGESTIONS[key] ?? SUGGESTIONS._;
  }, [surface, loc.pathname, page]);

  if (!user || !platform || !status || !status.enabled || loc.pathname.startsWith('/account/password')) return null;
  const lastAssistant = msgs.map((m) => m.role).lastIndexOf('assistant');

  return (
    <>
      {!open && (
        <button ref={launcherRef} className="ai-orb-launch" onClick={() => setOpen(true)} aria-label={`${t.ask} (Ctrl+K)`} title={`${t.ask} — Ctrl+K`}>
          <span className="ai-orb-ring" aria-hidden /><span className="ai-orb-ring r2" aria-hidden /><Sparkles size={20} />
        </button>
      )}
      {open && (
        <aside className="ai-panel" role="dialog" aria-label={t.title} dir={ui === 'ar' ? 'rtl' : 'ltr'}>
          <header className="ai-head">
            <div className="ai-title">
              <span className="ai-logo"><Sparkles size={16} /></span>
              <div>
                <div className="ai-name">{t.title}{surface === 'admin' && <span className="badge badge-warn ai-mode-badge"><ShieldCheck size={11} /> {t.admin}</span>}</div>
                <div className="ai-sub">{t.sub}</div>
              </div>
            </div>
            <div className="ai-head-actions">
              <select className="ai-lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label="Language">
                {LANGS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
              {status.adminAgent && (
                <button className={`icon-btn ${surface === 'admin' ? 'on' : ''}`} title={surface === 'admin' ? t.user : t.admin} aria-label={surface === 'admin' ? t.user : t.admin} onClick={() => setSurfacePick(surface === 'admin' ? 'user' : 'admin')}><ShieldCheck size={16} /></button>
              )}
              {status.configured && !call && (status.features.voiceCalls.length > 0 || (status.features.browserSpeech && canListen())) && (
                <button className="icon-btn ai-call-btn" onClick={() => setCall(true)} title={t.call} aria-label={t.call}><Phone size={16} /></button>
              )}
              <button className="icon-btn" onClick={() => { setView(view === 'history' ? 'chat' : 'history'); loadConvs(); }} title={t.history} aria-label={t.history}><History size={16} /></button>
              <button className="icon-btn" onClick={() => { setView(view === 'notes' ? 'chat' : 'notes'); loadNotes(); }} title={t.notes} aria-label={t.notes}><StickyNote size={16} /></button>
              <button className="icon-btn" onClick={newChat} title={t.newChat} aria-label={t.newChat}><Plus size={16} /></button>
              <button className="icon-btn" onClick={() => { setCall(false); setOpen(false); }} title={t.close} aria-label={t.close}><X size={16} /></button>
            </div>
          </header>

          {call ? (
            <VoiceCall status={status} lang={lang} t={t} page={page} onEnd={(transcript, savedConv) => { setCall(false); if (transcript.length) setMsgs((m) => [...m, ...transcript]); if (savedConv) setConvId(savedConv); }} onUi={handleUi} />
          ) : view === 'history' ? (
            <div className="ai-body">
              <button className="btn btn-sm btn-ghost" onClick={() => setView('chat')}><ChevronLeft size={14} /> {t.title}</button>
              <span className="issue-search"><Search size={14} /><input className="input" value={q} onChange={(e) => { setQ(e.target.value); loadConvs(e.target.value); }} placeholder={t.searchHistory} aria-label={t.searchHistory} /></span>
              {!convs.length && <div className="muted">{t.noHistory}</div>}
              {convs.map((c) => (
                <div key={c.id} className="ai-conv">
                  <button className="ai-conv-open" onClick={() => void openConv(c.id)}><b>{c.title}</b><span className="cell-sub">{new Date(c.updatedAt).toLocaleString()}{c.surface === 'admin' ? ' · admin' : ''}</span></button>
                  <button className="icon-btn" title={t.rename} aria-label={t.rename} onClick={async () => { const n = prompt(t.rename, c.title); if (n) { await api.send('PATCH', `/api/assistant/conversations/${c.id}`, { title: n }); loadConvs(q); } }}><Pencil size={13} /></button>
                  <a className="icon-btn" title={t.export} aria-label={t.export} href={`/api/assistant/conversations/${c.id}/export`}><Download size={13} /></a>
                  <button className="icon-btn" title={t.delete} aria-label={t.delete} onClick={async () => { if (confirm(`${t.delete}?`)) { await api.send('DELETE', `/api/assistant/conversations/${c.id}`); if (convId === c.id) newChat(); loadConvs(q); } }}><Trash2 size={13} /></button>
                </div>
              ))}
            </div>
          ) : view === 'notes' ? (
            <div className="ai-body">
              <button className="btn btn-sm btn-ghost" onClick={() => setView('chat')}><ChevronLeft size={14} /> {t.title}</button>
              {!notes.length && <div className="muted">{t.noNotes}</div>}
              {notes.map((n) => (
                <div key={n.id} className="ai-note">
                  <div className="ai-note-head"><b>{n.title}</b><button className="icon-btn" aria-label={t.delete} onClick={async () => { const r = await api.send<{ notes: Note[] }>('DELETE', `/api/assistant/notes/${n.id}`); setNotes(r.notes); }}><Trash2 size={13} /></button></div>
                  <Markdown text={n.content} />
                  <span className="cell-sub">{new Date(n.createdAt).toLocaleString()}</span>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div className="ai-body" ref={scrollRef} aria-live="polite">
                {!status.configured && <div className="alert alert-warn" style={{ margin: 0 }}><div>{t.notConfigured}</div></div>}
                {!msgs.length && status.configured && (
                  <div className="ai-empty">
                    <div className="ai-empty-title">{t.hello} {user.name.split(/\s+/)[0]}</div>
                    <div className="ai-empty-sub">{t.intro}</div>
                    <div className="ai-suggest">{suggestions.map((s) => <button key={s} className="ai-chip" onClick={() => void ask(s)}>{s}</button>)}</div>
                  </div>
                )}
                {msgs.map((m, i) => (
                  <div key={i} className={`ai-msg ai-${m.role} ${m.error ? 'ai-error' : ''}`}>
                    {m.notice && <div className="ai-notice">{m.notice}</div>}
                    {m.role === 'assistant' && m.steps && m.steps.length > 0 && <div className="ai-steps">{m.steps.map((s, j) => <span key={j}>{s}</span>)}</div>}
                    {m.role === 'assistant' ? (
                      <>
                        {m.content ? <Markdown text={m.content} /> : m.streaming ? <div className="ai-typing" aria-label="Thinking"><i /><i /><i /></div> : null}
                        {!m.streaming && tablesIn(m.content).slice(0, 1).map((tb, k) => <ChartCard key={k} table={tb} />)}
                        <UiCards m={m} t={t} actionState={actionState} decide={decide} />
                      </>
                    ) : (
                      <div className="ai-user-text">
                        {m.voice && <Mic size={12} style={{ marginInlineEnd: 4, verticalAlign: -1 }} />}{m.content}
                        {m.attachments?.length ? <div className="ai-att-names">{m.attachments.map((a) => <span key={a}><FileText size={11} /> {a}</span>)}</div> : null}
                      </div>
                    )}
                    {!m.streaming && !busy && (
                      <div className="ai-msg-actions">
                        {m.role === 'assistant' && m.content && !m.error && (
                          <>
                            <button className="icon-btn" title={t.copy} aria-label={t.copy} onClick={() => { void navigator.clipboard?.writeText(m.content); toast('Copied'); }}><Copy size={13} /></button>
                            <button className="icon-btn" title={t.readAloud} aria-label={t.readAloud} onClick={() => void speakMsg(m.content)}><Volume2 size={13} /></button>
                            <button className="icon-btn" title={t.save} aria-label={t.save} onClick={() => void saveNote(m)}><StickyNote size={13} /></button>
                          </>
                        )}
                        {m.role === 'assistant' && i === lastAssistant && <button className="icon-btn" title={t.regenerate} aria-label={t.regenerate} onClick={() => void ask('', { regenerate: true })}><RefreshCw size={13} /></button>}
                        {m.role === 'user' && m.id && <button className="icon-btn" title={t.edit} aria-label={t.edit} onClick={() => { const n = prompt(t.edit, m.content); if (n && n.trim()) void ask(n, { editMessageId: m.id }); }}><Pencil size={13} /></button>}
                      </div>
                    )}
                  </div>
                ))}
                {msgs.length > 0 && !busy && status.disclaimer && <div className="ai-disclaimer">{status.disclaimer}</div>}
              </div>
              <footer className="ai-foot">
                {attach.length > 0 && (
                  <div className="ai-attach-list">
                    {attach.map((a) => <span key={a.id} className={`ai-attach ${a.status}`}>{a.status === 'ready' ? <Check size={12} /> : a.status === 'failed' ? <X size={12} /> : <Loader2 size={12} className="spin" />} {a.fileName}<button className="icon-btn" aria-label="Remove" onClick={() => setAttach((x) => x.filter((y) => y.id !== a.id))}><X size={11} /></button></span>)}
                  </div>
                )}
                <div className="ai-foot-row">
                  {status.features.attachments && (
                    <>
                      <button className="icon-btn ai-mic" onClick={() => fileRef.current?.click()} title={t.attach} aria-label={t.attach} disabled={!status.configured}><Paperclip size={17} /></button>
                      <input ref={fileRef} type="file" hidden accept=".pdf,.docx,.xlsx,.xlsm,.csv,.txt,.md,.png,.jpg,.jpeg,.webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) void pickFile(f); e.target.value = ''; }} />
                    </>
                  )}
                  <textarea ref={inputRef} className="ai-input" rows={1} dir="auto" placeholder={dictating ? t.listening : t.placeholder} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} disabled={!status.configured} aria-label={t.placeholder} />
                  {(status.features.dictation || (status.features.browserSpeech && canListen())) && (
                    <button className={`icon-btn ai-mic ${dictating ? 'on' : ''}`} onClick={() => void dictate()} disabled={!status.configured} title={dictating ? t.stopDictate : t.dictate} aria-label={dictating ? t.stopDictate : t.dictate}>{dictating ? <MicOff size={17} /> : <Mic size={17} />}</button>
                  )}
                  {busy
                    ? <button className="btn btn-sm ai-send" onClick={() => abortRef.current?.abort()} aria-label={t.stop}><Square size={14} /></button>
                    : <button className="btn btn-primary btn-sm ai-send" onClick={submit} disabled={!input.trim() || !status.configured} aria-label={t.send}><Send size={14} /></button>}
                </div>
              </footer>
            </>
          )}
        </aside>
      )}
    </>
  );
}

function UiCards({ m, t, actionState, decide }: { m: Msg; t: ReturnType<typeof strings>; actionState: Record<number, string>; decide: (id: number, ok: boolean) => void }) {
  const evs = m.ui ?? [];
  const sources = [
    ...evs.filter((u) => u.source).map((u) => u.source as { label: string; link?: string }),
    ...evs.filter((u) => Array.isArray(u.sources)).flatMap((u) => u.sources as { label: string; link?: string }[]),
  ];
  const uniq = sources.filter((s, i) => sources.findIndex((x) => x.label === s.label) === i);
  return (
    <>
      {evs.filter((u) => u.action).map((u, k) => {
        const a = u.action as { id: number; title: string; changes: { field: string; from: string; to: string }[]; approve?: boolean };
        const st = actionState[a.id];
        return (
          <div key={k} className="ai-action-card" role="group" aria-label={t.proposal}>
            <div className="ai-action-head"><ShieldCheck size={14} /> {t.proposal}</div>
            <div className="ai-action-title">{a.title}</div>
            <table className="ai-diff"><tbody>{a.changes.map((c, j) => <tr key={j}><th>{c.field}</th><td className="from">{c.from || '—'}</td><td aria-hidden>→</td><td className="to">{c.to}</td></tr>)}</tbody></table>
            {!st && <div className="ai-action-buttons"><button className="btn btn-sm btn-primary" onClick={() => decide(a.id, true)}><Check size={13} /> {a.approve ? t.approve : t.confirm}</button><button className="btn btn-sm" onClick={() => decide(a.id, false)}>{t.cancel}</button></div>}
            {st === 'running' && <div className="muted"><Loader2 size={13} className="spin" /> …</div>}
            {st === 'done' && <div className="ai-test ok"><Check size={13} /> {t.done}</div>}
            {st === 'cancelled' && <div className="muted">{t.cancelled}</div>}
            {st?.startsWith('failed') && <div className="ai-test bad">{st.slice(8)}</div>}
          </div>
        );
      })}
      {evs.filter((u) => u.navigate).map((u, k) => <div key={`n${k}`} className="ai-nav-note">↗ {t.opened}: {String(u.title ?? u.navigate)}</div>)}
      {evs.some((u) => u.fillForm) && <div className="ai-nav-note">✎ {t.filled}</div>}
      {uniq.length > 0 && (
        <div className="ai-sources"><span>{t.sources}:</span>{uniq.map((s, k) => s.link ? <a key={k} href={s.link}>{s.label}</a> : <span key={k}>{s.label}</span>)}</div>
      )}
    </>
  );
}
