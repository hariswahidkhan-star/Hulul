import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { MODULES } from '../../shared/modules';
import type { DashboardConfig, ModuleId } from '../../shared/types';
import {
  clearFailures, clearSessionCookie, createSession, destroySession, hashPassword, isThrottled, recordFailure, requireAnyCap, requireAuth, requireCap, parsePermissions,
  sessionToken, setSessionCookie, validatePasswordStrength, verifyPassword,
} from '../auth';
import { audit, db, DEFAULT_SETTINGS, getSettings, nowIso } from '../db';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ADMIN_ONLY_GRANTS, atLeast, CAPABILITIES, hasCap, LEVELS, levelFor, normalisePermissions, type AccessLevel, type Capability, type Permissions } from '../../shared/access';
import { redactForSummary } from '../redact';
import { aiConfigured, chat, validateHistory } from '../assistant';
import { checkSpend, recordUsage, SpendLimited } from '../ai/usage';
import { aiAdmin, isAiOwner } from './aiAdmin';
import { act, addFiles, canUsePayments, createRequest, editRequest, getFile, getRequest, listRequests, MAX_FILE_MB, MAX_FILES, PAY_CATEGORIES, PayError, paymentsWorkbook, removeFile, type PayAction } from '../payments';
import { listNotifications, markRead, people, postTeams, validTeamsUrl } from '../notify';
import { isAssignee, ISSUE_STATUSES, issuesFor, issuesWorkbook, listIssues, shareIssueToTeams, updateIssue, type IssueStatus } from '../issues';
import { getDataGz, getMeta, getReport, getSource, ingest, listDatasets, publish, revalidate, publishedCrossChecks, publishedFor, remove, unpublish, UploadError } from '../datasets';

export const api = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024, files: 1 } });

type Handler = (req: Request, res: Response) => unknown | Promise<unknown>;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res)).catch(next);
};
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function dashboards(): DashboardConfig[] {
  const rows = db.prepare('SELECT module_id, title, description, enabled, sort_order FROM dashboards ORDER BY sort_order, module_id').all() as {
    module_id: ModuleId; title: string; description: string; enabled: number; sort_order: number;
  }[];
  return rows.filter((r) => MODULES.some((m) => m.id === r.module_id)).map((r) => ({ moduleId: r.module_id, title: r.title, description: r.description, enabled: !!r.enabled, sortOrder: r.sort_order }));
}

// ------------------------------------------------------------------ public
api.get('/health', (_req, res) => res.json({ ok: true, time: nowIso() }));

api.post('/auth/login', h((req, res) => {
  const email = str(req.body?.email, 200).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const key = `${email}|${req.ip}`;
  if (isThrottled(key)) return res.status(429).json({ error: 'Too many failed attempts. Try again in a few minutes.' });
  const u = db.prepare('SELECT id, email, name, role, password_hash, active, must_change_password FROM users WHERE email = ?').get(email) as
    | { id: number; email: string; name: string; role: string; password_hash: string; active: number; must_change_password: number }
    | undefined;
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) {
    recordFailure(key);
    audit(email || null, 'auth.failed', undefined, `IP ${req.ip}`);
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  clearFailures(key);
  const { token, expires } = createSession(u.id);
  setSessionCookie(res, token, expires);
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), u.id);
  audit(u.email, 'auth.login');
  res.json({ user: { id: u.id, email: u.email, name: u.name, role: u.role, mustChangePassword: !!u.must_change_password } });
}));

api.post('/auth/logout', (req, res) => {
  const t = sessionToken(req);
  if (t) destroySession(t);
  clearSessionCookie(res);
  res.json({ ok: true });
});

api.get('/auth/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not signed in.' });
  res.json({ user: req.user });
});

