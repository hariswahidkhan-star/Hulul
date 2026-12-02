import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { ApDataset, DatasetMeta } from '@shared/types';
import { apVendorHistory, computeAp, defaultApFilters, previousSnapshot, type ApFilters, type ApVendorLine, type BalanceFilter } from '@shared/engines/ap';
import { fmtAmount, fmtCompact, fmtPct, monthLabel, pctChange } from '@shared/util';
import type { ReportSpec } from '@shared/export';
import { Chart, useChartTokens } from '../components/Chart';
import { DashboardFrame, HeaderActions } from '../components/DashboardFrame';
import { DataTable, type Column } from '../components/DataTable';
import { Delta, Drawer, Empty, ExportButton, FilterChips, KpiCard, MultiSelect, Panel, Segmented, Select, exact, type ActiveFilter } from '../components/ui';
import { compareBarsOption, heatColor, rankBarsOption, trendOption } from '../lib/charts';
import { downloadReport, stamp } from '../lib/exportExcel';
import { useModuleData } from '../lib/useModuleData';
import { useSession } from '../lib/session';
import { useTheme } from '../lib/theme';
import { DetailOnly, useDashAccess } from '../lib/access';

const MODULE = 'ap-aging';
const bucketLabel = (k: string) => k.replace(/\s+/g, ' ').replace(/\bD\b/g, 'd').replace('<', '<').trim();

export default function ApDashboard() {
  const state = useModuleData<ApDataset>(MODULE);
  return (
    <DashboardFrame moduleId={MODULE} title="Accounts Payable Aging" eyebrow="Working capital · Payables" state={state}>
      {({ data, meta }) => <ApBody ds={data} meta={meta} />}
    </DashboardFrame>
  );
}

