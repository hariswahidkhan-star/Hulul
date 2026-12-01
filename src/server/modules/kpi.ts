/**
 * Financial KPI ingestion + reconciliation.
 *
 * Inputs:
 *  - "Workings for DB" → "Input Table" (Description × period columns): the financial statement
 *    figures the KPI ratios are computed from. Historical years are typed-in values in the
 *    workbook; YTD periods are looked up from Source Data. Both are ingested as evaluated.
 *  - "Source Data" → channel budget (monthly revenue & cost), cumulative 2026 actuals,
 *    forecast (monthly revenue & cost) and full-year prior-year actual revenue by channel.
 * All figures are recomputed by the shared engine and reconciled to the workbook's KPI rows.
 */
import type ExcelJS from 'exceljs';
import type { ChannelSeries, KpiDataset, KpiInputKey, KpiPeriod, ValidationCheck } from '../../shared/types';
import { computeChannels, computeKpis, KPI_ROWS, periodsForChannelMonth } from '../../shared/engines/kpi';
import { monthLabel, normKey, type MonthKey } from '../../shared/util';
import { asMonth, asNumber, asText, findLabel, getCell, ref, sheetByName } from '../excel';
import { ParseError } from './checks';
import type { ParseOutcome } from './registry';

const INPUT_LABELS: Record<string, KpiInputKey> = {
  revenue: 'revenue',
  gp: 'gp',
  'income before zakat': 'ibz',
  'income/(loss) fty': 'profit',
  oci: 'oci',
  'total equity': 'equity',
  'total assets': 'totalAssets',
  nca: 'nca',
  'working capital (current assets less current liab)': 'workingCapital',
  receivable: 'receivable',
  'contract assets': 'contractAssets',
  'due from rpt': 'dueFromRpt',
  'total current assets': 'currentAssets',
  'total current liab': 'currentLiabilities',
  payables: 'payables',
  'material cogs': 'materialCogs',
  inventory: 'inventory',
  'cash & cash equivalents': 'cash',
  'contract liabilities': 'contractLiabilities',
  'due to rpt': 'dueToRpt',
};

/** Canonical channel names (as used on the dashboard) and their aliases in Source Data. */
const CHANNELS: { name: string; aliases: string[] }[] = [
  { name: 'Projects', aliases: ['projects', 'projects revenues'] },
  { name: 'Tanks', aliases: ['tanks', 'tanks revenues'] },
  { name: 'O&M', aliases: ['o&m', 'o&m revenue'] },
  { name: 'Gas Refilling', aliases: ['gas refilling', 'maintenance and gas refilling'] },
  { name: 'Spare Parts', aliases: ['spare parts', 'spare parts revenues'] },
];
const channelOf = (label: string) => CHANNELS.find((c) => c.aliases.includes(normKey(label)))?.name ?? null;

/** Reads a header row of month dates in [c0, c1] and the matching value row. */
function readMonthly(ws: ExcelJS.Worksheet, headerRow: number, valueRow: number, c0: number, c1: number): { months: MonthKey[]; values: number[] } {
  const months: MonthKey[] = [];
  const values: number[] = [];
  for (let c = c0; c <= c1; c++) {
    const mk = asMonth(getCell(ws, headerRow, c));
    if (!mk) continue;
    months.push(mk);
    values.push(asNumber(getCell(ws, valueRow, c)) ?? 0);
  }
  return { months, values };
}

