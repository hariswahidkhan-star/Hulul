import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { MODULES } from '../../shared/modules';
import type { DashboardConfig, ModuleId } from '../../shared/types';
import {
  clearFailures, clearSessionCookie, createSession, destroySession, hashPassword, isThrottled, recordFailure, requireAdmin, requireAuth,
  sessionToken, setSessionCookie, validatePasswordStrength, verifyPassword,
} from '../auth';
import { audit, db, DEFAULT_SETTINGS, getSettings, nowIso } from '../db';
import { getDataGz, getMeta, getReport, getSource, ingest, listDatasets, publish, publishedCrossChecks, publishedFor, remove, unpublish, UploadError } from '../datasets';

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

// ------------------------------------------------------------------ platform (signed-in users)
api.get('/platform', requireAuth, (req, res) => {
  const isAdmin = req.user!.role === 'admin';
  const list = dashboards()
    .filter((d) => d.enabled || isAdmin)
    .map((d) => {
      const meta = MODULES.find((m) => m.id === d.moduleId)!;
      const ds = publishedFor(d.moduleId);
      return { ...meta, ...d, dataset: ds };
    });
  res.json({ settings: getSettings(), dashboards: list, user: req.user });
});

/** Published dataset for a module. Admins may preview any version with ?datasetId=. */
api.get('/modules/:id/data', requireAuth, (req, res) => {
  const moduleId = req.params.id;
  const dash = dashboards().find((d) => d.moduleId === moduleId);
  if (!dash) return res.status(404).json({ error: 'Unknown dashboard.' });
  const isAdmin = req.user!.role === 'admin';
  if (!dash.enabled && !isAdmin) return res.status(403).json({ error: 'This dashboard is disabled.' });
  let meta = publishedFor(moduleId);
  if (req.query.datasetId) {
    if (!isAdmin) return res.status(403).json({ error: 'Only administrators can preview unpublished versions.' });
    meta = getMeta(Number(req.query.datasetId));
    if (!meta || meta.moduleId !== moduleId) return res.status(404).json({ error: 'Dataset not found.' });
  }
  if (!meta) return res.status(404).json({ error: 'No published data for this dashboard yet.', code: 'NO_DATA' });
  const gz = getDataGz(meta.id)!;
  const report = getReport(meta.id)!;
  res.setHeader('X-Dataset-Meta', encodeURIComponent(JSON.stringify(meta)));
  res.setHeader('X-Validation-Summary', encodeURIComponent(JSON.stringify({ status: report.status, summary: report.summary })));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('ETag', `"ds-${meta.id}"`);
  if (req.headers['if-none-match'] === `"ds-${meta.id}"`) return res.status(304).end();
  res.end(gz);
});

api.get('/modules/:id/validation', requireAuth, (req, res) => {
  const meta = publishedFor(req.params.id);
  if (!meta) return res.status(404).json({ error: 'No published data.' });
  res.json({ meta, report: getReport(meta.id) });
});

