import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { CashFlowDataset, CashTx, DatasetMeta } from '@shared/types';
import { computeCash, defaultCashFilters, filterTx, type CashFilters } from '@shared/engines/cashflow';
import { fmtAmount, fmtCompact, monthLabel, safeDiv } from '@shared/util';
import type { ColFormat, ReportSpec } from '@shared/export';
import { Chart, useChartTokens } from '../components/Chart';
import { DashboardFrame, HeaderActions } from '../components/DashboardFrame';
import { DataTable } from '../components/DataTable';
import { Delta, Drawer, Empty, ExportButton, FilterChips, KpiCard, MultiSelect, Panel, Segmented, Select, exact, type ActiveFilter } from '../components/ui';
import { groupedBarsOption, rankBarsOption, trendOption } from '../lib/charts';
import { downloadReport, stamp } from '../lib/exportExcel';
import { useModuleData } from '../lib/useModuleData';
import { useSession } from '../lib/session';
import { DetailOnly, useDashAccess } from '../lib/access';

const MODULE = 'cash-flow';

export default function CashFlowDashboard() {
  const state = useModuleData<CashFlowDataset>(MODULE);
  return (
    <DashboardFrame moduleId={MODULE} title="Cash Flow" eyebrow="Treasury · Receipts, payments & cash position" state={state}>
      {({ data, meta }) => <Body ds={data} meta={meta} />}
    </DashboardFrame>
  );
}

