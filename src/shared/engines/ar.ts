/**
 * AR Aging calculation engine.
 *
 * Reproduces the "AR Aging" workbook:
 *  - Receivable (incl. retention) = SUMIFS(Receivables, Month=m)                       [AR Dashboards!L6 / Working!B67]
 *  - Retention                    = SUMIFS(Retention[Total Grand], Month within m)     [AR Dashboards!O6 / Working!B68]
 *  - Receivable (net of retention)= Receivable − Retention                             [AR Dashboards!R6]
 *  - Bucket totals                = SUMIFS(Receivables, Month=m, Aging Buckets=b)      [Working!B38:N38]
 *  - Previous month               = same with EOMONTH(m,−1)                            [Working!B39:N39]
 *  - Bucket groups                = Up to 90 / 91–180 / 181–270 / 271–360 / 360+       [Working!B42:F42]
 *  - Customer type split          = SUMIFS(Receivables, Type=x, Month=m)               [Working!C73:C79]
 *  - Top 10 customers + Other     = customer totals for m, Other = total − top 10      [Working!A4:B14]
 *  - Trend + % change             = monthly totals / prior − 1                         [Working!B30:W31]
 *
 * Retention aging is taken from the retention table's bucket columns, matched by month.
 * (The workbook's own retention-aging block matches on the 1st of the month while the
 * table stores month-end dates for recent months, so it returns 0 — see validation.)
 */
import type { ArDataset, ArRow, RetentionRow } from '../types';
import { AR_GROUPS, groupOf, parseBucket, type BucketDef } from '../buckets';
import { pctChange, type MonthKey } from '../util';
import { previousSnapshot } from './ap';

export const UNCLASSIFIED = 'Unclassified';

export interface ArFilters {
  month: MonthKey;
  compareMonth: MonthKey | null;
  custTypes: string[];
  gl: string[];
  buckets: string[];
  customers: string[];
  rangeFrom: MonthKey | null;
  rangeTo: MonthKey | null;
}

export function defaultArFilters(ds: ArDataset): ArFilters {
  const month = ds.workbookMonth && ds.months.includes(ds.workbookMonth) ? ds.workbookMonth : ds.months[ds.months.length - 1];
  return {
    month,
    compareMonth: previousSnapshot(ds.months, month),
    custTypes: [],
    gl: [],
    buckets: [],
    customers: [],
    rangeFrom: ds.months[0] ?? null,
    rangeTo: ds.months[ds.months.length - 1] ?? null,
  };
}

export const custTypeOf = (r: { custTypeDesc: string }) => r.custTypeDesc || UNCLASSIFIED;

export function applyArFilters(rows: readonly ArRow[], f: ArFilters): ArRow[] {
  const ct = f.custTypes.length ? new Set(f.custTypes) : null;
  const gl = f.gl.length ? new Set(f.gl) : null;
  const bk = f.buckets.length ? new Set(f.buckets) : null;
  const cu = f.customers.length ? new Set(f.customers) : null;
  return rows.filter(
    (r) => (!ct || ct.has(custTypeOf(r))) && (!gl || gl.has(r.glText)) && (!bk || bk.has(r.bucket)) && (!cu || cu.has(r.customer)),
  );
}

export function applyRetentionFilters(rows: readonly RetentionRow[], f: ArFilters): RetentionRow[] {
  const ct = f.custTypes.length ? new Set(f.custTypes) : null;
  const gl = f.gl.length ? new Set(f.gl) : null;
  const cu = f.customers.length ? new Set(f.customers) : null;
  return rows.filter((r) => (!ct || ct.has(custTypeOf(r))) && (!gl || gl.has(r.glText)) && (!cu || cu.has(r.customer)));
}

/** Retention amount for a row honouring the bucket filter (Total Grand when no bucket filter). */
export function retentionAmount(r: RetentionRow, bucketFilter: string[]): number {
  if (!bucketFilter.length) return r.total;
  let s = 0;
  for (const b of bucketFilter) s += r.buckets[b] ?? 0;
  return s;
}

export interface ArHeadline {
  total: number;
  retention: number;
  net: number;
  customerCount: number;
  over360: number;
  over360Share: number | null;
}