// ------------------------------------------------------------------ admin
const admin = Router();
admin.use(requireAdmin);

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
admin.get('/consistency', (_req, res) => {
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

admin.get('/datasets', (req, res) => res.json({ datasets: listDatasets(str(req.query.module) || undefined) }));

admin.post('/datasets', upload.single('file'), h(async (req, res) => {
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

admin.get('/datasets/:id', (req, res) => {
  const meta = getMeta(Number(req.params.id));
  if (!meta) return res.status(404).json({ error: 'Dataset not found.' });
  res.json({ meta, report: getReport(meta.id) });
});

admin.get('/datasets/:id/source', (req, res) => {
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

admin.post('/datasets/:id/publish', withUploadError((req, res) => res.json({ meta: publish(Number(req.params.id), req.user!.email, req.body?.acknowledgeFailures === true) })));
admin.post('/datasets/:id/unpublish', withUploadError((req, res) => res.json({ meta: unpublish(Number(req.params.id), req.user!.email) })));
admin.delete('/datasets/:id', withUploadError((req, res) => {
  remove(Number(req.params.id), req.user!.email);
  res.json({ ok: true });
}));

admin.get('/dashboards', (_req, res) => res.json({ dashboards: dashboards() }));
admin.put('/dashboards', h((req, res) => {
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

admin.get('/users', (_req, res) => {
  res.json({ users: db.prepare('SELECT id, email, name, role, active, must_change_password AS mustChangePassword, created_at AS createdAt, last_login_at AS lastLoginAt FROM users ORDER BY email').all() });
});

admin.post('/users', h((req, res) => {
  const email = str(req.body?.email, 200).toLowerCase();
  const name = str(req.body?.name, 120);
  const role = req.body?.role === 'admin' ? 'admin' : 'viewer';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!name) return res.status(400).json({ error: 'Name is required.' });
  const weak = validatePasswordStrength(password);
  if (weak) return res.status(400).json({ error: weak });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return res.status(409).json({ error: 'A user with this email already exists.' });
  db.prepare('INSERT INTO users (email, name, role, password_hash, active, must_change_password, created_at) VALUES (?, ?, ?, ?, 1, 1, ?)').run(email, name, role, hashPassword(password), nowIso());
  audit(req.user!.email, 'user.create', email, `role ${role}`);
  res.status(201).json({ ok: true });
}));

admin.patch('/users/:id', h((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT id, email, role, active FROM users WHERE id = ?').get(id) as { id: number; email: string; role: string; active: number } | undefined;
  if (!u) return res.status(404).json({ error: 'User not found.' });
  const role = req.body?.role === 'admin' || req.body?.role === 'viewer' ? req.body.role : u.role;
  const active = typeof req.body?.active === 'boolean' ? (req.body.active ? 1 : 0) : u.active;
  const name = str(req.body?.name, 120);
  if (id === req.user!.id && (role !== 'admin' || !active)) return res.status(400).json({ error: 'You cannot remove your own administrator access.' });
  const admins = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(id) as { n: number }).n;
  if (u.role === 'admin' && (role !== 'admin' || !active) && admins === 0) return res.status(400).json({ error: 'At least one active administrator is required.' });
  db.prepare('UPDATE users SET role = ?, active = ?, name = COALESCE(NULLIF(?, \'\'), name) WHERE id = ?').run(role, active, name, id);
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req.user!.email, 'user.update', u.email, `role ${role}, ${active ? 'active' : 'disabled'}`);
  res.json({ ok: true });
}));

admin.post('/users/:id/reset-password', h((req, res) => {
  const id = Number(req.params.id);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const weak = validatePasswordStrength(password);
  if (weak) return res.status(400).json({ error: weak });
  const u = db.prepare('SELECT email FROM users WHERE id = ?').get(id) as { email: string } | undefined;
  if (!u) return res.status(404).json({ error: 'User not found.' });
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(hashPassword(password), id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req.user!.email, 'user.reset-password', u.email);
  res.json({ ok: true });
}));

admin.get('/audit', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  const q = str(req.query.q, 100);
  const rows = q
    ? db.prepare("SELECT id, at, user_email AS userEmail, action, target, detail FROM audit_log WHERE action LIKE ? OR user_email LIKE ? OR target LIKE ? OR detail LIKE ? ORDER BY id DESC LIMIT ?").all(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, limit)
    : db.prepare('SELECT id, at, user_email AS userEmail, action, target, detail FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ entries: rows });
});

admin.get('/settings', (_req, res) => res.json({ settings: getSettings() }));
admin.put('/settings', h((req, res) => {
  const body = req.body?.settings ?? {};
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (body[key] == null) continue;
    let v = str(body[key], 120);
    if (key === 'sessionHours') v = String(Math.min(Math.max(Number(v) || 12, 1), 168));
    if (!v) return res.status(400).json({ error: `${key} cannot be empty.` });
    stmt.run(key, v);
  }
  audit(req.user!.email, 'settings.update');
  res.json({ settings: getSettings() });
}));

api.use('/admin', admin);