function Body({ ds, meta }: { ds: CashFlowDataset; meta: DatasetMeta }) {
  const t = useChartTokens();
  const { platform, user } = useSession();
  const [f, setF] = useState<CashFilters>(() => defaultCashFilters(ds));
  const [tab, setTab] = useState<'statement' | 'transactions' | 'position' | 'outlook'>('statement');
  const [txKind, setTxKind] = useState<'all' | 'receipt' | 'payment'>('all');
  const [drill, setDrillRaw] = useState<{ kind: 'receipt' | 'payment'; category: string } | null>(null);
  const { canDetail } = useDashAccess();
  const setDrill = (v: { kind: 'receipt' | 'payment'; category: string } | null) => (canDetail || v === null) && setDrillRaw(v);
  const v = useMemo(() => computeCash(ds, f), [ds, f]);
  const set = (p: Partial<CashFilters>) => setF((x) => ({ ...x, ...p }));
  const defaults = defaultCashFilters(ds);
  const reset = () => setF(defaults);
  const cur = ds.currency;
  const mLabel = (i: number) => `${monthLabel(ds.months[i])}${ds.status[i] === 'Forecast' ? ' (F)' : ''}`;
  const monthOpts = ds.months.map((m, i) => ({ value: m, label: mLabel(i) }));
  const txCats = useMemo(() => {
    const cats = [...f.receiptCats, ...f.paymentCats];
    return filterTx(ds.transactions, { kind: txKind, categories: cats, from: f.from, to: f.to });
  }, [ds, f, txKind]);

  const chips: ActiveFilter[] = [];
  if (f.from !== defaults.from || f.to !== defaults.to) chips.push({ key: 'r', label: `${monthLabel(f.from)} – ${monthLabel(f.to)}`, onRemove: () => set({ from: defaults.from, to: defaults.to }) });
  f.receiptCats.forEach((c) => chips.push({ key: 'r' + c, label: `Receipts: ${c}`, onRemove: () => set({ receiptCats: f.receiptCats.filter((x) => x !== c) }) }));
  f.paymentCats.forEach((c) => chips.push({ key: 'p' + c, label: `Payments: ${c}`, onRemove: () => set({ paymentCats: f.paymentCats.filter((x) => x !== c) }) }));

  const statementRows = () => {
    const rows: Record<string, unknown>[] = [];
    const row = (label: string, values: number[], kind: string) => {
      const r: Record<string, unknown> = { label, kind };
      values.forEach((x, k) => (r[ds.months[v.idx[k]]] = x));
      r.total = kind === 'balance' ? null : values.reduce((a, x) => a + x, 0);
      rows.push(r);
    };
    row('Opening balance', v.months.map((m) => m.opening), 'balance');
    for (const l of v.receiptLines) row(l.label, l.values, 'receipt');
    row('Total receipts', v.months.map((m) => m.receipts), 'total');
    for (const l of v.paymentLines) row(l.label, l.values, 'payment');
    row('Total payments', v.months.map((m) => m.payments), 'total');
    row('Net cash flow', v.months.map((m) => m.net), 'total');
    row('Cumulative net cash flow', v.months.map((m) => m.cumulative), 'balance');
    row(v.filtered ? 'Closing (opening + net of selected lines)' : 'Closing balance', v.months.map((m) => m.closing), 'balance');
    return rows;
  };

  const exportAll = async () => {
    const monthsCols = v.idx.map((i) => ({ key: ds.months[i], header: mLabel(i), format: 'amount' as ColFormat, total: false }));
    const spec: ReportSpec = {
      fileName: `Cash-Flow-${f.from}-to-${f.to}-${stamp()}`,
      title: 'Cash Flow Report',
      company: platform?.settings.companyName ?? 'Hulul',
      currency: cur,
      period: `${monthLabel(f.from, true)} – ${monthLabel(f.to, true)}`,
      filters: [
        { label: 'Months', value: `${monthLabel(f.from, true)} – ${monthLabel(f.to, true)}` },
        ...(f.receiptCats.length ? [{ label: 'Receipt categories', value: f.receiptCats.join(', ') }] : []),
        ...(f.paymentCats.length ? [{ label: 'Payment categories', value: f.paymentCats.join(', ') }] : []),
      ],
      generatedBy: user?.email,
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      keyFigures: [
        { label: 'Opening balance', value: v.totals.opening },
        { label: 'Total receipts', value: v.totals.receipts },
        { label: 'Total payments', value: v.totals.payments },
        { label: 'Net cash flow', value: v.totals.net },
        { label: v.filtered ? 'Closing (opening + net of selected lines)' : 'Closing balance', value: v.totals.closing },
      ],
      notes: [
        'Actual months are summed from the receipts and payments ledgers by category; the current month uses the collection and payment pipelines and the forecast month the forecast blocks, exactly as in the workbook. (F) marks forecast months.',
      ],
      sheets: [
        { name: 'Cash Flow Statement', title: 'Monthly cash-flow statement', totals: false, freezeColumns: 1, columns: [{ key: 'label', header: 'Line', width: 42 }, ...monthsCols, { key: 'total', header: 'Total', format: 'amount' }], rows: statementRows() },
        { name: 'Monthly Summary', title: 'Monthly receipts, payments and balances', columns: [{ key: 'month', header: 'Month', format: 'month' }, { key: 'status', header: 'Status' }, { key: 'opening', header: 'Opening', format: 'amount', total: false }, { key: 'receipts', header: 'Receipts', format: 'amount' }, { key: 'payments', header: 'Payments', format: 'amount' }, { key: 'net', header: 'Net', format: 'amount' }, { key: 'closing', header: 'Closing', format: 'amount', total: false }], rows: v.months },
        { name: 'Receipts by Category', title: 'Receipts by category', columns: [{ key: 'label', header: 'Category', width: 40 }, { key: 'total', header: 'Amount', format: 'amount' }, { key: 'share', header: 'Share', format: 'pct', total: false }], rows: v.receiptLines.map((l) => ({ ...l, share: safeDiv(l.total, v.totals.receipts) })) },
        { name: 'Payments by Category', title: 'Payments by category', columns: [{ key: 'label', header: 'Category', width: 40 }, { key: 'total', header: 'Amount', format: 'amount' }, { key: 'share', header: 'Share', format: 'pct', total: false }], rows: v.paymentLines.map((l) => ({ ...l, share: safeDiv(l.total, v.totals.payments) })) },
        { name: 'Transactions', title: 'Ledger transactions (filters applied)', freezeColumns: 2, columns: [{ key: 'kind', header: 'Type' }, { key: 'category', header: 'Category', width: 34 }, { key: 'month', header: 'Month', format: 'month' }, { key: 'date', header: 'Posting date', format: 'date' }, { key: 'counterparty', header: 'Counterparty', width: 36 }, { key: 'docNumber', header: 'Document' }, { key: 'docType', header: 'Doc type' }, { key: 'text', header: 'Text', width: 36 }, { key: 'amount', header: 'Amount', format: 'amount' }], rows: filterTx(ds.transactions, { kind: 'all', categories: [...f.receiptCats, ...f.paymentCats], from: f.from, to: f.to }) },
        ...(ds.collections ? [{ name: 'Collections Pipeline', title: ds.collections.title, columns: [{ key: 'customer', header: 'Customer', width: 30 }, { key: 'project', header: 'Project' }, { key: 'expectedDate', header: 'Expected date' }, { key: 'received', header: 'Received', format: 'amount' as ColFormat }, { key: 'forecast', header: 'Forecast', format: 'amount' as ColFormat }, { key: 'total', header: 'Total', format: 'amount' as ColFormat }, { key: 'comments', header: 'Comments', width: 30 }], rows: ds.collections.rows }] : []),
        ...(ds.vendorPayments ? [{ name: 'Vendor Payments Pipeline', title: ds.vendorPayments.title, columns: [{ key: 'vendor', header: 'Vendor', width: 36 }, { key: 'status', header: 'Status' }, { key: 'priorityDate', header: 'Priority date' }, { key: 'paid', header: 'Paid', format: 'amount' as ColFormat }, { key: 'priority1', header: 'Priority 1', format: 'amount' as ColFormat }, { key: 'priorityOther', header: 'Priority 2/3/other', format: 'amount' as ColFormat }, { key: 'payable', header: 'Payable', format: 'amount' as ColFormat }, { key: 'comments', header: 'Comments' }], rows: ds.vendorPayments.rows }] : []),
        ...(ds.unbilledSchedule ? [{ name: 'Billing Outlook', title: ds.unbilledSchedule.title, freezeColumns: 1, columns: [{ key: 'customer', header: 'Customer', width: 26 }, { key: 'amount', header: 'Unbilled', format: 'amount' as ColFormat }, ...ds.unbilledSchedule.billingPeriods.map((p, i) => ({ key: 'b' + i, header: `Billing ${p}`, format: 'amount' as ColFormat })), ...ds.unbilledSchedule.collectionPeriods.map((p, i) => ({ key: 'c' + i, header: `Collection ${p}`, format: 'amount' as ColFormat }))], rows: ds.unbilledSchedule.rows.map((r) => ({ customer: r.customer, amount: r.amount, ...Object.fromEntries(r.billing.map((x, i) => ['b' + i, x])), ...Object.fromEntries(r.collection.map((x, i) => ['c' + i, x])) })) }] : []),
        ...(ds.bank ? [{ name: 'Bank Position', title: ds.bank.title, totals: false, columns: [{ key: 'label', header: 'Particulars', width: 44 }, { key: 'amount', header: 'Amount', format: 'amount' as ColFormat }, { key: 'balance', header: 'Total / balance', format: 'amount' as ColFormat }], rows: ds.bank.items }] : []),
      ],
    };
    await downloadReport(spec);
  };

  const recCats = ds.receipts.map((l) => ({ value: l.label, label: l.label }));
  const payCats = ds.payments.map((l) => ({ value: l.label, label: l.label }));
  const la = v.lastActual;

  return (
    <>
      <HeaderActions><ExportButton onExport={exportAll} /></HeaderActions>
      <div className="filterbar" role="search" aria-label="Dashboard filters">
        <Select label="From month" value={f.from} options={monthOpts.filter((o) => o.value <= f.to)} onChange={(from) => set({ from })} width={150} />
        <Select label="To month" value={f.to} options={monthOpts.filter((o) => o.value >= f.from)} onChange={(to) => set({ to })} width={150} />
        <MultiSelect label="Receipt categories" options={recCats} selected={f.receiptCats} onChange={(receiptCats) => set({ receiptCats })} width={220} allLabel="All receipts" />
        <MultiSelect label="Payment categories" options={payCats} selected={f.paymentCats} onChange={(paymentCats) => set({ paymentCats })} width={220} allLabel="All payments" />
        <div className="filterbar-actions"><button className="btn btn-ghost btn-sm" onClick={reset} disabled={!chips.length}><RotateCcw size={14} /> Reset</button></div>
      </div>
      <FilterChips items={chips} onReset={reset} />
      <div className="stack">
        <div className="grid grid-kpi">
          <KpiCard label={`Opening balance ${monthLabel(f.from)}`} value={fmtCompact(v.totals.opening)} unit={cur} exact={exact(v.totals.opening, cur)} />
          <KpiCard label="Receipts" value={fmtCompact(v.totals.receipts)} unit={cur} exact={exact(v.totals.receipts, cur)} compare={<span>{v.months.length} months · avg {fmtCompact(v.totals.receipts / Math.max(1, v.months.length))}</span>} />
          <KpiCard label="Payments" value={fmtCompact(v.totals.payments)} unit={cur} exact={exact(v.totals.payments, cur)} compare={<span>avg {fmtCompact(v.totals.payments / Math.max(1, v.months.length))} per month</span>} />
          <KpiCard accent label="Net cash flow" value={fmtCompact(v.totals.net)} unit={cur} exact={exact(v.totals.net, cur)} delta={<Delta value={safeDiv(v.totals.net, v.totals.receipts)} sense="higher-better" />} compare={<span>of receipts</span>} />
          <KpiCard label={v.filtered ? 'Opening + net of selected lines' : `Closing balance ${monthLabel(f.to)}`} value={fmtCompact(v.totals.closing)} unit={cur} exact={exact(v.totals.closing, cur)} compare={la && !v.filtered ? <span>Last actual ({monthLabel(la.month)}): {fmtCompact(la.closing)}</span> : undefined} />
        </div>
        <div className="grid grid-12">
          <Panel className="span-7" title="Receipts vs payments" sub="Monthly cash in and cash out · (F) = forecast month · click a month to open its transactions">
            <Chart ariaLabel="Receipts vs payments" height={300}
              option={groupedBarsOption(t, v.months.map((_, k) => mLabel(v.idx[k])), [{ name: 'Receipts', values: v.months.map((m) => m.receipts) }, { name: 'Payments', values: v.months.map((m) => m.payments) }], { currency: cur, clickHint: 'Click to view transactions' })}
              onClick={(p) => { const m = v.months[p.dataIndex].month; set({ from: m, to: m }); if (canDetail) setTab('transactions'); }} />
          </Panel>
          <Panel className="span-5" title={v.filtered ? 'Opening + cumulative net (selected lines)' : 'Closing cash balance'} sub="Month-end balance">
            <Chart ariaLabel="Closing balance" height={300} option={trendOption(t, v.months.map((_, k) => mLabel(v.idx[k])), [{ name: 'Closing balance', values: v.months.map((m) => m.closing), area: true }], { currency: cur })} />
          </Panel>
        </div>
        <div className="grid grid-2">
          <Panel title="Receipts by category" sub="Click for the underlying receipts">
            <Chart ariaLabel="Receipts by category" height={230} option={rankBarsOption(t, [...v.receiptLines].sort((a, b) => b.total - a.total).map((l) => ({ label: l.label, value: l.total })), { currency: cur, shareOf: v.totals.receipts, clickHint: 'Click for transactions' })}
              onClick={(p) => { const sorted = [...v.receiptLines].sort((a, b) => b.total - a.total); setDrill({ kind: 'receipt', category: sorted[sorted.length - 1 - p.dataIndex].label }); }} />
          </Panel>
          <Panel title="Payments by category" sub="Click for the underlying payments">
            <Chart ariaLabel="Payments by category" height={Math.max(230, v.paymentLines.length * 22)} option={rankBarsOption(t, [...v.paymentLines].sort((a, b) => b.total - a.total).filter((l) => l.total !== 0).map((l) => ({ label: l.label, value: l.total })), { currency: cur, shareOf: v.totals.payments, clickHint: 'Click for transactions' })}
              onClick={(p) => { const sorted = [...v.paymentLines].sort((a, b) => b.total - a.total).filter((l) => l.total !== 0); setDrill({ kind: 'payment', category: sorted[sorted.length - 1 - p.dataIndex].label }); }} />
          </Panel>
        </div>
        <Panel title="Detail" flush actions={<Segmented value={tab} onChange={setTab} options={[{ value: 'statement', label: 'Statement' }, { value: 'transactions', label: 'Transactions' }, { value: 'position', label: 'Current month' }, { value: 'outlook', label: 'Billing outlook' }]} />}>
          {tab === 'statement' && <Statement v={v} ds={ds} mLabel={mLabel} onLine={(kind, category) => setDrill({ kind, category })} />}
          {(tab === 'transactions' || tab === 'position') && !canDetail && <div style={{ padding: 14 }}><DetailOnly what={tab === 'transactions' ? 'The transaction list' : 'The current-month pipelines'}><span /></DetailOnly></div>}
          {tab === 'transactions' && canDetail && (
            <DataTable caption="Transactions" rows={txCats} rowKey={(r) => r.kind + r.docNumber + r.amount + r.category + r.date} pageSize={50} initialSort={{ key: 'date', dir: 'desc' }} searchPlaceholder="Search counterparty, document, text…"
              toolbar={<Segmented value={txKind} onChange={setTxKind} options={[{ value: 'all', label: 'All' }, { value: 'receipt', label: 'Receipts' }, { value: 'payment', label: 'Payments' }]} />}
              columns={[
                { key: 'date', header: 'Date', value: (r) => r.date ?? r.month },
                { key: 'kind', header: 'Type', value: (r) => r.kind, render: (r) => <span className={`badge ${r.kind === 'receipt' ? 'badge-good' : 'badge-info'}`}>{r.kind === 'receipt' ? 'Receipt' : 'Payment'}</span> },
                { key: 'category', header: 'Category', value: (r) => r.category, wrap: true },
                { key: 'cp', header: 'Counterparty', value: (r) => r.counterparty, wrap: true },
                { key: 'doc', header: 'Document', value: (r) => r.docNumber, hideSm: true },
                { key: 'text', header: 'Text', value: (r) => r.text, wrap: true, hideSm: true },
                { key: 'amount', header: 'Amount', value: (r) => (r.kind === 'receipt' ? r.amount : -r.amount), format: 'amount', total: true },
              ]} />
          )}
          {tab === 'position' && canDetail && <Position ds={ds} />}
          {tab === 'outlook' && <Outlook ds={ds} />}
        </Panel>
      </div>
      <TxDrawer ds={ds} f={f} drill={drill} onClose={() => setDrill(null)} cur={cur} />
    </>
  );
}

