/**
 * Reconciliation against the real source workbooks. The workbooks are confidential and are not
 * stored in the repository; point HULUL_FIXTURES at a folder containing them to run these tests:
 *   HULUL_FIXTURES=/path/to/workbooks npm test
 * Expected file names (any of): ap*.xlsx, ar*.xlsm|xlsx, kpi*.xlsx
 * Checks that every reconciliation check passes and that headline figures equal the values
 * shown on the original Excel dashboards (October 2026 workbooks).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadWorkbook } from '../src/server/excel';
import { getModule } from '../src/server/modules/registry';
import type { ApDataset, ArDataset, KpiDataset } from '../src/shared/types';
import { computeAp, defaultApFilters } from '../src/shared/engines/ap';
import { computeAr, defaultArFilters } from '../src/shared/engines/ar';
import { computeKpis, periodsForChannelMonth } from '../src/shared/engines/kpi';

const dir = process.env.HULUL_FIXTURES;
const find = (re: RegExp) => (dir && existsSync(dir) ? readdirSync(dir).find((f) => re.test(f.toLowerCase())) : undefined);
const apFile = find(/^ap.*\.xlsx$/), arFile = find(/^ar.*\.xls[xm]$/), kpiFile = find(/^kpi.*\.xlsx$/);

async function parse(moduleId: string, file: string) {
  const wb = await loadWorkbook(readFileSync(join(dir!, file)));
  return getModule(moduleId)!.parse(wb);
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
