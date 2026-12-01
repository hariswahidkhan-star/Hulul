/**
 * Cash Flow engine — reproduces the "DB - CF 4 CEO" statement:
 *   Net cash flow(m)      = Total receipts(m) − Total payments(m)          [row 8 = row 40 − row 64]
 *   Cumulative net        = Σ net from January                             [row 9]
 *   Closing(m)            = Opening(m) + Net(m)                             [row 10]
 *   Opening(m)            = Closing(m−1); January opening as supplied      [row 7]
 *   Actual receipts(c,m)  = −SUMIFS(Receipts[Amount], Type=c, Month=m)     [rows 23–28]
 *   Actual payments(c,m)  = −SUMIFS(Payments[Amount], Category=c, Month=m) [rows 47–63]
 * Lines are carried as evaluated by the workbook (actual months from the ledgers, the current month
 * from the collection/payment pipelines, the forecast month from the forecast blocks).
 */
import type { CashFlowDataset, CashLine, CashTx } from '../types';
import type { MonthKey } from '../util';

export interface CashFilters {
  from: MonthKey;
  to: MonthKey;
  receiptCats: string[];
  paymentCats: string[];
}

export function defaultCashFilters(ds: CashFlowDataset): CashFilters {
  return { from: ds.months[0], to: ds.months[ds.months.length - 1], receiptCats: [], paymentCats: [] };
}

const v = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? 0 : x);

export interface CashMonth {
  month: MonthKey;
  status: 'Actual' | 'Forecast';
  opening: number;
  receipts: number;
  payments: number;
  net: number;
  cumulative: number;
  closing: number;
}

export interface CashView {
  idx: number[];
  months: CashMonth[];
  receiptLines: { label: string; values: number[]; total: number }[];
  paymentLines: { label: string; values: number[]; total: number }[];
  totals: { receipts: number; payments: number; net: number; opening: number; closing: number; actualReceipts: number; actualPayments: number };
  filtered: boolean;
  lastActual: CashMonth | null;
}

export function computeCash(ds: CashFlowDataset, f: CashFilters): CashView {
  const idx = ds.months.map((m, i) => (m >= f.from && m <= f.to ? i : -1)).filter((i) => i >= 0);
  const pick = (lines: CashLine[], cats: string[]) =>
    lines
      .filter((l) => !cats.length || cats.includes(l.label))
      .map((l) => {
        const values = idx.map((i) => v(l.values[i]));
        return { label: l.label, values, total: values.reduce((a, x) => a + x, 0) };
      });
  const receiptLines = pick(ds.receipts, f.receiptCats);
  const paymentLines = pick(ds.payments, f.paymentCats);
  const filtered = f.receiptCats.length > 0 || f.paymentCats.length > 0;
  let cumulative = 0;
  // Cumulative net from January (workbook row 9) — accumulate months before the range first.
  for (let i = 0; i < (idx[0] ?? 0); i++) {
    const r = ds.receipts.filter((l) => !f.receiptCats.length || f.receiptCats.includes(l.label)).reduce((a, l) => a + v(l.values[i]), 0);
    const p = ds.payments.filter((l) => !f.paymentCats.length || f.paymentCats.includes(l.label)).reduce((a, l) => a + v(l.values[i]), 0);
    cumulative += r - p;
  }
  const months: CashMonth[] = idx.map((i, k) => {
    const receipts = receiptLines.reduce((a, l) => a + l.values[k], 0);
    const payments = paymentLines.reduce((a, l) => a + l.values[k], 0);
    const net = receipts - payments;
    cumulative += net;
    const opening = v(ds.opening[i]);
    return { month: ds.months[i], status: ds.status[i], opening, receipts, payments, net, cumulative, closing: filtered ? opening + net : v(ds.closing[i]) };
  });
  const receipts = months.reduce((a, m) => a + m.receipts, 0);
  const payments = months.reduce((a, m) => a + m.payments, 0);
  const actual = months.filter((m) => m.status === 'Actual');
  return {
    idx, months, receiptLines, paymentLines, filtered,
    totals: {
      receipts, payments, net: receipts - payments,
      opening: months[0]?.opening ?? 0,
      closing: months.length ? (filtered ? months[0].opening + receipts - payments : months[months.length - 1].closing) : 0,
      actualReceipts: actual.reduce((a, m) => a + m.receipts, 0),
      actualPayments: actual.reduce((a, m) => a + m.payments, 0),
    },
    lastActual: actual[actual.length - 1] ?? null,
  };
}

/** Recomputes a statement line for a month from the transaction ledger (used for reconciliation & drill-down). */
export function ledgerSum(tx: readonly CashTx[], kind: CashTx['kind'], category: string, month: MonthKey): number {
  let s = 0;
  for (const t of tx) if (t.kind === kind && t.category.trim() === category.trim() && t.month === month) s += t.amount;
  return s;
}

export interface TxFilters {
  kind: 'all' | 'receipt' | 'payment';
  categories: string[];
  from: MonthKey;
  to: MonthKey;
}

export function filterTx(tx: readonly CashTx[], f: TxFilters): CashTx[] {
  const cats = f.categories.length ? new Set(f.categories) : null;
  return tx.filter((t) => (f.kind === 'all' || t.kind === f.kind) && (!cats || cats.has(t.category)) && t.month >= f.from && t.month <= f.to);
}
