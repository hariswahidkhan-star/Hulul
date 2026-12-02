/**
 * Hulul AI assistant — answers questions about the published dashboard data using Claude.
 *
 * Data access is enforced here, not in the prompt: the model can only reach data through the
 * tools below, and every tool call is checked against the signed-in user's access level.
 *   none     → the dashboard does not exist for the model
 *   summary  → engine figures computed from the summary-redacted dataset, without record-level lists
 *   detail+  → also record-level lists and record search
 * Every figure the model sees is produced by the same shared engines the dashboards use.
 */
import Anthropic from '@anthropic-ai/sdk';
import { MODULES } from '../shared/modules';
import { levelFor, atLeast, type AccessLevel } from '../shared/access';
import type { AnyDataset, ApDataset, ArDataset, CashFlowDataset, KpiDataset, ModuleId, PocDataset, UnbilledDataset } from '../shared/types';
import { computeAp, defaultApFilters, previousSnapshot, type ApFilters } from '../shared/engines/ap';
import { computeAr, defaultArFilters, type ArFilters } from '../shared/engines/ar';
import { computeCash, defaultCashFilters, type CashFilters } from '../shared/engines/cashflow';
import { channelMonths, computeChannels, computeKpis, KPI_ROWS, selectablePeriods } from '../shared/engines/kpi';
import { computePoc, defaultPocFilters, type PocFilters } from '../shared/engines/poc';
import { computeUnbilled, defaultUnbilledFilters, type UnbilledFilters } from '../shared/engines/unbilled';
import { db, getSettings } from './db';
import { getData, getReport, publishedFor } from './datasets';
import { redactForSummary } from './redact';
import { getKey } from './ai/keys';
import { candidates } from './ai/routing';
import { checkSpend, providerFailed, recordUsage } from './ai/usage';
import type { SessionUser } from './auth';

/** Chat adapters implemented so far (phase 2): Anthropic. Other providers' chat arrives with the provider-neutral runner. */
const CHAT_ADAPTERS = new Set(['anthropic']);
export function chatRoute(): { model: string; key: string } | null {
  for (const c of candidates('chat')) {
    if (!CHAT_ADAPTERS.has(c.provider)) continue;
    const k = getKey(c.provider);
    if (k) return { model: c.model, key: k.key };
  }
  return null;
}
export const aiConfigured = () => !!chatRoute();

const clients = new Map<string, Anthropic>();
function getClient(apiKey: string): Anthropic {
  let c = clients.get(apiKey);
  if (!c) {
    if (clients.size > 4) clients.clear();
    c = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
    clients.set(apiKey, c);
  }
  return c;
}

// ------------------------------------------------------------------ data access

interface Visible {
  moduleId: ModuleId;
  title: string;
  access: AccessLevel;
  enabled: boolean;
}

/** Dashboards this user may see (level ≠ none, enabled), with their access level. */
export function visibleDashboards(user: SessionUser): Visible[] {
  const rows = db.prepare('SELECT module_id, title, enabled FROM dashboards ORDER BY sort_order, module_id').all() as { module_id: ModuleId; title: string; enabled: number }[];
  return rows
    .filter((r) => MODULES.some((m) => m.id === r.module_id))
    .map((r) => ({ moduleId: r.module_id, title: r.title, enabled: !!r.enabled, access: levelFor(user, r.module_id) }))
    .filter((d) => d.access !== 'none' && d.enabled);
}

const dsCache = new Map<string, AnyDataset>();
function loadDataset(moduleId: string, level: AccessLevel): { ds: AnyDataset; meta: NonNullable<ReturnType<typeof publishedFor>> } | null {
  const meta = publishedFor(moduleId);
  if (!meta) return null;
  const key = `${meta.id}:${level === 'summary' ? 's' : 'f'}`;
  let ds = dsCache.get(key);
  if (!ds) {
    const full = getData<AnyDataset>(meta.id);
    if (!full) return null;
    ds = level === 'summary' ? redactForSummary(full) : full;
    if (dsCache.size > 12) dsCache.clear();
    dsCache.set(key, ds);
  }
  return { ds, meta };
}

// ------------------------------------------------------------------ output shaping

