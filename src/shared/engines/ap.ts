/**
 * AP Aging calculation engine.
 *
 * Reproduces the logic of "AP Aging Analysis" workbook:
 *  - Net payables (net of advances)  = SUMIFS(Value, Month=m)                      [AP Dashboards!M5]
 *  - Advances (included)             = -SUMIFS(Value, Month=m, Value<0)            [AP Dashboards!P5]
 *  - Total payable outstanding       = SUMIFS(Value, Month=m, Value>0)             [AP Dashboards!S5]
 *  - Bucket totals                   = SUMIFS(Value, Month=m, Days Outstanding=b)  [Working!B38:J38]
 *  - Previous month                  = same, for the preceding snapshot            [Working!B39:J39]
 *  - Bucket groups                   = Up to 90 / 91–180 / 181–360 / 361–720 / 721+ [Working!B42:F42]
 *  - GL category split               = SUMIFS(Value, Month=m, G/L Acc Text=x)      [Working!C54:C56]
 *  - Month-on-month trend + % change = SUMIFS(Value, Month=each) / prior - 1       [Working!B30:W31]
 *
 * Deliberate, documented deviation: "Top 10 vendors" is aggregated per vendor. The workbook
 * ranks distinct (vendor, bucket-amount) rows, so a vendor can appear twice (see validation).
 */
import type { ApDataset, ApRow } from '../types';
import { AP_GROUPS, groupOf, parseBucket, type BucketDef } from '../buckets';
import { pctChange, type MonthKey } from '../util';

export type BalanceFilter = 'all' | 'payables' | 'advances';

export interface ApFilters {
  month: MonthKey;
  compareMonth: MonthKey | null;
  gl: string[];
  buckets: string[];
  vendors: string[];
  balance: BalanceFilter;
  rangeFrom: MonthKey | null;
  rangeTo: MonthKey | null;
}

export function defaultApFilters(ds: ApDataset): ApFilters {
  const month = ds.workbookMonth && ds.months.includes(ds.workbookMonth) ? ds.workbookMonth : ds.months[ds.months.length - 1];
  return {
    month,
    compareMonth: previousSnapshot(ds.months, month),
    gl: [],
    buckets: [],
    vendors: [],
    balance: 'all',
    rangeFrom: ds.months[0] ?? null,
    rangeTo: ds.months[ds.months.length - 1] ?? null,
  };
}

/** The workbook uses EOMONTH(m,-2)+1 — i.e. the preceding monthly snapshot. */
export function previousSnapshot(months: MonthKey[], m: MonthKey): MonthKey | null {
  const i = months.indexOf(m);
  return i > 0 ? months[i - 1] : null;
}

/** Rows passing all non-period filters. */
export function applyApFilters(rows: readonly ApRow[], f: ApFilters): ApRow[] {
  const gl = f.gl.length ? new Set(f.gl) : null;
  const bk = f.buckets.length ? new Set(f.buckets) : null;
  const vd = f.vendors.length ? new Set(f.vendors) : null;
  return rows.filter(
    (r) =>
      (!gl || gl.has(r.glText)) &&
      (!bk || bk.has(r.bucket)) &&
      (!vd || vd.has(r.vendor)) &&
      (f.balance === 'all' || (f.balance === 'payables' ? r.value > 0 : r.value < 0)),
  );
}

export interface ApHeadline {
  net: number;
  advances: number;
  gross: number;
  vendorCount: number;
  over90: number;
  over90Share: number | null;
}

function headline(rows: readonly ApRow[], defs: Map<string, BucketDef>): ApHeadline {
  let net = 0, neg = 0, pos = 0, over90 = 0;
  const vendors = new Set<string>();
  for (const r of rows) {
    net += r.value;
    if (r.value < 0) neg += r.value;
    if (r.value > 0) pos += r.value;
    const d = defs.get(r.bucket);
    if (d && d.from > 90) over90 += r.value;
    vendors.add(r.vendor);
  }
  return { net, advances: neg ? -neg : 0, gross: pos, vendorCount: vendors.size, over90, over90Share: net ? over90 / net : null };
}

export interface ApVendorLine {
  vendor: string;
  name: string;
  glTexts: string[];
  buckets: Record<string, number>;
  total: number;
  previous: number;
  change: number;
}

export interface ApView {
  filtered: ApRow[];
  monthRows: ApRow[];
  compareRows: ApRow[];
  bucketDefs: BucketDef[];
  current: ApHeadline;
  previous: ApHeadline | null;
  buckets: { key: string; label: string; current: number; previous: number }[];
  groups: { label: string; current: number; previous: number }[];
  glSplit: { glText: string; amount: number; share: number | null }[];
  top10: { vendor: string; name: string; amount: number; share: number | null }[];
  otherAmount: number;
  trend: { month: MonthKey; total: number; change: number | null }[];
  monthMatrix: { month: MonthKey; buckets: Record<string, number>; total: number }[];
  vendorLines: ApVendorLine[];
  accountMatrix: { bucket: string; byGl: Record<string, number>; total: number }[];
  glTexts: string[];
}

