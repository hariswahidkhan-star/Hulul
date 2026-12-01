/** Unit tests for the Cash Flow, Unbilled Revenue and Projects & POC engines (synthetic data). */
import { describe, expect, it } from 'vitest';
import { parseBucket } from '../src/shared/buckets';
import { computeCash, defaultCashFilters, filterTx, ledgerSum } from '../src/shared/engines/cashflow';
import { computeUnbilled, defaultUnbilledFilters } from '../src/shared/engines/unbilled';
import { calcProject, computePoc, defaultPocFilters, scenarios } from '../src/shared/engines/poc';
import type { CashFlowDataset, PocDataset, PocProject, UnbilledDataset, UnbilledRow } from '../src/shared/types';

describe('bucket labels used by the unbilled ledger', () => {
  it('parses "0- 30 Days", "120- 365 Days" and "> 730 Days"', () => {
    expect(parseBucket(' 0- 30 Days')).toMatchObject({ from: 0, to: 30 });
    expect(parseBucket('120- 365 Days')).toMatchObject({ from: 120, to: 365 });
    expect(parseBucket('> 730 Days')).toMatchObject({ from: 731, to: null });
  });
});

// ------------------------------------------------------------------ Cash flow
const cf: CashFlowDataset = {
  kind: 'cash-flow', currency: 'SAR', title: 'CF', months: ['2026-01', '2026-02', '2026-03'], status: ['Actual', 'Actual', 'Forecast'],
  opening: [100, 130, 120], closing: [130, 120, 170],
  receipts: [{ label: 'Projects', values: [50, 20, 60] }, { label: 'Advances', values: [10, null, 0] }],
  payments: [{ label: 'Vendors', values: [25, 25, 5] }, { label: 'Salaries', values: [5, 5, 5] }],
  transactions: [
    { kind: 'receipt', category: 'Projects', month: '2026-01', amount: 30, date: '2026-01-10', counterparty: 'A', docNumber: '1', docType: 'DZ', text: '' },
    { kind: 'receipt', category: 'Projects', month: '2026-01', amount: 20, date: '2026-01-20', counterparty: 'B', docNumber: '2', docType: 'DZ', text: '' },
    { kind: 'payment', category: 'Vendors', month: '2026-02', amount: 25, date: '2026-02-03', counterparty: 'V', docNumber: '3', docType: 'SA', text: '' },
  ],
  bank: null, collections: null, vendorPayments: null, unbilledSchedule: null,
};

describe('Cash-flow engine', () => {
  it('net = receipts − payments, cumulative from January, closing as supplied', () => {
    const v = computeCash(cf, defaultCashFilters(cf));
    expect(v.months.map((m) => m.net)).toEqual([30, -10, 50]);
    expect(v.months.map((m) => m.cumulative)).toEqual([30, 20, 70]);
    expect(v.months.map((m) => m.closing)).toEqual([130, 120, 170]);
    expect(v.totals).toMatchObject({ receipts: 140, payments: 70, net: 70, opening: 100, closing: 170, actualReceipts: 80, actualPayments: 60 });
    expect(v.lastActual?.month).toBe('2026-02');
  });
  it('month range keeps cumulative-from-January and category filters recompute closing as opening + net', () => {
    const r = computeCash(cf, { ...defaultCashFilters(cf), from: '2026-02', to: '2026-03' });
    expect(r.months.map((m) => m.cumulative)).toEqual([20, 70]);
    expect(r.totals.opening).toBe(130);
    const c = computeCash(cf, { ...defaultCashFilters(cf), receiptCats: ['Projects'], paymentCats: ['Vendors'] });
    expect(c.filtered).toBe(true);
    expect(c.months[0].closing).toBe(100 + 50 - 25);
  });
  it('recomputes statement lines from the ledgers (SUMIFS by category and month)', () => {
    expect(ledgerSum(cf.transactions, 'receipt', 'Projects', '2026-01')).toBe(50);
    expect(ledgerSum(cf.transactions, 'payment', 'Vendors', '2026-02')).toBe(25);
    expect(filterTx(cf.transactions, { kind: 'receipt', categories: [], from: '2026-01', to: '2026-01' })).toHaveLength(2);
  });
});

// ------------------------------------------------------------------ Unbilled
const ub = (customer: string, wbs: string, buckets: Record<string, number>, period = '2026-06', type = 'Unbilled Revenue'): UnbilledRow => ({
  account: '4110040000', glName: '', type, subType: '', project: `Project ${wbs}`, wbs, customer, docNumber: Math.random().toString(), docType: 'SA',
  postingDate: `${period}-15`, period, text: '', amount: Object.values(buckets).reduce((a, x) => a + x, 0), buckets,
});
const ubDs: UnbilledDataset = {
  kind: 'unbilled-revenue', currency: 'SAR', asAt: '2026-07-31', buckets: [' 0- 30 Days', '366- 730 Days', '> 730 Days'],
  rows: [
    ub('Infra', 'P-1', { ' 0- 30 Days': -100, '366- 730 Days': -400 }),
    ub('Infra', 'P-2', { '> 730 Days': -50 }, '2025-01'),
    ub('Gasco', 'P-3', { ' 0- 30 Days': 30 }),
  ],
};

