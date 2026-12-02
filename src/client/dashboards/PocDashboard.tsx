import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { DatasetMeta, PnlLine, PocDataset } from '@shared/types';
import { computePoc, defaultPocFilters, scenarios, type PocFilters, type ProjectRow } from '@shared/engines/poc';
import { fmtAmount, fmtCompact, fmtPct, monthLabel, safeDiv } from '@shared/util';
import type { ColFormat, ReportSpec } from '@shared/export';
import { Chart, useChartTokens } from '../components/Chart';
import { DashboardFrame, HeaderActions } from '../components/DashboardFrame';
import { DataTable, type Column } from '../components/DataTable';
import { Alert, Delta, Drawer, Empty, ExportButton, FilterChips, KpiCard, MultiSelect, Panel, Segmented, Select, exact, type ActiveFilter } from '../components/ui';
import { groupedBarsOption, pairedBarsOption, rankBarsOption } from '../lib/charts';
import { downloadReport, stamp } from '../lib/exportExcel';
import { useModuleData } from '../lib/useModuleData';
import { useSession } from '../lib/session';
import { DetailOnly, useDashAccess } from '../lib/access';

const MODULE = 'projects-poc';
const BANDS: { value: PocFilters['pocBand']; label: string }[] = [
  { value: 'all', label: 'Any POC %' }, { value: 'lt50', label: '< 50%' }, { value: '50to90', label: '50–90%' }, { value: '90to100', label: '90–100%' }, { value: 'over100', label: '> 100% (cost over EAC)' }, { value: 'none', label: 'No estimate' },
];
/** Cost / expense lines: favourable variance = budget − actual (as in the workbook). */
const isCostLine = (label: string) => /cost|expense|allocation|finance|zakat/i.test(label) && !/profit|income/i.test(label);

export default function PocDashboard() {
  const state = useModuleData<PocDataset>(MODULE);
  return (
    <DashboardFrame moduleId={MODULE} title="Projects & POC" eyebrow="Performance · Project portfolio & P&L" state={state}>
      {({ data, meta }) => <Body ds={data} meta={meta} />}
    </DashboardFrame>
  );
}

function Body({ ds, meta }: { ds: PocDataset; meta: DatasetMeta }) {
  const [view, setView] = useState<'portfolio' | 'pnl'>('portfolio');
  return (
    <>
      <div style={{ marginBottom: 14 }}>
        <Segmented value={view} onChange={setView} options={[{ value: 'portfolio', label: 'Project portfolio' }, { value: 'pnl', label: 'P&L performance' }]} />
      </div>
      {view === 'portfolio' ? <Portfolio ds={ds} meta={meta} /> : <Pnl ds={ds} meta={meta} />}
    </>
  );
}

