/**
 * Financial KPI engine — reproduces "KPIs Dashboard" workbook ("Workings for DB" rows 22–55).
 *
 * Ratio definitions (exactly as in the workbook):
 *   Revenue growth   = (Rev − Rev(prior year)) / Rev(prior year)          [row 39]
 *   GP %             = GP / Revenue                                       [row 40]
 *   EBIT %           = Income before Zakat / Revenue                       [row 41]
 *   ROE              = Net profit / Total equity                           [row 42]
 *   DSO              = (Receivable + Contract assets + Due from RPT) / Revenue × days   [row 43]
 *   DPO              = Payables / (Revenue − GP) × days                     [row 44]
 *   Unbilled revenue = Contract assets                                      [row 45]
 *   Receivable       = Account receivables                                  [row 46]
 *   ROCE             = Income before Zakat / (Total assets − Current liabilities)       [row 47]
 *   ROA              = Net profit / Total assets                            [row 48]
 *   Asset turnover   = Revenue / Total assets                               [row 49]
 *   DIO              = Inventory / Material COGS × days                     [row 50]
 *   Cash conversion  = DSO + DIO − DPO                                      [row 51]
 *   Current ratio    = Current assets / Current liabilities                 [row 52]
 *   Quick ratio      = (Current assets − Inventory) / Current liabilities   [row 53]
 *   Cash ratio       = Cash / Current liabilities                           [row 54]
 *   WC turnover      = Revenue / (Current assets − Current liabilities)     [row 55]
 *
 * Day basis: the workbook uses 365 for full years and a fixed 182 for every 2026 YTD period.
 * "workbook" mode reproduces that; "elapsed" mode uses the actual days elapsed in the YTD period.
 *
 * Channel analysis ("Workings for DB" rows 22–35):
 *   YTD budget       = Σ budget months ≤ period
 *   YTD actual       = cumulative actual at period (cost sign reversed)
 *   Remaining budget = Σ budget months > period;  Remaining forecast = Σ forecast months > period
 *   2026 expected    = YTD actual + remaining forecast                       [rows 7–11, col D]
 */
import type { ChannelSeries, KpiDataset, KpiPeriod } from '../types';
import { monthEndDate, safeDiv, type MonthKey } from '../util';

export type DayBasis = 'workbook' | 'elapsed';

export interface KpiValues {
  growth: number | null;
  gpPct: number | null;
  ebitPct: number | null;
  roe: number | null;
  dso: number | null;
  dpo: number | null;
  unbilled: number | null;
  receivable: number | null;
  roce: number | null;
  roa: number | null;
  assetTurnover: number | null;
  dio: number | null;
  ccc: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  cashRatio: number | null;
  wcTurnover: number | null;
  days: number;
}

export const KPI_ROWS: { key: keyof KpiValues; label: string; format: 'pct' | 'days' | 'ratio' | 'amount'; group: string; higherIsBetter: boolean }[] = [
  { key: 'growth', label: 'Revenue growth % (vs previous period)', format: 'pct', group: 'Profitability', higherIsBetter: true },
  { key: 'gpPct', label: 'Gross profit margin %', format: 'pct', group: 'Profitability', higherIsBetter: true },
  { key: 'ebitPct', label: 'EBIT %', format: 'pct', group: 'Profitability', higherIsBetter: true },
  { key: 'roe', label: 'Return on equity (ROE)', format: 'pct', group: 'Returns', higherIsBetter: true },
  { key: 'roa', label: 'Return on assets (ROA)', format: 'pct', group: 'Returns', higherIsBetter: true },
  { key: 'roce', label: 'Return on capital employed (ROCE)', format: 'pct', group: 'Returns', higherIsBetter: true },
  { key: 'assetTurnover', label: 'Asset turnover', format: 'ratio', group: 'Efficiency', higherIsBetter: true },
  { key: 'dso', label: 'Days sales outstanding (DSO)', format: 'days', group: 'Working capital', higherIsBetter: false },
  { key: 'dio', label: 'Days inventory outstanding (DIO)', format: 'days', group: 'Working capital', higherIsBetter: false },
  { key: 'dpo', label: 'Days payables outstanding (DPO)', format: 'days', group: 'Working capital', higherIsBetter: true },
  { key: 'ccc', label: 'Cash conversion cycle', format: 'days', group: 'Working capital', higherIsBetter: false },
  { key: 'wcTurnover', label: 'Working capital turnover', format: 'ratio', group: 'Working capital', higherIsBetter: true },
  { key: 'currentRatio', label: 'Current ratio', format: 'ratio', group: 'Liquidity', higherIsBetter: true },
  { key: 'quickRatio', label: 'Quick ratio', format: 'ratio', group: 'Liquidity', higherIsBetter: true },
  { key: 'cashRatio', label: 'Cash ratio', format: 'ratio', group: 'Liquidity', higherIsBetter: true },
  { key: 'receivable', label: 'Receivable outstanding', format: 'amount', group: 'Balances', higherIsBetter: false },
  { key: 'unbilled', label: 'Unbilled revenue (contract assets)', format: 'amount', group: 'Balances', higherIsBetter: false },
];

