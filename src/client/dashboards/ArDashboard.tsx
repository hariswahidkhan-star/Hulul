import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { ArDataset, DatasetMeta } from '@shared/types';
import { arCustomerHistory, computeAr, custTypeOf, defaultArFilters, type ArCustomerLine, type ArFilters } from '@shared/engines/ar';
import { previousSnapshot } from '@shared/engines/ap';
import { AR_GROUPS } from '@shared/buckets';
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

const MODULE = 'ar-aging';
const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

export default function ArDashboard() {
  const state = useModuleData<ArDataset>(MODULE);
  return (
    <DashboardFrame moduleId={MODULE} title="Accounts Receivable Aging" eyebrow="Working capital · Receivables" state={state}>
      {({ data, meta }) => <ArBody ds={data} meta={meta} />}
    </DashboardFrame>
  );
}

function ArBody({ ds, meta }: { ds: ArDataset; meta: DatasetMeta }) {
  const t = useChartTokens();
  const [theme] = useTheme();
  const { platform, user } = useSession();
  const [f, setF] = useState<ArFilters>(() => defaultArFilters(ds));
  const [groupMode, setGroupMode] = useState<'grouped' | 'detailed'>('grouped');
  const [agingView, setAgingView] = useState<'receivable' | 'retention'>('receivable');
  const [customer, setCustomerRaw] = useState<string | null>(null);
  const { canDetail } = useDashAccess();
  const setCustomer = (v: string | null) => (canDetail || v === null) && setCustomerRaw(v);
  const v = useMemo(() => computeAr(ds, f), [ds, f]);
  const cur = ds.currency;
  const set = (patch: Partial<ArFilters>) => setF((x) => ({ ...x, ...patch }));
  const reset = () => setF(defaultArFilters(ds));
  const defaults = defaultArFilters(ds);

  const monthOpts = ds.months.map((m) => ({ value: m, label: monthLabel(m, true) }));
  const custOpts = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of ds.rows) if (!m.has(r.customer) || r.recType !== 'Retention') m.set(r.customer, r.name);
    return Array.from(m.entries()).map(([value, label]) => ({ value, label, sub: value })).sort((a, b) => a.label.localeCompare(b.label));
  }, [ds]);
  const typeOpts = useMemo(() => Array.from(new Set(ds.rows.map(custTypeOf))).sort().map((x) => ({ value: x, label: title(x) })), [ds]);
  const glOpts = useMemo(() => Array.from(new Set(ds.rows.map((r) => r.glText))).sort().map((x) => ({ value: x, label: x.replace('Trade Accounts Receivable - ', 'Trade AR – ') })), [ds]);
  const bucketOpts = ds.buckets.map((b) => ({ value: b, label: b }));
  const prevLbl = f.compareMonth ? monthLabel(f.compareMonth) : '';

  const chips: ActiveFilter[] = [];
  if (f.month !== defaults.month) chips.push({ key: 'm', label: `Month: ${monthLabel(f.month)}`, onRemove: () => set({ month: defaults.month, compareMonth: defaults.compareMonth }) });
  if (f.compareMonth !== previousSnapshot(ds.months, f.month)) chips.push({ key: 'c', label: `Compare: ${f.compareMonth ? monthLabel(f.compareMonth) : 'none'}`, onRemove: () => set({ compareMonth: previousSnapshot(ds.months, f.month) }) });
  f.custTypes.forEach((x) => chips.push({ key: 't' + x, label: title(x), onRemove: () => set({ custTypes: f.custTypes.filter((y) => y !== x) }) }));
  f.gl.forEach((x) => chips.push({ key: 'g' + x, label: x, onRemove: () => set({ gl: f.gl.filter((y) => y !== x) }) }));
  f.buckets.forEach((x) => chips.push({ key: 'b' + x, label: x, onRemove: () => set({ buckets: f.buckets.filter((y) => y !== x) }) }));
  f.customers.forEach((x) => chips.push({ key: 'u' + x, label: custOpts.find((o) => o.value === x)?.label ?? x, onRemove: () => set({ customers: f.customers.filter((y) => y !== x) }) }));
  if (f.rangeFrom !== defaults.rangeFrom || f.rangeTo !== defaults.rangeTo) chips.push({ key: 'r', label: `Trend ${monthLabel(f.rangeFrom!)}–${monthLabel(f.rangeTo!)}`, onRemove: () => set({ rangeFrom: defaults.rangeFrom, rangeTo: defaults.rangeTo }) });

  const filterSummary = () => {
    const out: { label: string; value: string }[] = [];
    if (f.custTypes.length) out.push({ label: 'Customer type', value: f.custTypes.join(', ') });
    if (f.gl.length) out.push({ label: 'G/L account', value: f.gl.join(', ') });
    if (f.buckets.length) out.push({ label: 'Aging buckets', value: f.buckets.join(', ') });
    if (f.customers.length) out.push({ label: 'Customers', value: f.customers.map((x) => custOpts.find((o) => o.value === x)?.label ?? x).join(', ') });
    out.push({ label: 'Comparison month', value: f.compareMonth ? monthLabel(f.compareMonth, true) : 'None' });
    out.push({ label: 'Trend range', value: `${monthLabel(f.rangeFrom!, true)} – ${monthLabel(f.rangeTo!, true)}` });
    return out;
  };

  const exportAll = async () => {
    const spec: ReportSpec = {
      fileName: `AR-Aging-${f.month}-${stamp()}`,
      title: 'Accounts Receivable Aging Report',
      company: platform?.settings.companyName ?? 'Hulul',
      currency: cur,
      period: `As at ${monthLabel(f.month, true)}`,
      filters: filterSummary(),
      generatedBy: user?.email,
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      keyFigures: [
        { label: 'Receivable (incl. retention)', value: v.current.total },
        { label: 'Retention', value: v.current.retention },
        { label: 'Receivable (net of retention)', value: v.current.net },
        { label: 'Over 360 days', value: v.current.over360 },
        { label: 'Customers with balances', value: v.current.customerCount, format: 'int' },
        ...(v.previous ? [
          { label: `Receivable (incl. retention) — ${prevLbl}`, value: v.previous.total },
          { label: `Retention — ${prevLbl}`, value: v.previous.retention },
          { label: `Receivable (net of retention) — ${prevLbl}`, value: v.previous.net },
        ] : []),
      ],
      notes: [
        'Receivable (incl. retention) = sum of "Receivables" for the month, including retention lines (G/L Customers Retention). Retention = retention table "Total Grand" for the month. Net = Receivable − Retention.',
        'Retention aging uses the retention table bucket columns matched by month. The source workbook\'s retention-aging block returns zero because of a 1st-of-month vs month-end date mismatch; see the validation report.',
      ],
      sheets: [
        { name: 'Aging by Bucket', title: `Receivable aging by bucket — ${monthLabel(f.month, true)}`,
          columns: [{ key: 'bucket', header: 'Aging bucket' }, { key: 'current', header: monthLabel(f.month), format: 'amount' }, { key: 'previous', header: prevLbl || 'Prev', format: 'amount' }, { key: 'change', header: 'Change', format: 'amount' }, { key: 'retention', header: 'Retention', format: 'amount' }],
          rows: v.buckets.map((b) => ({ bucket: b.key, current: b.current, previous: b.previous, change: b.current - b.previous, retention: b.retention })) },
        { name: 'Aging Groups', title: 'Grouped aging profile',
          columns: [{ key: 'group', header: 'Aging group' }, { key: 'current', header: monthLabel(f.month), format: 'amount' }, { key: 'previous', header: prevLbl || 'Prev', format: 'amount' }, { key: 'retention', header: 'Retention', format: 'amount' }, { key: 'retentionPrev', header: `Retention ${prevLbl}`, format: 'amount' }],
          rows: v.groups.map((g) => ({ group: g.label, ...g })) },
        { name: 'Customer Aging', title: `Customer-wise aging — ${monthLabel(f.month, true)}`, freezeColumns: 2,
          columns: [{ key: 'customer', header: 'Customer' }, { key: 'name', header: 'Customer name', width: 38 }, { key: 'custType', header: 'Customer type' }, ...ds.buckets.map((b) => ({ key: b, header: b, format: 'amount' as const })), { key: 'total', header: 'Total', format: 'amount' }, { key: 'retention', header: 'Of which retention (table)', format: 'amount' }, { key: 'previous', header: prevLbl || 'Prev', format: 'amount' }, { key: 'change', header: 'Change', format: 'amount' }],
          rows: v.customerLines.filter((c) => c.total !== 0 || c.previous !== 0).map((c) => ({ ...c, ...c.buckets })) },
        { name: 'Top 10 Customers', title: 'Top 10 receivable balances',
          columns: [{ key: 'rank', header: 'Rank', format: 'int', total: false }, { key: 'customer', header: 'Customer' }, { key: 'name', header: 'Customer name', width: 38 }, { key: 'recType', header: 'Receivable type' }, { key: 'amount', header: 'Balance', format: 'amount' }, { key: 'share', header: 'Share', format: 'pct', total: false }],
          rows: [...v.top10.map((x, i) => ({ rank: i + 1, ...x })), { rank: null, customer: '', name: 'Other', recType: '', amount: v.otherAmount, share: v.current.total ? v.otherAmount / v.current.total : null }] },
        { name: 'Customer Type', title: 'Receivables by customer type',
          columns: [{ key: 'type', header: 'Customer type' }, { key: 'amount', header: 'Amount', format: 'amount' }, { key: 'share', header: 'Share', format: 'pct', total: false }],
          rows: v.typeSplit },
        { name: 'Month-wise Aging', title: 'Month-on-month aging', freezeColumns: 1, totals: false,
          columns: [{ key: 'month', header: 'Month', format: 'month' }, ...ds.buckets.map((b) => ({ key: b, header: b, format: 'amount' as const })), { key: 'total', header: 'Total receivable', format: 'amount' }, { key: 'retention', header: 'Retention', format: 'amount' }, { key: 'net', header: 'Net of retention', format: 'amount' }, { key: 'change', header: '% change', format: 'pct' }],
          rows: v.monthMatrix.map((m, i) => ({ month: m.month, ...m.buckets, total: m.total, retention: v.trend[i].retention, net: v.trend[i].net, change: v.trend[i].change })) },
        { name: 'Retention Detail', title: `Retention by customer — ${monthLabel(f.month, true)}`,
          columns: [{ key: 'customer', header: 'Customer' }, { key: 'name', header: 'Name', width: 36 }, { key: 'custTypeDesc', header: 'Customer type' }, { key: 'glText', header: 'G/L account', width: 30 }, ...ds.buckets.map((b) => ({ key: b, header: b, format: 'amount' as const })), { key: 'total', header: 'Total Grand', format: 'amount' }],
          rows: v.retentionMonth.map((r) => ({ ...r, ...r.buckets })) },
        { name: 'Detail - Selected Month', title: `Source lines — ${monthLabel(f.month, true)}`, freezeColumns: 2,
          columns: [{ key: 'customer', header: 'Customer' }, { key: 'name', header: 'Name', width: 36 }, { key: 'gl', header: 'G/L account' }, { key: 'glText', header: 'G/L account text', width: 32 }, { key: 'custTypeDesc', header: 'Customer type' }, { key: 'paymentTerms', header: 'Payment terms' }, { key: 'month', header: 'Month', format: 'month' }, { key: 'bucket', header: 'Aging bucket' }, { key: 'recType', header: 'Rec. type' }, { key: 'value', header: 'Receivables', format: 'amount' }],
          rows: v.monthRows },
        { name: 'Detail - All Months', title: 'Source lines — all months (filters applied)', freezeColumns: 2,
          columns: [{ key: 'customer', header: 'Customer' }, { key: 'name', header: 'Name', width: 36 }, { key: 'glText', header: 'G/L account text', width: 32 }, { key: 'custTypeDesc', header: 'Customer type' }, { key: 'month', header: 'Month', format: 'month' }, { key: 'bucket', header: 'Aging bucket' }, { key: 'recType', header: 'Rec. type' }, { key: 'value', header: 'Receivables', format: 'amount' }],
          rows: v.filtered },
      ],
    };
    await downloadReport(spec);
  };

  const custCols: Column<ArCustomerLine>[] = [
    { key: 'name', header: 'Customer', value: (r) => r.name, wrap: true, render: (r) => (<span><span className="cell-strong">{r.name}</span><span className="cell-sub">{r.customer} · {title(r.custType)}</span></span>) },
    ...v.bucketDefs.map((b) => ({ key: b.key, header: b.key.replace(' Days', ''), value: (r: ArCustomerLine) => r.buckets[b.key] ?? 0, format: 'amount' as const, total: true, hideSm: true })),
    { key: 'total', header: 'Total', value: (r) => r.total, format: 'amount', total: true, render: (r) => <b className={r.total < 0 ? 'neg' : ''}>{fmtAmount(r.total, 2)}</b> },
    { key: 'retention', header: 'Retention', value: (r) => r.retention, format: 'amount', total: true },
    { key: 'previous', header: prevLbl || 'Prev', value: (r) => r.previous, format: 'amount', total: true },
    { key: 'change', header: 'Change', value: (r) => r.change, format: 'amount', total: true },
  ];

  const maxCell = Math.max(0, ...v.monthMatrix.flatMap((m) => Object.values(m.buckets)));
  const cmp = (a: number, b: number | undefined) => (b == null ? null : pctChange(a, b));
  const ret = agingView === 'retention';
  const cats = groupMode === 'grouped' ? v.groups.map((g) => g.label) : v.buckets.map((b) => b.key.replace(' Days', ''));
  const curVals = groupMode === 'grouped' ? v.groups.map((g) => (ret ? g.retention : g.current)) : v.buckets.map((b) => (ret ? b.retention : b.current));
  const prevVals = groupMode === 'grouped' ? v.groups.map((g) => (ret ? g.retentionPrev : g.previous)) : v.buckets.map((b) => (ret ? b.retentionPrev : b.previous));

  return (
    <>
      <HeaderActions>
        <ExportButton onExport={exportAll} />
      </HeaderActions>
      <div className="filterbar" role="search" aria-label="Dashboard filters">
        <Select label="As at month" value={f.month} options={monthOpts} onChange={(m) => set({ month: m, compareMonth: previousSnapshot(ds.months, m) })} width={150} />
        <Select label="Compare with" value={f.compareMonth ?? ''} options={[{ value: '', label: 'No comparison' }, ...monthOpts.filter((o) => o.value !== f.month)]} onChange={(m) => set({ compareMonth: m || null })} width={150} />
        <MultiSelect label="Customer type" options={typeOpts} selected={f.custTypes} onChange={(custTypes) => set({ custTypes })} width={170} allLabel="All types" />
        <MultiSelect label="G/L account" options={glOpts} selected={f.gl} onChange={(gl) => set({ gl })} width={190} allLabel="All accounts" />
        <MultiSelect label="Aging bucket" options={bucketOpts} selected={f.buckets} onChange={(buckets) => set({ buckets })} width={150} allLabel="All buckets" />
        <MultiSelect label="Customer" options={custOpts} selected={f.customers} onChange={(customers) => set({ customers })} width={210} allLabel="All customers" searchable />
        <Select label="Trend from" value={f.rangeFrom ?? ''} options={monthOpts.filter((o) => !f.rangeTo || o.value <= f.rangeTo)} onChange={(m) => set({ rangeFrom: m })} width={130} />
        <Select label="Trend to" value={f.rangeTo ?? ''} options={monthOpts.filter((o) => !f.rangeFrom || o.value >= f.rangeFrom)} onChange={(m) => set({ rangeTo: m })} width={130} />
        <div className="filterbar-actions">
          <button className="btn btn-ghost btn-sm" onClick={reset} disabled={!chips.length}>
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </div>
      <FilterChips items={chips} onReset={reset} />

      {!v.filtered.length ? (
        <div className="panel"><Empty title="No receivables match these filters">Adjust or reset the filters to see results.</Empty></div>
      ) : (
        <div className="stack">
          <div className="grid grid-kpi">
            <KpiCard accent label="Receivable (incl. retention)" value={fmtCompact(v.current.total)} unit={cur} exact={exact(v.current.total, cur)} info="Sum of Receivables for the month, including retention lines."
              delta={<Delta value={cmp(v.current.total, v.previous?.total)} />} compare={v.previous && <span>vs {fmtCompact(v.previous.total)} in {prevLbl}</span>} />
            <KpiCard label="Retention" value={fmtCompact(v.current.retention)} unit={cur} exact={exact(v.current.retention, cur)} info="Retention table Total Grand for the month."
              delta={<Delta value={cmp(v.current.retention, v.previous?.retention)} />} compare={v.previous && <span>vs {fmtCompact(v.previous.retention)}</span>} />
            <KpiCard label="Receivable (net of retention)" value={fmtCompact(v.current.net)} unit={cur} exact={exact(v.current.net, cur)} info="Receivable including retention less retention."
              delta={<Delta value={cmp(v.current.net, v.previous?.net)} />} compare={v.previous && <span>vs {fmtCompact(v.previous.net)}</span>} />
            <KpiCard label="Over 360 days" value={fmtCompact(v.current.over360)} unit={cur} exact={exact(v.current.over360, cur)} info="Balances in the 'Over 360 Days' bucket."
              delta={<span className="badge badge-info">{fmtPct(v.current.over360Share)} of total</span>} compare={v.previous && <span>LM {fmtPct(v.previous.over360Share)}</span>} />
            <KpiCard label="Customers with balances" value={v.current.customerCount.toLocaleString()} exact={`${v.monthRows.length.toLocaleString()} aging lines`}
              delta={v.previous ? <Delta value={v.current.customerCount - v.previous.customerCount} format="amount" /> : undefined} compare={v.previous && <span>vs {v.previous.customerCount} in {prevLbl}</span>} />
          </div>

          <div className="grid grid-12">
            <Panel className="span-7" title="Total receivable outstanding" sub={`Including retention, with the retention balance shown separately · click a point to select the month`}>
              <Chart ariaLabel="Receivables trend" height={300}
                option={trendOption(t, v.trend.map((x) => monthLabel(x.month)), [
                  { name: 'Receivable (incl. retention)', values: v.trend.map((x) => x.total), changes: v.trend.map((x) => x.change), area: true },
                  { name: 'Retention', values: v.trend.map((x) => x.retention) },
                ], { selectedIndex: v.trend.findIndex((x) => x.month === f.month), currency: cur })}
                onClick={(p) => set({ month: v.trend[p.dataIndex].month, compareMonth: previousSnapshot(ds.months, v.trend[p.dataIndex].month) })} />
            </Panel>
            <Panel className="span-5" title="Aging profile" sub={`${ret ? 'Retention' : 'Receivable'} · ${monthLabel(f.month)}${prevLbl ? ` vs ${prevLbl}` : ''} · click to filter`}
              actions={<>
                <Segmented value={agingView} onChange={setAgingView} options={[{ value: 'receivable', label: 'Receivable' }, { value: 'retention', label: 'Retention' }]} />
                <Segmented value={groupMode} onChange={setGroupMode} options={[{ value: 'grouped', label: 'Grouped' }, { value: 'detailed', label: '13 buckets' }]} />
              </>}>
              <Chart ariaLabel="Receivable aging profile" height={300}
                option={compareBarsOption(t, cats, { name: monthLabel(f.month), values: curVals }, f.compareMonth ? { name: prevLbl, values: prevVals } : null, cur)}
                onClick={(p) => {
                  if (groupMode === 'detailed') {
                    const k = v.buckets[p.dataIndex].key;
                    set({ buckets: f.buckets.includes(k) ? f.buckets.filter((x) => x !== k) : [...f.buckets, k] });
                  } else {
                    const g = AR_GROUPS[p.dataIndex];
                    set({ buckets: v.bucketDefs.filter((d) => d.from >= g.from && (g.to == null || d.from <= g.to)).map((d) => d.key) });
                  }
                }} />
            </Panel>
          </div>

          <div className="grid grid-12">
            <Panel className="span-7" title="Top 10 receivable balances" sub={`Ranked by customer and receivable type, ${monthLabel(f.month, true)} · click for customer drill-down`}>
              {v.top10.length ? (
                <>
                  <Chart ariaLabel="Top 10 customers" height={330}
                    option={rankBarsOption(t, v.top10.map((x) => ({ label: x.recType === 'Retention' ? `${x.name} · retention` : x.name, value: x.amount, sub: `${x.customer} · ${x.recType}` })), { currency: cur, shareOf: v.current.total, clickHint: canDetail ? 'Click for customer drill-down' : undefined })}
                    onClick={(p) => setCustomer(v.top10[v.top10.length - 1 - p.dataIndex].customer)} />
                  <div className="muted" style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--hairline)', paddingTop: 8 }}>
                    <span>Other customers</span>
                    <span className="num">{cur} {fmtAmount(v.otherAmount, 0)} · {fmtPct(v.current.total ? v.otherAmount / v.current.total : null)}</span>
                  </div>
                </>
              ) : <Empty title="No customer balances" />}
            </Panel>
            <Panel className="span-5" title="Customer category" sub="Receivables by customer type · click to filter">
              <Chart ariaLabel="Receivables by customer type" height={220} option={rankBarsOption(t, v.typeSplit.map((x) => ({ label: title(x.type), value: x.amount })), { currency: cur, shareOf: v.current.total, clickHint: 'Click to filter by this type' })}
                onClick={(p) => {
                  const x = v.typeSplit[v.typeSplit.length - 1 - p.dataIndex].type;
                  set({ custTypes: f.custTypes.includes(x) ? f.custTypes.filter((y) => y !== x) : [...f.custTypes, x] });
                }} />
              <table className="dt" style={{ marginTop: 8 }}>
                <thead><tr><th>Type</th><th className="num">Amount</th><th className="num">Share</th></tr></thead>
                <tbody>{v.typeSplit.map((x) => <tr key={x.type}><td>{title(x.type)}</td><td className={`num ${x.amount < 0 ? 'neg' : ''}`}>{fmtAmount(x.amount, 0)}</td><td className="num">{fmtPct(x.share)}</td></tr>)}</tbody>
              </table>
            </Panel>
          </div>

          <DetailOnly what="The customer-wise aging table">
          <Panel title="Customer-wise aging" sub={`${monthLabel(f.month, true)} · ${v.customerLines.filter((x) => x.total !== 0).length} customers with a balance${f.compareMonth ? `, plus customers settled since ${monthLabel(f.compareMonth)}` : ''} · click a row for the customer drill-down`} flush>
            <DataTable caption="Customer-wise aging" rows={v.customerLines.filter((c) => c.total !== 0 || c.previous !== 0)} columns={custCols} rowKey={(r) => r.customer} initialSort={{ key: 'total', dir: 'desc' }} searchPlaceholder="Search customer name or code…" onRowClick={(r) => setCustomer(r.customer)} />
          </Panel>
          </DetailOnly>

          <Panel title="Month-on-month aging" sub="Receivables by aging bucket for every snapshot in the trend range · click a row to select the month" flush>
            <div className="table-wrap" style={{ maxHeight: 520 }}>
              <table className="dt">
                <caption className="sr-only">Month-on-month aging matrix</caption>
                <thead><tr><th>Month</th>{ds.buckets.map((b) => <th key={b} className="num">{b.replace(' Days', '')}</th>)}<th className="num">Total</th><th className="num">Retention</th><th className="num">Net</th><th className="num">MoM</th></tr></thead>
                <tbody>
                  {v.monthMatrix.map((m, i) => (
                    <tr key={m.month} className="clickable" onClick={() => set({ month: m.month, compareMonth: previousSnapshot(ds.months, m.month) })} style={m.month === f.month ? { outline: '2px solid var(--accent)', outlineOffset: -2 } : undefined}>
                      <td className="cell-strong nowrap">{monthLabel(m.month)}</td>
                      {ds.buckets.map((b) => {
                        const val = m.buckets[b] ?? 0;
                        return <td key={b} className={`num ${val < 0 ? 'neg' : ''}`} style={{ background: heatColor(val, maxCell, theme === 'dark') }}>{val ? fmtCompact(val) : '–'}</td>;
                      })}
                      <td className="num"><b>{fmtAmount(m.total, 0)}</b></td>
                      <td className="num">{fmtAmount(v.trend[i].retention, 0)}</td>
                      <td className="num">{fmtAmount(v.trend[i].net, 0)}</td>
                      <td className="num">{v.trend[i].change == null ? '—' : <Delta value={v.trend[i].change} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}
      <CustomerDrawer ds={ds} meta={meta} f={f} customer={customer} onClose={() => setCustomer(null)} currency={cur} />
    </>
  );
}

function CustomerDrawer({ ds, meta, f, customer, onClose, currency }: { ds: ArDataset; meta: DatasetMeta; f: ArFilters; customer: string | null; onClose: () => void; currency: string }) {
  const t = useChartTokens();
  const { platform } = useSession();
  const h = useMemo(() => (customer ? arCustomerHistory(ds, f, customer) : null), [ds, f, customer]);
  if (!customer || !h) return null;
  const monthRows = h.rows.filter((r) => r.month === f.month);
  const cur = monthRows.reduce((a, r) => a + r.value, 0);
  const curRet = h.history.find((x) => x.month === f.month)?.retention ?? 0;
  const prev = f.compareMonth ? h.rows.filter((r) => r.month === f.compareMonth).reduce((a, r) => a + r.value, 0) : null;
  const names = Array.from(new Set(h.rows.map((r) => r.name)));
  const exportCustomer = () =>
    downloadReport({
      fileName: `AR-Customer-${customer}-${stamp()}`,
      title: `Customer statement — ${names[0] ?? customer}`,
      company: platform?.settings.companyName ?? 'Hulul',
      currency,
      period: `As at ${monthLabel(f.month, true)}`,
      filters: [{ label: 'Customer', value: `${names.join(' / ')} (${customer})` }],
      keyFigures: [{ label: `Receivable ${monthLabel(f.month)}`, value: cur }, { label: `Retention ${monthLabel(f.month)}`, value: curRet }, ...(prev != null ? [{ label: `Receivable ${monthLabel(f.compareMonth!)}`, value: prev }] : [])],
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      sheets: [
        { name: 'History', title: 'Month-end history', totals: false, columns: [{ key: 'month', header: 'Month', format: 'month' }, { key: 'total', header: 'Receivable', format: 'amount' }, { key: 'retention', header: 'Retention', format: 'amount' }], rows: h.history },
        { name: 'Aging lines', title: 'All aging lines', columns: [{ key: 'month', header: 'Month', format: 'month' }, { key: 'name', header: 'Name' }, { key: 'glText', header: 'G/L account' }, { key: 'bucket', header: 'Aging bucket' }, { key: 'recType', header: 'Rec. type' }, { key: 'value', header: 'Receivables', format: 'amount' }], rows: h.rows },
      ],
    });
  return (
    <Drawer open onClose={onClose} title={names[0] ?? customer} sub={`Customer ${customer}${names.length > 1 ? ` · also "${names.slice(1).join('", "')}"` : ''}`} actions={<ExportButton onExport={exportCustomer} label="Excel" />}>
      <div className="grid grid-3">
        <KpiCard label={`Receivable ${monthLabel(f.month)}`} value={fmtCompact(cur)} unit={currency} exact={exact(cur, currency)} />
        <KpiCard label="Of which retention" value={fmtCompact(curRet)} unit={currency} exact={exact(curRet, currency)} />
        <KpiCard label={`Change vs ${f.compareMonth ? monthLabel(f.compareMonth) : '—'}`} value={prev == null ? '—' : fmtCompact(cur - prev)} delta={prev != null ? <Delta value={pctChange(cur, prev)} /> : undefined} />
      </div>
      <Panel title="Balance history" sub="All snapshots (filters applied)">
        <Chart ariaLabel="Customer balance history" height={220} option={trendOption(t, h.history.map((x) => monthLabel(x.month)), [{ name: 'Receivable', values: h.history.map((x) => x.total), area: true }, { name: 'Retention', values: h.history.map((x) => x.retention) }], { selectedIndex: h.history.findIndex((x) => x.month === f.month), currency })} />
      </Panel>
      <Panel title={`Aging lines — ${monthLabel(f.month, true)}`} flush>
        <DataTable caption="Customer aging lines" searchable={false} rows={monthRows} rowKey={(r) => r.bucket + r.gl + r.recType + r.name} columns={[
          { key: 'bucket', header: 'Aging bucket', value: (r) => r.bucket },
          { key: 'gl', header: 'G/L account', value: (r) => r.glText, wrap: true },
          { key: 'type', header: 'Type', value: (r) => r.recType },
          { key: 'value', header: 'Receivables', value: (r) => r.value, format: 'amount', total: true },
        ]} />
      </Panel>
    </Drawer>
  );
}
