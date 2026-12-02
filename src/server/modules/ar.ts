/**
 * AR Aging ingestion + reconciliation.
 * Sources inside the workbook:
 *  1. AR aging extract: Customer, Name 1, Branch, General Ledger Account, G/L Acct Long Text,
 *     Special G/L Ind., Total Grand, Customer Type, Customer Type 1 Desctiption, Payment Terms,
 *     Month, Aging Buckets, Receivables, Rec. Type
 *  2. Retention table: Customer, Name in English, ..., Total Grand, <13 bucket columns>, Month, Type
 */
import type { Book } from '../excel';
import type { ArDataset, ArRow, RetentionRow, ValidationCheck } from '../../shared/types';
import { orderBuckets } from '../../shared/buckets';
import { computeAr, defaultArFilters } from '../../shared/engines/ar';
import { previousSnapshot } from '../../shared/engines/ap';
import { monthLabel, normKey, prevMonth } from '../../shared/util';
import { asMonth, asNumber, asText, findLabel, findTable, getCell, ref, sheetByName } from '../excel';
import { compare, ParseError } from './checks';
import type { ParseOutcome } from './registry';

const H = {
  customer: 'Customer',
  name: 'Name 1',
  branch: 'Branch Name',
  gl: 'General Ledger Account',
  glText: 'G/L Acct Long Text',
  specialGl: 'Special G/L Ind.',
  totalGrand: 'Total Grand',
  custType: 'Customer Type',
  custTypeDesc: 'Customer Type 1 Desctiption',
  paymentTerms: 'Payment Terms',
  month: 'Month',
  bucket: 'Aging Buckets',
  value: 'Receivables',
  recType: 'Rec. Type',
};
const REQUIRED = [H.customer, H.name, H.gl, H.glText, H.totalGrand, H.custTypeDesc, H.month, H.bucket, H.value];

