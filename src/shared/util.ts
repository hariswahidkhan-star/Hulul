/**
 * Shared, dependency-free helpers used by both the API (ingestion / reconciliation)
 * and the browser (live filtering / exports). Keep this file side-effect free.
 */

/** Canonical month key: `YYYY-MM`. Source workbooks mix 1st-of-month and month-end dates;
 *  normalising to a month key is what makes period matching reliable. */
export type MonthKey = string;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function monthKeyFromDate(d: Date): MonthKey {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(key: MonthKey, long = false): string {
  const [y, m] = key.split('-').map(Number);
  if (!y || !m) return key;
  return long ? `${MONTHS[m - 1]} ${y}` : `${MONTHS[m - 1]}-${String(y).slice(2)}`;
}

/** Last calendar day of the month, as ISO date (YYYY-MM-DD). */
export function monthEndIso(key: MonthKey): string {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
}

export function monthEndDate(key: MonthKey): Date {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0));
}

/** Calendar predecessor of a month key (Excel's EOMONTH(x,-1) semantics). */
export function prevMonth(key: MonthKey): MonthKey {
  const [y, m] = key.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export function sum(values: Iterable<number>): number {
  let s = 0;
  for (const v of values) s += v;
  return s;
}

/** Round to cents to avoid floating noise when comparing financial totals. */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function safeDiv(a: number, b: number): number | null {
  if (!b || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a / b;
}

export function pctChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return current / previous - 1;
}

export function uniqueSorted<T>(values: Iterable<T>, cmp?: (a: T, b: T) => number): T[] {
  return Array.from(new Set(values)).sort(cmp);
}

export function groupSum<T>(rows: readonly T[], key: (r: T) => string, value: (r: T) => number): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = key(r);
    m.set(k, (m.get(k) ?? 0) + value(r));
  }
  return m;
}

export function normText(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

export function normKey(s: unknown): string {
  return normText(s).toLowerCase();
}

// ---------- Formatting (presentation only; never used in calculations) ----------

const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function fmtAmount(n: number | null | undefined, decimals = 0): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const s = (decimals ? nf2 : nf0).format(Math.abs(n));
  return n < 0 ? `(${s})` : s;
}

/** Compact money: 17.85M, 748.5K. */
export function fmtCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  let s: string;
  if (a >= 1e9) s = (a / 1e9).toFixed(2) + 'B';
  else if (a >= 1e6) s = (a / 1e6).toFixed(2) + 'M';
  else if (a >= 1e3) s = (a / 1e3).toFixed(1) + 'K';
  else s = a.toFixed(0);
  return n < 0 ? `-${s}` : s;
}

export function fmtPct(n: number | null | undefined, decimals = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${(n * 100).toFixed(decimals)}%`;
}

export function fmtDays(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(0)} days`;
}

export function fmtRatio(n: number | null | undefined, decimals = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(decimals)}×`;
}