export function computeAp(ds: ApDataset, f: ApFilters): ApView {
  const defsArr = ds.buckets.map((b) => parseBucket(b)!).filter(Boolean);
  const defs = new Map(defsArr.map((d) => [d.key, d]));
  const filtered = applyApFilters(ds.rows, f);
  const monthRows = filtered.filter((r) => r.month === f.month);
  const compareRows = f.compareMonth ? filtered.filter((r) => r.month === f.compareMonth) : [];

  const current = headline(monthRows, defs);
  const previous = f.compareMonth ? headline(compareRows, defs) : null;

  const bucketSum = (rows: readonly ApRow[]) => {
    const m: Record<string, number> = {};
    for (const b of ds.buckets) m[b] = 0;
    for (const r of rows) m[r.bucket] = (m[r.bucket] ?? 0) + r.value;
    return m;
  };
  const cb = bucketSum(monthRows);
  const pb = bucketSum(compareRows);
  const buckets = defsArr.map((d) => ({ key: d.key, label: d.label, current: cb[d.key] ?? 0, previous: pb[d.key] ?? 0 }));
  const groups = AP_GROUPS.map((g) => ({ label: g.label, current: 0, previous: 0 }));
  for (const b of buckets) {
    const gi = groupOf(defs.get(b.key)!, AP_GROUPS);
    groups[gi].current += b.current;
    groups[gi].previous += b.previous;
  }

  const glTexts = Array.from(new Set(ds.rows.map((r) => r.glText))).sort();
  const glMap = new Map<string, number>();
  for (const r of monthRows) glMap.set(r.glText, (glMap.get(r.glText) ?? 0) + r.value);
  const glTotal = Array.from(glMap.values()).reduce((a, b) => a + b, 0);
  const glSplit = Array.from(glMap.entries())
    .map(([glText, amount]) => ({ glText, amount, share: glTotal ? amount / glTotal : null }))
    .sort((a, b) => b.amount - a.amount);

  // Vendor aggregation for the selected month
  const vmap = new Map<string, ApVendorLine>();
  for (const r of monthRows) {
    let v = vmap.get(r.vendor);
    if (!v) {
      v = { vendor: r.vendor, name: r.name, glTexts: [], buckets: {}, total: 0, previous: 0, change: 0 };
      vmap.set(r.vendor, v);
    }
    v.buckets[r.bucket] = (v.buckets[r.bucket] ?? 0) + r.value;
    v.total += r.value;
    if (!v.glTexts.includes(r.glText)) v.glTexts.push(r.glText);
  }
  for (const r of compareRows) {
    let v = vmap.get(r.vendor);
    if (!v) {
      v = { vendor: r.vendor, name: r.name, glTexts: [], buckets: {}, total: 0, previous: 0, change: 0 };
      vmap.set(r.vendor, v);
    }
    v.previous += r.value;
  }
  const vendorLines = Array.from(vmap.values());
  for (const v of vendorLines) v.change = v.total - v.previous;
  vendorLines.sort((a, b) => b.total - a.total);

  const top = vendorLines.filter((v) => v.total !== 0).slice(0, 10);
  const topSum = top.reduce((a, b) => a + b.total, 0);
  const top10 = top.map((v) => ({ vendor: v.vendor, name: v.name, amount: v.total, share: current.net ? v.total / current.net : null }));
  const otherAmount = current.net - topSum;

  // Trend & month matrix across the selected range
  const inRange = (m: MonthKey) => (!f.rangeFrom || m >= f.rangeFrom) && (!f.rangeTo || m <= f.rangeTo);
  const byMonth = new Map<MonthKey, Record<string, number>>();
  for (const r of filtered) {
    let m = byMonth.get(r.month);
    if (!m) byMonth.set(r.month, (m = {}));
    m[r.bucket] = (m[r.bucket] ?? 0) + r.value;
  }
  const monthMatrix = ds.months.filter(inRange).map((month) => {
    const b = byMonth.get(month) ?? {};
    const total = Object.values(b).reduce((a, x) => a + x, 0);
    return { month, buckets: b, total };
  });
  const trend = monthMatrix.map((row, i) => ({
    month: row.month,
    total: row.total,
    change: i > 0 ? pctChange(row.total, monthMatrix[i - 1].total) : null,
  }));

  const accountMatrix = defsArr.map((d) => {
    const byGl: Record<string, number> = {};
    let total = 0;
    for (const r of monthRows) {
      if (r.bucket !== d.key) continue;
      byGl[r.glText] = (byGl[r.glText] ?? 0) + r.value;
      total += r.value;
    }
    return { bucket: d.key, byGl, total };
  });

  return {
    filtered, monthRows, compareRows, bucketDefs: defsArr, current, previous, buckets, groups, glSplit, top10, otherAmount,
    trend, monthMatrix, vendorLines, accountMatrix, glTexts,
  };
}

/** Vendor drill-down: history and bucket profile for one vendor (respecting other filters). */
export function apVendorHistory(ds: ApDataset, f: ApFilters, vendor: string) {
  const rows = applyApFilters(ds.rows, { ...f, vendors: [vendor] });
  const byMonth = new Map<MonthKey, number>();
  for (const r of rows) byMonth.set(r.month, (byMonth.get(r.month) ?? 0) + r.value);
  return {
    rows,
    history: ds.months.map((m) => ({ month: m, total: byMonth.get(m) ?? 0 })),
    name: rows[0]?.name ?? ds.rows.find((r) => r.vendor === vendor)?.name ?? vendor,
  };
}
