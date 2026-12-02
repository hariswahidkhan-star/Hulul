/**
 * Dashboard figures for the assistant, computed by the same shared engines the dashboards use, from the dataset
 * the person's own data request returned (so summary redaction already applied). Record-level lists are only
 * included at detail access or higher.
 */
import { atLeast, type AccessLevel } from '../../shared/access';
import type { AnyDataset, ApDataset, ArDataset, CashFlowDataset, KpiDataset, PocDataset, UnbilledDataset } from '../../shared/types';
import { computeAp, defaultApFilters, previousSnapshot, type ApFilters } from '../../shared/engines/ap';
import { computeAr, defaultArFilters, type ArFilters } from '../../shared/engines/ar';
import { computeCash, defaultCashFilters, type CashFilters } from '../../shared/engines/cashflow';
import { channelMonths, computeChannels, computeKpis, KPI_ROWS, selectablePeriods } from '../../shared/engines/kpi';
import { computePoc, defaultPocFilters, type PocFilters } from '../../shared/engines/poc';
import { computeUnbilled, defaultUnbilledFilters, type UnbilledFilters } from '../../shared/engines/unbilled';

const MAX_LIST = 40;
/** Round numbers to 2 dp and cap long lists so tool results stay compact and readable. */
export function shape(v: unknown, maxList = MAX_LIST): unknown {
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
export const strOrNull = (x: unknown) => (typeof x === 'string' && x ? x : undefined);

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
export function dashboardView(ds: AnyDataset, level: AccessLevel, rawFilters: unknown): unknown {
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
export function searchRecords(ds: AnyDataset, query: string, month: string | undefined, limit: number) {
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

