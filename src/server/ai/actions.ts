/**
 * Pending actions ("agent mode" writes). The assistant never changes anything itself: it proposes an action,
 * the chat shows a card with exactly what will change, and only the person's click on Confirm / Approve executes
 * it — by calling the SAME platform endpoint the UI uses, with the person's own session, so permissions, validation
 * and the audit log are unchanged. A typed or spoken "yes" never approves. Proposals expire after 30 minutes.
 *
 * Decision D6: no money actions — payment requests can only be commented on, put under review or returned for
 * information; approve and mark-paid stay manual on the Payments page.
 */
import { db, nowIso, audit } from '../db';
import { COOKIE } from '../auth';
import { gatewayBase, readJson, type Caller } from './gateway';
import type { ToolContext, ToolDef } from './tools';

db.exec(`
CREATE TABLE IF NOT EXISTS ai_pending_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  surface TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  changes_json TEXT NOT NULL,
  request_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  result TEXT
);
`);

interface Change { field: string; from: string; to: string }
interface Plan { title: string; changes: Change[]; method: 'POST' | 'PATCH' | 'PUT'; path: string; body: unknown }

const SETTINGS_ALLOWED = ['companyName', 'platformName', 'sessionHours', 'aiEnabled', 'aiVoiceEnabled'];
const ISSUE_STATUSES = ['open', 'in_progress', 'resolved', 'accepted'];

const KINDS: Record<string, { surface: 'user' | 'admin'; describe: string; plan: (c: Caller, a: Record<string, unknown>) => Promise<Plan> }> = {
  'issue.status': {
    surface: 'user',
    describe: 'Change a data issue’s status {issue: issue key, status: open|in_progress|resolved|accepted, note?}',
    plan: async (c, a) => {
      const key = String(a.issue ?? '');
      const status = String(a.status ?? '');
      if (!ISSUE_STATUSES.includes(status)) throw new Error('status must be open, in_progress, resolved or accepted.');
      const issue = await findIssue(c, key);
      return { title: `Data issue: ${issue.title}`, changes: [{ field: 'Status', from: issue.status, to: status }, ...(a.note ? [{ field: 'Message', from: '', to: String(a.note) }] : [])], method: 'PATCH', path: `/api/issues/${encodeURIComponent(key)}`, body: { status, note: a.note ? String(a.note).slice(0, 2000) : undefined } };
    },
  },
  'issue.note': {
    surface: 'user',
    describe: 'Post a message on a data issue {issue: issue key, note}',
    plan: async (c, a) => {
      const key = String(a.issue ?? '');
      const note = String(a.note ?? '').trim();
      if (!note) throw new Error('note is required.');
      const issue = await findIssue(c, key);
      return { title: `Data issue: ${issue.title}`, changes: [{ field: 'New message', from: '', to: note }], method: 'PATCH', path: `/api/issues/${encodeURIComponent(key)}`, body: { note: note.slice(0, 2000) } };
    },
  },
  'payment.comment': {
    surface: 'user',
    describe: 'Send a message on a payment request {request: request number id, message}',
    plan: async (c, a) => {
      const r = await findPayment(c, a.request);
      const msg = String(a.message ?? '').trim();
      if (!msg) throw new Error('message is required.');
      return { title: `${r.ref} · ${r.vendor}`, changes: [{ field: 'New message', from: '', to: msg }], method: 'POST', path: `/api/payments/${r.id}/actions`, body: { action: 'comment', note: msg.slice(0, 2000) } };
    },
  },
  'payment.start_review': {
    surface: 'user',
    describe: 'Start reviewing a submitted payment request (finance reviewers) {request}',
    plan: async (c, a) => {
      const r = await findPayment(c, a.request);
      return { title: `${r.ref} · ${r.vendor}`, changes: [{ field: 'Status', from: r.status, to: 'under_review' }], method: 'POST', path: `/api/payments/${r.id}/actions`, body: { action: 'review' } };
    },
  },
  'payment.return': {
    surface: 'user',
    describe: 'Return a payment request to the requester for more information (finance reviewers) {request, reason}',
    plan: async (c, a) => {
      const r = await findPayment(c, a.request);
      const reason = String(a.reason ?? '').trim();
      if (!reason) throw new Error('reason is required.');
      return { title: `${r.ref} · ${r.vendor}`, changes: [{ field: 'Status', from: r.status, to: 'returned' }, { field: 'Reason sent to the requester', from: '', to: reason }], method: 'POST', path: `/api/payments/${r.id}/actions`, body: { action: 'return', note: reason.slice(0, 2000) } };
    },
  },
  'dashboard.visibility': {
    surface: 'admin',
    describe: 'Enable or disable a dashboard for all users (needs the dashboards & settings right) {dashboard: id, enabled: true|false}',
    plan: async (c, a) => {
      const all = JSON.parse((await readJson(c, '/api/admin/dashboards')).text) as { dashboards: { moduleId: string; title: string; description: string; enabled: boolean; sortOrder: number }[] };
      const d = all.dashboards.find((x) => x.moduleId === a.dashboard);
      if (!d) throw new Error('Unknown dashboard.');
      const enabled = a.enabled === true || a.enabled === 'true';
      return { title: `Dashboard: ${d.title}`, changes: [{ field: 'Visible to users', from: d.enabled ? 'yes' : 'no', to: enabled ? 'yes' : 'no' }], method: 'PUT', path: '/api/admin/dashboards', body: { dashboards: all.dashboards.map((x) => (x.moduleId === d.moduleId ? { ...x, enabled } : x)) } };
    },
  },
  'setting.update': {
    surface: 'admin',
    describe: `Change a platform setting (needs the dashboards & settings right) {setting: one of ${SETTINGS_ALLOWED.join(', ')}, value}`,
    plan: async (c, a) => {
      const key = String(a.setting ?? '');
      if (!SETTINGS_ALLOWED.includes(key)) throw new Error(`Only these settings can be proposed: ${SETTINGS_ALLOWED.join(', ')}.`);
      const cur = JSON.parse((await readJson(c, '/api/admin/settings')).text) as { settings: Record<string, string> };
      const value = String(a.value ?? '').slice(0, 200);
      return { title: 'Platform setting', changes: [{ field: key, from: cur.settings[key] ?? '', to: value }], method: 'PUT', path: '/api/admin/settings', body: { settings: { [key]: value } } };
    },
  },
  'issues.recheck': {
    surface: 'admin',
    describe: 'Re-check the published source workbooks for data issues (needs the data sources right) {}',
    plan: async () => ({ title: 'Data issues', changes: [{ field: 'Validation', from: 'current findings', to: 're-run on the published files' }], method: 'POST', path: '/api/admin/issues/recheck', body: {} }),
  },
};