export function parseAr(wb: Book): ParseOutcome<ArDataset> {
  const checks: ValidationCheck[] = [];
  const t = findTable(wb, REQUIRED);
  if (!t) {
    throw new ParseError('AR aging source table not found. Expected headers: ' + REQUIRED.join(', '), [
      { id: 'structure.table', category: 'structure', label: 'AR source table located', status: 'fail', detail: 'Required headers: ' + REQUIRED.join(', ') },
    ]);
  }
  const col = (h: string) => t.cols.get(normKey(h));
  const get = (r: number, h: string) => {
    const c = col(h);
    return c ? getCell(t.ws, r, c) : null;
  };
  checks.push({ id: 'structure.table', category: 'structure', label: 'AR source table located', status: 'pass', detail: `Sheet "${t.ws.name.trim()}", header row ${t.headerRow}, rows ${t.headerRow + 1}–${t.lastRow}` });

  const rows: ArRow[] = [];
  const blankTypeRefs: { ref: string; note: string }[] = [];
  let incomplete = 0;
  for (let r = t.headerRow + 1; r <= t.lastRow; r++) {
    const customer = asText(get(r, H.customer));
    const month = asMonth(get(r, H.month));
    const value = asNumber(get(r, H.value));
    const bucket = asText(get(r, H.bucket));
    if (!customer && value == null) continue;
    if (!customer || !month || value == null || !bucket) {
      incomplete++;
      continue;
    }
    if (!asText(get(r, H.custTypeDesc)) && blankTypeRefs.length < 60) blankTypeRefs.push({ ref: `${t.ws.name.trim()}!row ${r}`, note: `${customer} ${asText(get(r, H.name))} · ${month} · ${bucket} · ${value.toFixed(2)} — "${H.custTypeDesc}" is blank` });
    rows.push({
      customer,
      name: asText(get(r, H.name)),
      branch: asText(get(r, H.branch)),
      gl: asText(get(r, H.gl)),
      glText: asText(get(r, H.glText)),
      specialGl: asText(get(r, H.specialGl)),
      totalGrand: asNumber(get(r, H.totalGrand)) ?? 0,
      custType: asText(get(r, H.custType)),
      custTypeDesc: asText(get(r, H.custTypeDesc)),
      paymentTerms: asText(get(r, H.paymentTerms)),
      month,
      bucket,
      value,
      recType: asText(get(r, H.recType)) || 'O/S Receivable',
    });
  }
  checks.push({ id: 'completeness.rows', category: 'completeness', label: 'Rows with all required fields', status: incomplete ? 'warn' : 'pass', actual: rows.length, detail: incomplete ? `${incomplete} incomplete row(s) excluded` : `${rows.length.toLocaleString()} rows ingested` });
  if (!rows.length) throw new ParseError('The AR source table contains no data rows.', checks);

  const { defs, unknown } = orderBuckets(rows.map((r) => r.bucket));
  checks.push({ id: 'structure.buckets', category: 'structure', label: 'Aging buckets recognised', status: unknown.length ? 'fail' : 'pass', actual: defs.length, detail: unknown.length ? `Unrecognised: ${unknown.join(', ')}` : defs.map((d) => d.key).join(' · ') });
  const blankType = rows.filter((r) => !r.custTypeDesc);
  checks.push({
    id: 'completeness.custType',
    category: 'completeness',
    label: 'Customer type populated',
    status: blankType.length ? 'info' : 'pass',
    actual: `${rows.length - blankType.length} of ${rows.length} rows`,
    detail: blankType.length ? `${blankType.length} row(s) (${Array.from(new Set(blankType.map((r) => r.name))).slice(0, 3).join(', ')}) have no customer type; shown as "Unclassified".` : undefined,
    items: blankType.length ? blankTypeRefs : undefined,
  });

  const months = Array.from(new Set(rows.map((r) => r.month))).sort();

  // ---------- Retention table
  const retention: RetentionRow[] = [];
  const rt = findTable(wb, ['Customer', 'Name in English', 'Total Grand', 'Month', 'Type', ...defs.map((d) => d.key)]);
  if (rt) {
    const rc = (h: string) => rt.cols.get(normKey(h));
    const g = (r: number, h: string) => {
      const c = rc(h);
      return c ? getCell(rt.ws, r, c) : null;
    };
    let diffRows = 0;
    let maxDiff = 0;
    const gapRefs: { ref: string; note: string }[] = [];
    for (let r = rt.headerRow + 1; r <= rt.lastRow; r++) {
      const customer = asText(g(r, 'Customer'));
      const month = asMonth(g(r, 'Month'));
      const total = asNumber(g(r, 'Total Grand'));
      if (!customer || !month || total == null) continue;
      const buckets: Record<string, number> = {};
      let s = 0;
      for (const d of defs) {
        const v = asNumber(g(r, d.key)) ?? 0;
        if (v) buckets[d.key] = v;
        s += v;
      }
      if (Math.abs(s - total) > 0.05) {
        diffRows++;
        maxDiff = Math.max(maxDiff, Math.abs(s - total));
        if (gapRefs.length < 60) gapRefs.push({ ref: `${rt.ws.name.trim()}!row ${r}`, note: `${customer} ${asText(g(r, 'Name in English'))} · ${month}: buckets sum ${s.toFixed(2)} vs Total Grand ${total.toFixed(2)} (gap ${(total - s).toFixed(2)})` });
      }
      retention.push({
        customer,
        name: asText(g(r, 'Name in English')),
        nameAr: asText(g(r, 'Name in  Arabic')) || asText(g(r, 'Name in Arabic')),
        gl: asText(g(r, 'General Ledger Account')),
        glText: asText(g(r, 'G/L Acct Long Text')),
        custTypeDesc: asText(g(r, 'Customer Type 1 Desctiption')),
        month,
        total,
        buckets,
      });
    }
    checks.push({ id: 'structure.retention', category: 'structure', label: 'Retention table located', status: 'pass', detail: `Sheet "${rt.ws.name.trim()}", ${retention.length} rows, ${new Set(retention.map((r) => r.month)).size} months` });
    checks.push({ id: 'completeness.retentionBuckets', category: 'completeness', label: 'Retention bucket columns add up to Total Grand', status: diffRows ? 'warn' : 'pass', actual: `${retention.length - diffRows} of ${retention.length}`, detail: diffRows ? `${diffRows} row(s) where the bucket columns do not sum to Total Grand (largest gap ${maxDiff.toFixed(2)}; the workbook's own "Column1" check column shows the same). Retention totals use Total Grand, as the workbook does.` : undefined, items: diffRows ? gapRefs : undefined });
    const missing = months.filter((m) => !retention.some((r) => r.month === m));
    if (missing.length) checks.push({ id: 'completeness.retentionMonths', category: 'completeness', label: 'Retention available for every AR month', status: 'warn', detail: 'No retention rows for: ' + missing.map((m) => monthLabel(m)).join(', ') });
  } else {
    checks.push({ id: 'structure.retention', category: 'structure', label: 'Retention table located', status: 'warn', detail: 'No retention table found — retention will show as zero.' });
  }

  const ds: ArDataset = { kind: 'ar-aging', currency: 'SAR', months, buckets: defs.map((d) => d.key), rows, retention, workbookMonth: null };

  // ---------- Reconciliation
  const w = sheetByName(wb, 'AR Dashboards Working');
  if (!w) {
    checks.push({ id: 'recon.working', category: 'reconciliation', label: 'AR Dashboards Working', status: 'skipped', detail: 'Sheet not present in upload.' });
    return { data: ds, checks, rowCount: rows.length, periodLabel: `${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])}`, headline: arHeadline(ds, months[months.length - 1]) };
  }
  ds.workbookMonth = asMonth(getCell(w, 2, 2));
  const m = ds.workbookMonth && months.includes(ds.workbookMonth) ? ds.workbookMonth : months[months.length - 1];
  const view = computeAr(ds, { ...defaultArFilters(ds), month: m, compareMonth: previousSnapshot(months, m) });
  const lbl = (text: string, from = 1) => findLabel(w, text, { col: 1, fromRow: from });

  const tr = lbl('Total Receivable');
  if (tr) {
    checks.push(compare('recon.total', `Receivable incl. retention (${monthLabel(m)})`, asNumber(getCell(w, tr.row, 2)), view.current.total, ref(w, tr.row, 2)));
    if (view.previous) checks.push(compare('recon.totalPrev', `Receivable incl. retention (${monthLabel(prevMonth(m))})`, asNumber(getCell(w, tr.row, 3)), view.previous.total, ref(w, tr.row, 3)));
  }
  const ra = lbl('Retention Amount');
  if (ra) {
    checks.push(compare('recon.retention', `Retention (${monthLabel(m)})`, asNumber(getCell(w, ra.row, 2)), view.current.retention, ref(w, ra.row, 2)));
    if (view.previous) checks.push(compare('recon.retentionPrev', 'Retention (previous month)', asNumber(getCell(w, ra.row, 3)), view.previous.retention, ref(w, ra.row, 3)));
  }
  if (tr && ra) {
    const exp = (asNumber(getCell(w, tr.row, 2)) ?? 0) - (asNumber(getCell(w, ra.row, 2)) ?? 0);
    checks.push(compare('recon.net', 'Receivable net of retention', exp, view.current.net, 'AR Dashboards!R6'));
  }
  const tt = lbl('Total OS Receivable');
  const mh = lbl('Month');
  if (tt && mh) {
    let bad = 0, n = 0;
    for (let c = 2; c <= 80; c++) {
      const mk = asMonth(getCell(w, mh.row, c));
      if (!mk) continue;
      n++;
      if (Math.abs((asNumber(getCell(w, tt.row, c)) ?? 0) - (view.trend.find((x) => x.month === mk)?.total ?? 0)) > 0.05) bad++;
    }
    checks.push({ id: 'recon.trend', category: 'reconciliation', label: 'Month-on-month total outstanding series', status: bad ? 'fail' : 'pass', source: ref(w, tt.row, 2) + '…', detail: bad ? `${bad} of ${n} months differ` : `${n} months agree.` });
  }
  const bh = lbl('Aging Buckets');
  if (bh) {
    let badC = 0, badP = 0, n = 0;
    for (let c = 2; c <= 30; c++) {
      const label = asText(getCell(w, bh.row, c));
      if (!label) break;
      n++;
      const b = view.buckets.find((x) => normKey(x.key) === normKey(label));
      if (Math.abs((asNumber(getCell(w, bh.row + 1, c)) ?? 0) - (b?.current ?? 0)) > 0.05) badC++;
      if (Math.abs((asNumber(getCell(w, bh.row + 2, c)) ?? 0) - (b?.previous ?? 0)) > 0.05) badP++;
    }
    checks.push({ id: 'recon.buckets', category: 'reconciliation', label: 'Day-wise buckets — current & previous month', status: badC || badP ? 'fail' : 'pass', source: ref(w, bh.row + 1, 2) + '…', detail: badC || badP ? `${badC} current / ${badP} previous bucket(s) differ` : `${n} buckets × 2 months agree.` });
    const gh = lbl('Aging Buckets', bh.row + 1);
    if (gh) {
      let bad = 0;
      view.groups.forEach((g, i) => {
        if (Math.abs((asNumber(getCell(w, gh.row + 1, 2 + i)) ?? 0) - g.current) > 0.05) bad++;
        if (Math.abs((asNumber(getCell(w, gh.row + 2, 2 + i)) ?? 0) - g.previous) > 0.05) bad++;
      });
      checks.push({ id: 'recon.groups', category: 'reconciliation', label: 'Grouped aging (Up to 90 … 360+)', status: bad ? 'fail' : 'pass', source: ref(w, gh.row + 1, 2) + '…', detail: bad ? `${bad} value(s) differ` : '5 groups × 2 months agree.' });
      // Retention aging block — workbook returns 0 because of month-key mismatch.
      const rh = lbl('Aging Buckets', gh.row + 1);
      if (rh) {
        let wbSum = 0;
        for (let c = 2; c <= 14; c++) wbSum += asNumber(getCell(w, rh.row + 1, c)) ?? 0;
        const ours = view.buckets.reduce((a, b) => a + b.retention, 0);
        checks.push({
          id: 'source.retentionAging',
          category: 'source-issue',
          label: 'Retention aging block in workbook returns zero',
          status: Math.abs(wbSum - ours) > 0.05 ? 'warn' : 'pass',
          source: ref(w, rh.row + 1, 2) + '…',
          expected: wbSum,
          actual: ours,
          detail:
            Math.abs(wbSum - ours) > 0.05
              ? `The workbook looks up retention by the 1st of the month (EOMONTH(B2,-1)+1) but the retention table stores ${monthLabel(m)} as a month-end date, so every bucket returns 0. The platform matches by month and shows ${ours.toFixed(2)} of aged retention, equal to the retention total.`
              : 'Retention aging agrees.',
        });
      }
    }
  }
  const ct = lbl('Customer Type');
  if (ct) {
    let bad = 0, n = 0;
    const excluded: string[] = [];
    for (let r = ct.row + 1; r <= ct.row + 12; r++) {
      const label = asText(getCell(w, r, 1));
      const exp = asNumber(getCell(w, r, 3));
      if (exp == null) break;
      n++;
      const act = view.typeSplit.find((x) => normKey(x.type) === normKey(label || 'Unclassified'))?.amount ?? 0;
      if (Math.abs(exp - act) > 0.05) bad++;
    }
    // The pie chart series covers C73:C78 — any type below that row is omitted from the chart.
    for (let r = ct.row + 7; r <= ct.row + 12; r++) {
      const label = asText(getCell(w, r, 1));
      if (label) excluded.push(`${label} (${(asNumber(getCell(w, r, 3)) ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })})`);
    }
    checks.push({ id: 'recon.custType', category: 'reconciliation', label: 'Customer type split', status: bad ? 'fail' : 'pass', source: ref(w, ct.row + 1, 3) + '…', detail: bad ? `${bad} type(s) differ` : `${n} customer types agree.` });
    if (excluded.length) {
      checks.push({ id: 'source.piRange', category: 'source-issue', label: 'Customer-type pie chart omits a category', status: 'warn', source: `${w.name}!C${ct.row + 1}:C${ct.row + 6}`, detail: `The workbook's pie chart series stops at row ${ct.row + 6}, so ${excluded.join(', ')} is not shown. The platform includes every customer type.` });
    }
  }
  const tc = lbl('Client Name');
  if (tc) {
    let bad = 0, n = 0;
    for (let r = tc.row + 1; r <= tc.row + 10; r++) {
      const name = asText(getCell(w, r, 1));
      const exp = asNumber(getCell(w, r, 2));
      if (!name || exp == null) continue;
      n++;
      const ours = view.top10[r - tc.row - 1];
      if (!ours || Math.abs(ours.amount - exp) > 0.05) bad++;
    }
    const other = asNumber(getCell(w, tc.row + 11, 2));
    checks.push({ id: 'recon.top10', category: 'reconciliation', label: 'Top 10 customers (rank and amount)', status: bad ? 'fail' : 'pass', source: ref(w, tc.row + 1, 1) + '…', detail: bad ? `${bad} of ${n} positions differ` : `${n} positions agree.` });
    checks.push(compare('recon.other', 'Top 10 — "Other" balance', other, view.otherAmount, ref(w, tc.row + 11, 2)));
  }

  return { data: ds, checks, rowCount: rows.length + retention.length, periodLabel: `${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])}`, headline: arHeadline(ds, m) };
}

function arHeadline(ds: ArDataset, m: string) {
  const v = computeAr(ds, { ...defaultArFilters(ds), month: m, compareMonth: previousSnapshot(ds.months, m) });
  return [
    { label: 'Receivable (incl. retention)', value: v.current.total, format: 'amount' as const, caption: `As at ${monthLabel(m, true)}` },
    { label: 'Net of retention', value: v.current.net, format: 'amount' as const, caption: `Retention ${(v.current.retention / 1e6).toFixed(2)}M` },
  ];
}