function Statement({ v, ds, mLabel, onLine }: { v: ReturnType<typeof computeCash>; ds: CashFlowDataset; mLabel: (i: number) => string; onLine: (k: 'receipt' | 'payment', c: string) => void }) {
  const cell = (x: number, k: number) => <td key={k} className={`num ${x < 0 ? 'neg' : ''}`}>{x ? fmtAmount(x, 0) : '–'}</td>;
  const strong = { fontWeight: 650, background: 'var(--surface-2)' };
  return (
    <div className="table-wrap" style={{ maxHeight: 'none' }}>
      <table className="dt sticky-first">
        <caption className="sr-only">Cash-flow statement</caption>
        <thead>
          <tr><th>Line</th>{v.idx.map((i) => <th key={i} className="num" style={ds.status[i] === 'Forecast' ? { color: 'var(--warning)' } : undefined}>{mLabel(i)}</th>)}<th className="num">Total</th></tr>
        </thead>
        <tbody>
          <tr style={strong}><td className="nowrap">Opening balance</td>{v.months.map((m, k) => <td key={k} className="num">{fmtAmount(m.opening, 0)}</td>)}<td /></tr>
          <tr><td colSpan={v.idx.length + 2} className="eyebrow" style={{ paddingTop: 14 }}>Receipts</td></tr>
          {v.receiptLines.map((l) => <tr key={l.label} className="clickable" onClick={() => onLine('receipt', l.label)}><td>{l.label}</td>{l.values.map((x, k) => cell(x, k))}<td className="num"><b>{fmtAmount(l.total, 0)}</b></td></tr>)}
          <tr style={strong}><td>Total receipts</td>{v.months.map((m, k) => <td key={k} className="num">{fmtAmount(m.receipts, 0)}</td>)}<td className="num">{fmtAmount(v.totals.receipts, 0)}</td></tr>
          <tr><td colSpan={v.idx.length + 2} className="eyebrow" style={{ paddingTop: 14 }}>Payments</td></tr>
          {v.paymentLines.map((l) => <tr key={l.label} className="clickable" onClick={() => onLine('payment', l.label)}><td>{l.label}</td>{l.values.map((x, k) => cell(x, k))}<td className="num"><b>{fmtAmount(l.total, 0)}</b></td></tr>)}
          <tr style={strong}><td>Total payments</td>{v.months.map((m, k) => <td key={k} className="num">{fmtAmount(m.payments, 0)}</td>)}<td className="num">{fmtAmount(v.totals.payments, 0)}</td></tr>
          <tr style={strong}><td>Net cash flow</td>{v.months.map((m, k) => <td key={k} className={`num ${m.net < 0 ? 'neg' : ''}`}>{fmtAmount(m.net, 0)}</td>)}<td className={`num ${v.totals.net < 0 ? 'neg' : ''}`}>{fmtAmount(v.totals.net, 0)}</td></tr>
          <tr><td>Cumulative net cash flow</td>{v.months.map((m, k) => <td key={k} className={`num ${m.cumulative < 0 ? 'neg' : ''}`}>{fmtAmount(m.cumulative, 0)}</td>)}<td /></tr>
          <tr style={{ ...strong, borderTop: '2px solid var(--border)' }}><td className="nowrap">{v.filtered ? 'Opening + net (selected)' : 'Closing balance'}</td>{v.months.map((m, k) => <td key={k} className="num">{fmtAmount(m.closing, 0)}</td>)}<td /></tr>
        </tbody>
      </table>
    </div>
  );
}