const MAX_LIST = 40;
/** Round numbers to 2 dp and cap long lists so tool results stay compact and readable. */
function shape(v: unknown, maxList = MAX_LIST): unknown {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  if (Array.isArray(v)) {
    const out = v.slice(0, maxList).map((x) => shape(x, maxList));
    if (v.length > maxList) out.push(`… ${v.length - maxList} more items not shown (narrow with filters or search_records)`);
    return out;
  }
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined && x !== '') o[k] = shape(x, maxList);
    return o;
  }
  return v;
}

const omit = <T extends object>(o: T, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const strArr = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, 50) : undefined);
const strOrNull = (x: unknown) => (typeof x === 'string' && x ? x : undefined);

/** Merge model-supplied filters over the dashboard defaults, keeping only known keys of the right type. */
function mergeFilters<T extends object>(def: T, raw: unknown): T {
  if (!raw || typeof raw !== 'object') return def;
  const out: Record<string, unknown> = { ...(def as Record<string, unknown>) };
  for (const [k, d] of Object.entries(def)) {
    const v = (raw as Record<string, unknown>)[k];
    if (v === undefined) continue;
    if (Array.isArray(d)) out[k] = strArr(v) ?? d;
    else if (typeof d === 'string' || d === null) out[k] = typeof v === 'string' ? v : v === null ? null : d;
  }
  return out as T;
}

const hasKey = (o: unknown, k: string) => !!o && typeof o === 'object' && k in o;
const sortBy = <T,>(xs: T[], f: (x: T) => number) => [...xs].sort((a, b) => Math.abs(f(b)) - Math.abs(f(a)));

/** Dashboard figures for a module, computed by the shared engines with the given filters. */
function dashboardView(ds: AnyDataset, level: AccessLevel, rawFilters: unknown): unknown {
  const detail = atLeast(level, 'detail');
  switch (ds.kind) {
    case 'ap-aging': {
      const d = ds as ApDataset;
      const f = mergeFilters<ApFilters>(defaultApFilters(d), rawFilters);
      if (!hasKey(rawFilters, 'compareMonth')) f.compareMonth = previousSnapshot(d.months, f.month);
      if (!d.months.includes(f.month)) return { error: `Unknown month ${f.month}. Available: ${d.months.join(', ')}` };
      const v = computeAp(d, f);
      return {
        currency: d.currency, filters: f, availableMonths: d.months, buckets: d.buckets, glAccounts: v.glTexts,
        figures: omit(v, ['filtered', 'monthRows', 'compareRows', 'bucketDefs', 'vendorLines', 'glTexts']),
        ...(detail ? { vendorLines: v.vendorLines } : { note: 'Vendor-level lines are not available at summary access.' }),
      };
    }
    case 'ar-aging': {
      const d = ds as ArDataset;
      const f = mergeFilters<ArFilters>(defaultArFilters(d), rawFilters);
      if (!hasKey(rawFilters, 'compareMonth')) f.compareMonth = previousSnapshot(d.months, f.month);
      if (!d.months.includes(f.month)) return { error: `Unknown month ${f.month}. Available: ${d.months.join(', ')}` };
      const v = computeAr(d, f);
      return {
        currency: d.currency, filters: f, availableMonths: d.months, buckets: d.buckets,
        customerTypes: Array.from(new Set(d.rows.map((r) => r.custTypeDesc || 'Unclassified'))),
        figures: omit(v, ['filtered', 'monthRows', 'compareRows', 'retentionMonth', 'bucketDefs', 'customerLines']),
        ...(detail ? { customerLines: v.customerLines } : { note: 'Customer-level lines are not available at summary access.' }),
      };
    }
    case 'cash-flow': {
      const d = ds as CashFlowDataset;
      const f = mergeFilters<CashFilters>(defaultCashFilters(d), rawFilters);
      const v = computeCash(d, f);
      return {
        currency: d.currency, title: d.title, filters: f,
        monthStatus: d.months.map((m, i) => `${m} ${d.status[i]}`),
        figures: omit(v, ['idx']),
        unbilledBillingSchedule: d.unbilledSchedule,
        ...(detail
          ? { bankPosition: d.bank, collectionPipeline: d.collections, vendorPaymentPipeline: d.vendorPayments, transactionCount: d.transactions.length }
          : { note: 'Transactions, bank position and payment/collection pipelines are not available at summary access.' }),
      };
    }
    case 'unbilled-revenue': {
      const d = ds as UnbilledDataset;
      const f = mergeFilters<UnbilledFilters>(defaultUnbilledFilters(), rawFilters);
      const v = computeUnbilled(d, f);
      return {
        currency: d.currency, asAt: d.asAt, filters: f, buckets: d.buckets,
        figures: { ...omit(v, ['rows', 'defs', 'customers', 'projects']), customers: sortBy(v.customers, (c) => (c as unknown as { total: number }).total ?? 0), projects: sortBy(v.projects, (c) => (c as unknown as { total: number }).total ?? 0) },
        entryCount: v.rows.length,
        ...(detail ? {} : { note: 'Individual ledger entries are not available at summary access.' }),
      };
    }
    case 'projects-poc': {
      const d = ds as PocDataset;
      const f = mergeFilters<PocFilters>(defaultPocFilters(), rawFilters);
      if (typeof (rawFilters as Record<string, unknown> | null)?.pocBand === 'string') f.pocBand = (rawFilters as { pocBand: PocFilters['pocBand'] }).pocBand;
      const v = computePoc(d, f);
      return {
        currency: d.currency, reportingMonth: d.month, filters: f,
        figures: omit(v, ['all', 'rows']),
        incomeStatement: d.pnl, revenueStreams: d.streamsRevenue, costStreams: d.streamsCost, segments: d.segments, scenarios: d.scenarios,
        projectCount: v.rows.length,
        ...(detail
          ? { projects: sortBy(v.rows, (r) => r.contractValue ?? 0).map((r) => omit(r, ['overrides', 'monthly'])) }
          : { note: 'The project register (project-level figures) is not available at summary access.' }),
      };
    }
    case 'financial-kpis': {
      const d = ds as KpiDataset;
      const periods = selectablePeriods(d);
      const raw = (rawFilters ?? {}) as { channelMonth?: string; basis?: string };
      const basis = raw.basis === 'elapsed' ? 'elapsed' : 'workbook';
      const months = channelMonths(d);
      const cm = strOrNull(raw.channelMonth) && months.includes(raw.channelMonth!) ? raw.channelMonth! : d.workbookChannelMonth ?? months[months.length - 1];
      return {
        currency: d.currency, dayBasis: basis === 'workbook' ? 'Workbook (365 for years, fixed 182 for YTD)' : 'Elapsed days',
        kpiDefinitions: KPI_ROWS.map((r) => ({ key: r.key, label: r.label, format: r.format, higherIsBetter: r.higherIsBetter })),
        kpisByPeriod: periods.map((p) => ({ period: p.label, key: p.key, values: computeKpis(p, periods, basis) })),
        periodInputs: periods.map((p) => ({ period: p.label, inputs: p.inputs })),
        channelMonth: cm, availableChannelMonths: months,
        channels: computeChannels(d, cm),
        priorYearRevenueByChannel: d.priorYearRevenue,
      };
    }
  }
  return { error: 'Unsupported dashboard.' };
}

