/**
 * Engine unit tests on small synthetic datasets (no confidential data in the repository).
 * Expected values are worked out by hand from the workbook formulas they reproduce.
 */
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { parseBucket, orderBuckets } from '../src/shared/buckets';
import { computeAp, defaultApFilters, previousSnapshot } from '../src/shared/engines/ap';
import { computeAr, defaultArFilters } from '../src/shared/engines/ar';
import { computeChannels, computeKpis, periodDays, periodsForChannelMonth } from '../src/shared/engines/kpi';
import { buildWorkbook, workbookToBuffer } from '../src/shared/export';
import type { ApDataset, ApRow, ArDataset, ArRow, KpiDataset, KpiPeriod } from '../src/shared/types';
import { monthKeyFromDate, prevMonth } from '../src/shared/util';

describe('bucket parsing', () => {
  it('parses every label style found in the source systems', () => {
    expect(parseBucket('<  11 D')).toMatchObject({ from: 0, to: 10 });
    expect(parseBucket('31 D -  60 D')).toMatchObject({ from: 31, to: 60 });
    expect(parseBucket('721D+')).toMatchObject({ from: 721, to: null });
    expect(parseBucket('1 to 30')).toMatchObject({ from: 1, to: 30 });
    expect(parseBucket('Over 360 Days')).toMatchObject({ from: 361, to: null });
    expect(parseBucket('Column1')).toBeNull();
  });
  it('orders buckets numerically and reports unknown labels', () => {
    const r = orderBuckets(['91 D - 180 D', '<  11 D', '721D+', 'weird']);
    expect(r.defs.map((d) => d.key)).toEqual(['<  11 D', '91 D - 180 D', '721D+']);
    expect(r.unknown).toEqual(['weird']);
  });
});

describe('month keys', () => {
  it('normalise 1st-of-month and month-end dates to the same key', () => {
    expect(monthKeyFromDate(new Date(Date.UTC(2026, 9, 1)))).toBe('2026-10');
    expect(monthKeyFromDate(new Date(Date.UTC(2026, 9, 31)))).toBe('2026-10');
    expect(prevMonth('2026-01')).toBe('2025-12');
  });
});

// ------------------------------------------------------------------ AP
const ap = (vendor: string, month: string, bucket: string, value: number, glText = 'Acc Pay Domestic', name = `Vendor ${vendor}`): ApRow => ({
  vendor, name, gl: glText === 'Acc Pay Domestic' ? '2100102000' : '2100103000', glText, totalOpen: 0, currency: 'SAR', month, bucket, value,
});
const AP_BUCKETS = ['<  11 D', '31 D -  60 D', '91 D - 180 D', '721D+'];
const apDs: ApDataset = {
  kind: 'ap-aging', currency: 'SAR', months: ['2026-09', '2026-10'], buckets: AP_BUCKETS, workbookMonth: '2026-10',
  rows: [
    ap('A', '2026-09', '<  11 D', 100),
    ap('A', '2026-10', '<  11 D', 300),
    ap('A', '2026-10', '91 D - 180 D', 50),
    ap('B', '2026-10', '31 D -  60 D', -40), // advance
    ap('C', '2026-10', '721D+', 200, 'Acc Pay Foreign'),
    ap('C', '2026-10', '<  11 D', 190, 'Acc Pay Foreign'),
  ],
};

