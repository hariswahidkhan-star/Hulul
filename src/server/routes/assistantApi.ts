/**
 * Assistant endpoints (signed-in users): streaming chat (SSE) with stored conversations, notes, pending-action
 * confirmation, attachments, dictation / read-aloud, live voice sessions and status.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { audit } from '../db';
import { requireAuth, sessionToken } from '../auth';
import { aiConfigured, canUseAdminAgent, chat } from '../assistant';
import { ActionError, cancelAction, confirmAction } from '../ai/actions';
import { aiConfig, on } from '../ai/config';
import { addMessage, addNote, createConversation, deleteConversation, deleteNote, exportConversation, getMessages, listConversations, listNotes, ownConversation, renameConversation, truncateFrom } from '../ai/conversations';
import { addAttachment, attachmentStatus, attachmentText, KbError } from '../ai/knowledge';
import { speak, transcribe } from '../ai/media';
import { candidates } from '../ai/routing';
import { chatCandidates } from '../ai/runner';
import { looksLikeSecret, scrub } from '../ai/safety';
import { parseSnapshot } from '../ai/tools';
import { checkSpend, recordUsage, SpendLimited } from '../ai/usage';
import { endVoiceSession, realtimeProviders, startVoiceSession, voiceToolCall } from '../ai/voice';
import { isAiOwner } from './aiAdmin';

export const assistantApi = Router();
assistantApi.use(requireAuth);

const h = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 26 * 1024 * 1024, files: 1 } });

function guard(res: Response): boolean {
  if (!on('aiEnabled')) { res.status(403).json({ error: 'The AI assistant has been turned off by the AI owner.' }); return false; }
  return true;
}

assistantApi.get('/status', (req, res) => {
  const cfg = aiConfig();
  res.json({
    enabled: cfg.aiEnabled !== 'false',
    configured: aiConfigured(),
    adminAgent: canUseAdminAgent(req.user!),
    features: {
      attachments: cfg.aiAttachments === 'true',
      dictation: cfg.aiDictation !== 'false' && candidates('stt').length > 0,
      readAloud: cfg.aiReadAloud !== 'false' && candidates('tts').length > 0,
      voiceCalls: cfg.aiVoiceCalls !== 'false' ? realtimeProviders() : [],
      browserSpeech: cfg.aiDictation !== 'false' || cfg.aiReadAloud !== 'false',
      agentActions: cfg.aiAgentActions !== 'false',
    },
    chatProviders: chatCandidates('chat').map((c) => c.provider),
    disclaimer: cfg.aiDisclaimer,
    callMaxMinutes: Number(cfg.aiCallMaxMinutes) || 15,
  });
});

// ------------------------------------------------------------------ chat (SSE)

assistantApi.post('/chat', h(async (req, res) => {
  if (!guard(res)) return;
  if (!aiConfigured()) return res.status(503).json({ error: 'The AI assistant is not configured yet. The AI owner must add a chat provider key under Administration → AI providers.' });
  const user = req.user!;
  const surface = req.body?.surface === 'admin' ? 'admin' : 'user';
  if (surface === 'admin' && !canUseAdminAgent(user)) return res.status(403).json({ error: 'The admin agent is only available to administrators.' });
  const voice = req.body?.voice === true;
  const raw = typeof req.body?.message === 'string' ? req.body.message.slice(0, 8000) : '';
  const regenerate = req.body?.regenerate === true;
  if (!raw.trim() && !regenerate) return res.status(400).json({ error: 'Write a question first.' });
  if (voice && looksLikeSecret(raw)) return res.status(400).json({ error: 'That sounded like a password or code, so it was not sent. Never say secrets aloud.' });
  const attachIds = Array.isArray(req.body?.attachments) ? (req.body.attachments as unknown[]).map(Number).filter(Number.isInteger).slice(0, 5) : [];
  if (attachIds.length && !on('aiAttachments')) return res.status(403).json({ error: 'File attachments are turned off.' });
  try {
    checkSpend(user.id, 'chat', { countQuestion: true });
  } catch (e) {
    if (e instanceof SpendLimited) {
      recordUsage({ feature: 'chat', provider: 'none', model: 'none', userId: user.id, status: 'limited', error: e.scope });
      return res.status(429).json({ error: e.message });
    }
    throw e;
  }
  const { text: message, removed } = scrub(raw);

  // Conversation: the person's own, or a new one.
  let convId = Number(req.body?.conversationId) || 0;
  if (convId && !ownConversation(user.id, convId)) return res.status(404).json({ error: 'Conversation not found.' });
  if (!convId) convId = createConversation(user.id, surface, message.replace(/\s+/g, ' ').slice(0, 60) || 'New conversation');
  if (regenerate) {
    const msgs = getMessages(user.id, convId) ?? [];
    const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant');
    if (lastAssistant) truncateFrom(user.id, convId, lastAssistant.id);
  } else {
    const editId = Number(req.body?.editMessageId) || 0;
    if (editId) truncateFrom(user.id, convId, editId);
    const att = attachmentText(user.id, attachIds);
    addMessage(convId, 'user', message, att.names.length ? { attachments: att.names, attachmentIds: attachIds } : null, voice);
  }
  const stored = getMessages(user.id, convId) ?? [];
  if (!stored.length || stored[stored.length - 1].role !== 'user') return res.status(400).json({ error: 'Nothing to answer.' });
  const history = stored.slice(-30).map((m) => {
    const ids = (m.meta?.attachmentIds as number[] | undefined) ?? [];
    const extra = m.role === 'user' && ids.length ? `\n\n${attachmentText(user.id, ids).text}` : '';
    return { role: m.role, content: (m.content || '(empty)') + extra };
  });
  while (history.length && history[0].role !== 'user') history.shift();

  audit(user.email, voice ? 'ai.voice' : 'ai.chat', surface === 'admin' ? 'admin-agent' : str(req.body?.page, 40) || undefined, `conversation ${convId}`);

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const send = (e: object) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  send({ type: 'conversation', id: convId, title: ownConversation(user.id, convId)?.title });
  if (removed.length) send({ type: 'notice', message: 'Something that looked like a password, code, card or account number was removed from your message before it was sent or saved.' });

  let answer = '';
  const tools: string[] = [];
  const ui: Record<string, unknown>[] = [];
  let provider = '';
  let model = '';
  try {
    for await (const ev of chat({ user, token: sessionToken(req)!, surface, aiOwner: isAiOwner(user), history, voice, page: str(req.body?.page, 60) || null, screen: parseSnapshot(req.body?.screen), signal: ac.signal })) {
      if (ev.type === 'text') answer += ev.text;
      if (ev.type === 'tool') tools.push(ev.label);
      if (ev.type === 'ui') ui.push(ev.ui);
      if (ev.type === 'done') { provider = ev.provider; model = ev.model; }
      send(ev);
    }
  } catch (e) {
    if (!ac.signal.aborted) {
      const status = (e as { status?: number }).status;
      console.error('[assistant] turn failed', status ?? '', (e as Error).message);
      send({ type: 'error', message: e instanceof SpendLimited ? e.message : status === 401 || status === 403 ? 'The AI service rejected the provider key. The AI owner must check it under AI providers.' : status === 429 ? 'The AI service is busy or out of quota. Please try again shortly.' : 'The AI service could not answer just now. Please try again.' });
    }
  }
  const msgId = answer || ui.length ? addMessage(convId, 'assistant', ac.signal.aborted ? `${answer}\n\n_(stopped)_` : answer, { tools, ui, provider, model }, voice) : null;
  send({ type: 'saved', messageId: msgId, conversationId: convId });
  res.end();
}));

// ------------------------------------------------------------------ conversations & notes

assistantApi.get('/conversations', (req, res) => res.json({ conversations: listConversations(req.user!.id, str(req.query.q, 100) || undefined) }));
assistantApi.get('/conversations/:id', (req, res) => {
  const c = ownConversation(req.user!.id, Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'Conversation not found.' });
  res.json({ conversation: c, messages: getMessages(req.user!.id, c.id) });
});
assistantApi.patch('/conversations/:id', (req, res) => {
  if (!renameConversation(req.user!.id, Number(req.params.id), str(req.body?.title, 120) || 'Conversation')) return res.status(404).json({ error: 'Conversation not found.' });
  res.json({ ok: true });
});
assistantApi.delete('/conversations/:id', (req, res) => {
  if (!deleteConversation(req.user!.id, Number(req.params.id))) return res.status(404).json({ error: 'Conversation not found.' });
  audit(req.user!.email, 'ai.conversation-deleted', req.params.id);
  res.json({ ok: true });
});
assistantApi.get('/conversations/:id/export', (req, res) => {
  const md = exportConversation(req.user!.id, Number(req.params.id));
  if (!md) return res.status(404).json({ error: 'Conversation not found.' });
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="hulul-ai-conversation-${req.params.id}.md"`);
  res.end(md);
});
assistantApi.get('/notes', (req, res) => res.json({ notes: listNotes(req.user!.id) }));
assistantApi.post('/notes', (req, res) => {
  const content = scrub(str(req.body?.content, 20000)).text;
  if (!content) return res.status(400).json({ error: 'Nothing to save.' });
  addNote(req.user!.id, str(req.body?.title, 120) || content.slice(0, 60), content, Number(req.body?.messageId) || undefined);
  res.json({ notes: listNotes(req.user!.id) });
});
assistantApi.delete('/notes/:id', (req, res) => {
  deleteNote(req.user!.id, Number(req.params.id));
  res.json({ notes: listNotes(req.user!.id) });
});

// ------------------------------------------------------------------ pending actions

assistantApi.post('/actions/:id/confirm', h(async (req, res) => {
  try {
    res.json(await confirmAction(Number(req.params.id), req.user!, sessionToken(req)!));
  } catch (e) {
    if (e instanceof ActionError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
}));
assistantApi.post('/actions/:id/cancel', (req, res) => {
  try {
    cancelAction(Number(req.params.id), req.user!);
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof ActionError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

// ------------------------------------------------------------------ attachments

assistantApi.post('/attachments', upload.single('file'), (req, res) => {
  if (!guard(res)) return;
  if (!on('aiAttachments')) return res.status(403).json({ error: 'File attachments are turned off by the AI owner.' });
  if (!req.file) return res.status(400).json({ error: 'Choose a file.' });
  try {
    const id = addAttachment(req.user!.id, Buffer.from(req.file.originalname, 'latin1').toString('utf8'), req.file.buffer);
    res.status(201).json(attachmentStatus(req.user!.id, id));
  } catch (e) {
    if (e instanceof KbError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});
assistantApi.get('/attachments/:id', (req, res) => {
  const a = attachmentStatus(req.user!.id, Number(req.params.id));
  if (!a) return res.status(404).json({ error: 'Attachment not found.' });
  res.json(a);
});

// ------------------------------------------------------------------ dictation & read-aloud

const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });

assistantApi.post('/stt', audioUpload.single('audio'), h(async (req, res) => {
  if (!guard(res)) return;
  if (!on('aiDictation')) return res.status(403).json({ error: 'Dictation is turned off.' });
  if (!candidates('stt').length) return res.status(404).json({ error: 'No speech-to-text provider; use the browser.', code: 'NO_PROVIDER' });
  if (!req.file) return res.status(400).json({ error: 'No audio.' });
  try {
    const lang = str(req.body?.language, 10) || null; // only when the person chose a language
    const r = await transcribe(req.file.buffer, req.file.mimetype || 'audio/webm', lang, req.user!.id);
    if (looksLikeSecret(r.text)) return res.json({ text: '', discarded: true, message: 'That sounded like a password or code, so it was discarded.' });
    res.json({ text: r.text, language: r.language });
  } catch (e) {
    if (e instanceof SpendLimited) return res.status(429).json({ error: e.message });
    res.status(502).json({ error: 'Dictation failed; using the browser instead.', code: 'FAILED' });
  }
}));

assistantApi.post('/tts', h(async (req, res) => {
  if (!guard(res)) return;
  if (!on('aiReadAloud')) return res.status(403).json({ error: 'Read-aloud is turned off.' });
  if (!candidates('tts').length) return res.status(404).json({ error: 'No text-to-speech provider; use the browser.', code: 'NO_PROVIDER' });
  const text = scrub(str(req.body?.text, 2000)).text;
  if (!text) return res.status(400).json({ error: 'No text.' });
  try {
    const r = await speak(text, req.user!.id);
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Cache-Control', 'no-store');
    res.end(r.audio);
  } catch (e) {
    if (e instanceof SpendLimited) return res.status(429).json({ error: e.message });
    res.status(502).json({ error: 'Read-aloud failed; using the browser instead.', code: 'FAILED' });
  }
}));

// ------------------------------------------------------------------ live voice calls

assistantApi.post('/voice/session', h(async (req, res) => {
  if (!guard(res)) return;
  if (!on('aiVoiceCalls')) return res.status(403).json({ error: 'Voice calls are turned off.' });
  try {
    res.json(await startVoiceSession(req, { provider: str(req.body?.provider, 30) || null, language: str(req.body?.language, 10) || null, page: str(req.body?.page, 60) || null }));
  } catch (e) {
    if (e instanceof SpendLimited) return res.status(429).json({ error: e.message });
    const status = (e as { status?: number }).status ?? 502;
    res.status(status >= 400 && status < 600 ? status : 502).json({ error: (e as Error).message });
  }
}));
assistantApi.post('/voice/tool', h(async (req, res) => {
  res.json(await voiceToolCall(req, Number(req.body?.sessionId), str(req.body?.name, 60), req.body?.input));
}));
assistantApi.post('/voice/end', (req, res) => {
  const conversationId = endVoiceSession(req.user!.id, Number(req.body?.sessionId), Number(req.body?.seconds) || 0, Array.isArray(req.body?.transcript) ? req.body.transcript : []);
  res.json({ ok: true, conversationId });
});
