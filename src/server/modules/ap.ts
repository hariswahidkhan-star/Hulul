/**
 * AP Aging ingestion + reconciliation.
 * Source: the AP aging extract table (Vendor, Customer Name, G/L Account, G/L Acc Text,
 * Total Open Items, Local Currency, Month, Days Outstanding, Value), one row per
 * vendor × aging bucket × monthly snapshot.
 */
import type ExcelJS from 'exceljs';
import type { ApDataset, ApRow, ValidationCheck } from '../../shared/types';
import { orderBuckets } from '../../shared/buckets';
import { computeAp, defaultApFilters, previousSnapshot } from '../../shared/engines/ap';
import { monthLabel, normKey } from '../../shared/util';
import { asMonth, asNumber, asText, findLabel, findTable, getCell, ref, sheetByName } from '../excel';
import { compare, ParseError } from './checks';
import type { ParseOutcome } from './registry';

const H = {
  vendor: 'Vendor',
  name: 'Customer Name',
  gl: 'G/L Account',
  glText: 'G/L Acc Text',
  totalOpen: 'Total Open Items',
  currency: 'Local Currency',
  month: 'Month',
  bucket: 'Days Outstanding',
  value: 'Value',
};

export function parseAp(wb: ExcelJS.Workbook): ParseOutcome<ApDataset> {
  const checks: ValidationCheck[] = [];
  const t = findTable(wb, Object.values(H));
  if (!t) {
    throw new ParseError('AP aging source table not found. Expected a sheet with headers: ' + Object.values(H).join(', '), [
      { id: 'structure.table', category: 'structure', label: 'AP source table located', status: 'fail', detail: 'Required headers: ' + Object.values(H).join(', ') },
    ]);
  }
  const c = (h: string) => t.cols.get(normKey(h))!;
  checks.push({ id: 'structure.table', category: 'structure', label: 'AP source table located', status: 'pass', detail: `Sheet "${t.ws.name}", header row ${t.headerRow}, rows ${t.headerRow + 1}–${t.lastRow}` });

  const rows: ApRow[] = [];
  const problems: string[] = [];
  for (let r = t.headerRow + 1; r <= t.lastRow; r++) {
    const vendor = asText(getCell(t.ws, r, c(H.vendor)));
    const monthCell = getCell(t.ws, r, c(H.month));
    const value = asNumber(getCell(t.ws, r, c(H.value)));
    const bucket = asText(getCell(t.ws, r, c(H.bucket)));
    if (!vendor && value == null && !bucket) continue; // blank line
    const month = asMonth(monthCell);
    if (!vendor || !month || value == null || !bucket) {
      if (problems.length < 20) problems.push(`Row ${r}: ${!vendor ? 'vendor ' : ''}${!month ? 'month ' : ''}${value == null ? 'value ' : ''}${!bucket ? 'bucket' : ''}missing`);
      else problems.push('');
      continue;
    }
    rows.push({
      vendor,
      name: asText(getCell(t.ws, r, c(H.name))),
      gl: asText(getCell(t.ws, r, c(H.gl))),
      glText: asText(getCell(t.ws, r, c(H.glText))),
      totalOpen: asNumber(getCell(t.ws, r, c(H.totalOpen))) ?? 0,
      currency: asText(getCell(t.ws, r, c(H.currency))),
      month,
      bucket,
      value,
    });
  }
  checks.push({
    id: 'completeness.rows',
    category: 'completeness',
    label: 'Rows with all required fields',
    status: problems.length ? 'warn' : 'pass',
    actual: rows.length,
    detail: problems.length ? `${problems.length} incomplete row(s) excluded. ${problems.filter(Boolean).slice(0, 5).join('; ')}` : `${rows.length.toLocaleString()} rows ingested`,
  });
  if (!rows.length) throw new ParseError('The AP source table contains no data rows.', checks);

  const { defs, unknown } = orderBuckets(rows.map((r) => r.bucket));
  checks.push({
    id: 'structure.buckets',
    category: 'structure',
    label: 'Aging buckets recognised',
    status: unknown.length ? 'fail' : 'pass',
    actual: defs.length,
    detail: unknown.length ? `Unrecognised bucket labels: ${unknown.join(', ')}` : defs.map((d) => d.key.replace(/\s+/g, ' ')).join(' · '),
  });

  const months = Array.from(new Set(rows.map((r) => r.month))).sort();
  const currencies = Array.from(new Set(rows.map((r) => r.currency).filter(Boolean)));
  checks.push({
    id: 'completeness.currency',
    category: 'completeness',
    label: 'Single reporting currency',
    status: currencies.length <= 1 ? 'pass' : 'warn',
    actual: currencies.join(', ') || '—',
  });
  const gaps: string[] = [];
  for (let i = 1; i < months.length; i++) {
    const [y, m] = months[i - 1].split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    if (next !== months[i]) gaps.push(`${monthLabel(months[i - 1])} → ${monthLabel(months[i])}`);
  }
  checks.push({
    id: 'completeness.months',
    category: 'completeness',
    label: 'Monthly snapshots are contiguous',
    status: gaps.length ? 'warn' : 'pass',
    actual: `${months.length} months (${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])})`,
    detail: gaps.length ? 'Gaps: ' + gaps.join(', ') : undefined,
  });

  // Total Open Items should equal the sum of the vendor's bucket values in a snapshot.
  const vm = new Map<string, { total: number; open: number }>();
  for (const r of rows) {
    const k = `${r.month}|${r.vendor}|${r.gl}`;
    const e = vm.get(k) ?? { total: 0, open: r.totalOpen };
    e.total += r.value;
    vm.set(k, e);
  }
  const mismatched = Array.from(vm.entries()).filter(([, e]) => Math.abs(e.total - e.open) > 0.05);
  checks.push({
    id: 'completeness.totalOpen',
    category: 'completeness',
    label: 'Vendor bucket values add up to "Total Open Items"',
    status: mismatched.length ? 'info' : 'pass',
    actual: `${vm.size - mismatched.length} of ${vm.size} vendor snapshots`,
    detail: mismatched.length
      ? `${mismatched.length} vendor snapshot(s) differ (typically a few cents, or vendors posted to two GL accounts). Dashboard totals use bucket "Value", as the workbook does.`
      : undefined,
  });

  const currency = currencies[0] ?? 'SAR';
  let workbookMonth: string | null = null;

  const ds: ApDataset = { kind: 'ap-aging', currency, months, buckets: defs.map((d) => d.key), rows, workbookMonth: null };

  // ---------------- Reconciliation against the workbook's own reports
  const working = sheetByName(wb, 'AP Dashboards Working');
  if (working) {
    workbookMonth = asMonth(getCell(working, 2, 2));
    ds.workbookMonth = workbookMonth;
  }
  const m = workbookMonth && months.includes(workbookMonth) ? workbookMonth : months[months.length - 1];
  const f = { ...defaultApFilters(ds), month: m, compareMonth: previousSnapshot(months, m) };
  const view = computeAp(ds, f);

  // Month-wise pivot grand totals
  const pivot = sheetByName(wb, 'Month Wise Aging');
  if (pivot) {
    const hdr = findLabel(pivot, 'Grand Total', { toRow: 10 });
    if (hdr) {
      let matched = 0, failed = 0;
      const details: string[] = [];
      for (let r = hdr.row + 1; r <= pivot.rowCount; r++) {
        const mk = asMonth(getCell(pivot, r, 1));
        if (!mk) continue;
        const expected = asNumber(getCell(pivot, r, hdr.col));
        const actual = view.trend.find((x) => x.month === mk)?.total ?? 0;
        if (expected != null && Math.abs(expected - actual) <= 0.05) matched++;
        else {
          failed++;
          details.push(`${monthLabel(mk)}: workbook ${expected} vs ${actual.toFixed(2)}`);
        }
      }
      checks.push({
        id: 'recon.monthPivot',
        category: 'reconciliation',
        label: 'Monthly totals = "Month Wise Aging" pivot grand totals',
        status: failed ? 'fail' : 'pass',
        source: `${pivot.name}!Grand Total column`,
        expected: matched + failed,
        actual: matched,
        detail: failed ? details.slice(0, 6).join('; ') : `All ${matched} months agree to the cent.`,
      });
      // bucket-level cells for selected month
      const row = (() => {
        for (let r = hdr.row + 1; r <= pivot.rowCount; r++) if (asMonth(getCell(pivot, r, 1)) === m) return r;
        return null;
      })();
      if (row) {
        let bad = 0;
        for (let col = 2; col < hdr.col; col++) {
          const label = asText(getCell(pivot, hdr.row, col));
          const exp = asNumber(getCell(pivot, row, col)) ?? 0;
          const act = view.buckets.find((b) => normKey(b.key) === normKey(label))?.current ?? 0;
          if (Math.abs(exp - act) > 0.05) bad++;
        }
        checks.push({
          id: 'recon.monthPivotBuckets',
          category: 'reconciliation',
          label: `Bucket totals for ${monthLabel(m)} = pivot row`,
          status: bad ? 'fail' : 'pass',
          source: ref(pivot, row, 2) + ':' + ref(pivot, row, hdr.col - 1).split('!')[1],
          detail: bad ? `${bad} bucket(s) differ` : `All ${hdr.col - 2} buckets agree.`,
        });
      }
    }
  } else {
    checks.push({ id: 'recon.monthPivot', category: 'reconciliation', label: 'Month Wise Aging pivot', status: 'skipped', detail: 'Sheet not present in upload.' });
  }

  if (working) {
    const lbl = (text: string, from = 1) => findLabel(working, text, { col: 1, fromRow: from });
    const tp = lbl('Total Outstanding Payables');
    const adv = lbl('Advance Amount');
    if (tp) {
      checks.push(compare('recon.gross', `Total payable outstanding (${monthLabel(m)})`, asNumber(getCell(working, tp.row, 2)), view.current.gross, ref(working, tp.row, 2)));
      if (view.previous) checks.push(compare('recon.grossPrev', 'Total payable outstanding (previous month)', asNumber(getCell(working, tp.row, 3)), view.previous.gross, ref(working, tp.row, 3)));
    }
    if (adv) {
      checks.push(compare('recon.adv', `Advances (${monthLabel(m)})`, asNumber(getCell(working, adv.row, 2)), -view.current.advances, ref(working, adv.row, 2)));
      if (view.previous) checks.push(compare('recon.advPrev', 'Advances (previous month)', asNumber(getCell(working, adv.row, 3)), -view.previous.advances, ref(working, adv.row, 3)));
    }
    if (tp && adv) {
      const exp = (asNumber(getCell(working, tp.row, 2)) ?? 0) + (asNumber(getCell(working, adv.row, 2)) ?? 0);
      checks.push(compare('recon.net', 'Payables net of advances', exp, view.current.net, 'AP Dashboards!M5'));
    }
    const bh = lbl('Aging Buckets');
    if (bh) {
      const cur = working.getRow(bh.row + 1), prev = working.getRow(bh.row + 2);
      let badC = 0, badP = 0, n = 0;
      for (let col = 2; col <= 20; col++) {
        const label = asText(getCell(working, bh.row, col));
        if (!label) break;
        n++;
        const b = view.buckets.find((x) => normKey(x.key) === normKey(label));
        if (Math.abs((asNumber(getCell(working, cur.number, col)) ?? 0) - (b?.current ?? 0)) > 0.05) badC++;
        if (Math.abs((asNumber(getCell(working, prev.number, col)) ?? 0) - (b?.previous ?? 0)) > 0.05) badP++;
      }
      checks.push({ id: 'recon.buckets', category: 'reconciliation', label: 'Day-wise buckets — current & previous month', status: badC || badP ? 'fail' : 'pass', source: ref(working, bh.row + 1, 2) + '…', detail: badC || badP ? `${badC} current / ${badP} previous bucket(s) differ` : `${n} buckets × 2 months agree.` });
    }
    const gh = lbl('Aging Buckets', (bh?.row ?? 0) + 1);
    if (gh) {
      let bad = 0;
      view.groups.forEach((g, i) => {
        if (Math.abs((asNumber(getCell(working, gh.row + 1, 2 + i)) ?? 0) - g.current) > 0.05) bad++;
      });
      checks.push({ id: 'recon.groups', category: 'reconciliation', label: 'Grouped aging (Up to 90 … 721+)', status: bad ? 'fail' : 'pass', source: ref(working, gh.row + 1, 2) + '…', detail: bad ? `${bad} group(s) differ` : '5 groups agree.' });
    }
    const vt = lbl('Vendor Type');
    if (vt) {
      let bad = 0, n = 0;
      for (let r = vt.row + 1; r <= vt.row + 10; r++) {
        const name = asText(getCell(working, r, 1));
        if (!name) break;
        n++;
        const exp = asNumber(getCell(working, r, 3)) ?? 0;
        const act = view.glSplit.find((g) => normKey(g.glText) === normKey(name))?.amount ?? 0;
        if (Math.abs(exp - act) > 0.05) bad++;
      }
      checks.push({ id: 'recon.gl', category: 'reconciliation', label: 'Category (G/L) split', status: bad ? 'fail' : 'pass', source: ref(working, vt.row + 1, 3) + '…', detail: bad ? `${bad} category total(s) differ` : `${n} categories agree.` });
    }
    const tt = lbl('Total OS Payables');
    const mh = lbl('Month');
    if (tt && mh) {
      let bad = 0, n = 0;
      for (let col = 2; col <= 60; col++) {
        const mk = asMonth(getCell(working, mh.row, col));
        if (!mk) continue;
        n++;
        const exp = asNumber(getCell(working, tt.row, col)) ?? 0;
        if (Math.abs(exp - (view.trend.find((x) => x.month === mk)?.total ?? 0)) > 0.05) bad++;
      }
      checks.push({ id: 'recon.trend', category: 'reconciliation', label: 'Month-on-month total outstanding series', status: bad ? 'fail' : 'pass', source: ref(working, tt.row, 2) + '…', detail: bad ? `${bad} of ${n} months differ` : `${n} months agree.` });
    }
    // Top-10: the workbook ranks distinct (vendor, amount) rows, not vendor totals.
    const t10 = lbl('Vendor Name');
    if (t10) {
      const wbNames: string[] = [];
      for (let r = t10.row + 1; r <= t10.row + 10; r++) wbNames.push(asText(getCell(working, r, 1)));
      const dup = wbNames.filter((n, i) => n && wbNames.indexOf(n) !== i);
      const ours = view.top10.map((x) => x.name);
      const same = wbNames.filter((n) => ours.includes(n)).length;
      checks.push({
        id: 'source.top10',
        category: 'source-issue',
        label: 'Top 10 vendors — workbook ranks bucket rows, not vendors',
        status: dup.length ? 'warn' : 'info',
        source: ref(working, t10.row + 1, 1) + ':B' + (t10.row + 10),
        expected: wbNames.filter(Boolean).length,
        actual: same,
        detail: dup.length
          ? `The workbook formula (SORT(UNIQUE(FILTER(name, value)))) lists ${dup.join(', ')} more than once because each aging-bucket line is ranked separately. The platform aggregates per vendor; ${same} of the workbook's names also appear in the platform's top 10.`
          : `The workbook ranks individual bucket lines; the platform ranks vendor totals. ${same} of 10 names coincide.`,
      });
    }
  }
  const dash = sheetByName(wb, 'AP Dashboards');
  if (dash) {
    const s10 = getCell(dash, 10, 19);
    if (typeof s10 === 'string' && /advances/i.test(s10)) {
      checks.push({ id: 'source.label', category: 'source-issue', label: 'Dashboard caption typo', status: 'info', source: ref(dash, 10, 19), detail: `Card under "Total Payable OS" (last month) is captioned "${s10}". The platform labels it "Total payable OS — last month".` });
    }
  }

  const headline = [
    { label: 'Payables (net of advances)', value: view.current.net, format: 'amount' as const, caption: `As at ${monthLabel(m, true)}` },
    { label: 'Over 90 days', value: view.current.over90, format: 'amount' as const, caption: `${((view.current.over90Share ?? 0) * 100).toFixed(1)}% of net payables` },
  ];
  return { data: ds, checks, rowCount: rows.length, periodLabel: `${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])}`, headline };
}