/** Record-level search across a dataset's raw tables (detail access only). */
function searchRecords(ds: AnyDataset, query: string, month: string | undefined, limit: number) {
  const tables: Record<string, Record<string, unknown>[]> = {};
  switch (ds.kind) {
    case 'ap-aging': tables.rows = ds.rows as never; break;
    case 'ar-aging': tables.rows = ds.rows as never; tables.retention = ds.retention as never; break;
    case 'unbilled-revenue': tables.entries = ds.rows as never; break;
    case 'projects-poc': tables.projects = ds.projects.map((p) => omit(p, ['monthly'])) as never; break;
    case 'cash-flow':
      tables.transactions = ds.transactions as never;
      if (ds.collections) tables.collections = ds.collections.rows as never;
      if (ds.vendorPayments) tables.vendorPayments = ds.vendorPayments.rows as never;
      break;
    default: return { error: 'This dashboard has no record-level tables to search.' };
  }
  const q = query.trim().toLowerCase();
  const out: Record<string, unknown> = {};
  for (const [name, rows] of Object.entries(tables)) {
    const hits = rows.filter((r) => {
      if (month && ['month', 'period'].some((k) => typeof r[k] === 'string') && !['month', 'period'].some((k) => r[k] === month)) return false;
      if (!q) return true;
      return Object.values(r).some((x) => typeof x === 'string' && x.toLowerCase().includes(q));
    });
    if (!hits.length) continue;
    const amt = hits.reduce((s, r) => s + (typeof r.amount === 'number' ? r.amount : typeof r.value === 'number' ? r.value : 0), 0);
    out[name] = { matches: hits.length, sumOfAmountField: amt, records: hits.slice(0, limit) };
  }
  return Object.keys(out).length ? out : { matches: 0, note: 'No records matched. Try a shorter or different search term.' };
}

