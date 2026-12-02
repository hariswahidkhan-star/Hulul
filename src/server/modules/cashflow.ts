/**
 * Cash Flow ingestion + reconciliation ("V.3 Cash Flow" workbook).
 * Sources: "DB - CF 4 CEO" statement (label-driven: Details/Opening/Net/Closing rows, Receipts and
 * Payments sections, month header row, Actual/Forecast row), the receipts and payments ledgers,
 * the bank position block, the current-month collection and payment pipelines and the unbilled /
 * expected billing & collection schedule.
 */
import type { Book, Sheet } from '../excel';
import type { CashFlowDataset, CashLine, CashTx, ValidationCheck } from '../../shared/types';
import { ledgerSum } from '../../shared/engines/cashflow';
import { monthLabel, normKey, type MonthKey } from '../../shared/util';
import { asMonth, asNumber, asText, cellValue, findLabel, findTable, getCell, ref, sheetByName } from '../excel';
import { compare, ParseError } from './checks';
import type { ParseOutcome } from './registry';

const formulaOf = (ws: Sheet, r: number, c: number): string => ws.getRow(r).getCell(c).formula ?? '';
const dateIso = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : asText(v as never));

export function parseCashFlow(wb: Book): ParseOutcome<CashFlowDataset> {
  const checks: ValidationCheck[] = [];
  const db = sheetByName(wb, 'DB - CF 4 CEO') ?? wb.worksheets.find((w) => findLabel(w, 'Cummulative Net Cash Flow', { col: 2, toRow: 40 }));
  if (!db) throw new ParseError('Cash-flow statement sheet ("DB - CF 4 CEO") not found.', [{ id: 'structure.sheet', category: 'structure', label: 'Statement sheet located', status: 'fail' }]);

  const L = (label: string, from = 1, to?: number) => findLabel(db, label, { col: 2, fromRow: from, toRow: to });
  const opening = L('Opening'), net = L('Net Cash Flow'), closing = L('Closing'), details = L('Details');
  const recHead = L('Receipts'), payHead = L('Payments');
  if (!opening || !closing || !net || !recHead || !payHead || !details) throw new ParseError('Statement rows (Details, Opening, Net Cash Flow, Closing, Receipts, Payments) not found.', checks);
  // Month header row: first row below "Details" with dates in C..
  const monthRow = details.row + 1;
  const cols: number[] = [];
  const months: MonthKey[] = [];
  for (let c = 3; c <= 20; c++) {
    const mk = asMonth(getCell(db, monthRow, c));
    if (!mk) break;
    cols.push(c);
    months.push(mk);
  }
  const status = cols.map((c) => (/forecast/i.test(asText(getCell(db, details.row, c))) ? 'Forecast' : 'Actual')) as ('Actual' | 'Forecast')[];
  const series = (r: number) => cols.map((c) => asNumber(getCell(db, r, c)));
  const totalRow = (from: number) => L('Total', from + 1)!;
  const recTotal = totalRow(recHead.row), payTotal = totalRow(payHead.row);
  const lines = (from: number, to: number): { line: CashLine; row: number }[] => {
    const out: { line: CashLine; row: number }[] = [];
    for (let r = from + 1; r < to; r++) {
      const label = asText(getCell(db, r, 2));
      if (!label || /^(actual|foreacast|forecast)$/i.test(label.trim())) continue;
      const values = series(r);
      if (values.every((x) => !x)) continue;
      out.push({ line: { label: label.trim(), values }, row: r });
    }
    return out;
  };
  const rec = lines(recHead.row, recTotal.row), pay = lines(payHead.row, payTotal.row);
  checks.push({ id: 'structure.statement', category: 'structure', label: 'Cash-flow statement read', status: 'pass', detail: `${months.length} months (${monthLabel(months[0])}–${monthLabel(months[months.length - 1])}; ${status.filter((s) => s === 'Actual').length} actual, ${status.filter((s) => s === 'Forecast').length} forecast), ${rec.length} receipt and ${pay.length} payment lines` });

  // ---------------- Ledgers
  const transactions: CashTx[] = [];
  const rt = findTable(wb, ['Recipt Type', 'Amount in Doc. Curr.', 'Month']);
  if (rt) {
    const c = (h: string) => rt.cols.get(normKey(h));
    for (let r = rt.headerRow + 1; r <= rt.lastRow; r++) {
      const amt = asNumber(getCell(rt.ws, r, c('Amount in Doc. Curr.')!));
      const month = asMonth(getCell(rt.ws, r, c('Month')!));
      const cat = asText(getCell(rt.ws, r, c('Recipt Type')!));
      if (amt == null || !month || !cat) continue;
      transactions.push({
        kind: 'receipt', category: cat.trim(), month, amount: -amt,
        date: dateIso(cellValue(rt.ws.getRow(r).getCell(c('Posting Date') ?? 0).value)) || null,
        counterparty: asText(getCell(rt.ws, r, c('Customer Name') ?? 0)),
        docNumber: asText(getCell(rt.ws, r, c('Document Number') ?? 0)),
        docType: asText(getCell(rt.ws, r, c('Document type') ?? 0)),
        text: asText(getCell(rt.ws, r, c('GL Account Name') ?? 0)),
      });
    }
  }
  const pt = findTable(wb, ['Category', 'Amount in Local Currency', 'Month', 'Vendor Name']);
  if (pt) {
    const c = (h: string) => pt.cols.get(normKey(h));
    for (let r = pt.headerRow + 1; r <= pt.lastRow; r++) {
      const amt = asNumber(getCell(pt.ws, r, c('Amount in Local Currency')!));
      const month = asMonth(getCell(pt.ws, r, c('Month')!));
      const cat = asText(getCell(pt.ws, r, c('Category')!));
      if (amt == null || !month || !cat) continue;
      transactions.push({
        kind: 'payment', category: cat.trim(), month, amount: -amt,
        date: dateIso(cellValue(pt.ws.getRow(r).getCell(c('Posting Date') ?? 0).value)) || null,
        counterparty: asText(getCell(pt.ws, r, c('Vendor Name') ?? 0)) || asText(getCell(pt.ws, r, c('Text') ?? 0)),
        docNumber: asText(getCell(pt.ws, r, c('Document Number') ?? 0)),
        docType: asText(getCell(pt.ws, r, c('Document type') ?? 0)),
        text: asText(getCell(pt.ws, r, c('Text') ?? 0)),
      });
    }
  }
  checks.push({
    id: 'structure.ledgers', category: 'structure', label: 'Receipts and payments ledgers read', status: rt && pt ? 'pass' : 'warn',
    detail: `${transactions.filter((t) => t.kind === 'receipt').length} receipts${rt ? ` ("${rt.ws.name.trim()}")` : ' (not found)'}, ${transactions.filter((t) => t.kind === 'payment').length} payments${pt ? ` ("${pt.ws.name.trim()}")` : ' (not found)'}`,
  });

  // ---------------- Internal arithmetic of the statement
  const op = series(opening.row), cl = series(closing.row), nt = series(net.row), rtot = series(recTotal.row), ptot = series(payTotal.row);
  let arith = 0, cont = 0;
  const notes: string[] = [];
  months.forEach((m, i) => {
    const rs = rec.reduce((a, l) => a + (l.line.values[i] ?? 0), 0);
    const ps = pay.reduce((a, l) => a + (l.line.values[i] ?? 0), 0);
    const bad = [Math.abs(rs - (rtot[i] ?? 0)) > 0.05 && 'receipts total', Math.abs(ps - (ptot[i] ?? 0)) > 0.05 && 'payments total', Math.abs((rtot[i] ?? 0) - (ptot[i] ?? 0) - (nt[i] ?? 0)) > 0.05 && 'net', Math.abs((op[i] ?? 0) + (nt[i] ?? 0) - (cl[i] ?? 0)) > 0.05 && 'closing'].filter(Boolean);
    if (bad.length) {
      arith++;
      notes.push(`${monthLabel(m)}: ${bad.join(', ')}`);
    }
    if (i > 0 && Math.abs((op[i] ?? 0) - (cl[i - 1] ?? 0)) > 0.05) cont++;
  });
  checks.push({ id: 'recon.arithmetic', category: 'reconciliation', label: 'Lines add to totals; net = receipts − payments; closing = opening + net', status: arith ? 'fail' : 'pass', detail: arith ? notes.join('; ') : `${months.length} months × 4 identities agree.` });
  checks.push({ id: 'recon.continuity', category: 'reconciliation', label: 'Each month opens at the prior month’s closing balance', status: cont ? 'fail' : 'pass', detail: cont ? `${cont} month(s) break continuity` : `${months.length - 1} month links agree.` });

  // ---------------- Actual cells sourced from the ledgers (SUMIFS) vs transactions
  let n = 0, bad = 0, nonLedger = 0;
  const badNotes: string[] = [];
  for (const [kind, list] of [['receipt', rec], ['payment', pay]] as const) {
    for (const { line, row } of list) {
      cols.forEach((c, i) => {
        const f = formulaOf(db, row, c);
        if (!/SUMIFS/i.test(f)) {
          if (line.values[i]) nonLedger++;
          return;
        }
        n++;
        const exp = line.values[i] ?? 0;
        const act = ledgerSum(transactions, kind, line.label, months[i]);
        if (Math.abs(exp - act) > 0.05) {
          bad++;
          if (badNotes.length < 5) badNotes.push(`${line.label} ${monthLabel(months[i])}: ${exp.toFixed(2)} vs ${act.toFixed(2)}`);
        }
      });
    }
  }
  checks.push({ id: 'recon.ledgers', category: 'reconciliation', label: 'Actual lines = receipts / payments ledgers (SUMIFS by category and month)', status: bad ? 'fail' : n ? 'pass' : 'skipped', expected: n, actual: n - bad, detail: bad ? badNotes.join('; ') : `${n} ledger-sourced cells agree.` });
  if (nonLedger) checks.push({ id: 'info.nonLedger', category: 'source-issue', label: 'Some statement cells are typed in or come from pipeline blocks', status: 'info', detail: `${nonLedger} non-zero cells are not ledger SUMIFS (e.g. the current month from the collection/payment pipelines, forecast months from the forecast blocks, and typed adjustments). They are carried as evaluated by the workbook.` });
  const dupHardcode = (() => {
    const out: string[] = [];
    const items: { ref: string; note: string }[] = [];
    for (const { line, row } of [...rec, ...pay]) cols.forEach((c, i) => {
      const f = formulaOf(db, row, c);
      if (/\*0\b/.test(f)) {
        out.push(`${line.label} ${monthLabel(months[i])} (${ref(db, row, c)} = ${f})`);
        items.push({ ref: ref(db, row, c), note: `${line.label}, ${monthLabel(months[i])}: formula =${f.replace(/^=/, '')}` });
      }
    });
    return { out, items };
  })();
  if (dupHardcode.out.length) checks.push({ id: 'source.zeroed', category: 'source-issue', label: 'Cells multiplied by zero', status: 'warn', detail: `${dupHardcode.out.join('; ')} — a value is neutralised with "*0". Confirm this is intended.`, items: dupHardcode.items });

  // ---------------- Bank position block
  let bank: CashFlowDataset['bank'] = null;
  const bp = findLabel(db, 'Particulars', { toRow: 10, maxCol: 30 });
  if (bp) {
    const items: { label: string; amount: number | null; balance: number | null }[] = [];
    for (let r = bp.row + 1; r <= bp.row + 16; r++) {
      const label = asText(getCell(db, r, bp.col));
      if (!label) continue;
      items.push({ label, amount: asNumber(getCell(db, r, bp.col + 1)), balance: asNumber(getCell(db, r, bp.col + 2)) });
    }
    bank = { title: asText(getCell(db, bp.row - 1, bp.col)) || 'Bank position', items };
    const ob = items.find((x) => /opening/i.test(x.label))?.balance;
    const tp = items.find((x) => /total payments/i.test(x.label))?.balance;
    const trc = items.find((x) => /total receipts/i.test(x.label))?.balance ?? 0;
    const c1 = items.find((x) => /closing balance.*1/i.test(x.label))?.balance;
    if (ob != null && tp != null && c1 != null) {
      checks.push(compare('recon.bank', 'Bank position: opening + receipts − payments = closing balance 1', c1, ob + trc - tp, ref(db, bp.row, bp.col)));
      const fIdx = status.indexOf('Forecast');
      if (fIdx >= 0) {
        const diff = (op[fIdx] ?? 0) - c1;
        const opRef = ref(db, opening.row, cols[fIdx]);
        checks.push({ items: Math.abs(diff) > 0.05 ? [{ ref: ref(db, bp.row, bp.col), note: `Bank position block — "Closing balance 1" = ${c1.toFixed(2)}` }, { ref: opRef, note: `Statement opening balance for ${monthLabel(months[fIdx])} = ${(op[fIdx] ?? 0).toFixed(2)}` }] : undefined, id: 'source.bankVsStatement', category: Math.abs(diff) > 0.05 ? 'source-issue' : 'reconciliation', label: `Bank closing balance vs statement opening for ${monthLabel(months[fIdx])}`, status: Math.abs(diff) > 0.05 ? 'info' : 'pass', expected: c1, actual: op[fIdx], difference: diff, detail: Math.abs(diff) > 0.05 ? `Differs by ${diff.toFixed(2)} (the workbook shows this check next to the bank block).` : 'Agree.' });
      }
    }
  }

  // ---------------- Current-month collections pipeline
  let collections: CashFlowDataset['collections'] = null;
  const cm = findLabel(db, 'Customer Name', { maxCol: 30, toRow: 40 });
  if (cm) {
    const hdr = cm.row;
    const colOf = (re: RegExp) => {
      for (let c = cm.col; c <= cm.col + 10; c++) if (re.test(asText(getCell(db, hdr, c)))) return c;
      return 0;
    };
    const cProj = colOf(/project/i), cDate = colOf(/expected date/i), cRec = colOf(/received/i), cFc = colOf(/forecast/i), cTot = colOf(/^total$/i), cCom = colOf(/comment/i);
    const rows: NonNullable<CashFlowDataset['collections']>['rows'] = [];
    let r = hdr + 1;
    for (; r < hdr + 60; r++) {
      const name = asText(getCell(db, r, cm.col));
      if (/^total$/i.test(asText(getCell(db, r, cm.col - 1)))) break;
      if (!name) continue;
      rows.push({ customer: name.trim(), project: asText(getCell(db, r, cProj)), expectedDate: dateIso(getCell(db, r, cDate)), received: asNumber(getCell(db, r, cRec)) ?? 0, forecast: asNumber(getCell(db, r, cFc)) ?? 0, total: asNumber(getCell(db, r, cTot)) ?? 0, comments: asText(getCell(db, r, cCom)) });
    }
    const title = asText(getCell(db, hdr - 1, cm.col - 1)) || 'Current month collections';
    collections = { title, rows };
    const expTotal = asNumber(getCell(db, r, cTot));
    checks.push(compare('recon.collections', 'Collections pipeline lines = pipeline total', expTotal, rows.reduce((a, x) => a + x.total, 0), ref(db, r, cTot)));
  }

  // ---------------- Vendor payments pipeline
  let vendorPayments: CashFlowDataset['vendorPayments'] = null;
  const vp = findLabel(db, 'Vendor Name', { maxCol: 30, fromRow: 40, toRow: 80 });
  if (vp) {
    const hdr = vp.row;
    const colOf = (re: RegExp) => {
      for (let c = vp.col; c <= vp.col + 12; c++) if (re.test(asText(getCell(db, hdr, c)))) return c;
      return 0;
    };
    const cSt = colOf(/^status/i), cPd = colOf(/priority date/i), cPaid = colOf(/^paid/i), cP1 = colOf(/priority - 1/i), cP2 = colOf(/priority - 2/i), cPay = colOf(/^payable/i), cCom = colOf(/comment/i);
    const rows: NonNullable<CashFlowDataset['vendorPayments']>['rows'] = [];
    for (let r = hdr + 1; r <= db.rowCount; r++) {
      const name = asText(getCell(db, r, vp.col));
      if (!name) {
        if (!asText(getCell(db, r + 1, vp.col)) && !asText(getCell(db, r + 2, vp.col)) && r > hdr + 5) break;
        continue;
      }
      if (/^total/i.test(name)) break;
      if (/^paid till/i.test(name)) continue; // summary line inside the list
      rows.push({ vendor: name.trim(), status: asText(getCell(db, r, cSt)), priorityDate: dateIso(getCell(db, r, cPd)), paid: asNumber(getCell(db, r, cPaid)) ?? 0, priority1: asNumber(getCell(db, r, cP1)) ?? 0, priorityOther: asNumber(getCell(db, r, cP2)) ?? 0, payable: asNumber(getCell(db, r, cPay)) ?? 0, comments: asText(getCell(db, r, cCom)) });
    }
    vendorPayments = { title: asText(getCell(db, hdr - 1, vp.col)) || 'Vendor payments pipeline', rows };
  }

  // ---------------- Unbilled / expected billing & collection schedule
  let unbilledSchedule: CashFlowDataset['unbilledSchedule'] = null;
  const ub = findLabel(db, 'Customer', { maxCol: 40, toRow: 10 });
  const eb = findLabel(db, 'Expected Billing', { maxCol: 50, toRow: 10 }) ?? findLabel(db, 'Expected Billing ', { maxCol: 50, toRow: 10 });
  const ec = findLabel(db, 'Expected Collection', { maxCol: 60, toRow: 10 });
  if (ub) {
    const hdr = ub.row;
    const amtCol = (() => {
      for (let c = ub.col + 1; c <= ub.col + 4; c++) if (/amount/i.test(asText(getCell(db, hdr, c)))) return c;
      return ub.col + 2;
    })();
    const periodCols = (start: number, stop: number) => {
      const out: { c: number; label: string }[] = [];
      for (let c = start; c < stop; c++) {
        const v = getCell(db, hdr, c);
        const mk = asMonth(v);
        const label = mk ? monthLabel(mk) : asText(v);
        if (label) out.push({ c, label });
      }
      return out;
    };
    const bStart = eb ? eb.col : amtCol + 3, cStart = ec ? ec.col : bStart + 11;
    const bCols = periodCols(bStart, cStart), cCols = periodCols(cStart, cStart + 14);
    const rows: NonNullable<CashFlowDataset['unbilledSchedule']>['rows'] = [];
    const unnamedRefs: { ref: string; note: string }[] = [];
    let last = hdr;
    for (let r = hdr + 1; r < hdr + 30; r++) {
      const amount = asNumber(getCell(db, r, amtCol));
      if (amount == null) {
        if (!asText(getCell(db, r, ub.col))) {
          last = r;
          break;
        }
        continue;
      }
      if (!asText(getCell(db, r, ub.col)).trim()) unnamedRefs.push({ ref: ref(db, r, ub.col), note: `Customer name blank; amount ${amount.toFixed(2)} in ${ref(db, r, amtCol)}` });
      rows.push({
        customer: asText(getCell(db, r, ub.col)).trim() || '(unnamed)',
        amount,
        billingDate: dateIso(getCell(db, r, amtCol + 1)),
        remarks: asText(getCell(db, r, amtCol + 2)),
        billing: bCols.map((x) => asNumber(getCell(db, r, x.c)) ?? 0),
        collection: cCols.map((x) => asNumber(getCell(db, r, x.c)) ?? 0),
      });
    }
    unbilledSchedule = { title: asText(getCell(db, hdr - 1, ub.col)) || 'Major unbilled', billingPeriods: bCols.map((x) => x.label), collectionPeriods: cCols.map((x) => x.label), rows };
    const totRow = last + 1;
    checks.push(compare('recon.unbilled', 'Unbilled schedule lines = schedule total', asNumber(getCell(db, totRow, amtCol)), rows.reduce((a, x) => a + x.amount, 0), ref(db, totRow, amtCol)));
    const unnamed = rows.filter((r) => r.customer === '(unnamed)').length;
    if (unnamed) checks.push({ id: 'source.unnamed', category: 'source-issue', label: 'Unbilled schedule lines without a customer name', status: 'info', detail: `${unnamed} schedule lines have an amount but no customer; shown as "(unnamed)".`, items: unnamedRefs });
  }

  const ds: CashFlowDataset = {
    kind: 'cash-flow', currency: 'SAR', title: asText(getCell(db, 2, 1)) || 'Cash Flow',
    months, status, opening: op.map((x) => x ?? 0), closing: cl.map((x) => x ?? 0),
    receipts: rec.map((x) => x.line), payments: pay.map((x) => x.line), transactions, bank, collections, vendorPayments, unbilledSchedule,
  };
  const lastActual = status.lastIndexOf('Actual');
  const ytdNet = nt.slice(0, lastActual + 1).reduce((a: number, x) => a + (x ?? 0), 0);
  const ubTotal = unbilledSchedule?.rows.reduce((a, r) => a + r.amount, 0) ?? null;
  const ubTitleDate = unbilledSchedule ? Date.parse(unbilledSchedule.title.replace(/.*as of\s*/i, '') + ' UTC') : NaN;
  const ubTitleMonth = Number.isFinite(ubTitleDate) ? asMonth(new Date(ubTitleDate)) : null;
  return {
    data: ds,
    checks,
    rowCount: transactions.length + rec.length + pay.length,
    periodLabel: `${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])}`,
    headline: [
      { label: `Closing cash ${monthLabel(months[lastActual] ?? months[0])}`, value: cl[lastActual] ?? null, format: 'amount', caption: 'Latest actual month' },
      { label: 'Net cash flow YTD', value: ytdNet, format: 'amount', caption: `${monthLabel(months[0])} – ${monthLabel(months[lastActual] ?? months[0])}` },
    ],
    crossChecks: ubTotal != null && ubTitleMonth ? [{ key: `unbilled-balance@${ubTitleMonth}`, label: 'Unbilled revenue balance', period: ubTitleMonth, value: ubTotal, source: 'Cash-flow unbilled schedule' }] : [],
  };
}
