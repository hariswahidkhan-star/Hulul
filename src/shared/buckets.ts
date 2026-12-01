/**
 * Aging bucket handling. Source systems export bucket labels as free text
 * ("<  11 D", "31 D -  60 D", "721D+", "Over 360 Days", "1 to 30"). We parse each
 * label into a numeric lower bound so buckets can be ordered and grouped exactly
 * like the source workbook's summary rows (which use fixed column ranges).
 */
import { normText } from './util';

export interface BucketDef {
  /** Exact label as it appears in the source data (used for matching). */
  key: string;
  /** Clean display label. */
  label: string;
  /** Inclusive lower bound in days (0 for "< 11"). */
  from: number;
  /** Inclusive upper bound in days, or null for open-ended. */
  to: number | null;
}

export function parseBucket(raw: string): BucketDef | null {
  const t = normText(raw);
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^<\s*(\d+)\s*D?/i))) {
    const to = Number(m[1]) - 1;
    return { key: raw, label: `< ${m[1]} days`, from: 0, to };
  }
  if ((m = t.match(/^(\d+)\s*D?\s*(?:-|to)\s*(\d+)\s*(?:D|days)?$/i))) {
    return { key: raw, label: `${m[1]}–${m[2]} days`, from: Number(m[1]), to: Number(m[2]) };
  }
  if ((m = t.match(/^(\d+)\s*D?\s*\+$/i))) {
    return { key: raw, label: `${m[1]}+ days`, from: Number(m[1]), to: null };
  }
  if ((m = t.match(/^>\s*(\d+)\s*(?:D|days)?$/i))) {
    return { key: raw, label: `Over ${m[1]} days`, from: Number(m[1]) + 1, to: null };
  }
  if ((m = t.match(/^over\s+(\d+)\s*days?$/i))) {
    return { key: raw, label: `Over ${m[1]} days`, from: Number(m[1]) + 1, to: null };
  }
  return null;
}

export function orderBuckets(keys: Iterable<string>): { defs: BucketDef[]; unknown: string[] } {
  const defs: BucketDef[] = [];
  const unknown: string[] = [];
  for (const k of new Set(keys)) {
    const d = parseBucket(k);
    if (d) defs.push(d);
    else unknown.push(k);
  }
  defs.sort((a, b) => a.from - b.from);
  return { defs, unknown };
}

export interface BucketGroup {
  label: string;
  from: number;
  to: number | null;
}

/** AP summary grouping as used on "AP Dashboards Working" rows 41–43. */
export const AP_GROUPS: BucketGroup[] = [
  { label: 'Up to 90 days', from: 0, to: 90 },
  { label: '91–180 days', from: 91, to: 180 },
  { label: '181–360 days', from: 181, to: 360 },
  { label: '361–720 days', from: 361, to: 720 },
  { label: '721+ days', from: 721, to: null },
];

/** Unbilled revenue grouping (source buckets: 0-30, 31-60, 61-90, 91-120, 120-365, 366-730, >730). */
export const UNBILLED_GROUPS: BucketGroup[] = [
  { label: 'Up to 90 days', from: 0, to: 90 },
  { label: '91–365 days', from: 91, to: 365 },
  { label: '366–730 days', from: 366, to: 730 },
  { label: 'Over 730 days', from: 731, to: null },
];

/** AR summary grouping as used on "AR Dashboards Working" rows 41–43. */
export const AR_GROUPS: BucketGroup[] = [
  { label: 'Up to 90 days', from: 0, to: 90 },
  { label: '91–180 days', from: 91, to: 180 },
  { label: '181–270 days', from: 181, to: 270 },
  { label: '271–360 days', from: 271, to: 360 },
  { label: '360+ days', from: 361, to: null },
];

export function groupOf(def: BucketDef, groups: BucketGroup[]): number {
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (def.from >= g.from && (g.to == null || def.from <= g.to)) return i;
  }
  return groups.length - 1;
}