// ------------------------------------------------------------------ tools

const MODULE_IDS = MODULES.map((m) => m.id);

const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_dashboard',
    description:
      'Returns the figures of one dashboard exactly as the dashboard computes them, for the published data version. ' +
      'Optionally pass filters to reproduce a filtered view (omitted keys keep the dashboard defaults). Filter keys per dashboard: ' +
      'ap-aging {month:"YYYY-MM", compareMonth, gl:[G/L text], buckets:[bucket], vendors:[vendor code]}; ' +
      'ar-aging {month, compareMonth, custTypes:[], gl:[], buckets:[], customers:[customer code]}; ' +
      'cash-flow {from:"YYYY-MM", to:"YYYY-MM", receiptCats:[], paymentCats:[]}; ' +
      'unbilled-revenue {customers:[], projects:[], types:[], buckets:[], docTypes:[], postedFrom, postedTo}; ' +
      'projects-poc {groups:[], statuses:[], regions:[], categories:[], customers:[], pocBand:"all|lt50|50to90|90to100|over100|none"}; ' +
      'financial-kpis {channelMonth:"YYYY-MM", basis:"workbook|elapsed"}. ' +
      'Long lists are capped at 40 items, largest first where sorted. The result also carries the validation status of the data.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        dashboard: { type: 'string', enum: MODULE_IDS, description: 'Dashboard id.' },
        filters: { type: 'object', description: 'Optional filter overrides (see description).', additionalProperties: true },
      },
      required: ['dashboard'],
    },
  },
  {
    name: 'search_records',
    description:
      'Searches the record-level tables behind a dashboard (vendor/customer aging rows, retention, unbilled ledger entries, project register, cash transactions, collection and payment pipelines) ' +
      'for a text such as a vendor, customer, project, WBS or document number. Returns match counts, the sum of the amount field and up to `limit` records. ' +
      'Only available for dashboards where the user has detail access or higher.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        dashboard: { type: 'string', enum: MODULE_IDS },
        query: { type: 'string', description: 'Case-insensitive text to look for in any text field. Empty string returns the first records.' },
        month: { type: 'string', description: 'Optional YYYY-MM to restrict month/period-based tables.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Records to return per table (default 20).' },
      },
      required: ['dashboard', 'query'],
    },
  },
  {
    name: 'get_validation',
    description: 'Returns the reconciliation/validation report of the published data for a dashboard: the checks run against the source workbook and any warnings or failures.',
    eager_input_streaming: true,
    input_schema: { type: 'object', properties: { dashboard: { type: 'string', enum: MODULE_IDS } }, required: ['dashboard'] },
  },
];

export function runTool(user: SessionUser, name: string, input: unknown): { content: string; isError?: boolean } {
  const i = (input ?? {}) as Record<string, unknown>;
  const moduleId = typeof i.dashboard === 'string' ? (i.dashboard as ModuleId) : null;
  if (!moduleId || !MODULE_IDS.includes(moduleId)) return { content: JSON.stringify({ INVALID_INPUT: input }), isError: true };
  const vis = visibleDashboards(user).find((d) => d.moduleId === moduleId);
  if (!vis) return { content: 'The user does not have access to this dashboard. Tell them it is outside their access rights; do not guess its figures.', isError: true };
  const loaded = loadDataset(moduleId, vis.access);
  if (!loaded) return { content: 'No data has been published for this dashboard yet.', isError: true };
  const { ds, meta } = loaded;
  const source = { dashboard: vis.title, dataVersion: meta.version, period: meta.periodLabel, sourceFile: meta.fileName, publishedAt: meta.publishedAt, validation: meta.validationStatus, accessLevel: vis.access };
  try {
    if (name === 'get_dashboard') {
      return { content: JSON.stringify({ source, ...(shape(dashboardView(ds, vis.access, i.filters)) as object) }) };
    }
    if (name === 'search_records') {
      if (!atLeast(vis.access, 'detail')) return { content: `The user has summary access to ${vis.title}; record-level data is outside their access rights. Answer from dashboard totals instead.`, isError: true };
      if (typeof i.query !== 'string') return { content: JSON.stringify({ INVALID_INPUT: input }), isError: true };
      const limit = typeof i.limit === 'number' ? Math.max(1, Math.min(50, Math.floor(i.limit))) : 20;
      return { content: JSON.stringify({ source, ...(shape(searchRecords(ds, i.query.slice(0, 200), strOrNull(i.month), limit), limit + 1) as object) }) };
    }
    if (name === 'get_validation') {
      const r = getReport(meta.id);
      if (!r) return { content: 'No validation report.', isError: true };
      return { content: JSON.stringify({ source, ...(shape(r, 80) as object) }) };
    }
  } catch (e) {
    console.error('[assistant] tool failed', name, e);
    return { content: `The tool failed: ${(e as Error).message}`, isError: true };
  }
  return { content: `Unknown tool ${name}.`, isError: true };
}