export function periodDays(p: KpiPeriod, basis: DayBasis): number {
  if (p.kind !== 'ytd' || !p.month) return 365;
  if (basis === 'workbook') return 182;
  const end = monthEndDate(p.month);
  const start = Date.UTC(end.getUTCFullYear(), 0, 1);
  return Math.round((end.getTime() - start) / 86400000) + 1;
}

const n = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : v);

export function computeKpis(p: KpiPeriod, all: KpiPeriod[], basis: DayBasis): KpiValues {
  const i = p.inputs;
  const days = periodDays(p, basis);
  const rev = n(i.revenue), gp = n(i.gp), ibz = n(i.ibz), profit = n(i.profit);
  const ta = n(i.totalAssets), cl = n(i.currentLiabilities), ca = n(i.currentAssets), eq = n(i.equity);
  const full = p.kind === 'year' || p.kind === 'ytd';

  // Growth: years vs prior year; budget & reforecast vs last actual year (workbook compares to 2025 actual).
  let growth: number | null = null;
  if (p.kind === 'year') {
    const prior = all.find((x) => x.kind === 'year' && x.year === p.year - 1);
    if (prior && rev != null) growth = safeDiv(rev - (prior.inputs.revenue ?? 0), prior.inputs.revenue ?? 0);
  } else if (p.kind === 'budget' || p.kind === 'reforecast') {
    const prior = all.find((x) => x.kind === 'year' && x.year === p.year - 1);
    if (prior && rev != null) growth = safeDiv(rev - (prior.inputs.revenue ?? 0), prior.inputs.revenue ?? 0);
  }
  const mul = (a: number | null, d: number | null) => (a == null || d == null ? null : (safeDiv(a, d) ?? null));
  const dsoNum = full && i.receivable != null ? (i.receivable ?? 0) + (i.contractAssets ?? 0) + (i.dueFromRpt ?? 0) : null;
  const dso = dsoNum != null && rev ? (dsoNum / rev) * days : null;
  const cogs = rev != null && gp != null ? rev - gp : null;
  const dpo = full && i.payables != null && cogs ? (i.payables / cogs) * days : null;
  const dio = full && i.inventory != null && i.materialCogs ? (i.inventory / i.materialCogs) * days : null;

  return {
    growth,
    gpPct: mul(gp, rev),
    ebitPct: mul(ibz, rev),
    roe: full ? mul(profit, eq) : null,
    dso,
    dpo,
    unbilled: full ? n(i.contractAssets) : null,
    receivable: full ? n(i.receivable) : null,
    roce: full && ibz != null && ta != null && cl != null ? safeDiv(ibz, ta - cl) : null,
    roa: full ? mul(profit, ta) : null,
    assetTurnover: full ? mul(rev, ta) : null,
    dio,
    ccc: dso != null && dio != null && dpo != null ? dso + dio - dpo : null,
    currentRatio: full ? mul(ca, cl) : null,
    quickRatio: full && ca != null && cl ? safeDiv(ca - (i.inventory ?? 0), cl) : null,
    cashRatio: full ? mul(n(i.cash), cl) : null,
    wcTurnover: full && rev != null && ca != null && cl != null ? safeDiv(rev, ca - cl) : null,
    days,
  };
}

/** Periods selectable on the KPI dashboard (workbook list: actual years + YTD periods). */
export function selectablePeriods(ds: KpiDataset): KpiPeriod[] {
  return ds.periods.filter((p) => (p.kind === 'year' && ds.periods.some((x) => x.kind === 'year' && x.year === p.year - 1)) || p.kind === 'ytd');
}

/** "LY" comparison used on the dashboard: full prior actual year relative to the period's year. */
export function lastYearOf(ds: KpiDataset, p: KpiPeriod): KpiPeriod | null {
  return ds.periods.find((x) => x.kind === 'year' && x.year === p.year - 1) ?? null;
}

// ---------------------------------------------------------------- Channel analysis

