/**
 * Unbilled Revenue Aging engine.
 *
 * Reproduces the "Summary Ageing" pivot of the Unbilled Revenue workbook: rows = Customer Name/Proj Name,
 * values = Σ Amount in Local Currency ("Total UB Revenue") and Σ each aging-bucket column.
 *
 * Sign convention: the ledger is a revenue account, so accrued (unbilled) revenue is a credit (negative).
 * The dashboard presents the *unbilled balance* = −ledger amount, so a positive figure is revenue
 * earned but not yet invoiced and a negative figure means billing is ahead of revenue (over-billed).
 * Exports carry both the ledger amount and the balance.
 */
import type { UnbilledDataset, UnbilledRow } from '../types';
import { parseBucket, UNBILLED_GROUPS, groupOf, type BucketDef } from '../buckets';
import type { MonthKey } from '../util';

export interface UnbilledFilters {
  customers: string[];
  projects: string[];
  types: string[];
  buckets: string[];
  docTypes: string[];
  postedFrom: MonthKey | null;
  postedTo: MonthKey | null;
}

export const defaultUnbilledFilters = (): UnbilledFilters => ({ customers: [], projects: [], types: [], buckets: [], docTypes: [], postedFrom: null, postedTo: null });

/** Balance of a row (positive = unbilled), honouring the bucket filter. */
export function rowBalance(r: UnbilledRow, buckets: string[]): number {
  if (!buckets.length) return -r.amount;
  let s = 0;
  for (const b of buckets) s -= r.buckets[b] ?? 0;
  return s;
}

export function applyUnbilledFilters(rows: readonly UnbilledRow[], f: UnbilledFilters): UnbilledRow[] {
  const cu = f.customers.length ? new Set(f.customers) : null;
  const pr = f.projects.length ? new Set(f.projects) : null;
  const ty = f.types.length ? new Set(f.types) : null;
  const dt = f.docTypes.length ? new Set(f.docTypes) : null;
  return rows.filter(
    (r) =>
      (!cu || cu.has(r.customer)) &&
      (!pr || pr.has(r.wbs)) &&
      (!ty || ty.has(r.type)) &&
      (!dt || dt.has(r.docType)) &&
      (!f.postedFrom || (r.period != null && r.period >= f.postedFrom)) &&
      (!f.postedTo || (r.period != null && r.period <= f.postedTo)),
  );
}

export interface UnbilledGroupLine {
  key: string;
  label: string;
  sub: string;
  buckets: Record<string, number>;
  total: number;
  entries: number;
}

export interface UnbilledView {
  rows: UnbilledRow[];
  defs: BucketDef[];
  total: number;
  ledgerTotal: number;
  positive: number;
  negative: number;
  over365: number;
  customers: UnbilledGroupLine[];
  projects: UnbilledGroupLine[];
  bucketTotals: { key: string; label: string; amount: number }[];
  groups: { label: string; amount: number }[];
  byPeriod: { period: MonthKey; amount: number; entries: number }[];
  customerCount: number;
  projectCount: number;
}

function aggregate(rows: readonly UnbilledRow[], f: UnbilledFilters, key: (r: UnbilledRow) => string, label: (r: UnbilledRow) => string, sub: (r: UnbilledRow) => string, buckets: string[]): UnbilledGroupLine[] {
  const m = new Map<string, UnbilledGroupLine>();
  for (const r of rows) {
    const k = key(r);
    let g = m.get(k);
    if (!g) m.set(k, (g = { key: k, label: label(r), sub: sub(r), buckets: {}, total: 0, entries: 0 }));
    for (const b of buckets) {
      if (f.buckets.length && !f.buckets.includes(b)) continue;
      g.buckets[b] = (g.buckets[b] ?? 0) - (r.buckets[b] ?? 0);
    }
    g.total += rowBalance(r, f.buckets);
    g.entries++;
  }
  return Array.from(m.values()).sort((a, b) => b.total - a.total);
}

export function computeUnbilled(ds: UnbilledDataset, f: UnbilledFilters): UnbilledView {
  const defs = ds.buckets.map((b) => parseBucket(b)!).filter(Boolean);
  const rows = applyUnbilledFilters(ds.rows, f);
  let total = 0, ledgerTotal = 0;
  for (const r of rows) {
    total += rowBalance(r, f.buckets);
    ledgerTotal += r.amount;
  }
  const customers = aggregate(rows, f, (r) => r.customer || '(blank)', (r) => r.customer || '(blank)', () => '', ds.buckets);
  const projects = aggregate(rows, f, (r) => r.wbs || '(no WBS)', (r) => r.project || r.wbs || '(no project)', (r) => `${r.wbs || '—'} · ${r.customer || '—'}`, ds.buckets);
  for (const p of projects) {
    const names = new Set(rows.filter((r) => (r.wbs || '(no WBS)') === p.key).map((r) => r.project.trim()).filter(Boolean));
    if (names.size > 1) p.label = Array.from(names)[0] + ` (+${names.size - 1} name variant${names.size > 2 ? 's' : ''})`;
  }
  const bucketTotals = defs
    .filter((d) => !f.buckets.length || f.buckets.includes(d.key))
    .map((d) => ({ key: d.key, label: d.label, amount: rows.reduce((a, r) => a - (r.buckets[d.key] ?? 0), 0) }));
  const groups = UNBILLED_GROUPS.map((g) => ({ label: g.label, amount: 0 }));
  for (const b of bucketTotals) groups[groupOf(defs.find((d) => d.key === b.key)!, UNBILLED_GROUPS)].amount += b.amount;
  const over365 = bucketTotals.filter((b) => (defs.find((d) => d.key === b.key)?.from ?? 0) >= 366).reduce((a, b) => a + b.amount, 0);
  const pm = new Map<MonthKey, { amount: number; entries: number }>();
  for (const r of rows) {
    if (!r.period) continue;
    const e = pm.get(r.period) ?? { amount: 0, entries: 0 };
    e.amount += rowBalance(r, f.buckets);
    e.entries++;
    pm.set(r.period, e);
  }
  const byPeriod = Array.from(pm.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([period, e]) => ({ period, ...e }));
  return {
    rows, defs, total, ledgerTotal,
    positive: customers.filter((c) => c.total > 0).reduce((a, c) => a + c.total, 0),
    negative: customers.filter((c) => c.total < 0).reduce((a, c) => a + c.total, 0),
    over365, customers, projects, bucketTotals, groups, byPeriod,
    customerCount: customers.filter((c) => Math.abs(c.total) >= 0.5).length,
    projectCount: projects.filter((c) => Math.abs(c.total) >= 0.5).length,
  };
}