const TOOL_LABEL: Record<string, string> = { get_dashboard: 'Reading', search_records: 'Searching records in', get_validation: 'Checking validation of' };

// ------------------------------------------------------------------ prompt

const SYSTEM = `You are Hulul AI, the financial analyst assistant inside the Hulul Financial Intelligence platform. Finance managers and executives ask you about the company's AP aging, AR aging, financial KPIs, cash flow, unbilled revenue and projects/percentage-of-completion dashboards.

How to work:
- Get every figure from the tools. They return the same numbers the dashboards show, computed from the published source workbooks. Never estimate, invent or recall figures; if the tools do not give a number, say so plainly.
- Call several tools in parallel when a question spans dashboards. Use filters to answer questions about a specific month, vendor, customer, project or category, and search_records for named entities.
- State the period and the dashboard a figure comes from when it matters (for example "AP aging, October 2026"). Amounts are in the dataset currency (normally SAR); use thousands separators and round sensibly (for example SAR 12.4m) unless exact figures are asked for.
- In tool results, percentages, shares and ratios with format "pct" are fractions (0.4 means 40%).
- You may compute simple derived figures (differences, shares, growth) from tool figures; say that you derived them. Do not apply accounting logic the dashboards do not use.
- If the data has validation warnings that affect an answer, mention them briefly.
- Respect access rights. If a tool says the user lacks access to a dashboard or to record-level data, tell them it is outside their access and suggest asking an administrator. Do not try to work around it.
- Be concise and lead with the answer, then the supporting figures. Use short bullet lists or a compact table when comparing several items.
- Reply in the language the user writes or speaks in (English or Arabic).`;

const VOICE = `This conversation is a live voice call: your reply is read aloud. Answer in two to four short spoken sentences. Use no markdown, tables, bullet points or symbols. Say amounts the way a person would ("about twelve point four million riyals"). Offer to go deeper rather than listing many figures.`;

function userContext(user: SessionUser, page: string | null): string {
  const vis = visibleDashboards(user);
  const lines = vis.map((d) => {
    const m = publishedFor(d.moduleId);
    return `- ${d.moduleId}: ${d.title} — access: ${d.access}${m ? `; live data v${m.version}, period ${m.periodLabel ?? 'n/a'}, validation ${m.validationStatus}` : '; no data published yet'}`;
  });
  const s = getSettings();
  return [
    `Company: ${s.companyName}. Today is ${new Date().toISOString().slice(0, 10)}.`,
    `User: ${user.name}${user.role === 'admin' ? ' (administrator)' : ''}.`,
    `Dashboards this user may see (access levels: summary = dashboard totals and charts only; detail = also vendor/customer/project/transaction level; export = detail plus Excel export):`,
    lines.length ? lines.join('\n') : '- none. Tell the user they have not been given access to any dashboard yet.',
    page ? `The user currently has the ${page} dashboard open; "this dashboard" refers to it.` : '',
  ].filter(Boolean).join('\n');
}

// ------------------------------------------------------------------ chat loop

export interface ChatTurn { role: 'user' | 'assistant'; content: string }
export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; label: string }
  | { type: 'done'; model: string }
  | { type: 'error'; message: string };