describe('AP engine', () => {
  const v = computeAp(apDs, defaultApFilters(apDs));
  it('computes net, advances and gross exactly like the workbook SUMIFS', () => {
    expect(v.current.net).toBe(700); // 300+50-40+200+190
    expect(v.current.advances).toBe(40); // -SUMIFS(Value<0)
    expect(v.current.gross).toBe(740); // SUMIFS(Value>0)
    expect(v.current.net).toBe(v.current.gross - v.current.advances);
    expect(v.previous!.net).toBe(100);
  });
  it('groups buckets into the workbook ranges', () => {
    expect(v.groups.map((g) => g.current)).toEqual([450, 50, 0, 0, 200]);
    expect(v.current.over90).toBe(250);
  });
  it('aggregates the top-10 per vendor (not per bucket line)', () => {
    expect(v.top10.map((x) => [x.vendor, x.amount])).toEqual([['C', 390], ['A', 350], ['B', -40]]);
    expect(v.otherAmount).toBeCloseTo(0);
  });
  it('applies multiple filters together and recalculates everything', () => {
    const f = { ...defaultApFilters(apDs), gl: ['Acc Pay Domestic'], balance: 'payables' as const };
    const fv = computeAp(apDs, f);
    expect(fv.current.net).toBe(350);
    expect(fv.current.advances).toBe(0);
    expect(fv.trend.map((x) => x.total)).toEqual([100, 350]);
    expect(fv.trend[1].change).toBeCloseTo(2.5);
    const none = computeAp(apDs, { ...f, vendors: ['ZZZ'] });
    expect(none.current.net).toBe(0);
    expect(none.top10).toEqual([]);
  });
  it('uses the preceding snapshot as comparison', () => {
    expect(previousSnapshot(apDs.months, '2026-10')).toBe('2026-09');
    expect(previousSnapshot(apDs.months, '2026-09')).toBeNull();
  });
  it('bucket totals add up to the month total', () => {
    expect(v.buckets.reduce((a, b) => a + b.current, 0)).toBe(v.current.net);
    expect(v.vendorLines.reduce((a, b) => a + b.total, 0)).toBe(v.current.net);
  });
});

// ------------------------------------------------------------------ AR
const ar = (customer: string, month: string, bucket: string, value: number, recType = 'O/S Receivable', custTypeDesc = 'BUSINESS', name = `Cust ${customer}`): ArRow => ({
  customer, name, branch: 'HO', gl: '1105102000', glText: 'Trade Accounts Receivable - Business', specialGl: '', totalGrand: 0, custType: 'Z002',
  custTypeDesc, paymentTerms: 'I000', month, bucket, value, recType,
});
const arDs: ArDataset = {
  kind: 'ar-aging', currency: 'SAR', months: ['2026-09', '2026-10'], buckets: ['1 to 30', '181 to 210', 'Over 360 Days'], workbookMonth: '2026-10',
  rows: [
    ar('X', '2026-10', '1 to 30', 1000),
    ar('X', '2026-10', 'Over 360 Days', 500),
    ar('X', '2026-10', '181 to 210', 400, 'Retention', 'BUSINESS', 'X project'),
    ar('Y', '2026-10', '1 to 30', 300, 'O/S Receivable', 'GOVERNMENT'),
    ar('Z', '2026-10', '1 to 30', -0.07, 'O/S Receivable', ''),
    ar('X', '2026-09', '1 to 30', 800),
  ],
  retention: [
    { customer: 'X', name: 'X project', nameAr: '', gl: '1105102000', glText: 'Trade Accounts Receivable - Business', custTypeDesc: 'BUSINESS', month: '2026-10', total: 400, buckets: { '181 to 210': 400 } },
    { customer: 'X', name: 'X project', nameAr: '', gl: '1105102000', glText: 'Trade Accounts Receivable - Business', custTypeDesc: 'BUSINESS', month: '2026-09', total: 350, buckets: { '181 to 210': 350 } },
  ],
};