export interface ChannelLine {
  channel: string;
  ytdBudgetRevenue: number;
  ytdActualRevenue: number;
  ytdBudgetCost: number;
  ytdActualCost: number;
  ytdBudgetGp: number;
  ytdActualGp: number;
  ytdBudgetGpPct: number | null;
  ytdActualGpPct: number | null;
  remBudgetRevenue: number;
  remForecastRevenue: number;
  remBudgetCost: number;
  remForecastCost: number;
  remBudgetGp: number;
  remForecastGp: number;
  remBudgetGpPct: number | null;
  remForecastGpPct: number | null;
  expectedRevenue: number;
  expectedGp: number;
  priorYearRevenue: number;
  fullYearBudgetRevenue: number;
}

const sumWhere = (s: ChannelSeries | undefined, arr: 'revenue' | 'cost', pred: (m: MonthKey) => boolean) =>
  s ? s.months.reduce((a, m, idx) => (pred(m) ? a + (s[arr][idx] ?? 0) : a), 0) : 0;

const cumAt = (s: ChannelSeries | undefined, arr: 'revenue' | 'cost', m: MonthKey) => {
  if (!s) return 0;
  const idx = s.months.indexOf(m);
  return idx >= 0 ? s[arr][idx] ?? 0 : 0;
};

export function channelMonths(ds: KpiDataset): MonthKey[] {
  const months = new Set<MonthKey>();
  for (const ch of ds.channels) {
    const s = ds.actualCum[ch];
    if (!s) continue;
    s.months.forEach((m, i) => {
      if ((s.revenue[i] ?? 0) !== 0 || (s.cost[i] ?? 0) !== 0) months.add(m);
    });
  }
  return Array.from(months).sort();
}

export function computeChannels(ds: KpiDataset, period: MonthKey, channels?: string[]): ChannelLine[] {
  const list = channels && channels.length ? ds.channels.filter((c) => channels.includes(c)) : ds.channels;
  return list.map((channel) => {
    const b = ds.budget[channel], a = ds.actualCum[channel], f = ds.forecast[channel];
    const ytdBudgetRevenue = sumWhere(b, 'revenue', (m) => m <= period);
    const ytdBudgetCost = sumWhere(b, 'cost', (m) => m <= period);
    const ytdActualRevenue = cumAt(a, 'revenue', period);
    const ytdActualCost = cumAt(a, 'cost', period);
    const remBudgetRevenue = sumWhere(b, 'revenue', (m) => m > period);
    const remBudgetCost = sumWhere(b, 'cost', (m) => m > period);
    const remForecastRevenue = sumWhere(f, 'revenue', (m) => m > period);
    const remForecastCost = sumWhere(f, 'cost', (m) => m > period);
    const ytdBudgetGp = ytdBudgetRevenue - ytdBudgetCost;
    const ytdActualGp = ytdActualRevenue - ytdActualCost;
    const remBudgetGp = remBudgetRevenue - remBudgetCost;
    const remForecastGp = remForecastRevenue - remForecastCost;
    return {
      channel,
      ytdBudgetRevenue, ytdActualRevenue, ytdBudgetCost, ytdActualCost, ytdBudgetGp, ytdActualGp,
      ytdBudgetGpPct: safeDiv(ytdBudgetGp, ytdBudgetRevenue),
      ytdActualGpPct: safeDiv(ytdActualGp, ytdActualRevenue),
      remBudgetRevenue, remForecastRevenue, remBudgetCost, remForecastCost, remBudgetGp, remForecastGp,
      remBudgetGpPct: safeDiv(remBudgetGp, remBudgetRevenue),
      remForecastGpPct: safeDiv(remForecastGp, remForecastRevenue),
      expectedRevenue: ytdActualRevenue + remForecastRevenue,
      expectedGp: ytdActualGp + remForecastGp,
      priorYearRevenue: ds.priorYearRevenue[channel] ?? 0,
      fullYearBudgetRevenue: sumWhere(b, 'revenue', () => true),
    };
  });
}

/**
 * Periods with the reforecast column recalculated for a channel period:
 * the workbook's "2026 Expected" revenue = Σ channel expected revenue (row 59 col K),
 * GP = Σ YTD actual GP + Σ remaining forecast GP (row 60 col K). Other inputs are carried as supplied.
 */
export function periodsForChannelMonth(ds: KpiDataset, period: MonthKey): KpiPeriod[] {
  const lines = computeChannels(ds, period);
  const revenue = lines.reduce((a, l) => a + l.expectedRevenue, 0);
  const gp = lines.reduce((a, l) => a + l.expectedGp, 0);
  return ds.periods.map((p) => (p.kind === 'reforecast' ? { ...p, inputs: { ...p.inputs, revenue, gp } } : p));
}