async function findIssue(c: Caller, key: string) {
  const src = c.surface === 'admin' ? '/api/admin/issues' : '/api/issues/mine';
  let issues: { key: string; title: string; status: string }[] = [];
  try {
    issues = (JSON.parse((await readJson(c, src)).text) as { issues: typeof issues }).issues;
  } catch {
    issues = (JSON.parse((await readJson(c, '/api/issues/mine')).text) as { issues: typeof issues }).issues;
  }
  const i = issues.find((x) => x.key === key);
  if (!i) throw new Error('That issue is not one this person can update.');
  return i;
}

async function findPayment(c: Caller, id: unknown) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw new Error('request must be the payment request number (id).');
  return JSON.parse((await readJson(c, `/api/payments/${n}`)).text) as { id: number; ref: string; vendor: string; status: string };
}

export function actionTools(surface: 'user' | 'admin'): ToolDef[] {
  const kinds = Object.entries(KINDS).filter(([, k]) => k.surface === 'user' || surface === 'admin');
  return [{
    name: 'propose_action',
    description:
      'Proposes a change for the person to confirm with a click (it is NOT done until they click Confirm/Approve in the chat — never say it is done). ' +
      'Available: ' + kinds.map(([k, v]) => `${k}: ${v.describe}`).join('; ') + '. Approving or paying payment requests is not available: tell the person to use the Payments page.',
    input_schema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: kinds.map(([k]) => k) }, args: { type: 'object', additionalProperties: true } },
      required: ['kind', 'args'],
      additionalProperties: false,
    },
    label: () => 'Preparing a change for you to confirm',
    writes: true,
    run: async (ctx: ToolContext, i) => {
      const kind = KINDS[String(i.kind)];
      if (!kind || (kind.surface === 'admin' && ctx.caller.surface !== 'admin')) return { content: 'This action is not available here.', isError: true };
      let plan: Plan;
      try {
        plan = await kind.plan(ctx.caller, (i.args ?? {}) as Record<string, unknown>);
      } catch (e) {
        return { content: `Cannot propose this: ${(e as Error).message}`, isError: true };
      }
      const exp = new Date(Date.now() + 30 * 60_000).toISOString();
      const r = db.prepare('INSERT INTO ai_pending_actions (user_id, surface, kind, title, changes_json, request_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(ctx.userId, ctx.caller.surface, String(i.kind), plan.title, JSON.stringify(plan.changes), JSON.stringify({ method: plan.method, path: plan.path, body: plan.body }), nowIso(), exp);
      const id = Number(r.lastInsertRowid);
      return {
        content: `Proposal #${id} is shown to the person as a card with Confirm and Cancel buttons. It has NOT been done. Tell them to review it and click Confirm${ctx.caller.surface === 'admin' ? '/Approve' : ''} if it is right.`,
        ui: { action: { id, kind: i.kind, title: plan.title, changes: plan.changes, approve: ctx.caller.surface === 'admin', expiresAt: exp } },
      };
    },
  }];
}

