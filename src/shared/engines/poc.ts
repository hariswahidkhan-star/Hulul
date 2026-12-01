/**
 * Projects & POC engine — reproduces "Project Controls Sheet_All" (per project) and "Summary":
 *   Cost to date            AL = AG + AH + AI + AJ + AK   (cost to prior month + month actual + accrual reversal + manpower + accrual)
 *   Cost movement (month)   AM = AL − AG
 *   POC %                   AU = AL / U (EAC cost)
 *   Revenue recognised      AW = IF(AU < 100%, AU × M, M)  (M = total contract value; no estimate → M, as in Excel)
 *   POC revenue movement    AX = AW − AV
 *   Revenue for the month   Summary!J = billed in month + unbilled movement (equals AX unless the
 *                           unbilled formula carries manual adjustments; this is the figure the P&L uses)
 *   Billed to date          BB = AY + AZ
 *   Unbilled closing        BF = AW − BB
 *   Unbilled movement       BE = BF − BC
 *   Budget margin           W  = (M − T) / M
 * Where a project's workbook cell deviates from these formulas (typed POC %, manual adjustments inside
 * the unbilled formula), the parser carries the difference as an explicit, reported adjustment.
 * Summary groups: "Open Projects" = lifecycle "On going"; completed groups by status.
 *
 * Scenario model ("Income Statement_2026"): base = actual YTD + remaining forecast;
 *   conservative = base × (1 − d) for revenue and cost of revenue, optimistic = base × (1 + u);
 *   S&D and G&A in both scenarios = YTD actual + YTD actual / 10 × 2 (as in the workbook).
 */
import type { PocDataset, PocProject } from '../types';
import { safeDiv } from '../util';

export interface PocCalc {
  costToDate: number;
  costMonth: number;
  poc: number | null;
  revenueRecognised: number;
  /** Revenue booked for the month = billed in month + unbilled movement (Summary!J; used by the P&L). */
  revenueMonth: number;
  /** POC revenue movement = revenue recognised − revenue recognised to prior month (register column AX). */
  pocRevenueMonth: number;
  billed: number;
  unbilled: number;
  unbilledMovement: number;
  budgetMargin: number | null;
  eacMargin: number | null;
  remaining: number;
  billedPct: number | null;
}

export function calcProject(p: PocProject): PocCalc {
  const costToDate = p.costToPrevMonth + p.actualCostMonth + p.accrualReversalMonth + p.manpowerMonth + p.accruedMonth + (p.costAdjustment ?? 0);
  const poc = p.pocOverride ?? (p.eacCost ? costToDate / p.eacCost : null);
  const revenueRecognised = (poc != null && poc < 1 ? poc * p.contractValue : p.contractValue) + (p.revenueAdjustment ?? 0);
  const billed = p.billedToPrevMonth + p.billedMonth;
  const unbilled = revenueRecognised - billed + (p.unbilledAdjustment ?? 0);
  return {
    costToDate,
    costMonth: costToDate - p.costToPrevMonth,
    poc,
    revenueRecognised,
    revenueMonth: p.billedMonth + (unbilled - p.unbilledPrevMonth),
    pocRevenueMonth: revenueRecognised - p.revenueToPrevMonth,
    billed,
    unbilled,
    unbilledMovement: unbilled - p.unbilledPrevMonth,
    budgetMargin: safeDiv(p.contractValue - p.estCost, p.contractValue),
    eacMargin: safeDiv(p.contractValue - p.eacCost, p.contractValue),
    remaining: p.contractValue - revenueRecognised,
    billedPct: safeDiv(billed, p.contractValue),
  };
}

export interface PocFilters {
  groups: string[];
  statuses: string[];
  regions: string[];
  categories: string[];
  customers: string[];
  pocBand: 'all' | 'lt50' | '50to90' | '90to100' | 'over100' | 'none';
}

export const defaultPocFilters = (): PocFilters => ({ groups: [], statuses: [], regions: [], categories: [], customers: [], pocBand: 'all' });

export type ProjectRow = PocProject & PocCalc;

export function inBand(poc: number | null, band: PocFilters['pocBand']): boolean {
  if (band === 'all') return true;
  if (band === 'none') return poc == null;
  if (poc == null) return false;
  if (band === 'lt50') return poc < 0.5;
  if (band === '50to90') return poc >= 0.5 && poc < 0.9;
  if (band === '90to100') return poc >= 0.9 && poc <= 1;
  return poc > 1;
}

export interface PocTotals {
  count: number;
  contractValue: number;
  revenueRecognised: number;
  revenueMonth: number;
  billed: number;
  billedPrev: number;
  billedMonth: number;
  unbilled: number;
  unbilledPrev: number;
  unbilledMovement: number;
  costToDate: number;
  costPrev: number;
  costMonth: number;
  accrued: number;
  remaining: number;
  estCost: number;
  eacCost: number;
}

export function totals(rows: readonly ProjectRow[]): PocTotals {
  const t: PocTotals = { count: rows.length, contractValue: 0, revenueRecognised: 0, revenueMonth: 0, billed: 0, billedPrev: 0, billedMonth: 0, unbilled: 0, unbilledPrev: 0, unbilledMovement: 0, costToDate: 0, costPrev: 0, costMonth: 0, accrued: 0, remaining: 0, estCost: 0, eacCost: 0 };
  for (const r of rows) {
    t.contractValue += r.contractValue; t.revenueRecognised += r.revenueRecognised; t.revenueMonth += r.revenueMonth; t.billed += r.billed;
    t.billedPrev += r.billedToPrevMonth; t.billedMonth += r.billedMonth; t.unbilled += r.unbilled; t.unbilledPrev += r.unbilledPrevMonth;
    t.unbilledMovement += r.unbilledMovement; t.costToDate += r.costToDate; t.costPrev += r.costToPrevMonth; t.costMonth += r.costMonth;
    t.accrued += r.accruedBalance; t.remaining += r.remaining; t.estCost += r.estCost; t.eacCost += r.eacCost;
  }
  return t;
}

