/**
 * Team communication: in-app notifications (bell), @mentions, and an optional Microsoft Teams channel.
 *
 * Teams: an administrator pastes the URL of a Teams "incoming webhook" (Teams → channel → Workflows →
 * "Post to a channel when a webhook request is received", or a classic Incoming Webhook connector).
 * The platform then posts an Adaptive Card for new issues assignments, issue updates and payment requests.
 * Only Microsoft webhook hosts are accepted, so the setting cannot be used to reach other servers.
 */
import { db, getSettings, nowIso, audit } from './db';

export interface Person { id: number; name: string; email: string }

export function people(): Person[] {
  return db.prepare('SELECT id, name, email FROM users WHERE active = 1 ORDER BY name').all() as unknown as Person[];
}

/** Find a platform user by email or full name (case-insensitive), e.g. an assignee typed by hand. */
export function resolvePerson(text: string | null | undefined): Person | null {
  if (!text) return null;
  const t = text.trim().toLowerCase();
  const m = /<([^>]+)>/.exec(t);
  const key = m ? m[1] : t;
  return people().find((p) => p.email.toLowerCase() === key || p.name.toLowerCase() === key) ?? null;
}

/** Users @mentioned in a text (by @email or @Full Name). */
export function mentioned(text: string): Person[] {
  const t = text.toLowerCase();
  return people().filter((p) => t.includes('@' + p.email.toLowerCase()) || t.includes('@' + p.name.toLowerCase()));
}

export function notify(userIds: Iterable<number>, exceptUserId: number | null, n: { title: string; body?: string; link?: string }) {
  const stmt = db.prepare('INSERT INTO notifications (user_id, at, title, body, link) VALUES (?, ?, ?, ?, ?)');
  const done = new Set<number>();
  for (const id of userIds) {
    if (id === exceptUserId || done.has(id)) continue;
    done.add(id);
    stmt.run(id, nowIso(), n.title.slice(0, 300), (n.body ?? '').slice(0, 1000), n.link ?? null);
  }
}

export function listNotifications(userId: number) {
  const items = db.prepare('SELECT id, at, title, body, link, read_at AS readAt FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(userId);
  const unread = (db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId) as { n: number }).n;
  return { items, unread };
}

export function markRead(userId: number, id?: number) {
  if (id) db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND id = ? AND read_at IS NULL').run(nowIso(), userId, id);
  else db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(nowIso(), userId);
}

// ------------------------------------------------------------------ Microsoft Teams

const TEAMS_HOST = /(^|\.)(webhook\.office\.com|logic\.azure\.com|powerplatform\.com|powerautomate\.com|office\.com)$/i;

export function validTeamsUrl(u: string): boolean {
  try {
    const url = new URL(u);
    // Local test receiver, only outside production.
    if (process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && url.hostname === '127.0.0.1') return true;
    return url.protocol === 'https:' && TEAMS_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

export function publicUrl(path = ''): string {
  const base = (getSettings().publicUrl || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  return base ? base + path : '';
}

export interface TeamsCard {
  title: string;
  subtitle?: string;
  text?: string;
  facts?: { title: string; value: string }[];
  link?: string;
  linkTitle?: string;
  accent?: 'good' | 'warning' | 'attention' | 'accent' | 'default';
}

export function teamsPayload(c: TeamsCard) {
  const body: unknown[] = [
    { type: 'TextBlock', text: c.title, weight: 'Bolder', size: 'Medium', wrap: true, color: c.accent ?? 'default' },
  ];
  if (c.subtitle) body.push({ type: 'TextBlock', text: c.subtitle, isSubtle: true, spacing: 'None', wrap: true });
  if (c.text) body.push({ type: 'TextBlock', text: c.text, wrap: true });
  if (c.facts?.length) body.push({ type: 'FactSet', facts: c.facts.filter((f) => f.value).map((f) => ({ title: f.title, value: f.value.slice(0, 500) })) });
  const url = c.link ? publicUrl(c.link) : '';
  return {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.4',
        msteams: { width: 'Full' },
        body,
        ...(url ? { actions: [{ type: 'Action.OpenUrl', title: c.linkTitle ?? 'Open in Hulul', url }] } : {}),
      },
    }],
  };
}

/** Post a card to the configured Teams channel. `kind` checks the per-topic switch. Never throws. */
export async function postTeams(kind: 'issues' | 'payments' | 'test', card: TeamsCard): Promise<{ ok: boolean; error?: string }> {
  const s = getSettings();
  const url = s.teamsWebhookUrl;
  if (!url) return { ok: false, error: 'No Teams channel is configured.' };
  if (kind === 'issues' && s.teamsNotifyIssues === 'false') return { ok: false, error: 'Issue posts are turned off.' };
  if (kind === 'payments' && s.teamsNotifyPayments === 'false') return { ok: false, error: 'Payment posts are turned off.' };
  if (!validTeamsUrl(url)) return { ok: false, error: 'The Teams webhook URL is not a Microsoft webhook address.' };
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(teamsPayload(card)), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const msg = `Teams returned HTTP ${res.status}`;
      console.warn('[teams]', msg);
      return { ok: false, error: msg };
    }
    return { ok: true };
  } catch (e) {
    console.warn('[teams] post failed', (e as Error).message);
    audit(null, 'teams.failed', kind, (e as Error).message);
    return { ok: false, error: 'Could not reach Microsoft Teams.' };
  }
}
