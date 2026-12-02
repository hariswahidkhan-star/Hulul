/**
 * Access-control model (shared by API and client).
 *  - Full administrators can do everything.
 *  - Every other user has, per dashboard, an access level, plus optional administrative capabilities.
 *
 * Levels (each includes the previous):
 *   none     — dashboard hidden; the API refuses its data.
 *   summary  — KPIs, charts and aggregate tables. Record-level data (ledger entries, transactions,
 *              payment pipelines, project comments) is removed by the server before it is sent.
 *   detail   — + drill-downs, record tables and transaction-level data.
 *   export   — + Excel downloads.
 */
import type { ModuleId } from './types';

export type AccessLevel = 'none' | 'summary' | 'detail' | 'export';
export type Capability = 'data' | 'users' | 'config' | 'audit' | 'pay_submit' | 'pay_review' | 'ai_owner';
/** Capabilities that open the Administration area. */
export const ADMIN_CAPS: Capability[] = ['data', 'users', 'config', 'audit', 'ai_owner'];
/** Rights only a full administrator may grant. */
export const ADMIN_ONLY_GRANTS: Capability[] = ['ai_owner'];

export interface Permissions {
  dashboards: Partial<Record<ModuleId, AccessLevel>>;
  /** Level applied to dashboards with no explicit entry (including dashboards added later). */
  defaultLevel: AccessLevel;
  capabilities: Capability[];
}

export const LEVELS: { value: AccessLevel; label: string; short: string; description: string }[] = [
  { value: 'none', label: 'No access', short: 'None', description: 'Dashboard hidden; data refused by the server.' },
  { value: 'summary', label: 'Summary', short: 'Summary', description: 'KPIs, charts and aggregate tables. No record-level data or drill-down.' },
  { value: 'detail', label: 'Detail', short: 'Detail', description: 'Adds drill-downs, record tables and transaction-level data.' },
  { value: 'export', label: 'Detail + Excel', short: 'Excel', description: 'Adds Excel downloads.' },
];

export const CAPABILITIES: { value: Capability; label: string; description: string }[] = [
  { value: 'data', label: 'Data sources', description: 'Upload, validate, preview, publish, roll back and download source workbooks; cross-dashboard checks.' },
  { value: 'users', label: 'Users & access', description: 'Create users, reset passwords and set access (cannot grant rights they do not hold).' },
  { value: 'config', label: 'Dashboards & settings', description: 'Enable/disable, rename and order dashboards; platform settings.' },
  { value: 'audit', label: 'Audit log', description: 'View the audit log.' },
  { value: 'pay_submit', label: 'Submit payment requests', description: 'Procurement: submit payment requests with supporting files and follow their status.' },
  { value: 'pay_review', label: 'Review & approve payments', description: 'Finance: see all payment requests, download files, approve, reject, return or mark as paid.' },
  { value: 'ai_owner', label: 'AI owner', description: 'AI provider keys, routing, spend limits, monitoring and assistant instructions. Only a full administrator can grant it.' },
];

export const levelRank = (l: AccessLevel) => LEVELS.findIndex((x) => x.value === l);
export const atLeast = (l: AccessLevel, min: AccessLevel) => levelRank(l) >= levelRank(min);

/** Permissions for accounts created before access control existed: unchanged behaviour (full dashboard access). */
export const LEGACY_PERMISSIONS: Permissions = { dashboards: {}, defaultLevel: 'export', capabilities: [] };

export function normalisePermissions(raw: unknown): Permissions {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<Permissions>;
  const validLevel = (l: unknown): l is AccessLevel => LEVELS.some((x) => x.value === l);
  const dashboards: Permissions['dashboards'] = {};
  for (const [k, v] of Object.entries(p.dashboards ?? {})) if (validLevel(v)) dashboards[k as ModuleId] = v;
  return {
    dashboards,
    defaultLevel: validLevel(p.defaultLevel) ? p.defaultLevel : 'none',
    capabilities: Array.isArray(p.capabilities) ? (p.capabilities.filter((c) => CAPABILITIES.some((x) => x.value === c)) as Capability[]) : [],
  };
}

export interface AccessSubject {
  role: 'admin' | 'viewer';
  permissions: Permissions;
}

export function levelFor(u: AccessSubject, moduleId: string): AccessLevel {
  if (u.role === 'admin') return 'export';
  return u.permissions.dashboards[moduleId as ModuleId] ?? u.permissions.defaultLevel;
}

export function hasCap(u: AccessSubject, cap: Capability): boolean {
  return u.role === 'admin' || u.permissions.capabilities.includes(cap);
}

export const hasAnyCap = (u: AccessSubject) => u.role === 'admin' || u.permissions.capabilities.some((c) => ADMIN_CAPS.includes(c));