export interface PocView {
  all: ProjectRow[];
  rows: ProjectRow[];
  t: PocTotals;
  byGroup: { group: string; t: PocTotals }[];
  byRegion: { key: string; t: PocTotals }[];
  byCategory: { key: string; t: PocTotals }[];
  monthly: { month: string; revenue: number; cost: number }[];
  pocBands: { label: string; band: PocFilters['pocBand']; count: number; contractValue: number }[];
}

export function computePoc(ds: PocDataset, f: PocFilters): PocView {
  const all = ds.projects.map((p) => ({ ...p, ...calcProject(p) }));
  const has = (arr: string[], v: string) => !arr.length || arr.includes(v);
  const base = all.filter((r) => has(f.groups, r.group) && has(f.statuses, r.status) && has(f.regions, r.region) && has(f.categories, r.category) && has(f.customers, r.customer));
  const rows = base.filter((r) => inBand(r.poc, f.pocBand));
  const by = (key: (r: ProjectRow) => string) => {
    const m = new Map<string, ProjectRow[]>();
    for (const r of rows) {
      const k = key(r) || '—';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    return Array.from(m.entries()).map(([k, rs]) => ({ key: k, t: totals(rs) })).sort((a, b) => b.t.revenueRecognised - a.t.revenueRecognised);
  };
  const monthly = ds.months.map((month, i) => ({
    month,
    revenue: rows.reduce((a, r) => a + (r.monthlyRevenue[i] ?? 0), 0),
    cost: rows.reduce((a, r) => a + (r.monthlyCost[i] ?? 0), 0),
  }));
  const bands: { label: string; band: PocFilters['pocBand'] }[] = [
    { label: '< 50%', band: 'lt50' },
    { label: '50–90%', band: '50to90' },
    { label: '90–100%', band: '90to100' },
    { label: '> 100%', band: 'over100' },
    { label: 'No estimate', band: 'none' },
  ];
  return {
    all, rows, t: totals(rows),
    byGroup: Array.from(new Set(all.map((r) => r.group))).map((g) => ({ group: g, t: totals(rows.filter((r) => r.group === g)) })),
    byRegion: by((r) => r.region),
    byCategory: by((r) => r.category),
    monthly,
    pocBands: bands.map((b) => {
      const rs = base.filter((r) => inBand(r.poc, b.band));
      return { ...b, count: rs.length, contractValue: rs.reduce((a, r) => a + r.contractValue, 0) };
    }),
  };
}

export interface ScenarioLine {
  label: string;
  budget: number | null;
  actual: number;
  forecast: number;
  base: number;
  conservative: number;
  optimistic: number;
}

/** Income Statement_2026 scenario model, recomputed for any down/up percentage. */
export function scenarios(ds: PocDataset, downPct: number, upPct: number, elapsedMonths = 10): ScenarioLine[] {
  const s = ds.scenarios;
  if (!s) return [];
  const get = (re: RegExp) => s.lines.find((l) => re.test(l.label.toLowerCase()));
  const rev = get(/^revenues?/), cogs = get(/^cost of revenue/), sd = get(/^selling/), ga = get(/^general/), fin = get(/^finance/);
  const n = (x: number | null | undefined) => x ?? 0;
  const base = (l?: (typeof s.lines)[number]) => n(l?.actual) + n(l?.forecast);
  const ext = (l?: (typeof s.lines)[number]) => n(l?.actual) + (n(l?.actual) / elapsedMonths) * (12 - elapsedMonths);
  const line = (label: string, budget: number | null, actual: number, forecast: number, cons: number, opt: number): ScenarioLine => ({ label, budget, actual, forecast, base: actual + forecast, conservative: cons, optimistic: opt });
  const R = line('Revenue', rev?.budget ?? null, n(rev?.actual), n(rev?.forecast), base(rev) * (1 - downPct), base(rev) * (1 + upPct));
  const C = line('Cost of revenue', cogs?.budget ?? null, n(cogs?.actual), n(cogs?.forecast), base(cogs) * (1 - downPct), base(cogs) * (1 + upPct));
  const diff = (a: ScenarioLine, b: ScenarioLine, label: string): ScenarioLine => ({
    label, budget: a.budget != null && b.budget != null ? a.budget - b.budget : null, actual: a.actual - b.actual, forecast: a.forecast - b.forecast, base: a.base - b.base, conservative: a.conservative - b.conservative, optimistic: a.optimistic - b.optimistic,
  });
  const GP = diff(R, C, 'Gross profit');
  const SD = line('Selling & distribution', sd?.budget ?? null, n(sd?.actual), n(sd?.forecast), ext(sd), ext(sd));
  const GA = line('General & administrative', ga?.budget ?? null, n(ga?.actual), n(ga?.forecast), ext(ga), ext(ga));
  const OI = diff(diff(GP, SD, ''), GA, 'Operating income');
  const F = line('Finance costs', fin?.budget ?? null, n(fin?.actual), n(fin?.forecast), 0, 0);
  const PBZ = diff(OI, F, 'Profit before Zakat');
  return [R, C, GP, SD, GA, OI, F, PBZ];
}