function Position({ ds }: { ds: CashFlowDataset }) {
  return (
    <div className="grid grid-12" style={{ padding: 16 }}>
      {ds.bank && (
        <div className="span-5">
          <h3 style={{ fontSize: 13.5, marginBottom: 8 }}>{ds.bank.title}</h3>
          <table className="dt">
            <thead><tr><th>Particulars</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead>
            <tbody>{ds.bank.items.map((i) => <tr key={i.label}><td className={/balance|total|net/i.test(i.label) ? 'cell-strong' : ''}>{i.label}</td><td className="num">{i.amount == null ? '' : fmtAmount(i.amount, 2)}</td><td className="num"><b>{i.balance == null ? '' : fmtAmount(i.balance, 2)}</b></td></tr>)}</tbody>
          </table>
        </div>
      )}
      {ds.collections && (
        <div className="span-7">
          <h3 style={{ fontSize: 13.5, marginBottom: 8 }}>{ds.collections.title}</h3>
          <DataTable caption="Collections pipeline" searchable={false} rows={ds.collections.rows} rowKey={(r) => r.customer} initialSort={{ key: 't', dir: 'desc' }} columns={[
            { key: 'c', header: 'Customer', value: (r) => r.customer, render: (r) => <span><span className="cell-strong">{r.customer}</span>{r.project && <span className="cell-sub">{r.project}</span>}</span> },
            { key: 'r', header: 'Received', value: (r) => r.received, format: 'amount', total: true },
            { key: 'f', header: 'Forecast', value: (r) => r.forecast, format: 'amount', total: true },
            { key: 't', header: 'Total', value: (r) => r.total, format: 'amount', total: true },
          ]} />
        </div>
      )}
      {ds.vendorPayments && (
        <div className="span-12">
          <h3 style={{ fontSize: 13.5, margin: '8px 0' }}>{ds.vendorPayments.title}</h3>
          <DataTable caption="Vendor payments pipeline" rows={ds.vendorPayments.rows} rowKey={(r) => r.vendor + r.payable + r.priority1 + r.priorityDate} initialSort={{ key: 'p', dir: 'desc' }} searchPlaceholder="Search vendor, status…" columns={[
            { key: 'v', header: 'Vendor', value: (r) => r.vendor, wrap: true },
            { key: 's', header: 'Status', value: (r) => r.status, render: (r) => r.status ? <span className={`badge ${/in process/i.test(r.status) ? 'badge-accent' : 'badge-warn'}`}>{r.status}</span> : '—' },
            { key: 'd', header: 'Priority date', value: (r) => r.priorityDate },
            { key: 'p1', header: 'Priority 1', value: (r) => r.priority1, format: 'amount', total: true },
            { key: 'p2', header: 'Priority 2/3', value: (r) => r.priorityOther, format: 'amount', total: true },
            { key: 'p', header: 'Payable', value: (r) => r.payable, format: 'amount', total: true },
          ]} />
        </div>
      )}
      {!ds.bank && !ds.collections && !ds.vendorPayments && <div className="span-12"><Empty title="No current-month position in this workbook" /></div>}
    </div>
  );
}

