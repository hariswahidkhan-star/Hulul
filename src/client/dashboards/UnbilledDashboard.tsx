import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { DatasetMeta, UnbilledDataset, UnbilledRow } from '@shared/types';
import { computeUnbilled, defaultUnbilledFilters, rowBalance, type UnbilledFilters, type UnbilledGroupLine } from '@shared/engines/unbilled';
import { fmtAmount, fmtCompact, fmtPct, monthLabel, safeDiv } from '@shared/util';
import type { ReportSpec } from '@shared/export';
import { Chart, useChartTokens } from '../components/Chart';
import { DashboardFrame, HeaderActions } from '../components/DashboardFrame';
import { DataTable, type Column } from '../components/DataTable';
import { Alert, Drawer, Empty, ExportButton, FilterChips, KpiCard, MultiSelect, Panel, Segmented, Select, exact, type ActiveFilter } from '../components/ui';
import { compareBarsOption, groupedBarsOption, rankBarsOption } from '../lib/charts';
import { downloadReport, stamp } from '../lib/exportExcel';
import { useModuleData } from '../lib/useModuleData';
import { useSession } from '../lib/session';
import { DetailOnly, useDashAccess } from '../lib/access';

const MODULE = 'unbilled-revenue';
const bl = (k: string) => k.trim().replace(/\s+/g, ' ');

export default function UnbilledDashboard() {
  const state = useModuleData<UnbilledDataset>(MODULE);
  return (
    <DashboardFrame moduleId={MODULE} title="Unbilled Revenue Aging" eyebrow="Revenue · Accrued (unbilled) revenue" state={state}>
      {({ data, meta }) => <Body ds={data} meta={meta} />}
    </DashboardFrame>
  );
}