describe('AR engine', () => {
  const v = computeAr(arDs, defaultArFilters(arDs));
  it('receivable incl. retention, retention and net reproduce the workbook', () => {
    expect(v.current.total).toBeCloseTo(2199.93);
    expect(v.current.retention).toBe(400);
    expect(v.current.net).toBeCloseTo(1799.93);
    expect(v.previous!.retention).toBe(350); // month-matched retention (the workbook block returns 0)
  });
  it('ranks top 10 by customer and receivable type, with Other = total − top 10', () => {
    expect(v.top10.map((x) => [x.customer, x.recType, x.amount])).toEqual([
      ['X', 'O/S Receivable', 1500],
      ['X', 'Retention', 400],
      ['Y', 'O/S Receivable', 300],
      ['Z', 'O/S Receivable', -0.07],
    ]);
    expect(v.otherAmount).toBeCloseTo(0);
  });
  it('keeps every customer type, including unclassified', () => {
    expect(v.typeSplit.map((x) => x.type).sort()).toEqual(['BUSINESS', 'GOVERNMENT', 'Unclassified']);
  });
  it('filters retention consistently with receivables', () => {
    const g = computeAr(arDs, { ...defaultArFilters(arDs), custTypes: ['GOVERNMENT'] });
    expect(g.current.total).toBe(300);
    expect(g.current.retention).toBe(0);
    const b = computeAr(arDs, { ...defaultArFilters(arDs), buckets: ['Over 360 Days'] });
    expect(b.current.total).toBe(500);
    expect(b.current.retention).toBe(0);
    expect(b.current.over360).toBe(500);
  });
});

// ------------------------------------------------------------------ KPI
const p = (key: string, kind: KpiPeriod['kind'], year: number, inputs: KpiPeriod['inputs'], month?: string): KpiPeriod => ({ key, label: key, kind, year, inputs, month });
const kpiPeriods: KpiPeriod[] = [
  p('2024', 'year', 2024, { revenue: 1000 }),
  p('2025', 'year', 2025, { revenue: 1200, gp: 300, ibz: 60, profit: 50, equity: 500, totalAssets: 2000, currentAssets: 900, currentLiabilities: 600, receivable: 200, contractAssets: 100, dueFromRpt: 0, payables: 90, materialCogs: 730, inventory: 73, cash: 30 }),
  p('2026-10-YTD', 'ytd', 2026, { revenue: 1000, gp: 360, ibz: 70, profit: 70, equity: 560, totalAssets: 2100, currentAssets: 1000, currentLiabilities: 700, receivable: 250, contractAssets: 150, payables: 128, materialCogs: 500, inventory: 50, cash: 14 }, '2026-10'),
  p('reforecast-2026', 'reforecast', 2026, { revenue: 0, gp: 0, ibz: 120 }),
];

describe('KPI engine', () => {
  it('reproduces every ratio definition from "Workings for DB"', () => {
    const k = computeKpis(kpiPeriods[1], kpiPeriods, 'workbook');
    expect(k.growth).toBeCloseTo(0.2);
    expect(k.gpPct).toBeCloseTo(0.25);
    expect(k.ebitPct).toBeCloseTo(0.05);
    expect(k.roe).toBeCloseTo(0.1);
    expect(k.roa).toBeCloseTo(0.025);
    expect(k.roce).toBeCloseTo(60 / 1400);
    expect(k.dso).toBeCloseTo((300 / 1200) * 365);
    expect(k.dpo).toBeCloseTo((90 / 900) * 365);
    expect(k.dio).toBeCloseTo((73 / 730) * 365);
    expect(k.ccc).toBeCloseTo(k.dso! + k.dio! - k.dpo!);
    expect(k.currentRatio).toBeCloseTo(1.5);
    expect(k.quickRatio).toBeCloseTo((900 - 73) / 600);
    expect(k.cashRatio).toBeCloseTo(0.05);
    expect(k.wcTurnover).toBeCloseTo(4);
  });
  it('uses 182 days for YTD in workbook mode and elapsed days otherwise', () => {
    expect(periodDays(kpiPeriods[2], 'workbook')).toBe(182);
    expect(periodDays(kpiPeriods[2], 'elapsed')).toBe(304);
    const w = computeKpis(kpiPeriods[2], kpiPeriods, 'workbook');
    const e = computeKpis(kpiPeriods[2], kpiPeriods, 'elapsed');
    expect(w.dso).toBeCloseTo(0.4 * 182);
    expect(e.dso).toBeCloseTo(0.4 * 304);
    expect(w.growth).toBeNull(); // YTD periods have no growth figure in the workbook
  });
  const ds: KpiDataset = {
    kind: 'financial-kpis', currency: 'SAR', periods: kpiPeriods, channels: ['Tanks'], planYear: 2026, priorYear: 2025, workbookChannelMonth: '2026-02', workbookKpiPeriod: null,
    budget: { Tanks: { months: ['2026-01', '2026-02', '2026-03'], revenue: [10, 20, 30], cost: [5, 10, 15] } },
    actualCum: { Tanks: { months: ['2026-01', '2026-02', '2026-03'], revenue: [12, 25, 0], cost: [6, 11, 0] } },
    forecast: { Tanks: { months: ['2026-01', '2026-02', '2026-03'], revenue: [0, 0, 40], cost: [0, 0, 18] } },
    priorYearRevenue: { Tanks: 70 },
  };
  it('computes channel YTD, remaining and expected figures', () => {
    const [l] = computeChannels(ds, '2026-02');
    expect(l.ytdBudgetRevenue).toBe(30);
    expect(l.ytdActualRevenue).toBe(25);
    expect(l.ytdActualGp).toBe(14);
    expect(l.remBudgetRevenue).toBe(30);
    expect(l.remForecastRevenue).toBe(40);
    expect(l.remForecastGp).toBe(22);
    expect(l.expectedRevenue).toBe(65);
    expect(l.expectedGp).toBe(36);
  });
  it('re-derives the reforecast column from the channel period', () => {
    const ps = periodsForChannelMonth(ds, '2026-02');
    const rf = ps.find((x) => x.kind === 'reforecast')!;
    expect(rf.inputs.revenue).toBe(65);
    expect(rf.inputs.gp).toBe(36);
    expect(rf.inputs.ibz).toBe(120);
  });
});