function Portfolio({ ds, meta }: { ds: PocDataset; meta: DatasetMeta }) {
  const t = useChartTokens();
  const { platform, user } = useSession();
  const [f, setF] = useState<PocFilters>(defaultPocFilters);
  const [proj, setProjRaw] = useState<string | null>(null);
  const { canDetail } = useDashAccess();
  const setProj = (v: string | null) => (canDetail || v === null) && setProjRaw(v);
  const v = useMemo(() => computePoc(ds, f), [ds, f]);
  const set = (p: Partial<PocFilters>) => setF((x) => ({ ...x, ...p }));
  const reset = () => setF(defaultPocFilters());
  const cur = ds.currency;
  const asAt = monthLabel(ds.month, true);
  const opt = (k: keyof ProjectRow) => Array.from(new Set(v.all.map((r) => String(r[k] ?? '')).filter(Boolean))).sort().map((x) => ({ value: x, label: x }));

  const chips: ActiveFilter[] = [];
  (['groups', 'statuses', 'regions', 'categories', 'customers'] as const).forEach((k) => f[k].forEach((x) => chips.push({ key: k + x, label: x, onRemove: () => set({ [k]: f[k].filter((y) => y !== x) } as Partial<PocFilters>) })));
  if (f.pocBand !== 'all') chips.push({ key: 'band', label: `POC ${BANDS.find((b) => b.value === f.pocBand)?.label}`, onRemove: () => set({ pocBand: 'all' }) });

  const topUnbilled = [...v.rows].filter((r) => r.unbilled > 0).sort((a, b) => b.unbilled - a.unbilled).slice(0, 10);
  const cols: Column<ProjectRow>[] = [
    { key: 'id', header: 'Project', value: (r) => `${r.id} ${r.name}`, wrap: true, render: (r) => <span><span className="cell-strong">{r.id} · {r.name}</span><span className="cell-sub">{r.customer} · {r.region} · {r.category}</span></span> },
    { key: 'status', header: 'Status', value: (r) => r.status, hideSm: true, render: (r) => <span className={`badge ${/completed/i.test(r.status) ? 'badge-info' : /over 100/i.test(r.status) ? 'badge-warn' : 'badge-accent'}`}>{r.status}</span> },
    { key: 'cv', header: 'Contract', value: (r) => r.contractValue, format: 'amount', total: true },
    { key: 'poc', header: 'POC %', value: (r) => r.poc, format: 'pct', render: (r) => (r.poc == null ? <span className="badge badge-warn">No estimate</span> : <span className={r.poc > 1 ? 'neg' : ''}>{fmtPct(r.poc)}</span>) },
    { key: 'rev', header: 'Revenue to date', value: (r) => r.revenueRecognised, format: 'amount', total: true },
    { key: 'billed', header: 'Billed', value: (r) => r.billed, format: 'amount', total: true, hideSm: true },
    { key: 'unbilled', header: 'Unbilled', value: (r) => r.unbilled, format: 'amount', total: true },
    { key: 'rm', header: `Revenue ${monthLabel(ds.month)}`, value: (r) => r.revenueMonth, format: 'amount', total: true, hideSm: true },
    { key: 'cost', header: 'Cost to date', value: (r) => r.costToDate, format: 'amount', total: true, hideSm: true },
    { key: 'margin', header: 'EAC margin', value: (r) => r.eacMargin, format: 'pct', hideSm: true },
  ];

  const exportAll = async () => {
    const tt = (label: string, x: (typeof v.byRegion)[number]['t']) => ({ label, count: x.count, contract: x.contractValue, revenue: x.revenueRecognised, billed: x.billed, unbilled: x.unbilled, cost: x.costToDate, revenueMonth: x.revenueMonth });
    const groupCols = [{ key: 'label', header: 'Group', width: 30 }, { key: 'count', header: 'Projects', format: 'int' as ColFormat }, { key: 'contract', header: 'Contract value', format: 'amount' as ColFormat }, { key: 'revenue', header: 'Revenue recognised', format: 'amount' as ColFormat }, { key: 'billed', header: 'Billed', format: 'amount' as ColFormat }, { key: 'unbilled', header: 'Unbilled', format: 'amount' as ColFormat }, { key: 'cost', header: 'Cost to date', format: 'amount' as ColFormat }, { key: 'revenueMonth', header: `Revenue ${monthLabel(ds.month)}`, format: 'amount' as ColFormat }];
    const spec: ReportSpec = {
      fileName: `Projects-POC-${ds.month}-${stamp()}`,
      title: 'Project Portfolio (POC) Report',
      company: platform?.settings.companyName ?? 'Hulul',
      currency: cur,
      period: `As at ${asAt}`,
      generatedBy: user?.email,
      filters: chips.map((c) => ({ label: 'Filter', value: c.label })),
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      keyFigures: [
        { label: 'Projects', value: v.t.count, format: 'int' }, { label: 'Contract value', value: v.t.contractValue }, { label: 'Revenue recognised to date', value: v.t.revenueRecognised },
        { label: 'Billed to date', value: v.t.billed }, { label: 'Unbilled revenue', value: v.t.unbilled }, { label: `Unbilled movement ${monthLabel(ds.month)}`, value: v.t.unbilledMovement },
        { label: `Revenue booked ${monthLabel(ds.month)}`, value: v.t.revenueMonth }, { label: 'Cost to date', value: v.t.costToDate }, { label: 'Accrued cost balance', value: v.t.accrued }, { label: 'Remaining contract value', value: v.t.remaining },
      ],
      notes: [
        'POC % = cost to date ÷ EAC cost; revenue recognised = POC % × contract value (capped at 100%; projects without an EAC estimate recognise 100%, as in the workbook). Unbilled = revenue recognised − billed.',
        'Revenue for the month = billed in month + unbilled movement (as in the workbook Summary and P&L). Cells where the workbook deviates from the standard formulas are kept and listed in the Adjustments sheet.',
      ],
      sheets: [
        { name: 'Projects', title: `Project register — ${asAt}`, freezeColumns: 2, columns: [
          { key: 'id', header: 'Project ID' }, { key: 'name', header: 'Project', width: 40 }, { key: 'customer', header: 'Customer', width: 32 }, { key: 'region', header: 'Region' }, { key: 'category', header: 'Category' }, { key: 'group', header: 'Group' }, { key: 'status', header: 'Status', width: 28 },
          { key: 'contractValue', header: 'Contract value', format: 'amount' }, { key: 'estCost', header: 'Budget cost', format: 'amount' }, { key: 'eacCost', header: 'EAC cost', format: 'amount' }, { key: 'costToDate', header: 'Cost to date', format: 'amount' }, { key: 'poc', header: 'POC %', format: 'pct', total: false },
          { key: 'revenueRecognised', header: 'Revenue recognised', format: 'amount' }, { key: 'billed', header: 'Billed to date', format: 'amount' }, { key: 'unbilled', header: 'Unbilled', format: 'amount' }, { key: 'unbilledMovement', header: 'Unbilled movement', format: 'amount' },
          { key: 'revenueMonth', header: `Revenue ${monthLabel(ds.month)}`, format: 'amount' }, { key: 'costMonth', header: `Cost ${monthLabel(ds.month)}`, format: 'amount' }, { key: 'accruedBalance', header: 'Accrued cost', format: 'amount' }, { key: 'remaining', header: 'Remaining contract', format: 'amount' }, { key: 'eacMargin', header: 'EAC margin', format: 'pct', total: false },
        ], rows: v.rows },
        { name: 'By Group', title: 'Portfolio by status group', columns: groupCols, rows: v.byGroup.map((g) => tt(g.group, g.t)) },
        { name: 'By Region', title: 'Portfolio by region', columns: groupCols, rows: v.byRegion.map((g) => tt(g.key, g.t)) },
        { name: 'By Category', title: 'Portfolio by category', columns: groupCols, rows: v.byCategory.map((g) => tt(g.key, g.t)) },
        { name: 'Monthly Recognition', title: 'POC revenue and cost recognised by month (register)', columns: [{ key: 'month', header: 'Month', format: 'month' }, { key: 'revenue', header: 'POC revenue', format: 'amount' }, { key: 'cost', header: 'Cost', format: 'amount' }], rows: v.monthly },
        { name: 'Adjustments', title: 'Workbook cells deviating from the standard POC formulas', columns: [{ key: 'id', header: 'Project' }, { key: 'field', header: 'Field' }, { key: 'formula', header: 'Workbook formula', width: 60 }, { key: 'workbookValue', header: 'Workbook value', format: 'amount' }, { key: 'standardValue', header: 'Standard formula value', format: 'amount' }], rows: v.rows.flatMap((r) => r.overrides.map((o) => ({ id: r.id, ...o }))) },
      ],
    };
    await downloadReport(spec);
  };

  return (
    <>
      <HeaderActions><ExportButton onExport={exportAll} /></HeaderActions>
      <div className="filterbar" role="search" aria-label="Portfolio filters">
        <MultiSelect label="Group" options={opt('group')} selected={f.groups} onChange={(groups) => set({ groups })} width={180} allLabel="All groups" />
        <MultiSelect label="Status" options={opt('status')} selected={f.statuses} onChange={(statuses) => set({ statuses })} width={200} allLabel="All statuses" />
        <MultiSelect label="Region" options={opt('region')} selected={f.regions} onChange={(regions) => set({ regions })} width={140} allLabel="All regions" />
        <MultiSelect label="Category" options={opt('category')} selected={f.categories} onChange={(categories) => set({ categories })} width={150} allLabel="All categories" />
        <MultiSelect label="Customer" options={opt('customer')} selected={f.customers} onChange={(customers) => set({ customers })} width={200} allLabel="All customers" searchable />
        <Select label="POC band" value={f.pocBand} options={BANDS} onChange={(pocBand) => set({ pocBand })} width={170} />
        <div className="filterbar-actions"><button className="btn btn-ghost btn-sm" onClick={reset} disabled={!chips.length}><RotateCcw size={14} /> Reset</button></div>
      </div>
      <FilterChips items={chips} onReset={reset} />
      {!v.rows.length ? <div className="panel"><Empty title="No projects match these filters" /></div> : (
        <div className="stack">
          <div className="grid grid-kpi">
            <KpiCard label="Contract value" value={fmtCompact(v.t.contractValue)} unit={cur} exact={exact(v.t.contractValue, cur)} compare={<span>{v.t.count} projects · {fmtCompact(v.t.remaining)} remaining</span>} info="Remaining = contract value − revenue recognised" />
            <KpiCard label="Revenue recognised" value={fmtCompact(v.t.revenueRecognised)} unit={cur} exact={exact(v.t.revenueRecognised, cur)} delta={<span className="badge badge-info">{fmtPct(safeDiv(v.t.revenueRecognised, v.t.contractValue))} of contract</span>} />
            <KpiCard label="Billed to date" value={fmtCompact(v.t.billed)} unit={cur} exact={exact(v.t.billed, cur)} compare={<span>{fmtCompact(v.t.billedMonth)} billed in {monthLabel(ds.month)}</span>} />
            <KpiCard accent label="Unbilled revenue" value={fmtCompact(v.t.unbilled)} unit={cur} exact={exact(v.t.unbilled, cur)} delta={<Delta value={v.t.unbilledMovement} format="amount" sense="lower-better" />} compare={<span>movement in {monthLabel(ds.month)}</span>} />
            <KpiCard label={`Revenue booked ${monthLabel(ds.month)}`} value={fmtCompact(v.t.revenueMonth)} unit={cur} exact={exact(v.t.revenueMonth, cur)} info="Billed in month + unbilled movement (workbook Summary / P&L)" compare={<span>cost {fmtCompact(v.t.costMonth)} in month</span>} />
          </div>
          <div className="grid grid-12">
            <Panel className="span-7" title="Revenue recognised vs billed by region" sub="Gap = unbilled revenue">
              <Chart ariaLabel="Revenue vs billed by region" height={260} option={pairedBarsOption(t, v.byRegion.map((r) => r.key), { name: 'Billed', values: v.byRegion.map((r) => r.t.billed) }, { name: 'Revenue recognised', values: v.byRegion.map((r) => r.t.revenueRecognised) }, { currency: cur })} />
            </Panel>
            <Panel className="span-5" title="Projects by POC %" sub="Click a band to filter">
              <Chart ariaLabel="POC distribution" height={260} option={groupedBarsOption(t, v.pocBands.map((b) => b.label), [{ name: 'Projects', values: v.pocBands.map((b) => b.count) }], { format: 'count', clickHint: 'Click to filter' })} onClick={(p) => set({ pocBand: v.pocBands[p.dataIndex].band })} />
            </Panel>
          </div>
          <div className="grid grid-12">
            <Panel className="span-6" title="Largest unbilled balances" sub="Top 10 projects · click for detail">
              {topUnbilled.length ? <Chart ariaLabel="Top unbilled projects" height={300} option={rankBarsOption(t, topUnbilled.map((r) => ({ label: `${r.id} · ${r.name}`, value: r.unbilled, sub: r.customer })), { currency: cur, shareOf: v.t.unbilled, clickHint: 'Click for project detail' })} onClick={(p) => setProj(topUnbilled[topUnbilled.length - 1 - p.dataIndex].id)} /> : <Empty title="No unbilled balances" />}
            </Panel>
            <Panel className="span-6" title="POC revenue and cost by month" sub="Recognised per the project register (filters applied)">
              <Chart ariaLabel="Monthly POC revenue and cost" height={300} option={groupedBarsOption(t, v.monthly.map((m) => monthLabel(m.month)), [{ name: 'POC revenue', values: v.monthly.map((m) => m.revenue) }, { name: 'Cost', values: v.monthly.map((m) => m.cost), slot: 1 }], { currency: cur })} />
            </Panel>
          </div>
          <Panel title="By category" flush>
            <DataTable caption="Portfolio by category" searchable={false} rows={v.byCategory} rowKey={(r) => r.key} columns={[
              { key: 'k', header: 'Category', value: (r) => r.key, render: (r) => <b>{r.key}</b> },
              { key: 'n', header: 'Projects', value: (r) => r.t.count, format: 'int', total: true },
              { key: 'cv', header: 'Contract value', value: (r) => r.t.contractValue, format: 'amount', total: true },
              { key: 'rv', header: 'Revenue recognised', value: (r) => r.t.revenueRecognised, format: 'amount', total: true },
              { key: 'b', header: 'Billed', value: (r) => r.t.billed, format: 'amount', total: true },
              { key: 'u', header: 'Unbilled', value: (r) => r.t.unbilled, format: 'amount', total: true },
              { key: 'c', header: 'Cost to date', value: (r) => r.t.costToDate, format: 'amount', total: true },
            ]} />
          </Panel>
          <DetailOnly what="The project register">
          <Panel title="Project register" sub={`${v.rows.length} projects · as at ${asAt} · click a project for detail`} flush>
            <DataTable caption="Project register" rows={v.rows} columns={cols} rowKey={(r) => r.id + r.name} initialSort={{ key: 'unbilled', dir: 'desc' }} searchPlaceholder="Search project, customer, ID…" onRowClick={(r) => setProj(r.id)} />
          </Panel>
          </DetailOnly>
        </div>
      )}
      <ProjectDrawer ds={ds} row={proj ? v.all.find((r) => r.id === proj) ?? null : null} onClose={() => setProj(null)} />
    </>
  );
}