function Outlook({ ds }: { ds: CashFlowDataset }) {
  const t = useChartTokens();
  const s = ds.unbilledSchedule;
  if (!s) return <Empty title="No billing outlook in this workbook" />;
  const periods = Array.from(new Set([...s.billingPeriods, ...s.collectionPeriods]));
  const billing = periods.map((p) => { const i = s.billingPeriods.indexOf(p); return i < 0 ? 0 : s.rows.reduce((a, r) => a + (r.billing[i] ?? 0), 0); });
  const collection = periods.map((p) => { const i = s.collectionPeriods.indexOf(p); return i < 0 ? 0 : s.rows.reduce((a, r) => a + (r.collection[i] ?? 0), 0); });
  const total = s.rows.reduce((a, r) => a + r.amount, 0);
  const scheduled = billing.reduce((a, x) => a + x, 0);
  return (
    <div style={{ padding: 16 }} className="stack">
      <div className="grid grid-kpi">
        <KpiCard label="Unbilled (schedule)" value={fmtCompact(total)} unit={ds.currency} exact={s.title} />
        <KpiCard label="Billing scheduled" value={fmtCompact(scheduled)} unit={ds.currency} compare={<span>{safeDiv(scheduled, total) == null ? '' : `${((scheduled / total) * 100).toFixed(1)}% of unbilled`}</span>} />
        <KpiCard label="Collections expected" value={fmtCompact(collection.reduce((a, x) => a + x, 0))} unit={ds.currency} />
      </div>
      <Chart ariaLabel="Expected billing vs collection" height={260} option={groupedBarsOption(t, periods, [{ name: 'Expected billing', values: billing }, { name: 'Expected collection', values: collection, slot: 2 }], { currency: ds.currency })} />
      <DataTable caption="Unbilled schedule" searchable={false} rows={s.rows} rowKey={(r) => r.customer + r.amount} initialSort={{ key: 'a', dir: 'desc' }} columns={[
        { key: 'c', header: 'Customer', value: (r) => r.customer, render: (r) => <span><span className="cell-strong">{r.customer}</span>{(r.billingDate || r.remarks) && <span className="cell-sub">{[r.billingDate, r.remarks].filter(Boolean).join(' · ')}</span>}</span> },
        { key: 'a', header: 'Unbilled', value: (r) => r.amount, format: 'amount', total: true },
        { key: 'b', header: 'Billing scheduled', value: (r) => r.billing.reduce((a, x) => a + x, 0), format: 'amount', total: true },
        { key: 'col', header: 'Collection scheduled', value: (r) => r.collection.reduce((a, x) => a + x, 0), format: 'amount', total: true },
      ]} />
    </div>
  );
}