function Body({ ds, meta }: { ds: UnbilledDataset; meta: DatasetMeta }) {
  const t = useChartTokens();
  const { platform, user } = useSession();
  const [f, setF] = useState<UnbilledFilters>(defaultUnbilledFilters);
  const [groupView, setGroupView] = useState<'grouped' | 'detailed'>('detailed');
  const [tableView, setTableView] = useState<'customers' | 'projects' | 'entries'>('customers');
  const [drill, setDrillRaw] = useState<{ kind: 'customer' | 'project'; key: string } | null>(null);
  const { canDetail } = useDashAccess();
  const setDrill = (v: { kind: 'customer' | 'project'; key: string } | null) => (canDetail || v === null) && setDrillRaw(v);
  const v = useMemo(() => computeUnbilled(ds, f), [ds, f]);
  const set = (p: Partial<UnbilledFilters>) => setF((x) => ({ ...x, ...p }));
  const reset = () => setF(defaultUnbilledFilters());
  const cur = ds.currency;
  const asAt = ds.asAt ? new Date(ds.asAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

  const opts = useMemo(() => {
    const uniq = (xs: string[]) => Array.from(new Set(xs.filter(Boolean))).sort();
    const projects = new Map<string, string>();
    for (const r of ds.rows) if (r.wbs && !projects.has(r.wbs)) projects.set(r.wbs, r.project.trim());
    const periods = uniq(ds.rows.map((r) => r.period ?? ''));
    return {
      customers: uniq(ds.rows.map((r) => r.customer)).map((c) => ({ value: c, label: c })),
      projects: Array.from(projects.entries()).sort().map(([value, label]) => ({ value, label: `${value} · ${label}` })),
      types: uniq(ds.rows.map((r) => r.type)).map((x) => ({ value: x, label: x })),
      docTypes: uniq(ds.rows.map((r) => r.docType)).map((x) => ({ value: x, label: x })),
      periods: periods.map((p) => ({ value: p, label: monthLabel(p, true) })),
    };
  }, [ds]);

  const chips: ActiveFilter[] = [];
  f.customers.forEach((x) => chips.push({ key: 'c' + x, label: x, onRemove: () => set({ customers: f.customers.filter((y) => y !== x) }) }));
  f.projects.forEach((x) => chips.push({ key: 'p' + x, label: x, onRemove: () => set({ projects: f.projects.filter((y) => y !== x) }) }));
  f.types.forEach((x) => chips.push({ key: 't' + x, label: x, onRemove: () => set({ types: f.types.filter((y) => y !== x) }) }));
  f.buckets.forEach((x) => chips.push({ key: 'b' + x, label: bl(x), onRemove: () => set({ buckets: f.buckets.filter((y) => y !== x) }) }));
  f.docTypes.forEach((x) => chips.push({ key: 'd' + x, label: `Doc type ${x}`, onRemove: () => set({ docTypes: f.docTypes.filter((y) => y !== x) }) }));
  if (f.postedFrom || f.postedTo) chips.push({ key: 'r', label: `Posted ${f.postedFrom ? monthLabel(f.postedFrom) : '…'}–${f.postedTo ? monthLabel(f.postedTo) : '…'}`, onRemove: () => set({ postedFrom: null, postedTo: null }) });

  const filterSummary = () => {
    const o: { label: string; value: string }[] = [];
    if (f.customers.length) o.push({ label: 'Customers', value: f.customers.join(', ') });
    if (f.projects.length) o.push({ label: 'Projects (WBS)', value: f.projects.join(', ') });
    if (f.types.length) o.push({ label: 'Type', value: f.types.join(', ') });
    if (f.buckets.length) o.push({ label: 'Aging buckets', value: f.buckets.map(bl).join(', ') });
    if (f.docTypes.length) o.push({ label: 'Document type', value: f.docTypes.join(', ') });
    if (f.postedFrom || f.postedTo) o.push({ label: 'Posting period', value: `${f.postedFrom ? monthLabel(f.postedFrom, true) : 'start'} – ${f.postedTo ? monthLabel(f.postedTo, true) : 'end'}` });
    return o;
  };

  const exportAll = async () => {
    const bcols = v.defs.filter((d) => !f.buckets.length || f.buckets.includes(d.key)).map((d) => ({ key: d.key, header: d.label, format: 'amount' as const }));
    const spec: ReportSpec = {
      fileName: `Unbilled-Revenue-${ds.asAt ?? ''}-${stamp()}`,
      title: 'Unbilled Revenue Aging Report',
      company: platform?.settings.companyName ?? 'Hulul',
      currency: cur,
      period: `As at ${asAt}`,
      filters: filterSummary(),
      generatedBy: user?.email,
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      keyFigures: [
        { label: 'Unbilled revenue balance', value: v.total },
        { label: 'Ledger amount (credit = negative)', value: v.ledgerTotal },
        { label: 'Older than 365 days', value: v.over365 },
        { label: 'Customers with unbilled balance (positive)', value: v.positive },
        { label: 'Customers billed ahead of revenue (negative)', value: v.negative },
        { label: 'Customers', value: v.customerCount, format: 'int' },
        { label: 'Projects', value: v.projectCount, format: 'int' },
      ],
      notes: [
        'Unbilled balance = − ledger amount (revenue account 4110040000: accrued revenue is a credit). Positive = earned but not yet invoiced; negative = invoiced ahead of revenue.',
        'Ages are taken from the ledger aging columns. The workbook summary pivot was not refreshed after the aging columns changed; see the validation report.',
      ],
      sheets: [
        { name: 'Customer Aging', title: 'Unbilled balance by customer and age', freezeColumns: 1, columns: [{ key: 'label', header: 'Customer / project', width: 44 }, ...bcols, { key: 'total', header: 'Unbilled balance', format: 'amount' }, { key: 'entries', header: 'Entries', format: 'int' }], rows: v.customers.map((c) => ({ ...c, ...c.buckets })) },
        { name: 'Project Aging', title: 'Unbilled balance by project (WBS)', freezeColumns: 2, columns: [{ key: 'key', header: 'WBS' }, { key: 'label', header: 'Project', width: 40 }, { key: 'sub', header: 'Customer', width: 36 }, ...bcols, { key: 'total', header: 'Unbilled balance', format: 'amount' }, { key: 'entries', header: 'Entries', format: 'int' }], rows: v.projects.map((p) => ({ ...p, sub: p.sub.split(' · ')[1] ?? '', ...p.buckets })) },
        { name: 'Aging Buckets', title: 'Aging profile', columns: [{ key: 'label', header: 'Aging bucket' }, { key: 'amount', header: 'Unbilled balance', format: 'amount' }, { key: 'share', header: 'Share', format: 'pct', total: false }], rows: v.bucketTotals.map((b) => ({ ...b, share: safeDiv(b.amount, v.total) })) },
        { name: 'By Posting Period', title: 'Unbilled balance by posting month', columns: [{ key: 'period', header: 'Posting month', format: 'month' }, { key: 'amount', header: 'Unbilled balance', format: 'amount' }, { key: 'entries', header: 'Entries', format: 'int' }], rows: v.byPeriod },
        { name: 'Ledger Detail', title: 'Ledger entries (filters applied)', freezeColumns: 2, columns: [{ key: 'docNumber', header: 'Document' }, { key: 'customer', header: 'Customer / project', width: 36 }, { key: 'wbs', header: 'WBS' }, { key: 'project', header: 'Project name', width: 36 }, { key: 'type', header: 'Type' }, { key: 'docType', header: 'Doc type' }, { key: 'postingDate', header: 'Posting date', format: 'date' }, { key: 'text', header: 'Text', width: 40 }, { key: 'amount', header: 'Ledger amount', format: 'amount' }, { key: 'balance', header: 'Unbilled balance', format: 'amount' }, ...v.defs.map((d) => ({ key: 'b:' + d.key, header: d.label, format: 'amount' as const }))], rows: v.rows.map((r) => ({ ...r, balance: rowBalance(r, f.buckets), ...Object.fromEntries(v.defs.map((d) => ['b:' + d.key, -(r.buckets[d.key] ?? 0)])) })) },
      ],
    };
    await downloadReport(spec);
  };

  const groupCols = (kind: 'customer' | 'project'): Column<UnbilledGroupLine>[] => [
    { key: 'label', header: kind === 'customer' ? 'Customer / project' : 'Project', value: (r) => r.label, wrap: true, render: (r) => (<span><span className="cell-strong">{r.label}</span>{r.sub && <span className="cell-sub">{r.sub}</span>}</span>) },
    ...v.defs.filter((d) => !f.buckets.length || f.buckets.includes(d.key)).map((d) => ({ key: d.key, header: bl(d.key).replace(' Days', ''), value: (r: UnbilledGroupLine) => r.buckets[d.key] ?? 0, format: 'amount' as const, total: true, hideSm: true })),
    { key: 'total', header: 'Unbilled', value: (r) => r.total, format: 'amount', total: true, render: (r) => <b className={r.total < 0 ? 'neg' : ''}>{fmtAmount(r.total, 2)}</b> },
    { key: 'entries', header: 'Entries', value: (r) => r.entries, format: 'int', total: true, hideSm: true },
  ];
  const entryCols: Column<UnbilledRow>[] = [
    { key: 'doc', header: 'Document', value: (r) => r.docNumber, render: (r) => <span><span className="cell-strong">{r.docNumber}</span><span className="cell-sub">{r.docType} · {r.postingDate}</span></span> },
    { key: 'customer', header: 'Customer', value: (r) => r.customer, wrap: true },
    { key: 'wbs', header: 'Project', value: (r) => `${r.wbs} ${r.project}`, render: (r) => <span><span>{r.wbs}</span><span className="cell-sub">{r.project}</span></span>, wrap: true },
    { key: 'text', header: 'Text', value: (r) => r.text, wrap: true, hideSm: true },
    { key: 'type', header: 'Type', value: (r) => r.type, hideSm: true },
    { key: 'balance', header: 'Unbilled', value: (r) => rowBalance(r, f.buckets), format: 'amount', total: true },
  ];

  const share365 = safeDiv(v.over365, v.total);
  const top = v.customers.filter((c) => c.total > 0).slice(0, 10);

  return (
    <>
      <HeaderActions><ExportButton onExport={exportAll} /></HeaderActions>
      <div className="filterbar" role="search" aria-label="Dashboard filters">
        <MultiSelect label="Customer" options={opts.customers} selected={f.customers} onChange={(customers) => set({ customers })} width={220} allLabel="All customers" searchable />
        <MultiSelect label="Project (WBS)" options={opts.projects} selected={f.projects} onChange={(projects) => set({ projects })} width={200} allLabel="All projects" searchable />
        <MultiSelect label="Aging bucket" options={ds.buckets.map((b) => ({ value: b, label: bl(b) }))} selected={f.buckets} onChange={(buckets) => set({ buckets })} width={160} allLabel="All buckets" />
        <MultiSelect label="Type" options={opts.types} selected={f.types} onChange={(types) => set({ types })} width={160} allLabel="All types" />
        <MultiSelect label="Document type" options={opts.docTypes} selected={f.docTypes} onChange={(docTypes) => set({ docTypes })} width={140} allLabel="All" />
        <Select label="Posted from" value={f.postedFrom ?? ''} options={[{ value: '', label: 'Earliest' }, ...opts.periods]} onChange={(m) => set({ postedFrom: m || null })} width={140} />
        <Select label="Posted to" value={f.postedTo ?? ''} options={[{ value: '', label: 'Latest' }, ...opts.periods]} onChange={(m) => set({ postedTo: m || null })} width={140} />
        <div className="filterbar-actions"><button className="btn btn-ghost btn-sm" onClick={reset} disabled={!chips.length}><RotateCcw size={14} /> Reset</button></div>
      </div>
      <FilterChips items={chips} onReset={reset} />
      {!v.rows.length ? (
        <div className="panel"><Empty title="No ledger entries match these filters">Adjust or reset the filters to see results.</Empty></div>
      ) : (
        <div className="stack">
          <div className="grid grid-kpi">
            <KpiCard accent label="Unbilled revenue balance" value={fmtCompact(v.total)} unit={cur} exact={exact(v.total, cur)} info="− ledger amount: revenue earned but not yet invoiced" compare={<span>As at {asAt}</span>} />
            <KpiCard label="Older than 365 days" value={fmtCompact(v.over365)} unit={cur} exact={exact(v.over365, cur)} delta={<span className="badge badge-warn">{fmtPct(share365)} of balance</span>} />
            <KpiCard label="Customers with unbilled revenue" value={fmtCompact(v.positive)} unit={cur} exact={exact(v.positive, cur)} info="Sum of customers whose net position is unbilled" compare={<span>{v.customers.filter((c) => c.total > 0.5).length} customers</span>} />
            <KpiCard label="Billed ahead of revenue" value={fmtCompact(v.negative)} unit={cur} exact={exact(v.negative, cur)} info="Customers whose net position is negative (invoiced more than recognised)" compare={<span>{v.customers.filter((c) => c.total < -0.5).length} customers</span>} />
            <KpiCard label="Projects / entries" value={`${v.projectCount}`} exact={`${v.rows.length.toLocaleString()} ledger entries`} compare={<span>{v.customerCount} customers</span>} />
          </div>
          <div className="grid grid-12">
            <Panel className="span-7" title="Aging profile" sub="Unbilled balance by age · click a bar to filter" actions={<Segmented value={groupView} onChange={setGroupView} options={[{ value: 'detailed', label: 'Buckets' }, { value: 'grouped', label: 'Grouped' }]} />}>
              <Chart ariaLabel="Unbilled aging profile" height={290}
                option={compareBarsOption(t, groupView === 'grouped' ? v.groups.map((g) => g.label) : v.bucketTotals.map((b) => b.label), { name: 'Unbilled balance', values: groupView === 'grouped' ? v.groups.map((g) => g.amount) : v.bucketTotals.map((b) => b.amount) }, null, cur, groupView === 'detailed' ? 'Click to filter by this bucket' : null)}
                onClick={groupView === 'detailed' ? (p) => { const k = v.bucketTotals[p.dataIndex].key; set({ buckets: f.buckets.includes(k) ? f.buckets.filter((x) => x !== k) : [...f.buckets, k] }); } : undefined} />
            </Panel>
            <Panel className="span-5" title="Largest unbilled balances" sub="Top 10 customers · click to drill down">
              {top.length ? <Chart ariaLabel="Top unbilled customers" height={290} option={rankBarsOption(t, top.map((c) => ({ label: c.label, value: c.total })), { currency: cur, shareOf: v.total, clickHint: 'Click for detail' })} onClick={(p) => setDrill({ kind: 'customer', key: top[top.length - 1 - p.dataIndex].key })} /> : <Empty title="No positive balances" />}
            </Panel>
          </div>
          <Panel title="Unbilled balance by posting month" sub="When the accrual entries were posted (origination profile) · click a bar to filter the posting period">
            <Chart ariaLabel="Unbilled by posting month" height={240} option={groupedBarsOption(t, v.byPeriod.map((x) => monthLabel(x.period)), [{ name: 'Unbilled balance', values: v.byPeriod.map((x) => x.amount) }], { currency: cur, clickHint: 'Click to select this posting month' })}
              onClick={(p) => { const m = v.byPeriod[p.dataIndex].period; set({ postedFrom: m, postedTo: m }); }} />
          </Panel>
          {v.negative < 0 && <Alert kind="info">Negative balances mean invoicing is ahead of revenue recognised for that customer or project (they offset unbilled balances in the total).</Alert>}
          <Panel title="Aging detail" sub={`As at ${asAt} · click a row to drill down`} flush actions={<Segmented value={tableView} onChange={setTableView} options={[{ value: 'customers', label: 'Customers' }, { value: 'projects', label: 'Projects' }, { value: 'entries', label: 'Ledger entries' }]} />}>
            {tableView === 'customers' && <DataTable caption="Unbilled by customer" rows={v.customers} columns={groupCols('customer')} rowKey={(r) => r.key} initialSort={{ key: 'total', dir: 'desc' }} onRowClick={(r) => setDrill({ kind: 'customer', key: r.key })} searchPlaceholder="Search customer…" />}
            {tableView === 'projects' && <DataTable caption="Unbilled by project" rows={v.projects} columns={groupCols('project')} rowKey={(r) => r.key} initialSort={{ key: 'total', dir: 'desc' }} onRowClick={(r) => setDrill({ kind: 'project', key: r.key })} searchPlaceholder="Search project, WBS or customer…" />}
            {tableView === 'entries' && !canDetail && <div style={{ padding: 14 }}><DetailOnly what="The ledger entry list"><span /></DetailOnly></div>}
            {tableView === 'entries' && canDetail && <DataTable caption="Ledger entries" rows={v.rows} columns={entryCols} rowKey={(r) => r.docNumber + r.wbs + r.amount + r.postingDate} initialSort={{ key: 'balance', dir: 'desc' }} searchPlaceholder="Search document, text, project…" pageSize={50} />}
          </Panel>
        </div>
      )}
      <DrillDrawer ds={ds} f={f} drill={drill} onClose={() => setDrill(null)} cur={cur} />
    </>
  );
}

function DrillDrawer({ ds, f, drill, onClose, cur }: { ds: UnbilledDataset; f: UnbilledFilters; drill: { kind: 'customer' | 'project'; key: string } | null; onClose: () => void; cur: string }) {
  const t = useChartTokens();
  const v = useMemo(() => (drill ? computeUnbilled(ds, drill.kind === 'customer' ? { ...f, customers: [drill.key === '(blank)' ? '' : drill.key] } : { ...f, projects: [drill.key] }) : null), [ds, f, drill]);
  if (!drill || !v) return null;
  return (
    <Drawer open onClose={onClose} title={drill.kind === 'customer' ? drill.key : `${drill.key} · ${v.rows[0]?.project ?? ''}`} sub={`${v.rows.length} ledger entries`}>
      <div className="grid grid-3">
        <KpiCard label="Unbilled balance" value={fmtCompact(v.total)} unit={cur} exact={exact(v.total, cur)} />
        <KpiCard label="Older than 365 days" value={fmtCompact(v.over365)} unit={cur} />
        <KpiCard label={drill.kind === 'customer' ? 'Projects' : 'Customers'} value={String(drill.kind === 'customer' ? v.projectCount : v.customerCount)} />
      </div>
      <Panel title="Aging profile">
        <Chart ariaLabel="Aging profile" height={200} option={compareBarsOption(t, v.bucketTotals.map((b) => b.label), { name: 'Unbilled balance', values: v.bucketTotals.map((b) => b.amount) }, null, cur, null)} />
      </Panel>
      {drill.kind === 'customer' && (
        <Panel title="By project" flush>
          <DataTable caption="Projects" searchable={false} rows={v.projects} rowKey={(r) => r.key} columns={[
            { key: 'p', header: 'Project', value: (r) => r.label, render: (r) => <span><span className="cell-strong">{r.key}</span><span className="cell-sub">{r.label}</span></span>, wrap: true },
            { key: 'e', header: 'Entries', value: (r) => r.entries, format: 'int' },
            { key: 't', header: 'Unbilled', value: (r) => r.total, format: 'amount', total: true },
          ]} />
        </Panel>
      )}
      <Panel title="Ledger entries" flush>
        <DataTable caption="Entries" rows={v.rows} rowKey={(r) => r.docNumber + r.amount + r.postingDate} initialSort={{ key: 'd', dir: 'asc' }} columns={[
          { key: 'd', header: 'Posted', value: (r) => r.postingDate ?? '' },
          { key: 'doc', header: 'Document', value: (r) => r.docNumber },
          { key: 'x', header: 'Text', value: (r) => r.text, wrap: true },
          { key: 'b', header: 'Unbilled', value: (r) => rowBalance(r, f.buckets), format: 'amount', total: true },
        ]} />
      </Panel>
    </Drawer>
  );
}