describe('Unbilled engine', () => {
  it('presents the unbilled balance as − ledger amount and ages it by bucket', () => {
    const v = computeUnbilled(ubDs, defaultUnbilledFilters());
    expect(v.ledgerTotal).toBe(-520);
    expect(v.total).toBe(520);
    expect(v.over365).toBe(450);
    expect(v.customers.map((c) => [c.label, c.total])).toEqual([['Infra', 550], ['Gasco', -30]]);
    expect(v.positive).toBe(550);
    expect(v.negative).toBe(-30);
    expect(v.bucketTotals.reduce((a, b) => a + b.amount, 0)).toBe(v.total);
  });
  it('bucket, project and posting-period filters recalculate', () => {
    expect(computeUnbilled(ubDs, { ...defaultUnbilledFilters(), buckets: ['> 730 Days'] }).total).toBe(50);
    expect(computeUnbilled(ubDs, { ...defaultUnbilledFilters(), projects: ['P-1'] }).total).toBe(500);
    expect(computeUnbilled(ubDs, { ...defaultUnbilledFilters(), postedFrom: '2026-01', postedTo: '2026-12' }).total).toBe(470);
  });
});

// ------------------------------------------------------------------ POC
const proj = (o: Partial<PocProject>): PocProject => ({
  lifecycle: 'On going', group: 'Open Projects', status: 'Open project', id: 'P-1', region: 'Central', category: 'Energy', customerNo: '', customer: 'C', name: 'N',
  baseContract: 1000, variation: 0, contractValue: 1000, estCost: 600, eacCost: 800, costToPrevMonth: 300, actualCostMonth: 80, accrualReversalMonth: -10, manpowerMonth: 20, accruedMonth: 10,
  accruedBalance: 0, revenueToPrevMonth: 350, billedToPrevMonth: 300, billedMonth: 50, unbilledPrevMonth: 50, pmPoc: null, pmComments: '', startDate: null, endDate: null,
  monthlyCost: [], monthlyRevenue: [], cost2025Closing: 0, revenue2025Closing: 0, pocOverride: null, costAdjustment: 0, revenueAdjustment: 0, unbilledAdjustment: 0, overrides: [], ...o,
});

describe('POC engine', () => {
  it('reproduces the register formulas (AL, AU, AW, BB, BF, BE)', () => {
    const c = calcProject(proj({}));
    expect(c.costToDate).toBe(400);
    expect(c.poc).toBe(0.5);
    expect(c.revenueRecognised).toBe(500);
    expect(c.billed).toBe(350);
    expect(c.unbilled).toBe(150);
    expect(c.unbilledMovement).toBe(100);
    expect(c.revenueMonth).toBe(150); // billed in month + unbilled movement
    expect(c.pocRevenueMonth).toBe(150); // AW − AV
    expect(c.budgetMargin).toBeCloseTo(0.4);
  });
  it('caps revenue at contract value and recognises 100% when there is no EAC (as Excel does)', () => {
    expect(calcProject(proj({ costToPrevMonth: 900 })).revenueRecognised).toBe(1000);
    expect(calcProject(proj({ eacCost: 0 })).poc).toBeNull();
    expect(calcProject(proj({ eacCost: 0 })).revenueRecognised).toBe(1000);
  });
  it('applies workbook overrides explicitly', () => {
    expect(calcProject(proj({ eacCost: 0, pocOverride: 0 })).revenueRecognised).toBe(0);
    const adj = calcProject(proj({ unbilledAdjustment: -40 }));
    expect(adj.unbilled).toBe(110);
    expect(adj.revenueMonth).toBe(110);
    expect(adj.pocRevenueMonth).toBe(150);
  });
  const ds: PocDataset = {
    kind: 'projects-poc', currency: 'SAR', month: '2026-10', months: [], projects: [proj({}), proj({ id: 'P-2', region: 'Western', group: 'Completed In 2025', status: 'Completed In 2025', eacCost: 0 })],
    pnl: [], streamsRevenue: [], streamsCost: [], segments: [], segmentColumns: [],
    scenarios: { downPct: 0.05, upPct: 0.05, lines: [
      { label: 'Revenues', budget: 200, actual: 100, forecast: 20 }, { label: 'Cost of revenues', budget: 150, actual: 60, forecast: 10 },
      { label: 'Selling and distribution expenses', budget: 10, actual: 10, forecast: 2 }, { label: 'General and administrative expenses', budget: 20, actual: 20, forecast: 4 },
      { label: 'Finance costs', budget: 1, actual: 0, forecast: 0 },
    ] },
  };
  it('filters the portfolio and totals consistently', () => {
    const v = computePoc(ds, defaultPocFilters());
    expect(v.t.count).toBe(2);
    expect(computePoc(ds, { ...defaultPocFilters(), regions: ['Western'] }).t.revenueRecognised).toBe(1000);
    expect(computePoc(ds, { ...defaultPocFilters(), pocBand: 'none' }).t.count).toBe(1);
    expect(v.pocBands.find((b) => b.band === 'lt50')?.count).toBe(0);
  });
  it('scenario model: ±% on base revenue and cost; opex = YTD + YTD/10×2', () => {
    const s = scenarios(ds, 0.05, 0.05);
    const R = s.find((l) => l.label === 'Revenue')!, SD = s.find((l) => l.label === 'Selling & distribution')!, P = s.find((l) => l.label === 'Profit before Zakat')!;
    expect(R.base).toBe(120);
    expect(R.conservative).toBeCloseTo(114);
    expect(R.optimistic).toBeCloseTo(126);
    expect(SD.conservative).toBeCloseTo(12);
    expect(P.conservative).toBeCloseTo(114 - 66.5 - 12 - 24);
  });
});