function ApBody({ ds, meta }: { ds: ApDataset; meta: DatasetMeta }) {
  const t = useChartTokens();
  const [theme] = useTheme();
  const { platform, user } = useSession();
  const [f, setF] = useState<ApFilters>(() => defaultApFilters(ds));
  const [groupMode, setGroupMode] = useState<'grouped' | 'detailed'>('grouped');
  const [vendor, setVendorRaw] = useState<string | null>(null);
  const { canDetail } = useDashAccess();
  const setVendor = (v: string | null) => (canDetail || v === null) && setVendorRaw(v);
  const v = useMemo(() => computeAp(ds, f), [ds, f]);
  const cur = ds.currency;
  const set = (patch: Partial<ApFilters>) => setF((x) => ({ ...x, ...patch }));
  const reset = () => setF(defaultApFilters(ds));

  const monthOpts = ds.months.map((m) => ({ value: m, label: monthLabel(m, true) }));
  const vendorOpts = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of ds.rows) if (!m.has(r.vendor)) m.set(r.vendor, r.name);
    return Array.from(m.entries()).map(([value, label]) => ({ value, label, sub: value })).sort((a, b) => a.label.localeCompare(b.label));
  }, [ds]);
  const glOpts = v.glTexts.map((g) => ({ value: g, label: g }));
  const bucketOpts = ds.buckets.map((b) => ({ value: b, label: bucketLabel(b) }));

  const defaults = defaultApFilters(ds);
  const chips: ActiveFilter[] = [];
  if (f.month !== defaults.month) chips.push({ key: 'm', label: `Month: ${monthLabel(f.month)}`, onRemove: () => set({ month: defaults.month, compareMonth: defaults.compareMonth }) });
  if (f.compareMonth !== previousSnapshot(ds.months, f.month)) chips.push({ key: 'c', label: `Compare: ${f.compareMonth ? monthLabel(f.compareMonth) : 'none'}`, onRemove: () => set({ compareMonth: previousSnapshot(ds.months, f.month) }) });
  f.gl.forEach((g) => chips.push({ key: 'g' + g, label: g, onRemove: () => set({ gl: f.gl.filter((x) => x !== g) }) }));
  f.buckets.forEach((b) => chips.push({ key: 'b' + b, label: bucketLabel(b), onRemove: () => set({ buckets: f.buckets.filter((x) => x !== b) }) }));
  f.vendors.forEach((vd) => chips.push({ key: 'v' + vd, label: vendorOpts.find((o) => o.value === vd)?.label ?? vd, onRemove: () => set({ vendors: f.vendors.filter((x) => x !== vd) }) }));
  if (f.balance !== 'all') chips.push({ key: 'bal', label: f.balance === 'payables' ? 'Payables only' : 'Advances only', onRemove: () => set({ balance: 'all' }) });
  if (f.rangeFrom !== defaults.rangeFrom || f.rangeTo !== defaults.rangeTo) chips.push({ key: 'r', label: `Trend ${monthLabel(f.rangeFrom!)}–${monthLabel(f.rangeTo!)}`, onRemove: () => set({ rangeFrom: defaults.rangeFrom, rangeTo: defaults.rangeTo }) });

  const filterSummary = () => {
    const out: { label: string; value: string }[] = [];
    if (f.gl.length) out.push({ label: 'Category (G/L)', value: f.gl.join(', ') });
    if (f.buckets.length) out.push({ label: 'Aging buckets', value: f.buckets.map(bucketLabel).join(', ') });
    if (f.vendors.length) out.push({ label: 'Vendors', value: f.vendors.map((x) => vendorOpts.find((o) => o.value === x)?.label ?? x).join(', ') });
    if (f.balance !== 'all') out.push({ label: 'Balance type', value: f.balance === 'payables' ? 'Payables (positive balances)' : 'Advances (debit balances)' });
    out.push({ label: 'Comparison month', value: f.compareMonth ? monthLabel(f.compareMonth, true) : 'None' });
    out.push({ label: 'Trend range', value: `${monthLabel(f.rangeFrom!, true)} – ${monthLabel(f.rangeTo!, true)}` });
    return out;
  };

  const exportAll = async () => {
    const prev = f.compareMonth ? monthLabel(f.compareMonth) : 'Prev';
    const spec: ReportSpec = {
      fileName: `AP-Aging-${f.month}-${stamp()}`,
      title: 'Accounts Payable Aging Report',
      company: platform?.settings.companyName ?? 'Hulul',
      currency: cur,
      period: `As at ${monthLabel(f.month, true)}`,
      filters: filterSummary(),
      generatedBy: user?.email,
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      keyFigures: [
        { label: 'Payables (net of advances)', value: v.current.net },
        { label: 'Advances (included)', value: v.current.advances },
        { label: 'Total payable outstanding', value: v.current.gross },
        { label: 'Over 90 days', value: v.current.over90 },
        { label: 'Vendors with balances', value: v.current.vendorCount, format: 'int' },
        ...(v.previous
          ? [
              { label: `Payables (net) — ${prev}`, value: v.previous.net },
              { label: `Advances — ${prev}`, value: v.previous.advances },
              { label: `Total payable outstanding — ${prev}`, value: v.previous.gross },
            ]
          : []),
      ],
      notes: [
        'Payables (net of advances) = sum of all vendor bucket values for the month. Advances = debit (negative) balances, shown as a positive figure. Total payable outstanding = sum of credit (positive) balances.',
        'Top 10 vendors are ranked on each vendor’s net balance for the month. The source workbook ranks individual aging-bucket lines; see the validation report.',
      ],
      sheets: [
        {
          name: 'Aging by Bucket', title: `Aging by bucket — ${monthLabel(f.month, true)} vs ${f.compareMonth ? monthLabel(f.compareMonth, true) : 'n/a'}`,
          columns: [{ key: 'bucket', header: 'Days outstanding' }, { key: 'current', header: monthLabel(f.month), format: 'amount' }, { key: 'previous', header: prev, format: 'amount' }, { key: 'change', header: 'Change', format: 'amount' }],
          rows: v.buckets.map((b) => ({ bucket: bucketLabel(b.key), current: b.current, previous: b.previous, change: b.current - b.previous })),
        },
        {
          name: 'Aging Groups', title: 'Grouped aging profile',
          columns: [{ key: 'group', header: 'Aging group' }, { key: 'current', header: monthLabel(f.month), format: 'amount' }, { key: 'previous', header: prev, format: 'amount' }, { key: 'change', header: 'Change', format: 'amount' }, { key: 'share', header: 'Share of current', format: 'pct', total: false }],
          rows: v.groups.map((g) => ({ group: g.label, current: g.current, previous: g.previous, change: g.current - g.previous, share: v.current.net ? g.current / v.current.net : null })),
        },
        {
          name: 'Vendor Aging', title: `Vendor-wise aging — ${monthLabel(f.month, true)}`, freezeColumns: 2,
          columns: [
            { key: 'vendor', header: 'Vendor code' }, { key: 'name', header: 'Vendor name', width: 36 }, { key: 'gl', header: 'Category (G/L)', width: 24 },
            ...ds.buckets.map((b) => ({ key: b, header: bucketLabel(b), format: 'amount' as const })),
            { key: 'total', header: 'Total', format: 'amount' }, { key: 'previous', header: prev, format: 'amount' }, { key: 'change', header: 'Change', format: 'amount' },
          ],
          rows: v.vendorLines.filter((x) => x.total !== 0 || x.previous !== 0).map((x) => ({ vendor: x.vendor, name: x.name, gl: x.glTexts.join(', '), ...x.buckets, total: x.total, previous: x.previous, change: x.change })),
        },
        {
          name: 'Top 10 Vendors', title: 'Top 10 payable balances',
          columns: [{ key: 'rank', header: 'Rank', format: 'int', total: false }, { key: 'vendor', header: 'Vendor code' }, { key: 'name', header: 'Vendor name', width: 36 }, { key: 'amount', header: 'Balance', format: 'amount' }, { key: 'share', header: 'Share of net payables', format: 'pct', total: false }],
          rows: [...v.top10.map((x, i) => ({ rank: i + 1, ...x })), { rank: null, vendor: '', name: 'Other payables (advances adjusted)', amount: v.otherAmount, share: v.current.net ? v.otherAmount / v.current.net : null }],
        },
        {
          name: 'Month-wise Aging', title: 'Month-on-month aging', freezeColumns: 1,
          columns: [{ key: 'month', header: 'Month', format: 'month' }, ...ds.buckets.map((b) => ({ key: b, header: bucketLabel(b), format: 'amount' as const })), { key: 'total', header: 'Total', format: 'amount' }, { key: 'change', header: '% change', format: 'pct', total: false }],
          rows: v.monthMatrix.map((m, i) => ({ month: m.month, ...m.buckets, total: m.total, change: v.trend[i].change })),
          totals: false,
        },
        {
          name: 'Account-wise Aging', title: `Account-wise aging — ${monthLabel(f.month, true)}`,
          columns: [{ key: 'bucket', header: 'Days outstanding' }, ...v.glTexts.map((g) => ({ key: g, header: g, format: 'amount' as const })), { key: 'total', header: 'Total', format: 'amount' }],
          rows: v.accountMatrix.map((a) => ({ bucket: bucketLabel(a.bucket), ...a.byGl, total: a.total })),
        },
        {
          name: 'Detail - Selected Month', title: `Source lines — ${monthLabel(f.month, true)}`, freezeColumns: 2,
          columns: [{ key: 'vendor', header: 'Vendor code' }, { key: 'name', header: 'Vendor name', width: 36 }, { key: 'gl', header: 'G/L account' }, { key: 'glText', header: 'G/L account text', width: 24 }, { key: 'month', header: 'Month', format: 'month' }, { key: 'bucket', header: 'Days outstanding' }, { key: 'totalOpen', header: 'Total open items', format: 'amount', total: false }, { key: 'value', header: 'Value', format: 'amount' }],
          rows: v.monthRows.map((r) => ({ ...r, bucket: bucketLabel(r.bucket) })),
        },
        {
          name: 'Detail - All Months', title: 'Source lines — all months (filters applied)', freezeColumns: 2,
          columns: [{ key: 'vendor', header: 'Vendor code' }, { key: 'name', header: 'Vendor name', width: 36 }, { key: 'gl', header: 'G/L account' }, { key: 'glText', header: 'G/L account text', width: 24 }, { key: 'month', header: 'Month', format: 'month' }, { key: 'bucket', header: 'Days outstanding' }, { key: 'value', header: 'Value', format: 'amount' }],
          rows: v.filtered.map((r) => ({ ...r, bucket: bucketLabel(r.bucket) })),
        },
      ],
    };
    await downloadReport(spec);
  };

  const vendorCols: Column<ApVendorLine>[] = [
    { key: 'name', header: 'Vendor', value: (r) => r.name, render: (r) => (<span><span className="cell-strong">{r.name}</span><span className="cell-sub">{r.vendor} · {r.glTexts.join(', ')}</span></span>), wrap: true },
    ...v.bucketDefs.map((b) => ({ key: b.key, header: bucketLabel(b.key), value: (r: ApVendorLine) => r.buckets[b.key] ?? 0, format: 'amount' as const, total: true, hideSm: true })),
    { key: 'total', header: 'Total', value: (r) => r.total, format: 'amount', total: true, render: (r) => <b className={r.total < 0 ? 'neg' : ''}>{fmtAmount(r.total, 2)}</b> },
    { key: 'previous', header: f.compareMonth ? monthLabel(f.compareMonth) : 'Prev', value: (r) => r.previous, format: 'amount', total: true },
    { key: 'change', header: 'Change', value: (r) => r.change, format: 'amount', total: true },
  ];

  const maxCell = Math.max(0, ...v.monthMatrix.flatMap((m) => Object.values(m.buckets)));
  const prevLbl = f.compareMonth ? monthLabel(f.compareMonth) : '';
  const cmp = (a: number, b: number | undefined) => (b == null ? null : pctChange(a, b));
  const groupCats = groupMode === 'grouped' ? v.groups.map((g) => g.label) : v.buckets.map((b) => bucketLabel(b.key));

  return (
    <>
      <HeaderActions>
        <ExportButton onExport={exportAll} />
      </HeaderActions>

      <div className="filterbar" role="search" aria-label="Dashboard filters">
        <Select label="As at month" value={f.month} options={monthOpts} onChange={(m) => set({ month: m, compareMonth: previousSnapshot(ds.months, m) })} width={150} />
        <Select label="Compare with" value={f.compareMonth ?? ''} options={[{ value: '', label: 'No comparison' }, ...monthOpts.filter((o) => o.value !== f.month)]} onChange={(m) => set({ compareMonth: m || null })} width={150} />
        <MultiSelect label="Category (G/L)" options={glOpts} selected={f.gl} onChange={(gl) => set({ gl })} width={190} allLabel="All categories" />
        <MultiSelect label="Aging bucket" options={bucketOpts} selected={f.buckets} onChange={(buckets) => set({ buckets })} width={160} allLabel="All buckets" />
        <MultiSelect label="Vendor" options={vendorOpts} selected={f.vendors} onChange={(vendors) => set({ vendors })} width={210} allLabel="All vendors" searchable />
        <Segmented<BalanceFilter> label="Balance type" value={f.balance} onChange={(balance) => set({ balance })} options={[{ value: 'all', label: 'All' }, { value: 'payables', label: 'Payables' }, { value: 'advances', label: 'Advances' }]} />
        <Select label="Trend from" value={f.rangeFrom ?? ''} options={monthOpts.filter((o) => !f.rangeTo || o.value <= f.rangeTo)} onChange={(m) => set({ rangeFrom: m })} width={130} />
        <Select label="Trend to" value={f.rangeTo ?? ''} options={monthOpts.filter((o) => !f.rangeFrom || o.value >= f.rangeFrom)} onChange={(m) => set({ rangeTo: m })} width={130} />
        <div className="filterbar-actions">
          <button className="btn btn-ghost btn-sm" onClick={reset} disabled={!chips.length}>
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </div>
      <FilterChips items={chips} onReset={reset} />

      {!v.monthRows.length && !v.filtered.length ? (
        <div className="panel">
          <Empty title="No payables match these filters">Adjust or reset the filters to see results.</Empty>
        </div>
      ) : (
        <div className="stack">
          <div className="grid grid-kpi">
            <KpiCard accent label="Payables (net of advances)" value={fmtCompact(v.current.net)} unit={cur} exact={exact(v.current.net, cur)} info="Sum of all vendor balances for the month (credit balances less advances)."
              delta={<Delta value={cmp(v.current.net, v.previous?.net)} sense="neutral" />} compare={v.previous && <span>vs {fmtCompact(v.previous.net)} in {prevLbl}</span>} />
            <KpiCard label="Advances (included)" value={fmtCompact(v.current.advances)} unit={cur} exact={exact(v.current.advances, cur)} info="Debit balances (advances paid to vendors), shown as a positive amount."
              delta={<Delta value={cmp(v.current.advances, v.previous?.advances)} sense="neutral" />} compare={v.previous && <span>vs {fmtCompact(v.previous.advances)}</span>} />
            <KpiCard label="Total payable outstanding" value={fmtCompact(v.current.gross)} unit={cur} exact={exact(v.current.gross, cur)} info="Sum of credit (positive) balances before netting advances."
              delta={<Delta value={cmp(v.current.gross, v.previous?.gross)} sense="neutral" />} compare={v.previous && <span>vs {fmtCompact(v.previous.gross)}</span>} />
            <KpiCard label="Over 90 days" value={fmtCompact(v.current.over90)} unit={cur} exact={exact(v.current.over90, cur)} info="Balances in buckets 91 days and older."
              delta={<span className="badge badge-info">{fmtPct(v.current.over90Share)} of net</span>} compare={v.previous && <span>LM {fmtPct(v.previous.over90Share)}</span>} />
            <KpiCard label="Vendors with balances" value={v.current.vendorCount.toLocaleString()} exact={`${v.monthRows.length.toLocaleString()} aging lines`}
              delta={v.previous ? <Delta value={v.current.vendorCount - v.previous.vendorCount} format="amount" sense="neutral" /> : undefined} compare={v.previous && <span>vs {v.previous.vendorCount} in {prevLbl}</span>} />
          </div>

          <div className="grid grid-12">
            <Panel className="span-7" title="Total payables outstanding" sub={`Month-on-month, ${monthLabel(f.rangeFrom!)} – ${monthLabel(f.rangeTo!)} · click a point to select the month`}>
              <Chart ariaLabel="Payables trend" height={300}
                option={trendOption(t, v.trend.map((x) => monthLabel(x.month)), [{ name: 'Net payables', values: v.trend.map((x) => x.total), changes: v.trend.map((x) => x.change), area: true }], { selectedIndex: v.trend.findIndex((x) => x.month === f.month), currency: cur })}
                onClick={(p) => set({ month: v.trend[p.dataIndex].month, compareMonth: previousSnapshot(ds.months, v.trend[p.dataIndex].month) })} />
            </Panel>
            <Panel className="span-5" title="Aging profile" sub={`${monthLabel(f.month)}${prevLbl ? ` vs ${prevLbl}` : ''} · click a bar to filter`}
              actions={<Segmented value={groupMode} onChange={setGroupMode} options={[{ value: 'grouped', label: 'Grouped' }, { value: 'detailed', label: 'Detailed' }]} />}>
              <Chart ariaLabel="Aging profile by bucket" height={300}
                option={compareBarsOption(t, groupCats, { name: monthLabel(f.month), values: groupMode === 'grouped' ? v.groups.map((g) => g.current) : v.buckets.map((b) => b.current) }, f.compareMonth ? { name: prevLbl, values: groupMode === 'grouped' ? v.groups.map((g) => g.previous) : v.buckets.map((b) => b.previous) } : null, cur)}
                onClick={(p) => {
                  if (groupMode === 'detailed') {
                    const k = v.buckets[p.dataIndex].key;
                    set({ buckets: f.buckets.includes(k) ? f.buckets.filter((x) => x !== k) : [...f.buckets, k] });
                  } else {
                    const g = [[0, 90], [91, 180], [181, 360], [361, 720], [721, 1e9]][p.dataIndex];
                    set({ buckets: v.bucketDefs.filter((d) => d.from >= g[0] && d.from <= g[1]).map((d) => d.key) });
                  }
                }} />
            </Panel>
          </div>

          <div className="grid grid-12">
            <Panel className="span-7" title="Top 10 payable balances" sub={`Net balance per vendor, ${monthLabel(f.month, true)} · click a vendor for details`}>
              {v.top10.length ? (
                <>
                  <Chart ariaLabel="Top 10 vendors" height={330} option={rankBarsOption(t, v.top10.map((x) => ({ label: x.name, value: x.amount, sub: x.vendor })), { currency: cur, shareOf: v.current.net, clickHint: canDetail ? 'Click for vendor drill-down' : undefined })} onClick={(p) => setVendor(v.top10[v.top10.length - 1 - p.dataIndex].vendor)} />
                  <div className="muted" style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--hairline)', paddingTop: 8 }}>
                    <span>Other payables (advances adjusted)</span>
                    <span className="num">{cur} {fmtAmount(v.otherAmount, 0)} · {fmtPct(v.current.net ? v.otherAmount / v.current.net : null)}</span>
                  </div>
                </>
              ) : (
                <Empty title="No vendor balances" />
              )}
            </Panel>
            <Panel className="span-5" title="Category breakdown" sub={`Net payables by G/L category · click to filter`}>
              <Chart ariaLabel="Payables by category" height={190} option={rankBarsOption(t, v.glSplit.map((g) => ({ label: g.glText, value: g.amount })), { currency: cur, shareOf: v.current.net, clickHint: 'Click to filter by this category' })}
                onClick={(p) => {
                  const g = v.glSplit[v.glSplit.length - 1 - p.dataIndex].glText;
                  set({ gl: f.gl.includes(g) ? f.gl.filter((x) => x !== g) : [...f.gl, g] });
                }} />
              <table className="dt" style={{ marginTop: 8 }}>
                <thead><tr><th>Category</th><th className="num">Amount</th><th className="num">Share</th><th className="num">{prevLbl || 'Prev'}</th></tr></thead>
                <tbody>
                  {v.glSplit.map((g) => (
                    <tr key={g.glText}><td>{g.glText}</td><td className="num">{fmtAmount(g.amount, 0)}</td><td className="num">{fmtPct(g.share)}</td><td className="num muted">{fmtAmount(v.compareRows.filter((r) => r.glText === g.glText).reduce((a, r) => a + r.value, 0), 0)}</td></tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          </div>

          <DetailOnly what="The vendor-wise aging table">
          <Panel title="Vendor-wise aging" sub={`${monthLabel(f.month, true)} · ${v.vendorLines.filter((x) => x.total !== 0).length} vendors with a balance${f.compareMonth ? `, plus vendors settled since ${monthLabel(f.compareMonth)}` : ''} · click a row for the vendor drill-down`} flush>
            <DataTable caption="Vendor-wise aging" rows={v.vendorLines.filter((x) => x.total !== 0 || x.previous !== 0)} columns={vendorCols} rowKey={(r) => r.vendor} initialSort={{ key: 'total', dir: 'desc' }} searchPlaceholder="Search vendor name or code…" onRowClick={(r) => setVendor(r.vendor)} />
          </Panel>
          </DetailOnly>

          <Panel title="Month-on-month aging" sub="Net payables by aging bucket for every snapshot in the trend range. Shading intensity reflects amount." flush>
            <div className="table-wrap" style={{ maxHeight: 520 }}>
              <table className="dt">
                <caption className="sr-only">Month-on-month aging matrix</caption>
                <thead><tr><th>Month</th>{ds.buckets.map((b) => <th key={b} className="num">{bucketLabel(b)}</th>)}<th className="num">Total</th><th className="num">MoM</th></tr></thead>
                <tbody>
                  {v.monthMatrix.map((m, i) => (
                    <tr key={m.month} className="clickable" onClick={() => set({ month: m.month, compareMonth: previousSnapshot(ds.months, m.month) })} style={m.month === f.month ? { outline: '2px solid var(--accent)', outlineOffset: -2 } : undefined}>
                      <td className="cell-strong nowrap">{monthLabel(m.month)}</td>
                      {ds.buckets.map((b) => {
                        const val = m.buckets[b] ?? 0;
                        return <td key={b} className={`num ${val < 0 ? 'neg' : ''}`} style={{ background: heatColor(val, maxCell, theme === 'dark') }}>{val ? fmtAmount(val, 0) : '–'}</td>;
                      })}
                      <td className="num"><b>{fmtAmount(m.total, 0)}</b></td>
                      <td className="num">{v.trend[i].change == null ? '—' : <Delta value={v.trend[i].change} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="Account-wise aging" sub={`Aging bucket by G/L category, ${monthLabel(f.month, true)}`} flush>
            <div className="table-wrap">
              <table className="dt">
                <thead><tr><th>Days outstanding</th>{v.glTexts.map((g) => <th className="num" key={g}>{g}</th>)}<th className="num">Total</th></tr></thead>
                <tbody>
                  {v.accountMatrix.map((a) => (
                    <tr key={a.bucket}><td>{bucketLabel(a.bucket)}</td>{v.glTexts.map((g) => <td key={g} className={`num ${(a.byGl[g] ?? 0) < 0 ? 'neg' : ''}`}>{a.byGl[g] ? fmtAmount(a.byGl[g], 2) : '–'}</td>)}<td className="num"><b>{fmtAmount(a.total, 2)}</b></td></tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><td>Total</td>{v.glTexts.map((g) => <td key={g} className="num">{fmtAmount(v.accountMatrix.reduce((s, a) => s + (a.byGl[g] ?? 0), 0), 2)}</td>)}<td className="num">{fmtAmount(v.current.net, 2)}</td></tr>
                </tfoot>
              </table>
            </div>
          </Panel>
        </div>
      )}
      <VendorDrawer ds={ds} meta={meta} f={f} vendor={vendor} onClose={() => setVendor(null)} currency={cur} />
    </>
  );
}

function VendorDrawer({ ds, meta, f, vendor, onClose, currency }: { ds: ApDataset; meta: DatasetMeta; f: ApFilters; vendor: string | null; onClose: () => void; currency: string }) {
  const t = useChartTokens();
  const { platform } = useSession();
  const h = useMemo(() => (vendor ? apVendorHistory(ds, f, vendor) : null), [ds, f, vendor]);
  if (!vendor || !h) return null;
  const monthRows = h.rows.filter((r) => r.month === f.month);
  const cur = monthRows.reduce((a, r) => a + r.value, 0);
  const prev = f.compareMonth ? h.rows.filter((r) => r.month === f.compareMonth).reduce((a, r) => a + r.value, 0) : null;
  const exportVendor = () =>
    downloadReport({
      fileName: `AP-Vendor-${vendor}-${stamp()}`,
      title: `Vendor statement — ${h.name}`,
      company: platform?.settings.companyName ?? 'Hulul',
      currency,
      period: `As at ${monthLabel(f.month, true)}`,
      filters: [{ label: 'Vendor', value: `${h.name} (${vendor})` }],
      keyFigures: [{ label: `Balance ${monthLabel(f.month)}`, value: cur }, ...(prev != null ? [{ label: `Balance ${monthLabel(f.compareMonth!)}`, value: prev }] : [])],
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      sheets: [
        { name: 'History', title: 'Month-end balance history', columns: [{ key: 'month', header: 'Month', format: 'month' }, { key: 'total', header: 'Balance', format: 'amount' }], rows: h.history, totals: false },
        { name: 'Aging lines', title: 'All aging lines', columns: [{ key: 'month', header: 'Month', format: 'month' }, { key: 'glText', header: 'Category' }, { key: 'bucket', header: 'Days outstanding' }, { key: 'value', header: 'Value', format: 'amount' }], rows: h.rows.map((r) => ({ ...r, bucket: bucketLabel(r.bucket) })) },
      ],
    });
  return (
    <Drawer open onClose={onClose} title={h.name} sub={`Vendor ${vendor} · ${Array.from(new Set(h.rows.map((r) => r.glText))).join(', ')}`} actions={<ExportButton onExport={exportVendor} label="Excel" />}>
      <div className="grid grid-3">
        <KpiCard label={`Balance ${monthLabel(f.month)}`} value={fmtCompact(cur)} unit={currency} exact={exact(cur, currency)} />
        <KpiCard label={`Balance ${f.compareMonth ? monthLabel(f.compareMonth) : '—'}`} value={prev == null ? '—' : fmtCompact(prev)} unit={prev == null ? undefined : currency} />
        <KpiCard label="Change" value={prev == null ? '—' : fmtCompact(cur - prev)} delta={prev != null ? <Delta value={pctChange(cur, prev)} /> : undefined} />
      </div>
      <Panel title="Balance history" sub="All snapshots (filters applied)">
        <Chart ariaLabel="Vendor balance history" height={220} option={trendOption(t, h.history.map((x) => monthLabel(x.month)), [{ name: 'Balance', values: h.history.map((x) => x.total), area: true }], { selectedIndex: h.history.findIndex((x) => x.month === f.month), currency })} />
      </Panel>
      <Panel title={`Aging lines — ${monthLabel(f.month, true)}`} flush>
        <DataTable caption="Vendor aging lines" searchable={false} rows={monthRows} rowKey={(r) => r.bucket + r.gl} columns={[
          { key: 'bucket', header: 'Days outstanding', value: (r) => bucketLabel(r.bucket) },
          { key: 'gl', header: 'Category', value: (r) => r.glText },
          { key: 'value', header: 'Value', value: (r) => r.value, format: 'amount', total: true },
        ]} />
      </Panel>
    </Drawer>
  );
}
