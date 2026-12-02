/**
 * Projects & POC ingestion + reconciliation ("POC (31.10.2026) with Analysis" workbook).
 * Sources: "Project Controls Sheet_All" (project register; inputs only — every calculated column is
 * recomputed by the engine and reconciled to the cached value), "Summary" (status-group roll-up),
 * "Varaince Analysis" (P&L budget / forecast / actual / prior year, by stream, region and business)
 * and "Income Statement_2026" (scenario model).
 */
import type { Book, Sheet } from '../excel';
import type { PnlLine, PocDataset, PocProject, ValidationCheck } from '../../shared/types';
import { calcProject, computePoc, defaultPocFilters, scenarios, totals } from '../../shared/engines/poc';
import { monthLabel, normKey, type MonthKey } from '../../shared/util';
import { asMonth, asNumber, asText, colLetter, findLabel, getCell, ref, sheetByName } from '../excel';
import { compare, ParseError } from './checks';
import type { ParseOutcome } from './registry';

const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)';
/**
 * Header patterns (matched against normalised header text, first unused match wins). Month-specific
 * headers are distinguished by their date *format* ("30.09.2026" prior month vs "31 Oct 2026" current
 * month; "30-09-2026" vs "31.10.2026" for billing), so next month's re-labelled headers still map.
 */
const H: [string, RegExp][] = [
  ['lifecycle', /^closed projects$/],
  ['status', /^status$/],
  ['id', /^project id$/],
  ['region', /^region$/],
  ['customerNo', /^customer no\.?$/],
  ['accruedBalance', /^accured cost bal|^accrued cost bal/],
  ['customer', /^customer name$/],
  ['name', /^project name$/],
  ['baseContract', /^contract value$/],
  ['variation', /^variation/],
  ['contractValue', /^total con(t)?ract value$/],
  ['estCost', /^total estimated cost/],
  ['eacCost', /^eac cost$/],
  ['costToPrevMonth', /^total cost up to \d{1,2}\.\d{1,2}\.\d{4}$/],
  ['actualCostMonth', /^actual cost in /],
  ['accrualReversalMonth', /^accrued cost movement/],
  ['manpowerMonth', new RegExp(`^manpower ${MON}`)],
  ['accruedMonth', new RegExp(`^accrued cost ${MON}`)],
  ['costToDate', new RegExp(`^total cost up to \\d{1,2} ${MON}`)],
  ['pmPoc', /^poc pm %/],
  ['pmComments', /^pm comments/],
  ['poc', /^poc %$/],
  ['revenueToPrevMonth', /^revenue recognized as per poc calculation till/],
  ['revenueRecognised', /^revenue recognized as per poc calculation$/],
  ['billedToPrevMonth', /^total billed revenue up to \d{1,2}-\d{1,2}-\d{4}$/],
  ['billedMonth', /^billed revenue for/],
  ['billed', /^total billed revenue up to \d{1,2}\.\d{1,2}\.\d{4}$/],
  ['unbilledPrevMonth', /^unbilled revenue closing-/],
  ['unbilled', /^unbilled revenue closing \d/],
  ['startDate', /^start date$/],
  ['endDate', /^end date$/],
];

export function locateColumns(ws: Sheet, hdr: number): Map<string, number> {
  const out = new Map<string, number>();
  const headers: { c: number; t: string }[] = [];
  for (let c = 1; c <= 120; c++) {
    const t = normKey(asText(getCell(ws, hdr, c)));
    if (t) headers.push({ c, t });
  }
  // the first "Category" header is the status group (col B), the second is the business category (col F)
  const cats = headers.filter((h) => h.t === 'category');
  if (cats[0]) out.set('group', cats[0].c);
  if (cats[1]) out.set('category', cats[1].c);
  const used = new Set(out.values());
  for (const [field, re] of H) {
    const h = headers.find((x) => re.test(x.t) && !used.has(x.c));
    if (h) {
      out.set(field, h.c);
      used.add(h.c);
    }
  }
  return out;
}