export class ActionError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

/** Execute a confirmed proposal through the platform's own endpoint with the person's own session. */
export async function confirmAction(id: number, user: { id: number; email: string }, token: string): Promise<{ ok: boolean; message: string }> {
  const a = db.prepare('SELECT * FROM ai_pending_actions WHERE id = ?').get(id) as { user_id: number; status: string; expires_at: string; request_json: string; title: string; changes_json: string; kind: string } | undefined;
  if (!a || a.user_id !== user.id) throw new ActionError('Proposal not found.', 404);
  if (a.status !== 'pending') throw new ActionError(`This proposal was already ${a.status}.`);
  if (a.expires_at < nowIso()) {
    db.prepare("UPDATE ai_pending_actions SET status = 'expired' WHERE id = ?").run(id);
    throw new ActionError('This proposal has expired. Ask the assistant again.');
  }
  // Claim it first so a double click cannot run it twice.
  const claimed = db.prepare("UPDATE ai_pending_actions SET status = 'running' WHERE id = ? AND status = 'pending'").run(id);
  if (!claimed.changes) throw new ActionError('This proposal is already being processed.');
  const req = JSON.parse(a.request_json) as { method: string; path: string; body: unknown };
  let ok = false;
  let message = '';
  try {
    const res = await fetch(`${gatewayBase()}${req.path}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json', Cookie: `${COOKIE}=${encodeURIComponent(token)}`, 'X-Hulul-Gateway': 'action' },
      body: JSON.stringify(req.body),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    ok = res.ok;
    message = ok ? 'Done.' : (((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  } catch (e) {
    message = (e as Error).message;
  }
  db.prepare('UPDATE ai_pending_actions SET status = ?, decided_at = ?, result = ? WHERE id = ?').run(ok ? 'done' : 'failed', nowIso(), message.slice(0, 500), id);
  audit(user.email, ok ? 'ai.action-confirmed' : 'ai.action-failed', `${a.kind} #${id}`, `${a.title}: ${(JSON.parse(a.changes_json) as Change[]).map((c) => `${c.field}: ${c.from || '—'} → ${c.to}`).join('; ')}${ok ? '' : ` — ${message}`}`.slice(0, 1000));
  return { ok, message };
}

export function cancelAction(id: number, user: { id: number; email: string }) {
  const r = db.prepare("UPDATE ai_pending_actions SET status = 'cancelled', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'").run(nowIso(), id, user.id);
  if (!r.changes) throw new ActionError('Proposal not found or already decided.', 404);
  audit(user.email, 'ai.action-cancelled', `#${id}`);
}
