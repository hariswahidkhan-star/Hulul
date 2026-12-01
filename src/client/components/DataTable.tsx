import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { fmtAmount, fmtPct } from '@shared/util';

export interface Column<T> {
  key: string;
  header: string;
  /** Value used for sorting, searching and totals. */
  value: (row: T) => string | number | null;
  render?: (row: T) => ReactNode;
  format?: 'text' | 'amount' | 'pct' | 'int';
  total?: boolean | ((rows: T[]) => ReactNode);
  align?: 'left' | 'right';
  wrap?: boolean;
  width?: number | string;
  hideSm?: boolean;
}

interface Props<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  searchable?: boolean;
  searchPlaceholder?: string;
  pageSize?: number;
  onRowClick?: (row: T) => void;
  toolbar?: ReactNode;
  maxHeight?: number;
  emptyText?: string;
  totalsLabel?: string;
  caption: string;
}

const fmt = (v: string | number | null, f?: Column<unknown>['format']) => {
  if (v == null) return '—';
  if (typeof v !== 'number') return v;
  if (f === 'pct') return fmtPct(v);
  if (f === 'int') return v.toLocaleString('en-US');
  if (f === 'amount') return v === 0 ? '–' : fmtAmount(v, 2);
  return String(v);
};

export function DataTable<T>(p: Props<T>) {
  const [sort, setSort] = useState(p.initialSort ?? null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(p.pageSize ?? 25);

  const searched = useMemo(() => {
    if (!q.trim()) return p.rows;
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    return p.rows.filter((r) => {
      const hay = p.columns.map((c) => String(c.value(r) ?? '')).join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [p.rows, p.columns, q]);

  const sorted = useMemo(() => {
    if (!sort) return searched;
    const col = p.columns.find((c) => c.key === sort.key);
    if (!col) return searched;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...searched].sort((a, b) => {
      const va = col.value(a), vb = col.value(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb), undefined, { numeric: true }) * dir;
    });
  }, [searched, sort, p.columns]);

  useEffect(() => setPage(0), [q, sort, p.rows, size]);
  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const pageRows = sorted.slice(page * size, page * size + size);
  const hasTotals = p.columns.some((c) => c.total);

  const toggleSort = (key: string) =>
    setSort((s) => (!s || s.key !== key ? { key, dir: p.columns.find((c) => c.key === key)?.format && p.columns.find((c) => c.key === key)?.format !== 'text' ? 'desc' : 'asc' } : { key, dir: s.dir === 'asc' ? 'desc' : 'asc' }));

  const isNum = (c: Column<T>) => c.align === 'right' || (c.format && c.format !== 'text');

  return (
    <div>
      {(p.searchable !== false || p.toolbar) && (
        <div className="table-tools">
          {p.searchable !== false && (
            <input className="input input-search" style={{ width: 280, maxWidth: '100%' }} placeholder={p.searchPlaceholder ?? 'Search…'} value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Search ${p.caption}`} />
          )}
          <span className="muted" style={{ fontSize: 12 }}>
            {sorted.length.toLocaleString()} {sorted.length === 1 ? 'record' : 'records'}
            {q && ` matching “${q}”`}
          </span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>{p.toolbar}</div>
        </div>
      )}
      <div className="table-wrap" style={{ maxHeight: p.maxHeight ?? 560 }}>
        <table className="dt">
          <caption className="sr-only">{p.caption}</caption>
          <thead>
            <tr>
              {p.columns.map((c) => (
                <th
                  key={c.key}
                  className={`sortable ${isNum(c) ? 'num' : ''} ${c.hideSm ? 'hide-sm' : ''}`}
                  style={{ width: c.width }}
                  onClick={() => toggleSort(c.key)}
                  aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  {c.header}
                  <span className="sort-ind">{sort?.key === c.key ? (sort.dir === 'asc' ? '↑' : '↓') : ''}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((r) => (
              <tr key={p.rowKey(r)} className={p.onRowClick ? 'clickable' : ''} onClick={p.onRowClick ? () => p.onRowClick!(r) : undefined}>
                {p.columns.map((c) => {
                  const v = c.value(r);
                  return (
                    <td key={c.key} className={`${isNum(c) ? 'num' : ''} ${c.wrap ? 'wrap' : ''} ${typeof v === 'number' && v < 0 && c.format === 'amount' ? 'neg' : ''} ${c.hideSm ? 'hide-sm' : ''}`}>
                      {c.render ? c.render(r) : fmt(v, c.format)}
                    </td>
                  );
                })}
              </tr>
            ))}
            {!pageRows.length && (
              <tr>
                <td colSpan={p.columns.length} style={{ textAlign: 'center', padding: 32 }} className="muted">
                  {p.emptyText ?? 'No records match the current filters.'}
                </td>
              </tr>
            )}
          </tbody>
          {hasTotals && sorted.length > 0 && (
            <tfoot>
              <tr>
                {p.columns.map((c, i) => {
                  let content: ReactNode = i === 0 ? p.totalsLabel ?? `Total (${sorted.length.toLocaleString()})` : '';
                  if (typeof c.total === 'function') content = c.total(sorted);
                  else if (c.total) {
                    const s = sorted.reduce((a, r) => a + (Number(c.value(r)) || 0), 0);
                    content = fmt(s, c.format);
                  }
                  return (
                    <td key={c.key} className={`${isNum(c) ? 'num' : ''} ${c.hideSm ? 'hide-sm' : ''}`}>
                      {content}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {sorted.length > 10 && (
        <div className="pager">
          <span>
            Rows per page{' '}
            <select className="select" style={{ height: 28, marginLeft: 6 }} value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="Rows per page">
              {[10, 25, 50, 100, 250].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </span>
          <span className="spacer" />
          <span>
            {page * size + 1}–{Math.min(sorted.length, (page + 1) * size)} of {sorted.length.toLocaleString()}
          </span>
          <button className="icon-btn" disabled={page === 0} onClick={() => setPage((x) => x - 1)} aria-label="Previous page">
            <ChevronLeft size={16} />
          </button>
          <button className="icon-btn" disabled={page >= pages - 1} onClick={() => setPage((x) => x + 1)} aria-label="Next page">
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