export function parseKpi(wb: ExcelJS.Workbook): ParseOutcome<KpiDataset> {
  const checks: ValidationCheck[] = [];
  const w = sheetByName(wb, 'Workings for DB');
  const sd = sheetByName(wb, 'Source Data');
  if (!w || !sd) {
    throw new ParseError('KPI workbook must contain "Workings for DB" and "Source Data" sheets.', [
      { id: 'structure.sheets', category: 'structure', label: 'Required sheets present', status: 'fail', detail: `Workings for DB: ${w ? 'yes' : 'missing'}; Source Data: ${sd ? 'yes' : 'missing'}` },
    ]);
  }
  checks.push({ id: 'structure.sheets', category: 'structure', label: 'Required sheets present', status: 'pass', detail: '"Workings for DB", "Source Data"' });

  // ---------------- Input table
  const it = findLabel(w, 'Input Table', { maxCol: 5 });
  if (!it) throw new ParseError('"Input Table" block not found on "Workings for DB".', checks);
  const hdrRow = it.row + 1;
  const labelCol = it.col;
  const periods: KpiPeriod[] = [];
  const periodCols: { col: number; p: KpiPeriod }[] = [];
  for (let c = labelCol + 1; c <= labelCol + 20; c++) {
    const v = getCell(w, hdrRow, c);
    if (v == null || v === '') continue;
    let p: KpiPeriod | null = null;
    if (typeof v === 'number' && v > 1990 && v < 2100) p = { key: String(v), label: String(v), kind: 'year', year: v, inputs: {} };
    else if (v instanceof Date) {
      const mk = asMonth(v)!;
      p = { key: `${mk}-YTD`, label: `${monthLabel(mk).replace('-', '-20')} YTD`, kind: 'ytd', year: Number(mk.slice(0, 4)), month: mk, inputs: {} };
    } else if (typeof v === 'string' && /budget/i.test(v)) p = { key: 'budget', label: 'Budget', kind: 'budget', year: 0, inputs: {} };
    else if (typeof v === 'string' && /expected|reforecast|forecast/i.test(v)) {
      const y = Number(v.match(/\d{4}/)?.[0] ?? 0);
      p = { key: `reforecast-${y}`, label: `${y} Reforecast`, kind: 'reforecast', year: y, inputs: {} };
    }
    if (p) periodCols.push({ col: c, p });
  }
  const planYear = Math.max(...periodCols.map((x) => x.p.year), 0);
  for (const pc of periodCols) {
    if (pc.p.kind === 'budget') {
      pc.p.year = planYear;
      pc.p.key = `budget-${planYear}`;
      pc.p.label = `Budget ${planYear}`;
    }
  }
  const unknownLabels: string[] = [];
  for (let r = hdrRow + 1; r <= hdrRow + 40; r++) {
    const label = normKey(asText(getCell(w, r, labelCol)));
    if (!label) {
      if (!asText(getCell(w, r + 1, labelCol))) break;
      continue;
    }
    const key = INPUT_LABELS[label];
    if (!key) {
      unknownLabels.push(label);
      continue;
    }
    for (const pc of periodCols) pc.p.inputs[key] = asNumber(getCell(w, r, pc.col));
  }
  periods.push(...periodCols.map((x) => x.p));
  checks.push({
    id: 'structure.inputs',
    category: 'structure',
    label: 'Financial input table read',
    status: periods.length ? 'pass' : 'fail',
    actual: periods.length,
    detail: `Periods: ${periods.map((p) => p.label).join(', ')}${unknownLabels.length ? `. Ignored rows: ${unknownLabels.join(', ')}` : ''}`,
  });
  const missingCore = periods.filter((p) => p.kind !== 'budget' && p.kind !== 'reforecast' && (p.inputs.revenue == null || p.inputs.totalAssets == null));
  if (missingCore.length) checks.push({ id: 'completeness.inputs', category: 'completeness', label: 'Core inputs present for each actual period', status: 'warn', detail: 'Missing revenue or total assets: ' + missingCore.map((p) => p.label).join(', ') });
  else checks.push({ id: 'completeness.inputs', category: 'completeness', label: 'Core inputs present for each actual period', status: 'pass' });

  // ---------------- Source Data channel blocks
  const budget: Record<string, ChannelSeries> = {};
  const forecast: Record<string, ChannelSeries> = {};
  const actualCum: Record<string, ChannelSeries> = {};
  const priorYearRevenue: Record<string, number> = {};
  const actualHdr = findLabel(sd, 'Actual Data', { col: 1 });
  const fcHdr = findLabel(sd, 'Forecasted Data', { col: 1 });
  const pyHdr = findLabel(sd, '2025 Data', { col: 1 }) ?? findLabel(sd, 'Actual 2025', { col: 1 });
  if (!actualHdr || !fcHdr) throw new ParseError('Source Data must contain "Actual Data" and "Forecasted Data" sections.', checks);

  // Budget: rows above "Actual Data" where col A is a channel name, followed by a "Branch" header row and a data row.
  for (let r = 1; r < actualHdr.row; r++) {
    const ch = channelOf(asText(getCell(sd, r, 1)));
    if (!ch || budget[ch]) continue;
    if (normKey(asText(getCell(sd, r + 1, 1))) !== 'branch') continue;
    const rev = readMonthly(sd, r + 1, r + 2, 2, 13);
    const cost = readMonthly(sd, r + 1, r + 2, 17, 28);
    budget[ch] = { months: rev.months, revenue: rev.values, cost: rev.months.map((m) => cost.values[cost.months.indexOf(m)] ?? 0) };
  }
  // Actual cumulative 2026: "Description | Revenue" header row then channel rows (col B), cost block "Description | Cost".
  const revHdr = (() => {
    for (let r = actualHdr.row; r < fcHdr.row; r++) if (normKey(asText(getCell(sd, r, 1))) === 'description' && normKey(asText(getCell(sd, r, 2))) === 'revenue') return r;
    return null;
  })();
  const costHdr = (() => {
    for (let r = actualHdr.row; r < fcHdr.row; r++) if (normKey(asText(getCell(sd, r, 1))) === 'description' && normKey(asText(getCell(sd, r, 2))) === 'cost') return r;
    return null;
  })();
  if (revHdr && costHdr) {
    for (let r = revHdr + 1; r < costHdr; r++) {
      const ch = channelOf(asText(getCell(sd, r, 2)));
      if (!ch) continue;
      const rv = readMonthly(sd, revHdr, r, 3, 14);
      actualCum[ch] = { months: rv.months, revenue: rv.values, cost: rv.months.map(() => 0) };
    }
    for (let r = costHdr + 1; r < costHdr + 12; r++) {
      const ch = channelOf(asText(getCell(sd, r, 2)));
      if (!ch || !actualCum[ch]) continue;
      const cv = readMonthly(sd, costHdr, r, 3, 14);
      actualCum[ch].cost = actualCum[ch].months.map((m) => -(cv.values[cv.months.indexOf(m)] ?? 0));
    }
  }
  // Forecast: blocks after "Forecasted Data": col A title row, "Branch" header, data row; revenue B..M, cost Q..AB.
  for (let r = fcHdr.row; r < (pyHdr?.row ?? fcHdr.row + 40); r++) {
    const ch = channelOf(asText(getCell(sd, r, 1)));
    if (!ch || forecast[ch]) continue;
    if (normKey(asText(getCell(sd, r + 1, 1))) !== 'branch') continue;
    const rev = readMonthly(sd, r + 1, r + 2, 2, 13);
    const cost = readMonthly(sd, r + 1, r + 2, 17, 28);
    forecast[ch] = { months: rev.months, revenue: rev.values, cost: rev.months.map((m) => cost.values[cost.months.indexOf(m)] ?? 0) };
  }
  // Prior-year actual revenue: last column (December cumulative) of the "Actual 2025" revenue block.
  let priorYear = planYear - 1;
  if (pyHdr) {
    for (let r = pyHdr.row; r < pyHdr.row + 12; r++) {
      if (normKey(asText(getCell(sd, r, 1))) === 'description' && normKey(asText(getCell(sd, r, 2))) === 'revenue') {
        const lastMonth = asMonth(getCell(sd, r, 14));
        if (lastMonth) priorYear = Number(lastMonth.slice(0, 4));
        for (let rr = r + 1; rr < r + 10; rr++) {
          if (normKey(asText(getCell(sd, rr, 1))) === 'total') break;
          const ch = channelOf(asText(getCell(sd, rr, 2)));
          if (ch) priorYearRevenue[ch] = asNumber(getCell(sd, rr, 14)) ?? 0;
        }
        break;
      }
    }
  }
  const channels = CHANNELS.map((c) => c.name).filter((c) => budget[c] || actualCum[c] || forecast[c]);
  const missingBlocks = CHANNELS.flatMap((c) => [!budget[c.name] && `budget ${c.name}`, !actualCum[c.name] && `actual ${c.name}`, !forecast[c.name] && `forecast ${c.name}`, priorYearRevenue[c.name] == null && `${priorYear} ${c.name}`].filter(Boolean) as string[]);
  checks.push({
    id: 'structure.channels',
    category: 'structure',
    label: 'Channel budget / actual / forecast blocks read',
    status: missingBlocks.length ? 'warn' : 'pass',
    actual: channels.length,
    detail: missingBlocks.length ? 'Missing: ' + missingBlocks.join(', ') : `${channels.join(', ')} — budget, cumulative actual, forecast and ${priorYear} actual`,
  });

  const ds: KpiDataset = {
    kind: 'financial-kpis', currency: 'SAR', periods, channels, budget, actualCum, forecast, priorYearRevenue, priorYear, planYear,
    workbookChannelMonth: asMonth(getCell(w, 1, 2)), workbookKpiPeriod: null,
  };
  const dash = sheetByName(wb, 'KPIs Dashboard');
  if (dash) {
    const sel = findLabel(dash, 'Period', { maxCol: 10 });
    if (sel) ds.workbookKpiPeriod = asText(getCell(dash, sel.row, sel.col + 1)) || null;
  }

  // ---------------- Reconciliation: channel rows (22–26, 31–35) at the workbook's channel period
  const cm = ds.workbookChannelMonth;
  if (cm) {
    const lines = computeChannels(ds, cm);
    const ytd = findLabel(w, 'Product Type Wise Break up Till Date: Budget Vs Actual', { maxCol: 6 });
    const rem = findLabel(w, 'For Remaining Year', { maxCol: 6 });
    const compareBlock = (startLabelRow: number, cols: [string, (l: (typeof lines)[number]) => number][], idPrefix: string, title: string) => {
      let bad = 0, n = 0;
      const notes: string[] = [];
      for (let r = startLabelRow; r < startLabelRow + 10; r++) {
        const ch = channelOf(asText(getCell(w, r, 2)));
        if (!ch) break; // block ends at the first non-channel row
        const l = lines.find((x) => x.channel === ch);
        if (!l) continue;
        cols.forEach(([colLetterIdx, fn], i) => {
          const c = Number(colLetterIdx);
          const exp = asNumber(getCell(w, r, c));
          n++;
          if (exp == null || Math.abs(exp - fn(l)) > 0.05) {
            bad++;
            if (notes.length < 4) notes.push(`${ch} col ${i + 1}: ${exp} vs ${fn(l).toFixed(2)}`);
          }
        });
      }
      checks.push({ id: idPrefix, category: 'reconciliation', label: title, status: bad ? 'fail' : n ? 'pass' : 'skipped', source: `${w.name}!B${startLabelRow}…`, detail: bad ? notes.join('; ') : `${n} figures agree (${monthLabel(cm, true)}).` });
    };
    if (ytd) compareBlock(ytd.row + 4, [['3', (l) => l.ytdBudgetRevenue], ['4', (l) => l.ytdActualRevenue], ['5', (l) => l.ytdBudgetGp], ['6', (l) => l.ytdActualGp], ['9', (l) => l.ytdBudgetCost], ['10', (l) => l.ytdActualCost]], 'recon.channelYtd', 'Channel YTD budget vs actual (revenue, GP, cost)');
    if (rem) compareBlock(rem.row + 3, [['3', (l) => l.remBudgetRevenue], ['4', (l) => l.remForecastRevenue], ['5', (l) => l.remBudgetGp], ['6', (l) => l.remForecastGp], ['9', (l) => l.remBudgetCost], ['10', (l) => l.remForecastCost]], 'recon.channelRem', 'Channel remaining-year budget vs forecast');
    const split = findLabel(w, 'Product Type Wise Break up, year till date', { maxCol: 6 });
    if (split) compareBlock(split.row + 3, [['3', (l) => l.priorYearRevenue], ['4', (l) => l.expectedRevenue]], 'recon.channelSplit', `Channel revenue split (${priorYear} actual, ${planYear} expected)`);
  }

  // ---------------- Reconciliation: KPI matrix ("KPIs:" block)
  const kh = findLabel(w, 'Desc', { col: 2 });
  if (kh) {
    const evalPeriods = cm ? periodsForChannelMonth(ds, cm) : periods;
    const map: Record<string, keyof ReturnType<typeof computeKpis>> = {
      'revenue growth % (vs previous period)': 'growth', 'gp%': 'gpPct', 'ebit%': 'ebitPct', 'return on equity': 'roe', dso: 'dso', dpo: 'dpo',
      'unbilled revenue at date': 'unbilled', 'receivable at date': 'receivable', roce: 'roce', roa: 'roa', 'asset turnover': 'assetTurnover', dio: 'dio',
      'cash conversion days': 'ccc', 'current ratio': 'currentRatio', 'quick ratio': 'quickRatio', 'cash ratio': 'cashRatio', 'working capital turnover ratio': 'wcTurnover',
    };
    const colPeriod = new Map<number, KpiPeriod>();
    for (let c = 3; c <= 12; c++) {
      const v = getCell(w, kh.row, c);
      if (v == null) continue;
      const label = typeof v === 'number' ? String(v) : asText(v);
      const p = evalPeriods.find((x) => normKey(x.label) === normKey(label) || (x.kind === 'reforecast' && /reforecast/i.test(label)) || (x.kind === 'budget' && /budget/i.test(label)));
      if (p) colPeriod.set(c, p);
    }
    let n = 0, bad = 0;
    const notes: string[] = [];
    for (let r = kh.row + 1; r <= kh.row + 20; r++) {
      const key = map[normKey(asText(getCell(w, r, 2)))];
      if (!key) continue;
      for (const [c, p] of colPeriod) {
        const exp = asNumber(getCell(w, r, c));
        if (exp == null) continue;
        const act = computeKpis(p, evalPeriods, 'workbook')[key] as number | null;
        n++;
        const tol = Math.abs(exp) * 1e-9 + 1e-9;
        if (act == null || Math.abs(act - exp) > tol) {
          bad++;
          if (notes.length < 5) notes.push(`${KPI_ROWS.find((k) => k.key === key)?.label ?? key} / ${p.label}: ${exp} vs ${act}`);
        }
      }
    }
    checks.push({ id: 'recon.kpiMatrix', category: 'reconciliation', label: 'KPI matrix (all ratios × all periods)', status: bad ? 'fail' : n ? 'pass' : 'skipped', source: ref(w, kh.row + 1, 3) + '…', expected: n, actual: n - bad, detail: bad ? notes.join('; ') : `${n} KPI values agree with the workbook.` });
    const ytdP = periods.filter((p) => p.kind === 'ytd');
    if (ytdP.length) {
      checks.push({
        id: 'source.dayBasis',
        category: 'source-issue',
        label: 'YTD working-capital days use a fixed 182-day basis',
        status: 'warn',
        source: `${w.name}!F43:I44, F50:I50`,
        detail: `DSO, DPO and DIO for ${ytdP.map((p) => p.label).join(', ')} multiply by 182 regardless of the months elapsed (e.g. Oct YTD = 304 days). The dashboard reproduces the workbook by default and offers an "elapsed days" basis toggle.`,
      });
    }
  }

  const latest = [...periods].reverse().find((p) => p.kind === 'ytd') ?? [...periods].reverse().find((p) => p.kind === 'year');
  const lk = latest ? computeKpis(latest, cm ? periodsForChannelMonth(ds, cm) : periods, 'workbook') : null;
  const headline = latest && lk
    ? [
        { label: 'Gross profit margin', value: lk.gpPct, format: 'pct' as const, caption: latest.label },
        { label: 'Return on equity', value: lk.roe, format: 'pct' as const, caption: latest.label },
      ]
    : [];
  const crossChecks = periods
    .filter((p) => p.kind === 'ytd' && p.month && p.inputs.contractAssets != null)
    .map((p) => ({ key: `unbilled-balance@${p.month}`, label: 'Unbilled revenue balance', period: p.month!, value: p.inputs.contractAssets!, source: `KPI input table — contract assets (${p.label})` }));
  return {
    data: ds,
    headline,
    crossChecks,
    checks,
    rowCount: periods.length + channels.length * 3,
    periodLabel: periods.filter((p) => p.kind === 'ytd').map((p) => p.label).pop() ?? periods.map((p) => p.label).join(', '),
  };
}
