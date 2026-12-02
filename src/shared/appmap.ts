/**
 * App map: every page of the platform, what it is for and who may open it. Used by the assistant to explain the
 * platform and to validate `open_page` (a page is only opened when the person may open it).
 */
import { hasAnyCap, hasCap, levelFor, type AccessSubject, type Capability } from './access';
import { MODULES } from './modules';

export interface AppPage {
  path: string;
  title: string;
  purpose: string;
  /** Who may open it. */
  requires?: { cap?: Capability | 'any-admin'; dashboard?: string; payments?: boolean };
}

export const APP_PAGES: AppPage[] = [
  { path: '/', title: 'Overview', purpose: 'Home: the dashboards you can open, with their latest headline figures and data versions.' },
  ...MODULES.map((m) => ({ path: `/d/${m.id}`, title: m.title, purpose: `${m.description} Filters, drill-downs and "Download Excel" (Excel needs export access).`, requires: { dashboard: m.id } })),
  { path: '/issues', title: 'Data issues', purpose: 'Problems found in the source Excel files: where they are, how to fix them, status, assignee and messages. Data administrators see all; others see issues assigned to them.' },
  { path: '/payments', title: 'Payment requests', purpose: 'Procurement submits payment requests with supporting files; finance reviews, returns, rejects, approves and records payment.', requires: { payments: true } },
  { path: '/account/password', title: 'Change password', purpose: 'Change your own password.' },
  { path: '/admin', title: 'Control centre', purpose: 'Administration overview: data sources, cross-dashboard consistency, recent activity.', requires: { cap: 'any-admin' } },
  { path: '/admin/data', title: 'Data sources', purpose: 'Upload source workbooks, see validation, publish or roll back versions.', requires: { cap: 'data' } },
  { path: '/admin/dashboards', title: 'Dashboards', purpose: 'Enable, rename and order dashboards.', requires: { cap: 'config' } },
  { path: '/admin/users', title: 'Users & access', purpose: 'Users, dashboard access levels and administration rights.', requires: { cap: 'users' } },
  { path: '/admin/audit', title: 'Audit log', purpose: 'Every sign-in, upload, publish, change and AI question.', requires: { cap: 'audit' } },
  { path: '/admin/ai', title: 'AI providers & spend', purpose: 'AI provider keys, routing, limits, prices, monitoring and assistant instructions (AI owner).', requires: { cap: 'ai_owner' } },
  { path: '/admin/settings', title: 'Settings', purpose: 'Platform name, session length, AI assistant switches, Microsoft Teams channel.', requires: { cap: 'config' } },
];

export function canOpen(u: AccessSubject, path: string, aiOwner = false): AppPage | null {
  const clean = path.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  const page = APP_PAGES.find((p) => p.path === clean);
  if (!page) return null;
  const r = page.requires;
  if (!r) return page;
  if (r.dashboard && levelFor(u, r.dashboard) === 'none') return null;
  if (r.payments && !(hasCap(u, 'pay_submit') || hasCap(u, 'pay_review'))) return null;
  if (r.cap === 'any-admin' && !hasAnyCap(u)) return null;
  if (r.cap === 'ai_owner' && !aiOwner) return null;
  if (r.cap && r.cap !== 'any-admin' && r.cap !== 'ai_owner' && !hasCap(u, r.cap)) return null;
  return page;
}