export function parsePoc(wb: Book): ParseOutcome<PocDataset> {
  const checks: ValidationCheck[] = [];
  const ws = sheetByName(wb, 'Project Controls Sheet_All');
  if (!ws) throw new ParseError('"Project Controls Sheet_All" not found.', [{ id: 'structure.sheet', category: 'structure', label: 'Project register located', status: 'fail' }]);
  const idCell = findLabel(ws, 'Project ID', { toRow: 10, maxCol: 10 });
  if (!idCell) throw new ParseError('Project register header row ("Project ID") not found.', checks);
  const hdr = idCell.row;
  const cols = locateColumns(ws, hdr);
  const required = ['id', 'contractValue', 'eacCost', 'costToPrevMonth', 'revenueToPrevMonth', 'billedToPrevMonth', 'unbilledPrevMonth'];
  const missing = required.filter((r) => !cols.has(r));
  if (missing.length) throw new ParseError(`Project register columns not found: ${missing.join(', ')}`, checks);
  checks.push({ id: 'structure.register', category: 'structure', label: 'Project register columns located', status: 'pass', detail: `${cols.size} columns mapped by header on "${ws.name}", header row ${hdr}` });

  // Monthly revenue/cost blocks: header rows with "2025 Closing" then month dates then YTD, ITD.
  const blocks: { start: number; months: { c: number; m: MonthKey }[] }[] = [];
  for (let c = 60; c <= 183; c++) {
    if (/2025 closing/i.test(asText(getCell(ws, hdr, c)))) {
      const months: { c: number; m: MonthKey }[] = [];
      for (let k = c + 1; k <= c + 14; k++) {
        const mk = asMonth(getCell(ws, hdr, k));
        if (mk) months.push({ c: k, m: mk });
      }
      blocks.push({ start: c, months });
    }
  }
  // Blocks in order: POC% (BO), cost (CG), revenue (CW), ... — identify cost & revenue by their ITD totals against cost/revenue columns.
  const n = (r: number, f: string) => (cols.has(f) ? asNumber(getCell(ws, r, cols.get(f)!)) ?? 0 : 0);
  const t = (r: number, f: string) => (cols.has(f) ? asText(getCell(ws, r, cols.get(f)!)) : '');
  const d = (r: number, f: string) => {
    if (!cols.has(f)) return null;
    const v = getCell(ws, r, cols.get(f)!);
    return v instanceof Date ? v.toISOString().slice(0, 10) : null;
  };
  const projects: PocProject[] = [];
  const cached: { costToDate: number; poc: number | null; revenueRecognised: number; billed: number; unbilled: number; r: number }[] = [];
  for (let r = hdr + 1; r <= ws.rowCount; r++) {
    const id = t(r, 'id');
    if (!id) continue;
    const pocCell = cols.has('poc') ? getCell(ws, r, cols.get('poc')!) : null;
    projects.push({
      lifecycle: t(r, 'lifecycle'), group: t(r, 'group'), status: t(r, 'status'), id, region: t(r, 'region'), category: t(r, 'category'),
      customerNo: t(r, 'customerNo'), customer: t(r, 'customer'), name: t(r, 'name'),
      baseContract: n(r, 'baseContract'), variation: n(r, 'variation'), contractValue: n(r, 'contractValue'), estCost: n(r, 'estCost'), eacCost: n(r, 'eacCost'),
      costToPrevMonth: n(r, 'costToPrevMonth'), actualCostMonth: n(r, 'actualCostMonth'), accrualReversalMonth: n(r, 'accrualReversalMonth'), manpowerMonth: n(r, 'manpowerMonth'),
      accruedMonth: n(r, 'accruedMonth'), accruedBalance: n(r, 'accruedBalance'), revenueToPrevMonth: n(r, 'revenueToPrevMonth'), billedToPrevMonth: n(r, 'billedToPrevMonth'),
      billedMonth: n(r, 'billedMonth'), unbilledPrevMonth: n(r, 'unbilledPrevMonth'),
      pmPoc: cols.has('pmPoc') ? asNumber(getCell(ws, r, cols.get('pmPoc')!)) : null, pmComments: t(r, 'pmComments'),
      startDate: d(r, 'startDate'), endDate: d(r, 'endDate'),
      monthlyCost: [], monthlyRevenue: [], cost2025Closing: 0, revenue2025Closing: 0,
      pocOverride: null, costAdjustment: 0, revenueAdjustment: 0, unbilledAdjustment: 0, overrides: [],
    });
    cached.push({ r, costToDate: n(r, 'costToDate'), poc: typeof pocCell === 'number' ? pocCell : null, revenueRecognised: n(r, 'revenueRecognised'), billed: n(r, 'billed'), unbilled: n(r, 'unbilled') });
  }
  checks.push({ id: 'completeness.projects', category: 'completeness', label: 'Projects ingested', status: projects.length ? 'pass' : 'fail', actual: projects.length, detail: Object.entries(projects.reduce<Record<string, number>>((a, p) => ((a[p.group] = (a[p.group] ?? 0) + 1), a), {})).map(([k, v]) => `${k}: ${v}`).join(' · ') });
  if (!projects.length) throw new ParseError('No projects found in the register.', checks);

  // ---------------- Project-level recomputation vs cached formulas
  // Standard formulas, expressed with the mapped column letters (row numbers stripped).
  const C = (f: string) => (cols.has(f) ? colLetter(cols.get(f)!) : '?');
  const STD: Record<string, string> = {
    costToDate: `${C('costToPrevMonth')}+${C('actualCostMonth')}+${C('accrualReversalMonth')}+${C('manpowerMonth')}+${C('accruedMonth')}`,
    poc: `IFERROR(${C('costToDate')}/${C('eacCost')},"NOESTIMATION")`,
    revenueRecognised: `IF(${C('poc')}<100%,${C('poc')}*${C('contractValue')},${C('contractValue')}*100%)`,
    billed: `${C('billedToPrevMonth')}+${C('billedMonth')}`,
    unbilled: `${C('revenueRecognised')}-${C('billed')}`,
  };
  const formulaAt = (r: number, f: string): string | null => {
    if (!cols.has(f)) return null;
    const cell = ws.getRow(r).getCell(cols.get(f)!);
    const fx = (cell as unknown as { formula?: string }).formula;
    return typeof fx === 'string' && fx ? fx : null;
  };
  const norm = (fx: string) => fx.replace(/\$/g, '').replace(/([A-Z]{1,3})\d+/g, '$1').replace(/\s+/g, '').toUpperCase();
  let typedOrAdjusted = 0;
  const overrideNotes: string[] = [];
  const overrideItems: { ref: string; note: string }[] = [];
  const failNotes: Record<string, string[]> = {};
  const fails: Record<string, number> = {};
  projects.forEach((p, i) => {
    const r = cached[i].r;
    // Apply in dependency order so later fields see earlier overrides.
    const steps: [string, () => number | null, (diff: number, wbVal: number) => void][] = [
      ['costToDate', () => cached[i].costToDate, (d) => (p.costAdjustment = d)],
      ['poc', () => cached[i].poc, (_d, wbVal) => (p.pocOverride = wbVal)],
      ['revenueRecognised', () => cached[i].revenueRecognised, (d) => (p.revenueAdjustment = d)],
      ['billed', () => cached[i].billed, () => undefined],
      ['unbilled', () => cached[i].unbilled, (d) => (p.unbilledAdjustment = d)],
    ];
    for (const [field, wb, apply] of steps) {
      const wbVal = wb();
      const c = calcProject(p) as unknown as Record<string, number | null>;
      const ours = c[field];
      if (wbVal == null) {
        // POC "No Estimation" text — formula behaviour reproduced by the engine (null POC)
        continue;
      }
      if (ours != null && Math.abs(ours - wbVal) <= (field === 'poc' ? 1e-9 : 0.05)) continue;
      const fx = formulaAt(r, field);
      const standard = fx != null && norm(fx) === norm(STD[field]);
      if (standard) {
        fails[field] = (fails[field] ?? 0) + 1;
        (failNotes[field] ??= []).length < 3 && failNotes[field].push(`${p.id}: ${wbVal.toFixed(2)} vs ${(ours ?? 0).toFixed(2)}`);
        continue;
      }
      const diff = wbVal - (ours ?? 0);
      apply(diff, wbVal);
      p.overrides.push({ field, formula: fx ? `=${fx}` : '(typed value)', workbookValue: wbVal, standardValue: ours ?? 0 });
      overrideItems.push({ ref: cols.has(field) ? ref(ws, r, cols.get(field)!) : `${ws.name.trim()}!row ${r}`, note: `${p.id} ${p.name ?? ''} — ${field}: ${fx ? `=${fx}` : 'typed value'}; workbook ${wbVal.toLocaleString('en-US', { maximumFractionDigits: 2 })} vs standard formula ${ours == null ? 'No Estimation (100% of contract value)' : ours.toLocaleString('en-US', { maximumFractionDigits: 2 })}; standard: =${STD[field]}` });
      typedOrAdjusted++;
      if (overrideNotes.length < 6) overrideNotes.push(`${p.id} ${field}: ${fx ? `=${fx}` : 'typed value'} (workbook ${wbVal.toLocaleString('en-US', { maximumFractionDigits: 2 })} vs standard ${ours == null ? 'No Estimation → 100% of contract value' : ours.toLocaleString('en-US', { maximumFractionDigits: 2 })})`);
    }
  });
  const sample = projects.map((p, i) => ({ p, c: calcProject(p), r: cached[i].r }));
  for (const [field, label] of [['costToDate', 'Cost to date'], ['poc', 'POC %'], ['revenueRecognised', 'Revenue recognised'], ['billed', 'Billed to date'], ['unbilled', 'Unbilled closing']] as const) {
    checks.push({ id: `recon.project.${field}`, category: 'reconciliation', label: `${label} recomputed for every project`, status: fails[field] ? 'fail' : 'pass', expected: projects.length, actual: projects.length - (fails[field] ?? 0), detail: fails[field] ? failNotes[field].join('; ') : `${projects.length} projects agree (standard formula: =${STD[field]}).` });
  }
  if (typedOrAdjusted) {
    checks.push({ id: 'source.overrides', category: 'source-issue', label: 'Project cells that deviate from the standard POC formulas', status: 'warn', items: overrideItems, detail: `${typedOrAdjusted} cell(s): ${overrideNotes.join('; ')}${typedOrAdjusted > overrideNotes.length ? '; …' : ''}. The platform keeps the workbook figures and shows each adjustment in the project drill-down.` });
  }

  // ---------------- Monthly cost / revenue recognition blocks
  // Each block = "2025 Closing" + 12 month columns. The cost block's reporting-month column equals each
  // project's cost movement; the revenue block's equals each project's revenue for the month.
  const matchShare = (b: (typeof blocks)[number], key: 'costMonth' | 'pocRevenueMonth') => {
    let col = 0;
    for (const x of b.months) if (sample.some(({ r }) => (asNumber(getCell(ws, r, x.c)) ?? 0) !== 0)) col = x.c;
    if (!col) return 0;
    const ok = sample.filter(({ c, r }) => Math.abs((asNumber(getCell(ws, r, col)) ?? 0) - c[key]) < 0.05).length;
    return ok / sample.length;
  };
  const costBlock = blocks.find((b) => matchShare(b, 'costMonth') > 0.95);
  const revBlock = blocks.find((b) => b !== costBlock && matchShare(b, 'pocRevenueMonth') > 0.95);
  const months = (costBlock ?? revBlock)?.months.map((x) => x.m) ?? [];
  projects.forEach((p, i) => {
    const r = cached[i].r;
    if (costBlock) {
      p.monthlyCost = costBlock.months.map((x) => asNumber(getCell(ws, r, x.c)) ?? 0);
      p.cost2025Closing = asNumber(getCell(ws, r, costBlock.start)) ?? 0;
    }
    if (revBlock) {
      p.monthlyRevenue = revBlock.months.map((x) => asNumber(getCell(ws, r, x.c)) ?? 0);
      p.revenue2025Closing = asNumber(getCell(ws, r, revBlock.start)) ?? 0;
    }
  });
  const adjMonth = sample.reduce((a, { c }) => a + (c.revenueMonth - c.pocRevenueMonth), 0);
  if (Math.abs(adjMonth) > 0.05) checks.push({ id: 'info.revenueMonth', category: 'source-issue', label: 'Two definitions of “revenue for the month” in the workbook', status: 'info', detail: `Summary (and the P&L) use billed in month + unbilled movement; the register's monthly revenue column uses POC revenue movement. They differ by ${adjMonth.toLocaleString('en-US', { maximumFractionDigits: 2 })} this month because of the manual adjustments in the unbilled formula. The dashboard reports the booked (Summary) figure and shows the POC movement separately.` });
  checks.push({ id: 'structure.monthly', category: 'structure', label: 'Monthly cost and revenue recognition blocks', status: costBlock && revBlock ? 'pass' : 'warn', detail: `Cost block from ${costBlock ? colLetter(costBlock.start) : '(not found)'}, revenue block from ${revBlock ? colLetter(revBlock.start) : '(not found)'} (${months.length} months)` });

  const noEst = sample.filter(({ p }) => !p.eacCost && p.contractValue);
  if (noEst.length) checks.push({ id: 'source.noEstimate', category: 'source-issue', label: 'Projects without an EAC cost estimate', status: 'info', detail: `${noEst.length} project(s) (${noEst.slice(0, 4).map(({ p }) => p.id).join(', ')}${noEst.length > 4 ? '…' : ''}) have no EAC cost, so the workbook's POC % shows "No Estimation" and the formula recognises 100% of contract value. The platform reproduces this and flags them in the "No estimate" band.`, items: noEst.map(({ p, r }) => ({ ref: cols.has('eacCost') ? ref(ws, r, cols.get('eacCost')!) : `${ws.name.trim()}!row ${r}`, note: `${p.id} ${p.name ?? ''} — EAC cost blank; contract value ${(p.contractValue ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}` })) });
  const over = sample.filter(({ c }) => c.poc != null && c.poc > 1);
  if (over.length) checks.push({ id: 'info.over100', category: 'completeness', label: 'Projects with cost above EAC (POC > 100%)', status: 'info', detail: `${over.length} project(s) — revenue is capped at contract value, as in the workbook.`, items: over.map(({ p, c, r }) => ({ ref: `${ws.name.trim()}!row ${r}`, note: `${p.id} ${p.name ?? ''} — cost to date ${(c.costToDate ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })} vs EAC ${(p.eacCost ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })} (POC ${((c.poc ?? 0) * 100).toFixed(1)}%)` })) });

  // ---------------- Summary roll-up
  const sum = sheetByName(wb, 'Summary');
  const view = computePoc({ kind: 'projects-poc', currency: 'SAR', month: months[0] ?? '', months, projects, pnl: [], streamsRevenue: [], streamsCost: [], segments: [], segmentColumns: [], scenarios: null }, defaultPocFilters());
  if (sum) {
    const groupRows: { label: string; rows: typeof view.all }[] = [];
    for (let r = 3; r <= 8; r++) {
      const label = asText(getCell(sum, r, 1));
      if (!label) continue;
      const rows = /open/i.test(label) ? view.all.filter((x) => /on going/i.test(x.lifecycle)) : view.all.filter((x) => normKey(x.status) === normKey(label));
      groupRows.push({ label, rows });
      const tt = totals(rows);
      const pairs: [number, number, string][] = [
        [2, tt.billedPrev, 'billed to prior month'], [3, tt.billedMonth, 'billed in month'], [4, tt.billed, 'billed to date'],
        [6, tt.unbilledPrev, 'unbilled prior month'], [7, tt.unbilledMovement, 'unbilled movement'], [8, tt.unbilled, 'unbilled closing'],
        [10, tt.revenueMonth, 'revenue for the month'], [12, tt.costPrev, 'cost to prior month'], [13, tt.costMonth, 'cost movement'], [14, tt.costToDate, 'closing cost'], [15, tt.accrued, 'accrued cost'],
      ];
      let bad = 0;
      const notes: string[] = [];
      for (const [c, act, name] of pairs) {
        const exp = asNumber(getCell(sum, r, c));
        if (exp == null) continue;
        if (Math.abs(exp - act) > 0.5) {
          bad++;
          if (notes.length < 3) notes.push(`${name}: ${exp.toFixed(2)} vs ${act.toFixed(2)}`);
        }
      }
      checks.push({ id: `recon.summary.${r}`, category: 'reconciliation', label: `Summary — ${label}`, status: bad ? 'fail' : 'pass', source: `${sum.name}!B${r}:O${r}`, detail: bad ? notes.join('; ') : `Billed, unbilled, revenue, cost and accrual columns agree (${rows.length} projects).` });
    }
    const totalRow = (() => {
      for (let r = 4; r <= 10; r++) if (!asText(getCell(sum, r, 1)) && asNumber(getCell(sum, r, 2)) != null) return r;
      return null;
    })();
    if (totalRow) {
      checks.push(compare('recon.summary.unbilled', 'Summary — total unbilled revenue', asNumber(getCell(sum, totalRow, 8)), view.t.unbilled, ref(sum, totalRow, 8)));
      checks.push(compare('recon.summary.billed', 'Summary — total billed revenue', asNumber(getCell(sum, totalRow, 4)), view.t.billed, ref(sum, totalRow, 4)));
      checks.push(compare('recon.summary.cost', 'Summary — total closing cost', asNumber(getCell(sum, totalRow, 14)), view.t.costToDate, ref(sum, totalRow, 14)));
    }
  }

  // ---------------- Variance analysis (P&L)
  const va = sheetByName(wb, 'Varaince Analysis', 'Variance Analysis');
  const pnl: PnlLine[] = [], streamsRevenue: PnlLine[] = [], streamsCost: PnlLine[] = [];
  const segments: PocDataset['segments'] = [];
  let segmentColumns: string[] = [];
  let month: MonthKey = months[months.length - 1] ?? '';
  const MEASURES: Record<string, number> = { mBudget: 3, mForecast: 4, mActual: 5, mPY: 6, cBudget: 10, cForecast: 11, cActual: 12, cPY: 13, yBudget: 17, yActual: 18, yRemaining: 19, yTotal: 20, yPY: 22 };
  if (va) {
    const lov = getCell(va, 3, 3);
    if (lov instanceof Date) month = asMonth(lov)!;
    const readLine = (r: number): PnlLine => {
      const label = asText(getCell(va, r, 2)).trim();
      const v: Record<string, number | null> = {};
      for (const [k, c] of Object.entries(MEASURES)) v[k] = asNumber(getCell(va, r, c));
      return { label, isPct: label === '%', v };
    };
    const part = findLabel(va, 'Particulars', { col: 2, toRow: 12 });
    if (part) {
      for (let r = part.row + 3; r <= part.row + 20; r++) {
        const label = asText(getCell(va, r, 2));
        if (!label) {
          if (pnl.length) break;
          continue;
        }
        pnl.push(readLine(r));
      }
    }
    const revHdr = findLabel(va, 'Revenue', { col: 2, fromRow: 24, toRow: 30 });
    const costHdr = findLabel(va, 'Cost', { col: 2, fromRow: 30, toRow: 40 });
    const readBlock = (start: number, out: PnlLine[]) => {
      for (let r = start + 1; r < start + 12 && asText(getCell(va, r, 2)); r++) {
        const l = readLine(r);
        out.push(l);
        if (/^total/i.test(l.label)) break;
      }
    };
    if (revHdr) readBlock(revHdr.row, streamsRevenue);
    if (costHdr) readBlock(costHdr.row, streamsCost);
    // Region & business segment block
    const seg = findLabel(va, 'Regions', { col: 2, fromRow: 40, toRow: 60 });
    if (seg) {
      const headers: { c: number; label: string; kind: 'monthly' | 'cumulative' }[] = [];
      for (let c = 3; c <= 18; c++) {
        const h = asText(getCell(va, seg.row, c)).trim();
        if (h) headers.push({ c, label: h, kind: c <= 10 ? 'monthly' : 'cumulative' });
      }
      segmentColumns = headers.filter((h) => h.kind === 'monthly').map((h) => h.label);
      for (let r = seg.row + 2; r <= seg.row + 12; r++) {
        const label = asText(getCell(va, r, 2)).trim();
        if (!label || label === '%') continue;
        const monthly: Record<string, number | null> = {}, cumulative: Record<string, number | null> = {};
        for (const h of headers) (h.kind === 'monthly' ? monthly : cumulative)[h.label] = asNumber(getCell(va, r, h.c));
        segments.push({ label, monthly, cumulative });
      }
    }
    // Internal consistency: stream rows add to Total; P&L revenue = stream total
    const tot = streamsRevenue.find((l) => /^total/i.test(l.label));
    if (tot) {
      let bad = 0;
      for (const k of Object.keys(MEASURES)) {
        const s = streamsRevenue.filter((l) => !/^total/i.test(l.label)).reduce((a, l) => a + (l.v[k] ?? 0), 0);
        if (Math.abs(s - (tot.v[k] ?? 0)) > 1) bad++;
      }
      checks.push({ id: 'recon.streams', category: 'reconciliation', label: 'Revenue streams add up to total revenue (all 13 measures)', status: bad ? 'fail' : 'pass', detail: bad ? `${bad} measure(s) differ` : 'Monthly, cumulative and yearly measures agree.' });
    }
    const pyOdd = streamsRevenue.filter((l) => (l.v.mPY ?? 0) < 0);
    if (pyOdd.length) checks.push({ id: 'source.pyMonthly', category: 'source-issue', label: 'Prior-year monthly revenue negative for a stream', status: 'info', detail: `${pyOdd.map((l) => `${l.label} ${(l.v.mPY ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`).join(', ')} — the prior-year month is derived from cumulative 2025 data that was reclassified between streams later in 2025, so single-month comparisons for these streams are not meaningful.` });
    checks.push({ id: 'structure.pnl', category: 'structure', label: 'P&L variance analysis read', status: pnl.length ? 'pass' : 'warn', detail: `${pnl.length} P&L lines, ${streamsRevenue.length} revenue and ${streamsCost.length} cost stream lines, ${segments.length} segment lines; reporting month ${monthLabel(month, true)}` });
  }

  // ---------------- Scenario model
  let scen: PocDataset['scenarios'] = null;
  const is = sheetByName(wb, 'Income Statement_2026');
  if (is) {
    const details = findLabel(is, 'Details', { col: 1, toRow: 6 });
    const lines: NonNullable<PocDataset['scenarios']>['lines'] = [];
    const cachedCons: Record<string, number | null> = {}, cachedOpt: Record<string, number | null> = {};
    if (details) {
      for (let r = details.row + 2; r <= details.row + 20; r++) {
        const label = asText(getCell(is, r, 1)).trim();
        if (!label || label === '%') continue;
        lines.push({ label, budget: asNumber(getCell(is, r, 2)), actual: asNumber(getCell(is, r, 3)), forecast: asNumber(getCell(is, r, 5)) });
        cachedCons[label] = asNumber(getCell(is, r, 9));
        cachedOpt[label] = asNumber(getCell(is, r, 12));
      }
    }
    const down = asNumber(getCell(is, 2, 9)) ?? 0.05, up = asNumber(getCell(is, 2, 12)) ?? 0.05;
    scen = { downPct: down, upPct: up, lines };
    const tmp = { scenarios: scen } as PocDataset;
    const sc = scenarios(tmp, down, up);
    let bad = 0, nn = 0;
    const notes: string[] = [];
    const map: Record<string, RegExp> = { Revenue: /^revenues?/i, 'Cost of revenue': /^cost of rev/i, 'Gross profit': /^gross profit/i, 'Selling & distribution': /^selling/i, 'General & administrative': /^general/i, 'Operating income': /^operating income/i, 'Profit before Zakat': /^profit before/i };
    for (const s of sc) {
      const re = map[s.label];
      if (!re) continue;
      const key = Object.keys(cachedCons).find((k) => re.test(k));
      if (!key) continue;
      for (const [exp, act] of [[cachedCons[key], s.conservative], [cachedOpt[key], s.optimistic]] as const) {
        if (exp == null) continue;
        nn++;
        if (Math.abs(exp - act) > 0.05) {
          bad++;
          if (notes.length < 3) notes.push(`${s.label}: ${exp.toFixed(2)} vs ${act.toFixed(2)}`);
        }
      }
    }
    checks.push({ id: 'recon.scenarios', category: 'reconciliation', label: 'Scenario model (conservative / optimistic) recomputed', status: bad ? 'fail' : nn ? 'pass' : 'skipped', expected: nn, actual: nn - bad, detail: bad ? notes.join('; ') : `${nn} scenario figures agree at −${(down * 100).toFixed(0)}% / +${(up * 100).toFixed(0)}%.` });
    checks.push({ id: 'source.scenarioOpex', category: 'source-issue', label: 'Scenario operating expenses extrapolate a fixed 10 months', status: 'info', source: `${is.name}!H10:L11`, detail: 'S&D and G&A in both scenarios are YTD actual + YTD actual ÷ 10 × 2, i.e. they assume exactly 10 elapsed months and do not change with the scenario percentage. Reproduced as-is.' });
  }

  const ds: PocDataset = { kind: 'projects-poc', currency: 'SAR', month, months, projects, pnl, streamsRevenue, streamsCost, segments, segmentColumns, scenarios: scen };
  const open = view.all.filter((x) => /on going/i.test(x.lifecycle));
  return {
    data: ds,
    checks,
    rowCount: projects.length,
    periodLabel: `As at ${monthLabel(month, true)}`,
    headline: [
      { label: 'Unbilled revenue (all projects)', value: view.t.unbilled, format: 'amount', caption: `As at ${monthLabel(month, true)}` },
      { label: 'Open projects contract value', value: totals(open).contractValue, format: 'amount', caption: `${open.length} open projects` },
    ],
    crossChecks: [{ key: `unbilled-balance@${month}`, label: 'Unbilled revenue balance', period: month, value: view.t.unbilled, source: 'POC project register' }],
  };
}
