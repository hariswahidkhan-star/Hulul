/**
 * Assistant tools (provider-neutral JSON-schema definitions + executors).
 *
 * Rules enforced here and tested in tests/ai-tools.test.ts:
 *  - Reads go through the data gateway with the caller's own session (no superuser path).
 *  - No tool input names a person (user id, e-mail, account): identity always comes from the session.
 *  - Results are wrapped as data (prompt-injection defence) and capped.
 */
import { MODULES } from '../../shared/modules';
import { atLeast, type AccessLevel, type AccessSubject } from '../../shared/access';
import type { AnyDataset } from '../../shared/types';
import { dashboardView, searchRecords, shape, strOrNull } from './dashboards';
import { GatewayError, readDataset, readJson, readPlatform, ROUTES, type Caller } from './gateway';
import { asData } from './safety';

export interface ScreenPart { kind: string; title: string; content: string }
export interface ScreenSnapshot { path: string; title: string; parts: ScreenPart[] }

export interface ToolContext {
  caller: Caller;
  userId: number;
  user: AccessSubject;
  aiOwner: boolean;
  screen: ScreenSnapshot | null;
  /** Extra tools contributed by later phases (calculator, knowledge, actions, navigation). */
  extra?: ToolDef[];
}

export interface ToolResult {
  content: string;
  isError?: boolean;
  /** Structured events for the chat UI (navigation, forms, pending actions, charts, sources). */
  ui?: Record<string, unknown>;
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  label: (input: Record<string, unknown>) => string;
  /** Tools that change something are refused in voice calls and go through pending actions. */
  writes?: boolean;
  surfaces?: ('user' | 'admin')[];
  run: (ctx: ToolContext, input: Record<string, unknown>) => Promise<ToolResult>;
}

const MODULE_IDS = MODULES.map((m) => m.id);
const short = (id: unknown) => MODULES.find((m) => m.id === id)?.shortTitle ?? 'data';
const err = (content: string): ToolResult => ({ content, isError: true });

async function dataset(ctx: ToolContext, moduleId: string) {
  try {
    return await readDataset<AnyDataset>(ctx.caller, moduleId);
  } catch (e) {
    if (e instanceof GatewayError && e.status === 403) throw new GatewayError('The user does not have access to this dashboard. Tell them it is outside their access rights; do not guess its figures.', 403);
    if (e instanceof GatewayError && e.status === 404) throw new GatewayError('No data has been published for this dashboard yet.', 404);
    throw e;
  }
}

const sourceOf = (title: string, meta: { version: number; fileName: string; periodLabel: string | null; publishedAt: string | null; validationStatus: string }, access: AccessLevel, moduleId: string) => ({
  dashboard: title, link: `/d/${moduleId}`, dataVersion: meta.version, period: meta.periodLabel, sourceFile: meta.fileName, publishedAt: meta.publishedAt, validation: meta.validationStatus, accessLevel: access,
});