// ------------------------------------------------------------------ Export
describe('Excel export builder', () => {
  it('writes formatted sheets with SUBTOTAL totals that equal the source rows', async () => {
    const wb = buildWorkbook(ExcelJS, {
      fileName: 't', title: 'Test report', company: 'Hulul', currency: 'SAR', period: 'Oct 2026',
      filters: [{ label: 'Category', value: 'Domestic' }],
      keyFigures: [{ label: 'Net', value: 700 }],
      source: { version: 3, fileName: 'x.xlsx', uploadedAt: new Date().toISOString(), validation: 'pass' },
      sheets: [{
        name: 'Vendor Aging: Oct/26', title: 'Vendors',
        columns: [{ key: 'name', header: 'Vendor' }, { key: 'month', header: 'Month', format: 'month' }, { key: 'v', header: 'Value', format: 'amount' }, { key: 's', header: 'Share', format: 'pct' }],
        rows: [{ name: 'A', month: '2026-10', v: 350, s: 0.5 }, { name: 'B', month: '2026-10', v: -40, s: null }, { name: 'C', month: '2026-10', v: 390, s: 0.5 }],
      }],
    });
    const buf = await workbookToBuffer(wb);
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(buf);
    expect(back.worksheets.map((w) => w.name)).toEqual(['Summary', 'Vendor Aging Oct 26']);
    const ws = back.getWorksheet('Vendor Aging Oct 26')!;
    expect(ws.getCell('A4').value).toBe('Vendor');
    expect(ws.getCell('C5').value).toBe(350);
    expect(ws.getCell('C5').numFmt).toContain('#,##0.00');
    expect(ws.getCell('B5').value).toBeInstanceOf(Date);
    const total = ws.getCell('C8').value as { formula: string; result: number };
    expect(total.formula).toBe('SUBTOTAL(9,C5:C7)');
    expect(total.result).toBe(700);
    expect(ws.getCell('D8').value).toBeNull(); // percentages are not summed
    const sum = back.getWorksheet('Summary')!;
    const cells: unknown[] = [];
    sum.eachRow((r) => r.eachCell((c) => cells.push(c.value)));
    expect(cells).toContain('Category');
    expect(cells).toContain(700);
  });
});
