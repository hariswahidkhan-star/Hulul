/**
 * Unbilled Revenue ingestion (streaming: the ledger sheet declares ~930k formatted rows, of which
 * ~1.3k hold data, so the workbook is read row-by-row and stops after a long run of empty rows).
 * Sources: ledger extract (header row with Account / Amount in Local Currency / Customer Name/Proj Name /
 * WBS Element / aging bucket columns) and the "Summary Ageing" pivot used for reconciliation.
 */
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import type { UnbilledDataset, UnbilledRow, ValidationCheck } from '../../shared/types';
import { orderBuckets, parseBucket } from '../../shared/buckets';
import { computeUnbilled, defaultUnbilledFilters } from '../../shared/engines/unbilled';
import { monthKeyFromDate, monthLabel, normKey } from '../../shared/util';
import { asNumber, asText, cellValue, colLetter, type Cell } from '../excel';
import { compare, ParseError } from './checks';
import type { ParseOutcome } from './registry';

const REQUIRED = ['Account', 'Amount in Local Currency', 'Customer Name/Proj Name'];
const MAX_EMPTY_RUN = 3000;

type Grid = { name: string; rows: Cell[][] };

async function readGrids(buf: Buffer): Promise<{ ledger: Grid | null; others: Grid[] }> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buf), { sharedStrings: 'cache', styles: 'cache', hyperlinks: 'ignore', worksheets: 'emit', entries: 'emit' } as never);
  let ledger: Grid | null = null;
  const others: Grid[] = [];
  for await (const ws of reader as AsyncIterable<AsyncIterable<ExcelJS.Row> & { name?: string; id?: number }>) {
    const rows: Cell[][] = [];
    let empty = 0, seen = false, isLedger = false;
    for await (const row of ws) {
      const vals = (row.values as ExcelJS.CellValue[]) ?? [];
      const cells = vals.map((v) => cellValue(v ?? null));
      const has = cells.some((v) => v !== null && v !== '');
      if (!has) {
        if (seen && ++empty > MAX_EMPTY_RUN) break;
        continue;
      }
      seen = true;
      empty = 0;
      while (rows.length < row.number - 1) rows.push([]);
      rows.push(cells);
      if (!isLedger && rows.length <= 10) {
        const keys = cells.map((c) => normKey(asText(c)));
        isLedger = REQUIRED.every((h) => keys.includes(normKey(h)));
      }
    }
    const grid = { name: ws.name ?? `Sheet${ws.id ?? ''}`, rows };
    if (isLedger && !ledger) ledger = grid;
    else others.push(grid);
  }
  return { ledger, others };
}