export const BASE_TOOLS: ToolDef[] = [
  {
    name: 'list_dashboards',
    description: 'Lists the dashboards this person can open, their access level and the live data version/period. Call this first when unsure what is available.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    label: () => 'Checking your dashboards',
    run: async (ctx) => {
      const p = await readPlatform(ctx.caller);
      const list = p.dashboards.map((d) => ({ id: d.moduleId, title: d.title, access: d.access, link: `/d/${d.moduleId}`, data: d.dataset ? { version: d.dataset.version, period: d.dataset.periodLabel, validation: d.dataset.validationStatus } : 'no data published' }));
      return { content: asData('platform', JSON.stringify(list)) };
    },
  },
  {
    name: 'get_dashboard',
    description:
      'Returns the figures of one dashboard exactly as the dashboard computes them, for the published data version, with its source (version, period, link). ' +
      'Optional filters reproduce a filtered view (omitted keys keep the defaults): ' +
      'ap-aging {month:"YYYY-MM", compareMonth, gl:[G/L text], buckets:[bucket], vendors:[vendor code]}; ' +
      'ar-aging {month, compareMonth, custTypes:[], gl:[], buckets:[], customers:[customer code]}; ' +
      'cash-flow {from:"YYYY-MM", to:"YYYY-MM", receiptCats:[], paymentCats:[]}; ' +
      'unbilled-revenue {customers:[], projects:[], types:[], buckets:[], docTypes:[], postedFrom, postedTo}; ' +
      'projects-poc {groups:[], statuses:[], regions:[], categories:[], customers:[], pocBand:"all|lt50|50to90|90to100|over100|none"}; ' +
      'financial-kpis {channelMonth:"YYYY-MM", basis:"workbook|elapsed"}. Lists are capped at 40 items. Percent-format values are fractions (0.4 = 40 %).',
    input_schema: {
      type: 'object',
      properties: { dashboard: { type: 'string', enum: MODULE_IDS }, filters: { type: 'object', description: 'Optional filter overrides.', additionalProperties: true } },
      required: ['dashboard'],
    },
    label: (i) => `Reading ${short(i.dashboard)}`,
    run: async (ctx, i) => {
      if (!MODULE_IDS.includes(i.dashboard as never)) return err(JSON.stringify({ INVALID_INPUT: i }));
      const d = await dataset(ctx, i.dashboard as string);
      const title = MODULES.find((m) => m.id === i.dashboard)!.title;
      const view = shape(dashboardView(d.data, d.access, i.filters));
      return { content: asData(`dashboard:${i.dashboard}`, JSON.stringify({ source: sourceOf(title, d.meta, d.access, i.dashboard as string), ...(view as object) })), ui: { source: { label: `${title} · v${d.meta.version} · ${d.meta.periodLabel ?? ''}`, link: `/d/${i.dashboard}` } } };
    },
  },
  {
    name: 'search_records',
    description: 'Searches the record-level tables behind a dashboard (vendor/customer aging rows, retention, unbilled ledger entries, project register, cash transactions, payment pipelines) for a text such as a vendor, customer, project, WBS or document number. Needs detail access.',
    input_schema: {
      type: 'object',
      properties: {
        dashboard: { type: 'string', enum: MODULE_IDS },
        query: { type: 'string', description: 'Case-insensitive text to look for. Empty returns the first records.' },
        month: { type: 'string', description: 'Optional YYYY-MM for month-based tables.' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      required: ['dashboard', 'query'],
      additionalProperties: false,
    },
    label: (i) => `Searching records in ${short(i.dashboard)}`,
    run: async (ctx, i) => {
      if (!MODULE_IDS.includes(i.dashboard as never) || typeof i.query !== 'string') return err(JSON.stringify({ INVALID_INPUT: i }));
      const d = await dataset(ctx, i.dashboard as string);
      const title = MODULES.find((m) => m.id === i.dashboard)!.title;
      if (!atLeast(d.access, 'detail')) return err(`The user has summary access to ${title}; record-level data is outside their access rights. Answer from dashboard totals instead.`);
      const limit = typeof i.limit === 'number' ? Math.max(1, Math.min(50, Math.floor(i.limit))) : 20;
      const r = shape(searchRecords(d.data, i.query.slice(0, 200), strOrNull(i.month), limit), limit + 1);
      return { content: asData(`records:${i.dashboard}`, JSON.stringify({ source: sourceOf(title, d.meta, d.access, i.dashboard as string), ...(r as object) })) };
    },
  },
  {
    name: 'get_validation',
    description: 'Validation / reconciliation report of a dashboard’s published data: checks against the source workbook, warnings and failures.',
    input_schema: { type: 'object', properties: { dashboard: { type: 'string', enum: MODULE_IDS } }, required: ['dashboard'], additionalProperties: false },
    label: (i) => `Checking validation of ${short(i.dashboard)}`,
    run: async (ctx, i) => {
      if (!MODULE_IDS.includes(i.dashboard as never)) return err(JSON.stringify({ INVALID_INPUT: i }));
      const r = await readJson(ctx.caller, `/api/modules/${i.dashboard}/validation`);
      return { content: asData(`validation:${i.dashboard}`, r.text) };
    },
  },
  {
    name: 'read_platform',
    description: 'Reads a platform page’s data through the person’s own access. Allowed paths: ' + ROUTES.filter((r) => r.surface === 'user' && !/data\$/.test(r.pattern.source)).map((r) => `${r.pattern.source.replace(/\\\//g, '/').replace(/[\^$]/g, '').replace('\\d{1,9}', '{id}')} — ${r.describe}`).join('; ') + '. Long results come in pages.',
    input_schema: { type: 'object', properties: { path: { type: 'string', description: 'One of the allowed paths, e.g. /api/payments' }, page: { type: 'integer', minimum: 1 } }, required: ['path'], additionalProperties: false },
    label: () => 'Reading the platform',
    run: async (ctx, i) => {
      const r = await readJson(ctx.caller, String(i.path ?? ''), Number(i.page) || 1);
      return { content: asData(`platform:${i.path}`, `${r.pages > 1 ? `[page ${r.page} of ${r.pages}]\n` : ''}${r.text}`) };
    },
  },
  {
    name: 'read_current_screen',
    description: 'Reads part of what the person currently sees on screen (open dialog, tabs, tables as rows, charts as their data series, form fields). The turn’s context lists the parts; pass the part number.',
    input_schema: { type: 'object', properties: { part: { type: 'integer', minimum: 1 } }, required: ['part'], additionalProperties: false },
    label: () => 'Reading your screen',
    run: async (ctx, i) => {
      const s = ctx.screen;
      if (!s) return err('No screen snapshot was sent with this question.');
      const p = s.parts[(Number(i.part) || 1) - 1];
      if (!p) return err(`There are ${s.parts.length} parts on this screen.`);
      return { content: asData(`screen:${s.path}`, `${p.kind}: ${p.title}\n${p.content.slice(0, 24_000)}`) };
    },
  },
];

/** Screen snapshot from the browser → validated, size-capped structure. */
export function parseSnapshot(raw: unknown): ScreenSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const parts = Array.isArray(r.parts) ? r.parts : [];
  let budget = 120_000;
  const out: ScreenPart[] = [];
  for (const p of parts.slice(0, 40)) {
    if (!p || typeof p !== 'object') continue;
    const q = p as Record<string, unknown>;
    const content = typeof q.content === 'string' ? q.content.slice(0, Math.min(30_000, budget)) : '';
    budget -= content.length;
    out.push({ kind: String(q.kind ?? 'text').slice(0, 20), title: String(q.title ?? '').slice(0, 200), content });
    if (budget <= 0) break;
  }
  return { path: String(r.path ?? '').slice(0, 200), title: String(r.title ?? '').slice(0, 200), parts: out };
}

export function screenSummary(s: ScreenSnapshot | null): string {
  if (!s) return '';
  return `Current screen: "${s.title}" (${s.path}). Parts available through read_current_screen: ${s.parts.map((p, i) => `${i + 1}. ${p.kind} "${p.title}" (${p.content.length} chars)`).join('; ') || 'none'}.`;
}