export interface ArCustomerLine {
  customer: string;
  name: string;
  custType: string;
  glTexts: string[];
  buckets: Record<string, number>;
  total: number;
  previous: number;
  change: number;
  retention: number;
}

export interface ArView {
  filtered: ArRow[];
  monthRows: ArRow[];
  compareRows: ArRow[];
  retentionMonth: RetentionRow[];
  bucketDefs: BucketDef[];
  current: ArHeadline;
  previous: ArHeadline | null;
  buckets: { key: string; label: string; current: number; previous: number; retention: number; retentionPrev: number }[];
  groups: { label: string; current: number; previous: number; retention: number; retentionPrev: number }[];
  typeSplit: { type: string; amount: number; share: number | null }[];
  top10: { customer: string; name: string; recType: string; amount: number; share: number | null }[];
  otherAmount: number;
  trend: { month: MonthKey; total: number; retention: number; net: number; change: number | null }[];
  monthMatrix: { month: MonthKey; buckets: Record<string, number>; total: number }[];
  customerLines: ArCustomerLine[];
}

export function computeAr(ds: ArDataset, f: ArFilters): ArView {
  const defsArr = ds.buckets.map((b) => parseBucket(b)!).filter(Boolean);
  const defs = new Map(defsArr.map((d) => [d.key, d]));
  const filtered = applyArFilters(ds.rows, f);
  const retFiltered = applyRetentionFilters(ds.retention, f);
  const monthRows = filtered.filter((r) => r.month === f.month);
  const compareRows = f.compareMonth ? filtered.filter((r) => r.month === f.compareMonth) : [];
  const retentionMonth = retFiltered.filter((r) => r.month === f.month);
  const retentionPrev = f.compareMonth ? retFiltered.filter((r) => r.month === f.compareMonth) : [];

  const head = (rows: readonly ArRow[], ret: readonly RetentionRow[]): ArHeadline => {
    let total = 0, over360 = 0;
    const cust = new Set<string>();
    for (const r of rows) {
      total += r.value;
      const d = defs.get(r.bucket);
      if (d && d.to == null) over360 += r.value;
      cust.add(r.customer);
    }
    const retention = ret.reduce((a, r) => a + retentionAmount(r, f.buckets), 0);
    return { total, retention, net: total - retention, customerCount: cust.size, over360, over360Share: total ? over360 / total : null };
  };
  const current = head(monthRows, retentionMonth);
  const previous = f.compareMonth ? head(compareRows, retentionPrev) : null;

  const bucketTotals = (rows: readonly ArRow[]) => {
    const m: Record<string, number> = {};
    for (const r of rows) m[r.bucket] = (m[r.bucket] ?? 0) + r.value;
    return m;
  };
  const retBucketTotals = (rows: readonly RetentionRow[]) => {
    const m: Record<string, number> = {};
    for (const r of rows) for (const [b, v] of Object.entries(r.buckets)) if (!f.buckets.length || f.buckets.includes(b)) m[b] = (m[b] ?? 0) + v;
    return m;
  };
  const cb = bucketTotals(monthRows), pb = bucketTotals(compareRows);
  const rb = retBucketTotals(retentionMonth), rpb = retBucketTotals(retentionPrev);
  const buckets = defsArr.map((d) => ({
    key: d.key, label: d.label, current: cb[d.key] ?? 0, previous: pb[d.key] ?? 0, retention: rb[d.key] ?? 0, retentionPrev: rpb[d.key] ?? 0,
  }));
  const groups = AR_GROUPS.map((g) => ({ label: g.label, current: 0, previous: 0, retention: 0, retentionPrev: 0 }));
  for (const b of buckets) {
    const g = groups[groupOf(defs.get(b.key)!, AR_GROUPS)];
    g.current += b.current; g.previous += b.previous; g.retention += b.retention; g.retentionPrev += b.retentionPrev;
  }

  const typeMap = new Map<string, number>();
  for (const r of monthRows) typeMap.set(custTypeOf(r), (typeMap.get(custTypeOf(r)) ?? 0) + r.value);
  const typeSplit = Array.from(typeMap.entries())
    .map(([type, amount]) => ({ type, amount, share: current.total ? amount / current.total : null }))
    .sort((a, b) => b.amount - a.amount);

  const cmap = new Map<string, ArCustomerLine>();
  const line = (r: { customer: string; name: string; custTypeDesc: string }) => {
    let c = cmap.get(r.customer);
    if (!c) cmap.set(r.customer, (c = { customer: r.customer, name: r.name, custType: custTypeOf(r), glTexts: [], buckets: {}, total: 0, previous: 0, change: 0, retention: 0 }));
    return c;
  };
  for (const r of monthRows) {
    const c = line(r);
    c.buckets[r.bucket] = (c.buckets[r.bucket] ?? 0) + r.value;
    c.total += r.value;
    if (!c.glTexts.includes(r.glText)) c.glTexts.push(r.glText);
  }
  for (const r of compareRows) line(r).previous += r.value;
  for (const r of retentionMonth) {
    const c = cmap.get(r.customer);
    if (c) c.retention += retentionAmount(r, f.buckets);
  }
  const customerLines = Array.from(cmap.values());
  for (const c of customerLines) c.change = c.total - c.previous;
  customerLines.sort((a, b) => b.total - a.total);

  // Top 10 ranks customer balances per receivable type, as the workbook does: retention
  // lines (G/L "Customers Retention", often under a project name) rank separately from O/S receivables.
  const tmap = new Map<string, { customer: string; name: string; recType: string; amount: number }>();
  for (const r of monthRows) {
    const k = `${r.customer}|${r.recType}`;
    const e = tmap.get(k);
    if (e) e.amount += r.value;
    else tmap.set(k, { customer: r.customer, name: r.name, recType: r.recType, amount: r.value });
  }
  const top = Array.from(tmap.values()).filter((x) => x.amount !== 0).sort((a, b) => b.amount - a.amount).slice(0, 10);
  const topSum = top.reduce((a, c) => a + c.amount, 0);
  const top10 = top.map((c) => ({ ...c, share: current.total ? c.amount / current.total : null }));

  const inRange = (m: MonthKey) => (!f.rangeFrom || m >= f.rangeFrom) && (!f.rangeTo || m <= f.rangeTo);
  const byMonth = new Map<MonthKey, Record<string, number>>();
  for (const r of filtered) {
    let m = byMonth.get(r.month);
    if (!m) byMonth.set(r.month, (m = {}));
    m[r.bucket] = (m[r.bucket] ?? 0) + r.value;
  }
  const retByMonth = new Map<MonthKey, number>();
  for (const r of retFiltered) retByMonth.set(r.month, (retByMonth.get(r.month) ?? 0) + retentionAmount(r, f.buckets));
  const monthMatrix = ds.months.filter(inRange).map((month) => {
    const b = byMonth.get(month) ?? {};
    return { month, buckets: b, total: Object.values(b).reduce((a, x) => a + x, 0) };
  });
  const trend = monthMatrix.map((row, i) => {
    const retention = retByMonth.get(row.month) ?? 0;
    return { month: row.month, total: row.total, retention, net: row.total - retention, change: i > 0 ? pctChange(row.total, monthMatrix[i - 1].total) : null };
  });

  return {
    filtered, monthRows, compareRows, retentionMonth, bucketDefs: defsArr, current, previous, buckets, groups, typeSplit, top10,
    otherAmount: current.total - topSum, trend, monthMatrix, customerLines,
  };
}

export function arCustomerHistory(ds: ArDataset, f: ArFilters, customer: string) {
  const rows = applyArFilters(ds.rows, { ...f, customers: [customer] });
  const ret = applyRetentionFilters(ds.retention, { ...f, customers: [customer] });
  const byMonth = new Map<MonthKey, number>();
  for (const r of rows) byMonth.set(r.month, (byMonth.get(r.month) ?? 0) + r.value);
  const retMonth = new Map<MonthKey, number>();
  for (const r of ret) retMonth.set(r.month, (retMonth.get(r.month) ?? 0) + retentionAmount(r, f.buckets));
  return {
    rows,
    history: ds.months.map((m) => ({ month: m, total: byMonth.get(m) ?? 0, retention: retMonth.get(m) ?? 0 })),
    name: rows[0]?.name ?? ds.rows.find((r) => r.customer === customer)?.name ?? customer,
  };
}