function ProjectDrawer({ ds, row, onClose }: { ds: PocDataset; row: ProjectRow | null; onClose: () => void }) {
  const t = useChartTokens();
  if (!row) return null;
  const cur = ds.currency;
  return (
    <Drawer open onClose={onClose} title={`${row.id} · ${row.name}`} sub={`${row.customer} · ${row.region} · ${row.category} · ${row.status}`}>
      {row.overrides.length > 0 && (
        <Alert kind="warn">
          <b>Workbook adjustments on this project.</b>
          {row.overrides.map((o) => <div key={o.field} className="mono" style={{ marginTop: 4 }}>{o.field}: {o.formula} — workbook {fmtAmount(o.workbookValue, 2)} vs standard {fmtAmount(o.standardValue, 2)}</div>)}
        </Alert>
      )}
      <div className="grid grid-3">
        <KpiCard label="POC %" value={row.poc == null ? 'No estimate' : fmtPct(row.poc)} compare={row.pmPoc != null ? <span>PM estimate {fmtPct(row.pmPoc)}</span> : undefined} />
        <KpiCard label="Revenue recognised" value={fmtCompact(row.revenueRecognised)} unit={cur} exact={exact(row.revenueRecognised, cur)} />
        <KpiCard label="Unbilled" value={fmtCompact(row.unbilled)} unit={cur} exact={exact(row.unbilled, cur)} delta={<Delta value={row.unbilledMovement} format="amount" />} />
      </div>
      <Panel title="Contract & cost">
        <dl className="stat-list">
          <dt>Contract value</dt><dd>{fmtAmount(row.contractValue, 2)}</dd>
          <dt>· of which variations</dt><dd>{fmtAmount(row.variation, 2)}</dd>
          <dt>Budget cost / budget margin</dt><dd>{fmtAmount(row.estCost, 2)} · {fmtPct(row.budgetMargin)}</dd>
          <dt>EAC cost / EAC margin</dt><dd>{fmtAmount(row.eacCost, 2)} · {fmtPct(row.eacMargin)}</dd>
          <dt>Cost to date</dt><dd>{fmtAmount(row.costToDate, 2)}</dd>
          <dt>Cost in {monthLabel(ds.month)}</dt><dd>{fmtAmount(row.costMonth, 2)}</dd>
          <dt>Accrued cost balance</dt><dd>{fmtAmount(row.accruedBalance, 2)}</dd>
          <dt>Billed to date ({fmtPct(row.billedPct)} of contract)</dt><dd>{fmtAmount(row.billed, 2)}</dd>
          <dt>Revenue booked in {monthLabel(ds.month)}</dt><dd>{fmtAmount(row.revenueMonth, 2)}</dd>
          <dt>Remaining contract value</dt><dd>{fmtAmount(row.remaining, 2)}</dd>
          <dt>Start / end</dt><dd>{row.startDate ?? '—'} → {row.endDate ?? '—'}</dd>
        </dl>
      </Panel>
      {row.monthlyRevenue.some((x) => x) || row.monthlyCost.some((x) => x) ? (
        <Panel title="Monthly recognition">
          <Chart ariaLabel="Monthly recognition" height={220} option={groupedBarsOption(t, ds.months.map((m) => monthLabel(m)), [{ name: 'POC revenue', values: row.monthlyRevenue }, { name: 'Cost', values: row.monthlyCost, slot: 1 }], { currency: cur })} />
        </Panel>
      ) : null}
      {row.pmComments && <Panel title="PM comments"><div style={{ fontSize: 13 }}>{row.pmComments}</div></Panel>}
    </Drawer>
  );
}