function TxDrawer({ ds, f, drill, onClose, cur }: { ds: CashFlowDataset; f: CashFilters; drill: { kind: 'receipt' | 'payment'; category: string } | null; onClose: () => void; cur: string }) {
  const rows = useMemo(() => (drill ? filterTx(ds.transactions, { kind: drill.kind, categories: [drill.category], from: f.from, to: f.to }) : []), [ds, f, drill]);
  if (!drill) return null;
  const line = (drill.kind === 'receipt' ? ds.receipts : ds.payments).find((l) => l.label === drill.category);
  const idx = ds.months.map((m, i) => (m >= f.from && m <= f.to ? i : -1)).filter((i) => i >= 0);
  const stmt = idx.reduce((a, i) => a + (line?.values[i] ?? 0), 0);
  const led = rows.reduce((a, r) => a + r.amount, 0);
  const byParty = new Map<string, number>();
  for (const r of rows) byParty.set(r.counterparty || '(not specified)', (byParty.get(r.counterparty || '(not specified)') ?? 0) + r.amount);
  const parties = Array.from(byParty.entries()).sort((a, b) => b[1] - a[1]);
  return (
    <Drawer open onClose={onClose} title={drill.category} sub={`${drill.kind === 'receipt' ? 'Receipts' : 'Payments'} · ${monthLabel(f.from)} – ${monthLabel(f.to)}`}>
      <div className="grid grid-3">
        <KpiCard label="Statement amount" value={fmtCompact(stmt)} unit={cur} exact={exact(stmt, cur)} />
        <KpiCard label="From ledger transactions" value={fmtCompact(led)} unit={cur} exact={`${rows.length} transactions`} />
        <KpiCard label="Pipeline / forecast / typed" value={fmtCompact(stmt - led)} unit={cur} info="Part of the statement not sourced from the ledgers (current-month pipeline, forecast, typed values)" />
      </div>
      <Panel title="By counterparty" flush>
        <DataTable caption="By counterparty" searchable={false} rows={parties.map(([name, amount]) => ({ name, amount }))} rowKey={(r) => r.name} initialSort={{ key: 'a', dir: 'desc' }} columns={[
          { key: 'n', header: 'Counterparty', value: (r) => r.name, wrap: true },
          { key: 'a', header: 'Amount', value: (r) => r.amount, format: 'amount', total: true },
        ]} />
      </Panel>
      <Panel title="Transactions" flush>
        <DataTable caption="Transactions" rows={rows} rowKey={(r: CashTx) => r.docNumber + r.amount + r.date} initialSort={{ key: 'd', dir: 'desc' }} columns={[
          { key: 'd', header: 'Date', value: (r) => r.date ?? r.month },
          { key: 'c', header: 'Counterparty', value: (r) => r.counterparty, wrap: true },
          { key: 'doc', header: 'Document', value: (r) => r.docNumber },
          { key: 'a', header: 'Amount', value: (r) => r.amount, format: 'amount', total: true },
        ]} />
      </Panel>
    </Drawer>
  );
}
