import { useMemo } from 'react';
import { Chart, useChartTokens } from '../components/Chart';
import { trendOption } from '../lib/charts';

export interface MdTable { head: string[]; rows: string[][] }

/** Markdown tables in an answer. */
export function tablesIn(md: string): MdTable[] {
  const lines = md.split('\n');
  const out: MdTable[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(lines[i]);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) rows.push(cells(lines[j++]));
      out.push({ head, rows });
      i = j;
    }
  }
  return out;
}

/** "SAR 12.4m", "(1,234.50)", "45 %" → number; null when not numeric. */
export function parseNum(s: string): number | null {
  const t = s.replace(/[*_`]/g, '').trim();
  const m = /^\(?\s*-?(?:[A-Z]{3}\s*)?(-?[\d,]*\.?\d+)\s*(%|[kmb]n?|bn)?\s*\)?$/i.exec(t);
  if (!m) return null;
  let v = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(v)) return null;
  const u = (m[2] ?? '').toLowerCase();
  if (u === 'k') v *= 1e3;
  else if (u === 'm' || u === 'mn') v *= 1e6;
  else if (u === 'b' || u === 'bn') v *= 1e9;
  if (/^\(.*\)$/.test(t) || /^-/.test(t)) v = -Math.abs(v);
  return v;
}

/** Chart card for a numeric series an answer presented as a table (labels in the first column). */
export function ChartCard({ table }: { table: MdTable }) {
  const t = useChartTokens();
  const option = useMemo(() => {
    if (table.rows.length < 3 || table.rows.length > 60) return null;
    const cols = table.head.map((h, c) => ({ h, c, vals: table.rows.map((r) => parseNum(r[c] ?? '')) })).slice(1).filter((x) => x.vals.every((v) => v != null));
    if (!cols.length) return null;
    const pct = cols.every((x) => table.rows.every((r) => /%/.test(r[x.c] ?? '')));
    return trendOption(t, table.rows.map((r) => r[0].replace(/[*_`]/g, '')), cols.slice(0, 4).map((x, i) => ({ name: x.h, values: x.vals as number[], color: t.series[i] })), { currency: pct ? '%' : '' });
  }, [table, t]);
  if (!option) return null;
  return <div className="ai-chart"><Chart option={option} height={200} ariaLabel={`Chart: ${table.head.join(', ')}`} /></div>;
}