// ------------------------------------------------------------------ P&L performance

type Horizon = 'month' | 'cumulative' | 'year';
const HZ: Record<Horizon, { cols: [string, string][]; label: string }> = {
  month: { label: 'Month', cols: [['mBudget', 'Budget'], ['mForecast', 'Forecast'], ['mActual', 'Actual'], ['mPY', 'Prior year']] },
  cumulative: { label: 'Year to date', cols: [['cBudget', 'Budget'], ['cForecast', 'Forecast'], ['cActual', 'Actual'], ['cPY', 'Prior year']] },
  year: { label: 'Full year', cols: [['yBudget', 'Budget'], ['yActual', 'Actual YTD'], ['yRemaining', 'Remaining forecast'], ['yTotal', 'Outlook (actual + forecast)'], ['yPY', 'Prior year (FY)']] },
};

function Pnl({ ds, meta }: { ds: PocDataset; meta: DatasetMeta }) {
  const t = useChartTokens();
  const { platform, user } = useSession();
  const [hz, setHz] = useState<Horizon>('cumulative');
  const [down, setDown] = useState(ds.scenarios ? Math.round(ds.scenarios.downPct * 100) : 5);
  const [up, setUp] = useState(ds.scenarios ? Math.round(ds.scenarios.upPct * 100) : 5);
  const [segView, setSegView] = useState<'monthly' | 'cumulative'>('cumulative');
  const cur = ds.currency;
  const cfg = HZ[hz];
  const actualKey = hz === 'year' ? 'yTotal' : hz === 'month' ? 'mActual' : 'cActual';
  const budgetKey = hz === 'year' ? 'yBudget' : hz === 'month' ? 'mBudget' : 'cBudget';
  const pyKey = hz === 'year' ? 'yPY' : hz === 'month' ? 'mPY' : 'cPY';
  const find = (re: RegExp) => ds.pnl.find((l) => re.test(l.label.toLowerCase()));
  const rev = find(/^revenues?/), gp = find(/^gross profit/), oi = find(/^operating income/), pbz = find(/^profit before/);
  const sc = useMemo(() => scenarios(ds, down / 100, up / 100), [ds, down, up]);
  const variance = (l: PnlLine, a: string, b: string) => {
    const x = l.v[a], y = l.v[b];
    if (x == null || y == null) return null;
    if (l.isPct) return x - y;
    return isCostLine(l.label) ? y - x : x - y;
  };
  const card = (l: PnlLine | undefined, label: string) =>
    l ? (
      <KpiCard label={`${label} — ${hz === 'year' ? 'outlook' : 'actual'}`} value={fmtCompact(l.v[actualKey])} unit={cur} exact={exact(l.v[actualKey], cur)}
        delta={<Delta value={safeDiv((l.v[actualKey] ?? 0) - (l.v[budgetKey] ?? 0), Math.abs(l.v[budgetKey] ?? 0))} sense="higher-better" />}
        compare={<span>vs budget {fmtCompact(l.v[budgetKey])} · PY {fmtCompact(l.v[pyKey])}</span>} />
    ) : null;

  const exportPnl = async () => {
    const mcols = (prefix: string) => cfg.cols.map(([k, h]) => ({ key: k, header: `${prefix}${h}`, format: 'amount' as ColFormat, total: false }));
    const lineRows = (lines: PnlLine[]) => lines.map((l) => ({ label: l.label, fmt: l.isPct ? 'pct' : 'amount', ...l.v, varBud: variance(l, actualKey, budgetKey), varPY: variance(l, actualKey, pyKey) }));
    const spec: ReportSpec = {
      fileName: `PnL-Performance-${ds.month}-${hz}-${stamp()}`,
      title: `P&L Performance — ${cfg.label}`,
      company: platform?.settings.companyName ?? 'Hulul',
      currency: cur,
      period: `${cfg.label} to ${monthLabel(ds.month, true)}`,
      generatedBy: user?.email,
      filters: [{ label: 'View', value: cfg.label }, { label: 'Scenario range', value: `−${down}% / +${up}%` }],
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      keyFigures: [rev, gp, oi, pbz].filter(Boolean).map((l) => ({ label: `${l!.label.trim()} (${hz === 'year' ? 'outlook' : 'actual'})`, value: l!.v[actualKey] ?? null, note: `Budget ${fmtAmount(l!.v[budgetKey] ?? null, 0)}` })),
      notes: ['Variances follow the workbook convention: for revenue and profit lines actual − budget; for cost and expense lines budget − actual (positive = favourable).'],
      sheets: [
        { name: 'P&L', title: `P&L — ${cfg.label}`, totals: false, rowFormatKey: 'fmt', columns: [{ key: 'label', header: 'Line', width: 38 }, ...mcols(''), { key: 'varBud', header: 'Variance vs budget', format: 'amount', total: false }, { key: 'varPY', header: 'Variance vs PY', format: 'amount', total: false }], rows: lineRows(ds.pnl) },
        { name: 'Revenue by Stream', title: 'Revenue by stream', totals: false, columns: [{ key: 'label', header: 'Stream', width: 32 }, ...mcols(''), { key: 'varBud', header: 'Variance vs budget', format: 'amount', total: false }], rows: lineRows(ds.streamsRevenue) },
        { name: 'Cost by Stream', title: 'Cost of revenue by stream', totals: false, columns: [{ key: 'label', header: 'Stream', width: 32 }, ...mcols(''), { key: 'varBud', header: 'Variance vs budget', format: 'amount', total: false }], rows: lineRows(ds.streamsCost) },
        { name: 'Segments', title: `Region and business segments (${segView})`, totals: false, columns: [{ key: 'label', header: 'Line', width: 34 }, ...ds.segmentColumns.map((c) => ({ key: c, header: c, format: 'amount' as ColFormat }))], rows: ds.segments.map((s) => ({ label: s.label, ...(segView === 'monthly' ? s.monthly : s.cumulative) })) },
        { name: 'Scenarios', title: `Full-year scenarios (−${down}% / +${up}%)`, totals: false, columns: [{ key: 'label', header: 'Line', width: 30 }, { key: 'budget', header: 'Budget', format: 'amount' }, { key: 'actual', header: 'Actual YTD', format: 'amount' }, { key: 'forecast', header: 'Remaining forecast', format: 'amount' }, { key: 'base', header: 'Base (actual + forecast)', format: 'amount' }, { key: 'conservative', header: `Conservative (−${down}%)`, format: 'amount' }, { key: 'optimistic', header: `Optimistic (+${up}%)`, format: 'amount' }], rows: sc },
      ],
    };
    await downloadReport(spec);
  };

  const streams = ds.streamsRevenue.filter((l) => !/^total/i.test(l.label));
  return (
    <>
      <HeaderActions><ExportButton onExport={exportPnl} /></HeaderActions>
      <div className="filterbar" role="search" aria-label="P&L filters">
        <Segmented<Horizon> label="View" value={hz} onChange={setHz} options={[{ value: 'month', label: `Month (${monthLabel(ds.month)})` }, { value: 'cumulative', label: 'Year to date' }, { value: 'year', label: 'Full-year outlook' }]} />
        <label className="field" style={{ width: 150 }}><span className="field-label">Conservative −%</span><input className="input" type="number" min={0} max={50} step={1} value={down} onChange={(e) => setDown(Math.max(0, Math.min(50, Number(e.target.value) || 0)))} /></label>
        <label className="field" style={{ width: 150 }}><span className="field-label">Optimistic +%</span><input className="input" type="number" min={0} max={50} step={1} value={up} onChange={(e) => setUp(Math.max(0, Math.min(50, Number(e.target.value) || 0)))} /></label>
        <div className="filterbar-actions"><button className="btn btn-ghost btn-sm" onClick={() => { setHz('cumulative'); setDown(ds.scenarios ? Math.round(ds.scenarios.downPct * 100) : 5); setUp(ds.scenarios ? Math.round(ds.scenarios.upPct * 100) : 5); }}><RotateCcw size={14} /> Reset</button></div>
      </div>
      <div className="stack">
        <div className="grid grid-kpi">{card(rev, 'Revenue')}{card(gp, 'Gross profit')}{card(oi, 'Operating income')}{card(pbz, 'Profit before Zakat')}</div>
        <div className="grid grid-12">
          <Panel className="span-7" title={`Revenue by stream — ${cfg.label.toLowerCase()}`} sub="Budget vs actual">
            <Chart ariaLabel="Revenue by stream" height={260} option={pairedBarsOption(t, streams.map((s) => s.label.replace('Maintenance and ', '')), { name: 'Budget', values: streams.map((s) => s.v[budgetKey] ?? 0) }, { name: hz === 'year' ? 'Outlook' : 'Actual', values: streams.map((s) => s.v[actualKey] ?? 0) }, { currency: cur })} />
          </Panel>
          <Panel className="span-5" title="Gross profit by stream" sub={`${hz === 'year' ? 'Outlook' : 'Actual'} revenue − cost of revenue`}>
            <Chart ariaLabel="Gross profit by stream" height={260} option={rankBarsOption(t, streams.map((s) => ({ label: s.label.replace('Maintenance and ', ''), value: (s.v[actualKey] ?? 0) - (ds.streamsCost.find((c) => c.label === s.label)?.v[actualKey] ?? 0) })).sort((a, b) => b.value - a.value), { currency: cur })} />
          </Panel>
        </div>
        <Panel title={`Income statement — ${cfg.label.toLowerCase()}`} sub="Variances: revenue & profit = actual − budget; costs = budget − actual (positive = favourable)" flush>
          <PnlTable lines={ds.pnl} cols={cfg.cols} actualKey={actualKey} budgetKey={budgetKey} pyKey={pyKey} variance={variance} />
        </Panel>
        <div className="stack">
          <Panel title="Revenue by stream" flush><PnlTable lines={ds.streamsRevenue} cols={cfg.cols} actualKey={actualKey} budgetKey={budgetKey} pyKey={pyKey} variance={variance} /></Panel>
          <Panel title="Cost of revenue by stream" flush><PnlTable lines={ds.streamsCost} cols={cfg.cols} actualKey={actualKey} budgetKey={budgetKey} pyKey={pyKey} variance={variance} /></Panel>
        </div>
        {ds.segments.length > 0 && (
          <Panel title="Region & business segments" sub="Revenue, cost and profit allocated by region and business line" flush actions={<Segmented value={segView} onChange={setSegView} options={[{ value: 'monthly', label: monthLabel(ds.month) }, { value: 'cumulative', label: 'Year to date' }]} />}>
            <div className="table-wrap">
              <table className="dt">
                <thead><tr><th>Line</th>{ds.segmentColumns.map((c) => <th key={c} className="num">{c}</th>)}</tr></thead>
                <tbody>{ds.segments.map((s) => <tr key={s.label}><td className={/profit|income/i.test(s.label) ? 'cell-strong' : ''}>{s.label}</td>{ds.segmentColumns.map((c) => { const x = (segView === 'monthly' ? s.monthly : s.cumulative)[c] ?? null; return <td key={c} className={`num ${x != null && x < 0 ? 'neg' : ''}`}>{fmtAmount(x, 0)}</td>; })}</tr>)}</tbody>
              </table>
            </div>
          </Panel>
        )}
        {sc.length > 0 && (
          <Panel title="Full-year scenarios" sub={`Base = actual YTD + remaining forecast; conservative and optimistic flex revenue and cost of revenue by −${down}% / +${up}%. Operating expenses extrapolate YTD actuals (workbook method).`} flush>
            <div className="table-wrap">
              <table className="dt">
                <thead><tr><th>Line</th><th className="num">Budget</th><th className="num">Actual YTD</th><th className="num">Remaining forecast</th><th className="num">Base</th><th className="num">Conservative (−{down}%)</th><th className="num">Optimistic (+{up}%)</th></tr></thead>
                <tbody>{sc.map((l) => <tr key={l.label}><td className={/profit|income/i.test(l.label) ? 'cell-strong' : ''}>{l.label}</td>{[l.budget, l.actual, l.forecast, l.base, l.conservative, l.optimistic].map((x, i) => <td key={i} className={`num ${x != null && x < 0 ? 'neg' : ''}`}>{fmtAmount(x, 0)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </Panel>
        )}
      </div>
    </>
  );
}

function PnlTable({ lines, cols, actualKey, budgetKey, pyKey, variance }: { lines: PnlLine[]; cols: [string, string][]; actualKey: string; budgetKey: string; pyKey: string; variance: (l: PnlLine, a: string, b: string) => number | null }) {
  const fmt = (l: PnlLine, x: number | null) => (l.isPct ? fmtPct(x) : fmtAmount(x, 0));
  return (
    <div className="table-wrap">
      <table className="dt">
        <thead><tr><th>Line</th>{cols.map(([k, h]) => <th key={k} className="num">{h}</th>)}<th className="num">vs budget</th><th className="num">vs PY</th></tr></thead>
        <tbody>
          {lines.map((l, i) => {
            const vb = variance(l, actualKey, budgetKey), vp = variance(l, actualKey, pyKey);
            const strong = /profit|income|^total/i.test(l.label);
            return (
              <tr key={i} style={strong ? { background: 'var(--surface-2)' } : undefined}>
                <td className={strong ? 'cell-strong' : l.isPct ? 'muted' : ''}>{l.isPct ? '  margin %' : l.label}</td>
                {cols.map(([k]) => <td key={k} className={`num ${!l.isPct && (l.v[k] ?? 0) < 0 ? 'neg' : ''} ${l.isPct ? 'muted' : ''}`}>{fmt(l, l.v[k])}</td>)}
                <td className="num">{vb == null ? '—' : <span style={{ color: vb >= 0 ? 'var(--good)' : 'var(--critical)' }}>{l.isPct ? `${(vb * 100).toFixed(1)} pp` : fmtAmount(vb, 0)}</span>}</td>
                <td className="num">{vp == null ? '—' : <span style={{ color: vp >= 0 ? 'var(--good)' : 'var(--critical)' }}>{l.isPct ? `${(vp * 100).toFixed(1)} pp` : fmtAmount(vp, 0)}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