api.post('/auth/password', requireAuth, h((req, res) => {
  const current = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const next = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as { password_hash: string };
  if (!verifyPassword(current, row.password_hash)) return res.status(400).json({ error: 'Current password is incorrect.' });
  const weak = validatePasswordStrength(next);
  if (weak) return res.status(400).json({ error: weak });
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(next), req.user!.id);
  audit(req.user!.email, 'auth.password-changed');
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ AI assistant

api.post('/assistant/chat', requireAuth, h(async (req, res) => {
  const st = getSettings();
  if (st.aiEnabled === 'false') return res.status(403).json({ error: 'The AI assistant has been turned off by an administrator.' });
  if (!aiConfigured()) return res.status(503).json({ error: 'The AI assistant is not configured yet. The AI owner must add a chat provider key under Administration → AI providers.' });
  const history = validateHistory(req.body?.messages);
  if (typeof history === 'string') return res.status(400).json({ error: history });
  const voice = req.body?.voice === true && st.aiVoiceEnabled !== 'false';
  try {
    checkSpend(req.user!.id, 'chat', { countQuestion: true });
  } catch (e) {
    if (e instanceof SpendLimited) {
      recordUsage({ feature: 'chat', provider: 'none', model: 'none', userId: req.user!.id, status: 'limited', error: e.scope });
      return res.status(429).json({ error: e.message });
    }
    throw e;
  }
  const question = history[history.length - 1].content;
  audit(req.user!.email, voice ? 'ai.voice' : 'ai.chat', typeof req.body?.page === 'string' ? str(req.body.page, 40) : undefined, question.slice(0, 300));

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const send = (e: object) => res.write(JSON.stringify(e) + '\n');
  try {
    for await (const ev of chat(req.user!, history, { voice, page: typeof req.body?.page === 'string' ? req.body.page : null, signal: ac.signal })) send(ev);
  } catch (e) {
    if (!ac.signal.aborted) {
      const status = (e as { status?: number }).status;
      console.error('[assistant] request failed', status ?? '', (e as Error).message);
      if (e instanceof SpendLimited) send({ type: 'error', message: e.message });
      else send({ type: 'error', message: status === 401 ? 'The AI service rejected the provider key. The AI owner must check it under Administration → AI providers.' : status === 429 ? 'The AI service is busy right now. Please try again in a moment.' : 'The AI service could not answer just now. Please try again.' });
    }
  }
  res.end();
}));

// ------------------------------------------------------------------ data issues (assignees and data administrators)
api.get('/issues/mine', requireAuth, (req, res) => res.json(issuesFor(req.user!.id)));

api.patch('/issues/:key', requireAuth, (req, res) => {
  const key = str(req.params.key, 200);
  const canData = hasCap(req.user!, 'data');
  if (!canData && !isAssignee(key, req.user!.id)) return res.status(403).json({ error: 'Only the assignee or a data administrator can update this issue.' });
  const status = req.body?.status as IssueStatus | undefined;
  if (status !== undefined && !ISSUE_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  const assignee = req.body?.assignee === undefined || !canData ? undefined : str(req.body.assignee, 160) || null;
  const note = str(req.body?.note, 2000) || undefined;
  if (!updateIssue(key, req.user!, { status, assignee, note })) return res.status(404).json({ error: 'Issue not found.' });
  audit(req.user!.email, 'issue.update', key, [status && `status ${status}`, assignee !== undefined && `assignee ${assignee ?? '—'}`, note && 'note added'].filter(Boolean).join(', '));
  res.json(canData && req.query.scope !== 'mine' ? listIssues() : issuesFor(req.user!.id));
});

// ------------------------------------------------------------------ payment requests
const payUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: MAX_FILES } });
const requirePayments = (req: Request, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  if (!canUsePayments(req.user)) return res.status(403).json({ error: 'You do not have access to payment requests.' });
  next();
};
const pay = (fn: (req: Request, res: Response) => unknown | Promise<unknown>) => h(async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e instanceof PayError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});
const files = (req: Request) => ((req.files as Express.Multer.File[] | undefined) ?? []).map((f) => ({ originalname: Buffer.from(f.originalname, 'latin1').toString('utf8'), buffer: f.buffer, size: f.size }));

