/**
 * Reconciliation against the real source workbooks. The workbooks are confidential and are not
 * stored in the repository; point HULUL_FIXTURES at a folder containing them to run these tests:
 *   HULUL_FIXTURES=/path/to/workbooks npm test
 * Expected file names: ap*.xlsx, ar*.xlsm|xlsx, kpi*.xlsx, cf*.xlsx, unbilled*.xlsx, poc*.xlsx
 * Checks that every reconciliation check passes and that headline figures equal the values
 * shown on the original Excel dashboards (October 2026 workbooks).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadWorkbook } from '../src/server/excel';
import { getModule, runParser } from '../src/server/modules/registry';
import type { ApDataset, ArDataset, CashFlowDataset, KpiDataset, PocDataset, UnbilledDataset } from '../src/shared/types';
import { computeCash, defaultCashFilters } from '../src/shared/engines/cashflow';
import { computeUnbilled, defaultUnbilledFilters } from '../src/shared/engines/unbilled';
import { computePoc, defaultPocFilters, scenarios } from '../src/shared/engines/poc';
import { computeAp, defaultApFilters } from '../src/shared/engines/ap';
import { computeAr, defaultArFilters } from '../src/shared/engines/ar';
import { computeKpis, periodsForChannelMonth } from '../src/shared/engines/kpi';

const dir = process.env.HULUL_FIXTURES;
const find = (re: RegExp) => (dir && existsSync(dir) ? readdirSync(dir).find((f) => re.test(f.toLowerCase())) : undefined);
const apFile = find(/^ap.*\.xlsx$/), arFile = find(/^ar.*\.xls[xm]$/), kpiFile = find(/^kpi.*\.xlsx$/);
const cfFile = find(/^cf.*\.xlsx$/), ubFile = find(/^unbilled.*\.xlsx$/), pocFile = find(/^poc.*\.xlsx$/);

async function parse(moduleId: string, file: string) {
  return runParser(getModule(moduleId)!, readFileSync(join(dir!, file)), loadWorkbook);
}

describe.skipIf(!apFile)('AP workbook reconciliation', () => {
  it('passes every reconciliation check and matches the dashboard cards', async () => {
    const out = await parse('ap-aging', apFile!);
    const fails = out.checks.filter((c) => c.status === 'fail');
    expect(fails).toEqual([]);
    expect(out.checks.filter((c) => c.category === 'reconciliation' && c.status === 'pass').length).toBeGreaterThanOrEqual(10);
    const ds = out.data as ApDataset;
    const v = computeAp(ds, defaultApFilters(ds));
    expect(v.current.net).toBeCloseTo(17851183.84, 2); // AP Dashboards!M5
    expect(v.current.advances).toBeCloseTo(748462.56, 2); // P5
    expect(v.current.gross).toBeCloseTo(18599646.4, 2); // S5
    expect(v.previous!.net).toBeCloseTo(12965089.15, 2); // M8
  });
});

describe.skipIf(!arFile)('AR workbook reconciliation', () => {
  it('passes every reconciliation check and matches the dashboard cards', async () => {
    const out = await parse('ar-aging', arFile!);
    expect(out.checks.filter((c) => c.status === 'fail')).toEqual([]);
    const ds = out.data as ArDataset;
    const v = computeAr(ds, defaultArFilters(ds));
    expect(v.current.total).toBeCloseTo(35426192.967087, 4); // AR Dashboards!L6
    expect(v.current.retention).toBeCloseTo(11944431.138807, 4); // O6
    expect(v.current.net).toBeCloseTo(23481761.82828, 4); // R6
    expect(v.otherAmount).toBeCloseTo(8601166.558913, 4); // Working!B14
  });
});

describe.skipIf(!kpiFile)('KPI workbook reconciliation', () => {
  it('passes every reconciliation check and matches the dashboard cards', async () => {
    const out = await parse('financial-kpis', kpiFile!);
    expect(out.checks.filter((c) => c.status === 'fail')).toEqual([]);
    const ds = out.data as KpiDataset;
    const periods = periodsForChannelMonth(ds, ds.workbookChannelMonth!);
    const oct = periods.find((p) => p.label === 'Oct-2026 YTD')!;
    const k = computeKpis(oct, periods, 'workbook');
    expect(k.gpPct).toBeCloseTo(0.360235470256227, 12); // KPIs Dashboard!G4
    expect(k.ebitPct).toBeCloseTo(0.07044932304516938, 12); // J4
    expect(k.roa).toBeCloseTo(0.04609428997151205, 12); // M4
    expect(k.roe).toBeCloseTo(0.11258219225108992, 12); // P4
    expect(k.roce).toBeCloseTo(0.10882103459293795, 12); // S4
    expect(k.receivable).toBeCloseTo(33823750.80444514, 4); // D8
    expect(k.unbilled).toBeCloseTo(56866979.15045994, 4); // D12
  });
});

describe.skipIf(!cfFile)('Cash-flow workbook reconciliation', () => {
  it('passes every check; statement and ledgers agree', async () => {
    const out = await parse('cash-flow', cfFile!);
    expect(out.checks.filter((c) => c.status === 'fail')).toEqual([]);
    expect(out.checks.find((c) => c.id === 'recon.ledgers')?.actual).toBe(138);
    const ds = out.data as CashFlowDataset;
    const v = computeCash(ds, defaultCashFilters(ds));
    expect(v.totals.opening).toBeCloseTo(2311210.47, 2); // DB - CF 4 CEO!C7
    expect(v.months[0].closing).toBeCloseTo(4006988.19, 2); // C10
    expect(v.totals.closing).toBeCloseTo(3776686.54, 2); // N10
    expect(v.totals.receipts).toBeCloseTo(97894104.36, 2); // N41
    expect(v.totals.payments).toBeCloseTo(96428628.29, 2); // N65
  });
});

describe.skipIf(!ubFile)('Unbilled revenue workbook reconciliation', () => {
  it('passes every check; ledger = pivot grand total', async () => {
    const out = await parse('unbilled-revenue', ubFile!);
    expect(out.checks.filter((c) => c.status === 'fail')).toEqual([]);
    const ds = out.data as UnbilledDataset;
    const v = computeUnbilled(ds, defaultUnbilledFilters());
    expect(v.ledgerTotal).toBeCloseTo(-53830275.772429, 4); // Summary Ageing!B56
    expect(v.rows).toHaveLength(1315);
    expect(ds.asAt).toBe('2026-07-31');
  });
});

describe.skipIf(!pocFile)('POC workbook reconciliation', () => {
  it('passes every check; portfolio totals equal the Summary sheet', async () => {
    const out = await parse('projects-poc', pocFile!);
    expect(out.checks.filter((c) => c.status === 'fail')).toEqual([]);
    const ds = out.data as PocDataset;
    const v = computePoc(ds, defaultPocFilters());
    expect(v.t.unbilled).toBeCloseTo(56866760.37, 2); // Summary!H6
    expect(v.t.billed).toBeCloseTo(237654428.07, 2); // Summary!D6
    expect(v.t.costToDate).toBeCloseTo(203177397.63, 2); // Summary!N6
    expect(v.t.revenueMonth).toBeCloseTo(6775079.66, 2); // Summary!J6
    const s = scenarios(ds, 0.05, 0.05);
    expect(s.find((l) => l.label === 'Revenue')!.conservative).toBeCloseTo(106829055.44, 1); // Income Statement!I6
    expect(s.find((l) => l.label === 'Profit before Zakat')!.optimistic).toBeCloseTo(9899446.97, 1); // L15
  });
});