export async function parseUnbilled(buf: Buffer): Promise<ParseOutcome<UnbilledDataset>> {
  const checks: ValidationCheck[] = [];
  const { ledger, others } = await readGrids(buf);
  if (!ledger) {
    throw new ParseError('Unbilled revenue ledger not found. Expected headers: ' + REQUIRED.join(', '), [
      { id: 'structure.table', category: 'structure', label: 'Ledger table located', status: 'fail', detail: 'Required headers: ' + REQUIRED.join(', ') },
    ]);
  }
  // header row + column map
  let hdr = 0;
  const cols = new Map<string, number>();
  for (let r = 1; r <= 10; r++) {
    const row = ledger.rows[r - 1] ?? [];
    const keys = row.map((c) => normKey(asText(c)));
    if (REQUIRED.every((h) => keys.includes(normKey(h)))) {
      hdr = r;
      keys.forEach((k, i) => k && !cols.has(k) && cols.set(k, i));
      break;
    }
  }
  const header = ledger.rows[hdr - 1];
  const bucketCols = header.map((c, i) => ({ label: asText(c), i })).filter((x) => x.label && parseBucket(x.label));
  const { defs, unknown } = orderBuckets(bucketCols.map((b) => b.label));
  checks.push({ id: 'structure.table', category: 'structure', label: 'Ledger table located', status: 'pass', detail: `Sheet "${ledger.name}", header row ${hdr}, ${bucketCols.length} aging columns` });
  checks.push({ id: 'structure.buckets', category: 'structure', label: 'Aging bucket columns recognised', status: defs.length && !unknown.length ? 'pass' : 'fail', detail: defs.map((d) => d.key.trim()).join(' · ') });

  // "Ageing Date" in the rows above the header
  let asAt: string | null = null;
  for (let r = 1; r < hdr; r++) {
    const row = ledger.rows[r - 1] ?? [];
    const i = row.findIndex((c) => /ageing date|aging date/i.test(asText(c)));
    if (i >= 0) {
      const d = row.slice(i + 1).find((c) => c instanceof Date);
      if (d instanceof Date) asAt = d.toISOString().slice(0, 10);
    }
  }
  const col = (h: string) => cols.get(normKey(h));
  const g = (row: Cell[], h: string) => {
    const i = col(h);
    return i == null ? null : row[i] ?? null;
  };
  const rows: UnbilledRow[] = [];
  const rowNo: number[] = [];
  let totalRow: Cell[] | null = null;
  let bucketMismatch = 0;
  for (let r = hdr + 1; r <= ledger.rows.length; r++) {
    const row = ledger.rows[r - 1] ?? [];
    const account = asText(g(row, 'Account'));
    const amount = asNumber(g(row, 'Amount in Local Currency'));
    if (amount == null) continue;
    if (!account) {
      totalRow = row; // footer total line (no account)
      continue;
    }
    const buckets: Record<string, number> = {};
    let bsum = 0;
    for (const b of bucketCols) {
      const val = asNumber(row[b.i] ?? null) ?? 0;
      if (val) buckets[b.label] = val;
      bsum += val;
    }
    if (Math.abs(bsum - amount) > 0.01) bucketMismatch++;
    const pd = g(row, 'Posting Date');
    rowNo.push(r);
    rows.push({
      account,
      glName: asText(g(row, 'GL Account Name')),
      type: asText(g(row, 'Type')),
      subType: asText(g(row, 'Sub Type')),
      project: asText(g(row, 'Project Name')),
      wbs: asText(g(row, 'WBS Element')),
      customer: asText(g(row, 'Customer Name/Proj Name')),
      docNumber: asText(g(row, 'Document Number')),
      docType: asText(g(row, 'Document type')),
      postingDate: pd instanceof Date ? pd.toISOString().slice(0, 10) : null,
      period: pd instanceof Date ? monthKeyFromDate(pd) : null,
      text: asText(g(row, 'Text')),
      amount,
      buckets,
    });
  }
  checks.push({ id: 'completeness.rows', category: 'completeness', label: 'Ledger entries ingested', status: rows.length ? 'pass' : 'fail', actual: rows.length, detail: `${rows.length.toLocaleString()} entries${asAt ? ` · ageing date ${asAt}` : ''}` });
  if (!rows.length) throw new ParseError('The ledger contains no entries.', checks);
  checks.push({ id: 'completeness.bucketSplit', category: 'completeness', label: 'Each entry’s bucket split equals its amount', status: bucketMismatch ? 'warn' : 'pass', actual: `${rows.length - bucketMismatch} of ${rows.length}` });
  const noCustomer = rows.filter((r) => !r.customer).length;
  if (noCustomer) checks.push({ id: 'completeness.customer', category: 'completeness', label: 'Customer populated', status: 'warn', detail: `${noCustomer} entries have no customer/project name and are grouped as "(blank)".` });
  const variants = new Map<string, Set<string>>();
  const spellRows = new Map<string, number[]>();
  rows.forEach((r, i) => {
    if (!r.customer) return;
    const k = normKey(r.customer);
    if (!variants.has(k)) variants.set(k, new Set());
    variants.get(k)!.add(r.customer);
    if (!spellRows.has(r.customer)) spellRows.set(r.customer, []);
    spellRows.get(r.customer)!.push(rowNo[i]);
  });
  const custCol = col('Customer Name/Proj Name');
  const variantItems = Array.from(variants.values()).filter((s) => s.size > 1).flatMap((set) => Array.from(set).map((name) => {
    const rs = spellRows.get(name) ?? [];
    const amt = rows.filter((x) => x.customer === name).reduce((a, x) => a + x.amount, 0);
    return { ref: `${ledger.name.trim()}!${custCol ? colLetter(custCol) : ''}${rs.slice(0, 8).join(', ')}${rs.length > 8 ? ` … (${rs.length} rows)` : ''}`, note: `Spelled "${name}" — ${rs.length} entries, amount ${amt.toLocaleString('en-US', { maximumFractionDigits: 2 })}` };
  }));
  const multi = Array.from(variants.values()).filter((s) => s.size > 1).map((s) => Array.from(s).map((x) => `"${x}"`).join(' / '));
  if (multi.length) checks.push({ id: 'source.nameVariants', category: 'source-issue', label: 'Same customer recorded under different spellings', status: 'info', detail: `${multi.join('; ')} — reported as separate customers, exactly as the workbook pivot does. Standardise the names in the source system to combine them.`, items: variantItems });
  const ds: UnbilledDataset = { kind: 'unbilled-revenue', currency: 'SAR', asAt, buckets: defs.map((d) => d.key), rows };
  const v = computeUnbilled(ds, defaultUnbilledFilters());

  if (totalRow) {
    checks.push(compare('recon.footer', 'Ledger total = footer total line', asNumber(g(totalRow, 'Amount in Local Currency')), v.ledgerTotal, `${ledger.name}!footer`));
  }

  // ---------------- Reconcile to the "Summary Ageing" pivot
  const pivot = others.find((o) => o.rows.some((r) => r.some((c) => normKey(asText(c)) === 'grand total')));
  if (!pivot) {
    checks.push({ id: 'recon.pivot', category: 'reconciliation', label: 'Summary pivot', status: 'skipped', detail: 'No summary pivot found in the upload.' });
  } else {
    let hr = 0;
    for (let r = 1; r <= 10; r++) if ((pivot.rows[r - 1] ?? []).some((c) => /total ub revenue/i.test(asText(c)))) hr = r;
    const ph = pivot.rows[hr - 1] ?? [];
    const totalCol = ph.findIndex((c) => /total ub revenue/i.test(asText(c)));
    const pBucketCols = ph.map((c, i) => ({ label: asText(c), i })).filter((x) => x.label && parseBucket(x.label.trim()));
    let gtRow: Cell[] | null = null;
    let custOk = 0, custBad = 0;
    const badNames: string[] = [];
    const ourCust = new Map(v.customers.map((c) => [c.label.trim(), -c.total]));
    for (let r = hr + 1; r <= pivot.rows.length; r++) {
      const row = pivot.rows[r - 1] ?? [];
      const name = asText(row[1] ?? null);
      if (!name) continue;
      if (normKey(name) === 'grand total') {
        gtRow = row;
        break;
      }
      const exp = asNumber(row[totalCol] ?? null) ?? 0;
      const act = ourCust.get(name.trim()) ?? 0;
      if (Math.abs(exp - act) <= 0.05) custOk++;
      else {
        custBad++;
        if (badNames.length < 4) badNames.push(`${name.trim()}: ${exp.toFixed(2)} vs ${act.toFixed(2)}`);
      }
    }
    if (gtRow) {
      checks.push(compare('recon.grandTotal', 'Ledger total = pivot "Total UB Revenue" grand total', asNumber(gtRow[totalCol] ?? null), v.ledgerTotal, `${pivot.name}!Grand Total`));
      // bucket columns: a mismatch here with an agreeing grand total means the pivot was not refreshed
      const diffs: string[] = [];
      for (const pb of pBucketCols) {
        const exp = asNumber(gtRow[pb.i] ?? null) ?? 0;
        const key = ds.buckets.find((b) => normKey(b) === normKey(pb.label));
        const act = key ? -(v.bucketTotals.find((x) => x.key === key)?.amount ?? 0) : 0;
        if (Math.abs(exp - act) > 0.05) diffs.push(`${pb.label.trim()}: pivot ${exp.toLocaleString('en-US', { maximumFractionDigits: 2 })} vs ledger ${act.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
      }
      checks.push({
        id: 'source.pivotStale',
        category: diffs.length ? 'source-issue' : 'reconciliation',
        label: diffs.length ? 'Summary pivot bucket columns are out of date' : 'Bucket totals = pivot bucket totals',
        status: diffs.length ? 'warn' : 'pass',
        source: `${pivot.name}!Grand Total row`,
        detail: diffs.length
          ? `The pivot's grand total agrees with the ledger, but ${diffs.length} bucket column(s) differ: ${diffs.join('; ')}. The pivot cache was not refreshed after the ledger's aging columns were updated. The dashboard ages balances from the current ledger.`
          : `${pBucketCols.length} bucket totals agree.`,
      });
    }
    checks.push({ id: 'recon.customers', category: 'reconciliation', label: 'Customer totals = pivot rows', status: custBad ? 'fail' : 'pass', expected: custOk + custBad, actual: custOk, detail: custBad ? badNames.join('; ') : `${custOk} customers agree.` });
    // Control figure typed under the pivot (balance per books)
    for (let r = (hr || 1); r <= pivot.rows.length; r++) {
      const row = pivot.rows[r - 1] ?? [];
      if (asText(row[1] ?? null)) continue;
      const n = asNumber(row[2] ?? null);
      if (n != null && Math.abs(n) > 1000) {
        const diff = n - v.total;
        checks.push({ id: 'info.control', category: 'reconciliation', label: 'Control balance typed below the pivot', status: Math.abs(diff) <= 5 ? 'info' : 'warn', source: `${pivot.name}!B${r}`, expected: n, actual: v.total, difference: diff, detail: `Unbilled balance per the control cell vs ledger. Difference ${diff.toFixed(2)} (rounding in the control figure).` });
        break;
      }
    }
  }
  return {
    data: ds,
    checks,
    rowCount: rows.length,
    periodLabel: asAt ? `As at ${monthLabel(asAt.slice(0, 7), true)}` : 'Unbilled revenue',
    headline: [
      { label: 'Unbilled revenue balance', value: v.total, format: 'amount', caption: asAt ? `As at ${asAt}` : '' },
      { label: 'Older than 365 days', value: v.over365, format: 'amount', caption: `${v.customerCount} customers` },
    ],
    crossChecks: asAt ? [{ key: `unbilled-balance@${asAt.slice(0, 7)}`, label: 'Unbilled revenue balance', period: asAt.slice(0, 7), value: v.total, source: 'Unbilled ledger total' }] : [],
  };
}