api.get('/payments', requireAuth, requirePayments, (req, res) => res.json({ requests: listRequests(req.user!), categories: PAY_CATEGORIES, maxFileMb: MAX_FILE_MB, maxFiles: MAX_FILES }));
api.get('/payments/export', requireAuth, requirePayments, h(async (req, res) => {
  const buf = await paymentsWorkbook(req.user!, getSettings().companyName);
  audit(req.user!.email, 'payment.export');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Payment-requests-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.end(buf);
}));
api.post('/payments', requireAuth, requirePayments, payUpload.array('files', MAX_FILES), pay((req, res) => res.status(201).json(createRequest(req.user!, req.body ?? {}, files(req)))));
api.get('/payments/:id', requireAuth, requirePayments, pay((req, res) => res.json(getRequest(req.user!, Number(req.params.id)))));
api.patch('/payments/:id', requireAuth, requirePayments, pay((req, res) => res.json(editRequest(req.user!, Number(req.params.id), req.body ?? {}))));
api.post('/payments/:id/files', requireAuth, requirePayments, payUpload.array('files', MAX_FILES), pay((req, res) => res.json(addFiles(req.user!, Number(req.params.id), files(req)))));
api.delete('/payments/:id/files/:fileId', requireAuth, requirePayments, pay((req, res) => res.json(removeFile(req.user!, Number(req.params.id), Number(req.params.fileId)))));
api.get('/payments/:id/files/:fileId', requireAuth, requirePayments, pay((req, res) => {
  const f = getFile(req.user!, Number(req.params.id), Number(req.params.fileId));
  audit(req.user!.email, 'payment.file-download', `PR ${req.params.id}`, f.name);
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `${req.query.inline === '1' && /pdf|image/.test(f.mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.end(f.buf);
}));
api.post('/payments/:id/actions', requireAuth, requirePayments, pay((req, res) => res.json(act(req.user!, Number(req.params.id), String(req.body?.action ?? '') as PayAction, req.body ?? {}))));

// ------------------------------------------------------------------ notifications
api.get('/notifications', requireAuth, (req, res) => res.json(listNotifications(req.user!.id)));
api.post('/notifications/read', requireAuth, (req, res) => {
  markRead(req.user!.id, typeof req.body?.id === 'number' ? req.body.id : undefined);
  res.json(listNotifications(req.user!.id));
});
/** People that can be assigned or @mentioned (name and email only). */
api.get('/people', requireAuth, (_req, res) => res.json({ people: people().map(({ name, email }) => ({ name, email })) }));

// ------------------------------------------------------------------ platform (signed-in users)
api.get('/platform', requireAuth, (req, res) => {
  const canConfig = hasCap(req.user!, 'config') || hasCap(req.user!, 'data');
  const list = dashboards()
    .map((d) => ({ d, access: levelFor(req.user!, d.moduleId) }))
    .filter(({ d, access }) => access !== 'none' && (d.enabled || canConfig))
    .map(({ d, access }) => {
      const meta = MODULES.find((m) => m.id === d.moduleId)!;
      const ds = publishedFor(d.moduleId);
      return { ...meta, ...d, dataset: ds, access };
    });
  const { teamsWebhookUrl, ...st } = getSettings();
  res.json({ settings: { ...st, teamsConfigured: teamsWebhookUrl ? 'true' : 'false' }, dashboards: list, user: req.user, ai: { enabled: st.aiEnabled !== 'false', configured: aiConfigured(), voice: st.aiVoiceEnabled !== 'false', owner: isAiOwner(req.user!) } });
});

const summaryCache = new Map<number, Buffer>();
/** Summary-level copy of a dataset with record-level data removed (cached per dataset version). */
function summaryGz(id: number): Buffer {
  let gz = summaryCache.get(id);
  if (!gz) {
    const full = JSON.parse(gunzipSync(getDataGz(id)!).toString('utf8'));
    gz = gzipSync(JSON.stringify(redactForSummary(full)));
    if (summaryCache.size > 20) summaryCache.clear();
    summaryCache.set(id, gz);
  }
  return gz;
}

/** Published dataset for a module. Admins may preview any version with ?datasetId=. */
api.get('/modules/:id/data', requireAuth, (req, res) => {
  const moduleId = req.params.id;
  const dash = dashboards().find((d) => d.moduleId === moduleId);
  if (!dash) return res.status(404).json({ error: 'Unknown dashboard.' });
  const access = levelFor(req.user!, moduleId);
  if (access === 'none') return res.status(403).json({ error: 'You do not have access to this dashboard.' });
  const canData = hasCap(req.user!, 'data');
  if (!dash.enabled && !canData && !hasCap(req.user!, 'config')) return res.status(403).json({ error: 'This dashboard is disabled.' });
  let meta = publishedFor(moduleId);
  if (req.query.datasetId) {
    if (!canData) return res.status(403).json({ error: 'Only data administrators can preview unpublished versions.' });
    meta = getMeta(Number(req.query.datasetId));
    if (!meta || meta.moduleId !== moduleId) return res.status(404).json({ error: 'Dataset not found.' });
  }
  if (!meta) return res.status(404).json({ error: 'No published data for this dashboard yet.', code: 'NO_DATA' });
  const gz = access === 'summary' ? summaryGz(meta.id) : getDataGz(meta.id)!;
  const report = getReport(meta.id)!;
  res.setHeader('X-Access-Level', access);
  res.setHeader('X-Dataset-Meta', encodeURIComponent(JSON.stringify(meta)));
  res.setHeader('X-Validation-Summary', encodeURIComponent(JSON.stringify({ status: report.status, summary: report.summary })));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Cache-Control', 'private, no-cache');
  const etag = `"ds-${meta.id}-${access === 'summary' ? 's' : 'f'}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Vary', 'Cookie');
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.end(gz);
});

api.get('/modules/:id/validation', requireAuth, (req, res) => {
  if (levelFor(req.user!, req.params.id) === 'none') return res.status(403).json({ error: 'You do not have access to this dashboard.' });
  const meta = publishedFor(req.params.id);
  if (!meta) return res.status(404).json({ error: 'No published data.' });
  res.json({ meta, report: getReport(meta.id) });
});

// ------------------------------------------------------------------ admin
const admin = Router();
admin.use(requireAnyCap);

admin.get('/overview', (_req, res) => {
  const users = db.prepare('SELECT COUNT(*) AS n, SUM(active) AS a FROM users').get() as { n: number; a: number };
  const recent = db.prepare('SELECT id, at, user_email, action, target, detail FROM audit_log ORDER BY id DESC LIMIT 8').all();
  res.json({
    modules: dashboards().map((d) => ({ ...MODULES.find((m) => m.id === d.moduleId)!, ...d, published: publishedFor(d.moduleId), versions: listDatasets(d.moduleId).length })),
    users,
    recent,
  });
});

/**
 * Cross-dashboard consistency: the same figure reported by different published datasets
 * (e.g. the unbilled revenue balance appears in the KPI, POC, cash-flow and unbilled-ledger workbooks).
 */
admin.get('/consistency', requireCap('data'), (_req, res) => {
  const all = publishedCrossChecks();
  const byKey = new Map<string, typeof all>();
  for (const c of all) {
    if (!byKey.has(c.key)) byKey.set(c.key, []);
    byKey.get(c.key)!.push(c);
  }
  const groups = Array.from(byKey.entries())
    .map(([key, items]) => {
      const values = items.map((i) => i.value);
      const spread = Math.max(...values) - Math.min(...values);
      return { key, label: items[0].label, period: items[0].period, items, spread, status: items.length < 2 ? 'single' : spread <= 1 ? 'agree' : 'differ' };
    })
    .sort((a, b) => b.period.localeCompare(a.period));
  res.json({ groups });
});

// ------------------------------------------------------------------ data issues register
admin.get('/issues', requireCap('data'), (_req, res) => res.json(listIssues()));

admin.get('/issues/export', requireCap('data'), h(async (req, res) => {
  const buf = await issuesWorkbook(getSettings().companyName, req.user!.email);
  audit(req.user!.email, 'issue.export');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Source-workbook-issue-log-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.end(buf);
}));

admin.post('/issues/:key/teams', requireCap('data'), h(async (req, res) => {
  const r = await shareIssueToTeams(str(req.params.key, 200), req.user!, str(req.body?.message, 1000) || undefined);
  if (!r.ok) return res.status(400).json({ error: r.error });
  audit(req.user!.email, 'issue.teams', req.params.key);
  res.json(listIssues());
}));

/** Re-run validation on the published source workbooks (refreshes findings without re-uploading). */
admin.post('/issues/recheck', requireCap('data'), h(async (req, res) => {
  for (const m of MODULES) {
    const meta = publishedFor(m.id);
    if (meta) await revalidate(meta.id, req.user!.email);
  }
  res.json(listIssues());
}));

admin.get('/datasets', requireCap('data'), (req, res) => res.json({ datasets: listDatasets(str(req.query.module) || undefined) }));

admin.post('/datasets', requireCap('data'), upload.single('file'), h(async (req, res) => {
  const moduleId = str(req.body?.moduleId, 50);
  if (!req.file) return res.status(400).json({ error: 'Attach a workbook file.' });
  try {
    const result = await ingest(moduleId, req.file.originalname, req.file.buffer, req.user!.email, str(req.body?.notes, 1000) || undefined);
    res.status(201).json(result);
  } catch (e) {
    if (e instanceof UploadError) {
      audit(req.user!.email, 'dataset.upload-rejected', moduleId, `${req.file.originalname}: ${e.message}`);
      return res.status(e.status).json({ error: e.message, report: e.report });
    }
    throw e;
  }
}));

admin.get('/datasets/:id', requireCap('data'), (req, res) => {
  const meta = getMeta(Number(req.params.id));
  if (!meta) return res.status(404).json({ error: 'Dataset not found.' });
  res.json({ meta, report: getReport(meta.id) });
});

admin.get('/datasets/:id/source', requireCap('data'), (req, res) => {
  const src = getSource(Number(req.params.id));
  if (!src) return res.status(404).json({ error: 'Dataset not found.' });
  audit(req.user!.email, 'dataset.download-source', `#${req.params.id}`, src.fileName);
  res.setHeader('Content-Type', src.fileName.toLowerCase().endsWith('.xlsm') ? 'application/vnd.ms-excel.sheet.macroEnabled.12' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(src.fileName)}`);
  res.end(src.buf);
});

const withUploadError = (fn: Handler): Handler => (req, res) => {
  try {
    return fn(req, res);
  } catch (e) {
    if (e instanceof UploadError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
};

admin.post('/datasets/:id/publish', requireCap('data'), withUploadError((req, res) => res.json({ meta: publish(Number(req.params.id), req.user!.email, req.body?.acknowledgeFailures === true) })));
admin.post('/datasets/:id/unpublish', requireCap('data'), withUploadError((req, res) => res.json({ meta: unpublish(Number(req.params.id), req.user!.email) })));
admin.delete('/datasets/:id', requireCap('data'), withUploadError((req, res) => {
  remove(Number(req.params.id), req.user!.email);
  res.json({ ok: true });
}));

admin.get('/dashboards', requireCap('config'), (_req, res) => res.json({ dashboards: dashboards() }));
admin.put('/dashboards', requireCap('config'), h((req, res) => {
  const items = Array.isArray(req.body?.dashboards) ? req.body.dashboards : null;
  if (!items) return res.status(400).json({ error: 'dashboards array required.' });
  const stmt = db.prepare('UPDATE dashboards SET title = ?, description = ?, enabled = ?, sort_order = ? WHERE module_id = ?');
  for (const d of items) {
    const title = str(d.title, 80);
    if (!title) return res.status(400).json({ error: 'Every dashboard needs a title.' });
    stmt.run(title, str(d.description, 300), d.enabled ? 1 : 0, Number(d.sortOrder) || 0, str(d.moduleId, 50));
  }
  audit(req.user!.email, 'dashboards.update', undefined, items.map((d: DashboardConfig) => `${d.moduleId}:${d.enabled ? 'on' : 'off'}`).join(', '));
  res.json({ dashboards: dashboards() });
}));

// ---- Users & access. Full administrators manage everyone; holders of the "users" capability manage
// non-administrators and may only grant capabilities they hold themselves.
type UserRow = { id: number; email: string; name: string; role: 'admin' | 'viewer'; active: number; mustChangePassword: number; createdAt: string; lastLoginAt: string | null; pj: string | null };
const USER_COLS = 'id, email, name, role, active, must_change_password AS mustChangePassword, created_at AS createdAt, last_login_at AS lastLoginAt, permissions_json AS pj';
const publicUser = (u: UserRow) => ({ id: u.id, email: u.email, name: u.name, role: u.role, active: u.active, mustChangePassword: u.mustChangePassword, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, permissions: parsePermissions(u.pj) });
const describePerms = (role: string, p: Permissions) =>
  role === 'admin' ? 'full administrator' : `dashboards ${Object.entries(p.dashboards).map(([k, v]) => `${k}=${v}`).join(', ') || '—'}; default ${p.defaultLevel}; rights ${p.capabilities.join(', ') || 'none'}`;

/** Validates a permissions payload against what the acting user may grant. */
function grantable(actor: NonNullable<Request['user']>, raw: unknown): { perms?: Permissions; error?: string } {
  const perms = normalisePermissions(raw);
  for (const k of Object.keys(perms.dashboards)) if (!MODULES.some((m) => m.id === k)) delete perms.dashboards[k as keyof Permissions['dashboards']];
  if (actor.role !== 'admin') {
    const adminOnly = perms.capabilities.filter((c: Capability) => ADMIN_ONLY_GRANTS.includes(c));
    if (adminOnly.length) return { error: 'Only a full administrator can grant the AI owner right.' };
    const missing = perms.capabilities.filter((c: Capability) => !hasCap(actor, c));
    if (missing.length) return { error: `You cannot grant rights you do not hold: ${missing.join(', ')}.` };
    // dashboards: cannot grant a higher level than the actor's own
    for (const m of MODULES) {
      const want: AccessLevel = perms.dashboards[m.id] ?? perms.defaultLevel;
      if (!atLeast(levelFor(actor, m.id), want)) return { error: `You cannot grant more than your own access to ${m.title}.` };
    }
  }
  return { perms };
}

const canManage = (actor: NonNullable<Request['user']>, target: { role: string }) => actor.role === 'admin' || target.role !== 'admin';

admin.get('/users', requireCap('users'), (_req, res) => {
  res.json({
    users: (db.prepare(`SELECT ${USER_COLS} FROM users ORDER BY email`).all() as UserRow[]).map(publicUser),
    levels: LEVELS,
    capabilities: CAPABILITIES,
    modules: MODULES.map((m) => ({ id: m.id, title: m.title, shortTitle: m.shortTitle, category: m.category })),
  });
});

admin.post('/users', requireCap('users'), h((req, res) => {
  const email = str(req.body?.email, 200).toLowerCase();
  const name = str(req.body?.name, 120);
  const role = req.body?.role === 'admin' ? 'admin' : 'viewer';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!name) return res.status(400).json({ error: 'Name is required.' });
  if (role === 'admin' && req.user!.role !== 'admin') return res.status(403).json({ error: 'Only full administrators can create administrators.' });
  const weak = validatePasswordStrength(password);
  if (weak) return res.status(400).json({ error: weak });
  const g = grantable(req.user!, req.body?.permissions ?? {});
  if (g.error) return res.status(403).json({ error: g.error });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return res.status(409).json({ error: 'A user with this email already exists.' });
  db.prepare('INSERT INTO users (email, name, role, password_hash, active, must_change_password, created_at, permissions_json) VALUES (?, ?, ?, ?, 1, 1, ?, ?)').run(email, name, role, hashPassword(password), nowIso(), JSON.stringify(g.perms));
  audit(req.user!.email, 'user.create', email, describePerms(role, g.perms!));
  res.status(201).json({ ok: true });
}));

admin.patch('/users/:id', requireCap('users'), h((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(id) as UserRow | undefined;
  if (!u) return res.status(404).json({ error: 'User not found.' });
  if (!canManage(req.user!, u)) return res.status(403).json({ error: 'Only full administrators can change administrators.' });
  const role = req.body?.role === 'admin' || req.body?.role === 'viewer' ? req.body.role : u.role;
  if (role === 'admin' && u.role !== 'admin' && req.user!.role !== 'admin') return res.status(403).json({ error: 'Only full administrators can grant administrator rights.' });
  const active = typeof req.body?.active === 'boolean' ? (req.body.active ? 1 : 0) : u.active;
  const name = str(req.body?.name, 120);
  if (id === req.user!.id && (role !== u.role || !active || req.body?.permissions !== undefined)) return res.status(400).json({ error: 'You cannot change your own role, rights or status.' });
  const admins = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(id) as { n: number }).n;
  if (u.role === 'admin' && (role !== 'admin' || !active) && admins === 0) return res.status(400).json({ error: 'At least one active administrator is required.' });
  let pj = u.pj;
  if (req.body?.permissions !== undefined) {
    const g = grantable(req.user!, req.body.permissions);
    if (g.error) return res.status(403).json({ error: g.error });
    pj = JSON.stringify(g.perms);
  }
  db.prepare("UPDATE users SET role = ?, active = ?, name = COALESCE(NULLIF(?, ''), name), permissions_json = ? WHERE id = ?").run(role, active, name, pj, id);
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req.user!.email, 'user.update', u.email, `${active ? 'active' : 'disabled'}; ${describePerms(role, parsePermissions(pj))}`);
  res.json({ ok: true });
}));

admin.post('/users/:id/reset-password', requireCap('users'), h((req, res) => {
  const id = Number(req.params.id);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const weak = validatePasswordStrength(password);
  if (weak) return res.status(400).json({ error: weak });
  const u = db.prepare('SELECT email, role FROM users WHERE id = ?').get(id) as { email: string; role: string } | undefined;
  if (!u) return res.status(404).json({ error: 'User not found.' });
  if (!canManage(req.user!, u)) return res.status(403).json({ error: 'Only full administrators can reset an administrator’s password.' });
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(hashPassword(password), id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req.user!.email, 'user.reset-password', u.email);
  res.json({ ok: true });
}));

admin.get('/audit', requireCap('audit'), (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  const q = str(req.query.q, 100);
  const rows = q
    ? db.prepare("SELECT id, at, user_email AS userEmail, action, target, detail FROM audit_log WHERE action LIKE ? OR user_email LIKE ? OR target LIKE ? OR detail LIKE ? ORDER BY id DESC LIMIT ?").all(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, limit)
    : db.prepare('SELECT id, at, user_email AS userEmail, action, target, detail FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ entries: rows });
});

admin.post('/settings/teams-test', requireCap('config'), h(async (req, res) => {
  const r = await postTeams('test', { title: 'Hulul Financial Intelligence is connected', text: `Test message sent by ${req.user!.name}. Data issues and payment requests will be posted to this channel.`, link: '/', accent: 'good' });
  audit(req.user!.email, 'teams.test', undefined, r.ok ? 'ok' : r.error);
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json({ ok: true });
}));

admin.get('/settings', requireCap('config'), (_req, res) => res.json({ settings: getSettings() }));
admin.put('/settings', requireCap('config'), h((req, res) => {
  const body = req.body?.settings ?? {};
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (body[key] == null) continue;
    let v = str(body[key], key === 'teamsWebhookUrl' ? 2000 : 200);
    if (key === 'sessionHours') v = String(Math.min(Math.max(Number(v) || 12, 1), 168));
    if (['aiEnabled', 'aiVoiceEnabled', 'teamsNotifyIssues', 'teamsNotifyPayments'].includes(key)) v = v === 'false' ? 'false' : 'true';
    if (key === 'teamsWebhookUrl' && v && !validTeamsUrl(v)) return res.status(400).json({ error: 'The Teams webhook must be an https address on a Microsoft webhook host (webhook.office.com, logic.azure.com or powerplatform.com).' });
    if (key === 'publicUrl' && v && !/^https?:\/\/[^\s/]+/i.test(v)) return res.status(400).json({ error: 'The public address must start with https://' });
    if (!v && key !== 'teamsWebhookUrl' && key !== 'publicUrl') return res.status(400).json({ error: `${key} cannot be empty.` });
    stmt.run(key, v);
  }
  audit(req.user!.email, 'settings.update');
  res.json({ settings: getSettings() });
}));

admin.use('/ai', aiAdmin);
api.use('/admin', admin);