export function validateHistory(raw: unknown): ChatTurn[] | string {
  if (!Array.isArray(raw) || !raw.length) return 'Send at least one message.';
  const turns = raw.slice(-24).map((t) => ({ role: (t as ChatTurn)?.role, content: typeof (t as ChatTurn)?.content === 'string' ? (t as ChatTurn).content.slice(0, 8000) : '' }));
  if (turns.some((t) => (t.role !== 'user' && t.role !== 'assistant') || !t.content.trim())) return 'Messages must be non-empty user/assistant text.';
  while (turns.length && turns[0].role !== 'user') turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== 'user') return 'The last message must come from the user.';
  return turns as ChatTurn[];
}

export async function* chat(user: SessionUser, history: ChatTurn[], opts: { voice: boolean; page: string | null; signal: AbortSignal }): AsyncGenerator<ChatEvent> {
  const page = opts.page && MODULES.find((m) => m.id === opts.page) && levelFor(user, opts.page) !== 'none' ? MODULES.find((m) => m.id === opts.page)!.title : null;
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: userContext(user, page) + (opts.voice ? `\n\n${VOICE}` : '') },
  ];
  const messages: Anthropic.Beta.BetaMessageParam[] = history.map((t) => ({ role: t.role, content: t.content }));
  let retries = 0;
  const route = chatRoute();
  if (!route) throw Object.assign(new Error('No chat provider is configured.'), { status: 503 });

  for (let round = 0; round < 8; round++) {
    checkSpend(user.id, 'chat'); // before every model call
    const t0 = Date.now();
    const stream = getClient(route.key).beta.messages.stream(
      {
        model: route.model,
        max_tokens: opts.voice ? 4000 : 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort: opts.voice ? 'low' : 'medium' },
        system,
        tools: TOOLS,
        messages,
      },
      { signal: opts.signal },
    );
    const queue: string[] = [];
    let wake: (() => void) | null = null;
    stream.on('text', (t) => { queue.push(t); wake?.(); });
    let finished = false;
    let message: Anthropic.Beta.BetaMessage | null = null;
    let failure: unknown = null;
    const done = stream.finalMessage().then((m) => { message = m; }, (e) => { failure = e; }).finally(() => { finished = true; wake?.(); });
    while (!finished || queue.length) {
      if (queue.length) { yield { type: 'text', text: queue.splice(0).join('') }; continue; }
      await new Promise<void>((r) => { wake = r; });
      wake = null;
    }
    await done;
    if (failure) {
      const msg = (failure as Error).message ?? String(failure);
      recordUsage({ feature: 'chat', provider: 'anthropic', model: route.model, userId: user.id, latencyMs: Date.now() - t0, status: 'error', error: opts.signal.aborted ? 'aborted by user' : msg });
      if (opts.signal.aborted) return;
      if (failure instanceof Anthropic.APIError) {
        if (failure.status !== 400 && failure.status !== 404) providerFailed('anthropic', msg);
        throw failure;
      }
      if (retries++ >= 2) throw failure;
      continue; // unparseable tool input or dropped connection: re-issue the turn
    }
    const m = message as unknown as Anthropic.Beta.BetaMessage;
    recordUsage({
      feature: 'chat', provider: 'anthropic', model: route.model, userId: user.id, latencyMs: Date.now() - t0, status: 'ok',
      inputTokens: (m.usage.input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0), outputTokens: m.usage.output_tokens ?? 0, cachedTokens: m.usage.cache_read_input_tokens ?? 0,
    });
    if (m.stop_reason === 'refusal') { yield { type: 'text', text: '\n\nI can’t help with that request.' }; break; }
    if (m.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: m.content }); continue; }
    const uses = m.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (!uses.length) break;
    if (m.stop_reason === 'max_tokens') { yield { type: 'text', text: '\n\n(The answer was cut short. Please ask a narrower question.)' }; break; }
    messages.push({ role: 'assistant', content: m.content });
    for (const u of uses) {
      const id = (u.input as { dashboard?: string })?.dashboard;
      yield { type: 'tool', label: `${TOOL_LABEL[u.name] ?? 'Using'} ${MODULES.find((x) => x.id === id)?.shortTitle ?? 'data'}` };
    }
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = uses.map((u) => {
      const r = runTool(user, u.name, u.input);
      return { type: 'tool_result', tool_use_id: u.id, content: r.content, ...(r.isError ? { is_error: true } : {}) };
    });
    messages.push({ role: 'user', content: results });
    retries = 0;
  }
  yield { type: 'done', model: route.model };
}
