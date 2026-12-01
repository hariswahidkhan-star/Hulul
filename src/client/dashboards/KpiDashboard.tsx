import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { DatasetMeta, KpiDataset, KpiInputKey, KpiPeriod } from '@shared/types';
import {
  channelMonths, computeChannels, computeKpis, KPI_ROWS, lastYearOf, periodDays, periodsForChannelMonth, selectablePeriods, type ChannelLine, type DayBasis, type KpiValues,
} from '@shared/engines/kpi';
import { fmtAmount, fmtCompact, fmtPct, fmtRatio, monthLabel, safeDiv } from '@shared/util';
import type { ColFormat, ReportSpec } from '@shared/export';
import { Chart, useChartTokens } from '../components/Chart';
import { DashboardFrame, HeaderActions } from '../components/DashboardFrame';
import { DataTable, type Column } from '../components/DataTable';
import { Alert, Delta, ExportButton, FilterChips, KpiCard, MultiSelect, Panel, Segmented, Select, exact, type ActiveFilter } from '../components/ui';
import { compareBarsOption, pairedBarsOption } from '../lib/charts';
import { downloadReport, stamp } from '../lib/exportExcel';
import { useModuleData } from '../lib/useModuleData';
import { useSession } from '../lib/session';

const MODULE = 'financial-kpis';

const fmtKpi = (v: number | null | undefined, f: string) =>
  v == null || !Number.isFinite(v) ? '—' : f === 'pct' ? fmtPct(v, 2) : f === 'days' ? `${v.toFixed(0)}` : f === 'ratio' ? fmtRatio(v) : fmtCompact(v);

const INPUT_LABELS: [KpiInputKey, string][] = [
  ['revenue', 'Revenue'], ['gp', 'Gross profit'], ['ibz', 'Income before Zakat (EBIT)'], ['profit', 'Net profit'], ['equity', 'Total equity'], ['totalAssets', 'Total assets'],
  ['currentAssets', 'Total current assets'], ['currentLiabilities', 'Total current liabilities'], ['receivable', 'Account receivables'], ['contractAssets', 'Contract assets (unbilled)'],
  ['dueFromRpt', 'Due from related parties'], ['payables', 'Account payables'], ['materialCogs', 'Material COGS'], ['inventory', 'Inventory'], ['cash', 'Cash & cash equivalents'],
  ['contractLiabilities', 'Contract liabilities'], ['dueToRpt', 'Due to related parties'], ['nca', 'Non-current assets'],
];

export default function KpiDashboard() {
  const state = useModuleData<KpiDataset>(MODULE);
  return (
    <DashboardFrame moduleId={MODULE} title="Financial KPIs" eyebrow="Performance · Profitability, returns & liquidity" state={state}>
      {({ data, meta }) => <KpiBody ds={data} meta={meta} />}
    </DashboardFrame>
  );
}

interface KF {
  period: string;
  channelMonth: string;
  channels: string[];
  basis: DayBasis;
}

function KpiBody({ ds, meta }: { ds: KpiDataset; meta: DatasetMeta }) {
  const t = useChartTokens();
  const { platform, user } = useSession();
  const sel = selectablePeriods(ds);
  const cms = channelMonths(ds);
  const defaults: KF = {
    period: sel.find((p) => p.label === ds.workbookKpiPeriod)?.key ?? sel[sel.length - 1]?.key ?? '',
    channelMonth: ds.workbookChannelMonth && cms.includes(ds.workbookChannelMonth) ? ds.workbookChannelMonth : cms[cms.length - 1],
    channels: [],
    basis: 'workbook',
  };
  const [f, setF] = useState<KF>(defaults);
  const set = (p: Partial<KF>) => setF((x) => ({ ...x, ...p }));
  const cur = ds.currency;

  const periods = useMemo(() => periodsForChannelMonth(ds, f.channelMonth), [ds, f.channelMonth]);
  const period = periods.find((p) => p.key === f.period) ?? periods[0];
  const ly = lastYearOf(ds, period);
  const k = useMemo(() => computeKpis(period, periods, f.basis), [period, periods, f.basis]);
  const lk = useMemo(() => (ly ? computeKpis(periods.find((p) => p.key === ly.key)!, periods, f.basis) : null), [ly, periods, f.basis]);
  const lines = useMemo(() => computeChannels(ds, f.channelMonth, f.channels), [ds, f.channelMonth, f.channels]);
  const matrixPeriods = periods.filter((p) => p.kind !== 'year' || p.year >= (sel[0]?.year ?? 0));

  const tot = (key: keyof ChannelLine) => lines.reduce((a, l) => a + (l[key] as number), 0);
  const cm = monthLabel(f.channelMonth, true);
  const chips: ActiveFilter[] = [];
  if (f.period !== defaults.period) chips.push({ key: 'p', label: `KPI period: ${period.label}`, onRemove: () => set({ period: defaults.period }) });
  if (f.channelMonth !== defaults.channelMonth) chips.push({ key: 'c', label: `Channel period: ${cm}`, onRemove: () => set({ channelMonth: defaults.channelMonth }) });
  f.channels.forEach((c) => chips.push({ key: 'ch' + c, label: c, onRemove: () => set({ channels: f.channels.filter((x) => x !== c) }) }));
  if (f.basis !== 'workbook') chips.push({ key: 'b', label: 'Elapsed-days basis', onRemove: () => set({ basis: 'workbook' }) });

  const card = (key: keyof KpiValues, label: string, info: string) => {
    const row = KPI_ROWS.find((r) => r.key === key)!;
    const val = k[key] as number | null;
    const lyv = lk ? (lk[key] as number | null) : null;
    return (
      <KpiCard label={label} info={info} value={fmtKpi(val, row.format)} unit={row.format === 'days' ? 'days' : undefined}
        delta={lyv != null && val != null ? <Delta value={row.format === 'pct' ? val - lyv : val - lyv} format={row.format === 'pct' ? 'pp' : row.format === 'days' ? 'days' : 'amount'} sense={row.higherIsBetter ? 'higher-better' : 'lower-better'} /> : undefined}
        compare={<span>LY {ly ? `(${ly.label}) ` : ''}{fmtKpi(lyv, row.format)}</span>} />
    );
  };

  const exportAll = async () => {
    const fmtOf = (f: string): ColFormat => (f === 'pct' ? 'pct' : f === 'days' ? 'days' : f === 'ratio' ? 'ratio' : 'amount');
    const kpiRows = KPI_ROWS.map((r) => {
      const row: Record<string, unknown> = { kpi: r.label, group: r.group };
      for (const p of matrixPeriods) row[p.key] = computeKpis(p, periods, f.basis)[r.key];
      return row;
    });
    const chRow = (l: ChannelLine) => ({ ...l });
    const spec: ReportSpec = {
      fileName: `Financial-KPIs-${period.key}-${stamp()}`,
      title: 'Financial KPI Report',
      company: platform?.settings.companyName ?? 'Hulul',
      currency: cur,
      period: `${period.label} · channel analysis to ${cm}`,
      generatedBy: user?.email,
      filters: [
        { label: 'KPI period', value: period.label },
        { label: 'Channel period (YTD to)', value: cm },
        { label: 'Channels', value: f.channels.length ? f.channels.join(', ') : 'All channels' },
        { label: 'Working-capital day basis', value: f.basis === 'workbook' ? 'Workbook (365 for years, 182 for YTD)' : `Elapsed days (${periodDays(period, 'elapsed')} for ${period.label})` },
      ],
      source: { version: meta.version, fileName: meta.fileName, uploadedAt: meta.uploadedAt, validation: meta.validationStatus },
      keyFigures: KPI_ROWS.map((r) => ({ label: r.label, value: k[r.key] as number | null, format: fmtOf(r.format), note: lk ? `LY ${fmtKpi(lk[r.key] as number | null, r.format)}` : undefined })),
      notes: [
        'Ratios are calculated exactly as in the source workbook ("Workings for DB"). DSO = (Receivables + Contract assets + Due from RPT) / Revenue × days; DPO = Payables / (Revenue − GP) × days; DIO = Inventory / Material COGS × days.',
        'The workbook uses a fixed 182-day basis for all YTD periods. The day basis used for this export is shown under Filters.',
        'The 2026 Reforecast column = YTD actual + remaining forecast for the selected channel period (revenue and gross profit); other reforecast inputs are as supplied.',
      ],
      sheets: [
        { name: 'KPI Matrix', title: 'KPI matrix — all periods', totals: false, freezeColumns: 1,
          rowFormatKey: 'fmt',
          columns: [{ key: 'kpi', header: 'KPI', width: 40 }, { key: 'group', header: 'Group' }, ...matrixPeriods.map((p) => ({ key: p.key, header: p.label, format: 'amount' as ColFormat, total: false }))],
          rows: kpiRows.map((row, i) => ({ ...row, fmt: fmtOf(KPI_ROWS[i].format) })) },
        { name: 'Channel YTD', title: `Channel budget vs actual — YTD ${cm}`,
          columns: [{ key: 'channel', header: 'Channel' }, { key: 'ytdBudgetRevenue', header: 'Revenue budget', format: 'amount' }, { key: 'ytdActualRevenue', header: 'Revenue actual', format: 'amount' }, { key: 'revVar', header: 'Variance', format: 'amount' }, { key: 'ytdBudgetGp', header: 'GP budget', format: 'amount' }, { key: 'ytdActualGp', header: 'GP actual', format: 'amount' }, { key: 'ytdBudgetGpPct', header: 'GP% budget', format: 'pct', total: false }, { key: 'ytdActualGpPct', header: 'GP% actual', format: 'pct', total: false }, { key: 'ytdBudgetCost', header: 'Cost budget', format: 'amount' }, { key: 'ytdActualCost', header: 'Cost actual', format: 'amount' }],
          rows: lines.map((l) => ({ ...chRow(l), revVar: l.ytdActualRevenue - l.ytdBudgetRevenue })) },
        { name: 'Channel Remaining', title: `Remaining period after ${cm} — budget vs forecast`,
          columns: [{ key: 'channel', header: 'Channel' }, { key: 'remBudgetRevenue', header: 'Revenue budget', format: 'amount' }, { key: 'remForecastRevenue', header: 'Revenue forecast', format: 'amount' }, { key: 'remBudgetGp', header: 'GP budget', format: 'amount' }, { key: 'remForecastGp', header: 'GP forecast', format: 'amount' }, { key: 'remBudgetGpPct', header: 'GP% budget', format: 'pct', total: false }, { key: 'remForecastGpPct', header: 'GP% forecast', format: 'pct', total: false }, { key: 'remBudgetCost', header: 'Cost budget', format: 'amount' }, { key: 'remForecastCost', header: 'Cost forecast', format: 'amount' }],
          rows: lines.map(chRow) },
        { name: 'Revenue Split', title: `Channel revenue — ${ds.planYear} expected vs ${ds.priorYear} actual`,
          columns: [{ key: 'channel', header: 'Channel' }, { key: 'expectedRevenue', header: `${ds.planYear} expected`, format: 'amount' }, { key: 'expShare', header: 'Share', format: 'pct', total: false }, { key: 'priorYearRevenue', header: `${ds.priorYear} actual`, format: 'amount' }, { key: 'pyShare', header: 'Share', format: 'pct', total: false }, { key: 'fullYearBudgetRevenue', header: `${ds.planYear} budget`, format: 'amount' }],
          rows: lines.map((l) => ({ ...l, expShare: safeDiv(l.expectedRevenue, tot('expectedRevenue')), pyShare: safeDiv(l.priorYearRevenue, tot('priorYearRevenue')) })) },
        { name: 'Financial Inputs', title: 'Financial statement inputs by period', totals: false, freezeColumns: 1,
          columns: [{ key: 'item', header: 'Line item', width: 34 }, ...periods.map((p) => ({ key: p.key, header: p.label, format: 'amount' as ColFormat }))],
          rows: INPUT_LABELS.map(([key, label]) => ({ item: label, ...Object.fromEntries(periods.map((p) => [p.key, p.inputs[key] ?? null])) })) },
      ],
    };
    await downloadReport(spec);
  };

  const chanCols: Column<ChannelLine>[] = [
    { key: 'channel', header: 'Channel', value: (l) => l.channel, render: (l) => <b>{l.channel}</b> },
    { key: 'bRev', header: 'Rev. budget', value: (l) => l.ytdBudgetRevenue, format: 'amount', total: true },
    { key: 'aRev', header: 'Rev. actual', value: (l) => l.ytdActualRevenue, format: 'amount', total: true },
    { key: 'vRev', header: 'Variance', value: (l) => l.ytdActualRevenue - l.ytdBudgetRevenue, format: 'amount', total: true },
    { key: 'vRevPct', header: 'Var %', value: (l) => safeDiv(l.ytdActualRevenue - l.ytdBudgetRevenue, l.ytdBudgetRevenue), format: 'pct', total: () => fmtPct(safeDiv(tot('ytdActualRevenue') - tot('ytdBudgetRevenue'), tot('ytdBudgetRevenue'))) },
    { key: 'bGp', header: 'GP budget', value: (l) => l.ytdBudgetGp, format: 'amount', total: true, hideSm: true },
    { key: 'aGp', header: 'GP actual', value: (l) => l.ytdActualGp, format: 'amount', total: true, hideSm: true },
    { key: 'bGpPct', header: 'GP% budget', value: (l) => l.ytdBudgetGpPct, format: 'pct', total: () => fmtPct(safeDiv(tot('ytdBudgetGp'), tot('ytdBudgetRevenue'))) },
    { key: 'aGpPct', header: 'GP% actual', value: (l) => l.ytdActualGpPct, format: 'pct', total: () => fmtPct(safeDiv(tot('ytdActualGp'), tot('ytdActualRevenue'))) },
    { key: 'exp', header: `${ds.planYear} expected`, value: (l) => l.expectedRevenue, format: 'amount', total: true },
    { key: 'py', header: `${ds.priorYear} actual`, value: (l) => l.priorYearRevenue, format: 'amount', total: true, hideSm: true },
  ];

  const names = lines.map((l) => l.channel);
  const wcCats = ['DSO', 'DIO', 'DPO', 'Cash conversion'];
  const wcVals = (x: KpiValues | null) => (x ? [x.dso ?? 0, x.dio ?? 0, x.dpo ?? 0, x.ccc ?? 0] : []);

  return (
    <>
      <HeaderActions>
        <ExportButton onExport={exportAll} />
      </HeaderActions>
      <div className="filterbar" role="search" aria-label="Dashboard filters">
        <Select label="KPI period" value={f.period} options={sel.map((p) => ({ value: p.key, label: p.label }))} onChange={(period) => set({ period })} width={170} />
        <Select label="Channel period (YTD to)" value={f.channelMonth} options={cms.map((m) => ({ value: m, label: monthLabel(m, true) }))} onChange={(channelMonth) => set({ channelMonth })} width={190} />
        <MultiSelect label="Channels" options={ds.channels.map((c) => ({ value: c, label: c }))} selected={f.channels} onChange={(channels) => set({ channels })} width={190} allLabel="All channels" />
        <Segmented<DayBasis> label="Working-capital day basis" value={f.basis} onChange={(basis) => set({ basis })} options={[{ value: 'workbook', label: 'Workbook (182 d YTD)' }, { value: 'elapsed', label: 'Elapsed days' }]} />
        <div className="filterbar-actions">
          <button className="btn btn-ghost btn-sm" onClick={() => setF(defaults)} disabled={!chips.length}><RotateCcw size={14} /> Reset</button>
        </div>
      </div>
      <FilterChips items={chips} onReset={() => setF(defaults)} />

      <div className="stack">
        <div className="grid grid-kpi">
          {card('gpPct', 'Gross profit margin', 'Gross profit ÷ Revenue')}
          {card('ebitPct', 'EBIT margin', 'Income before Zakat ÷ Revenue')}
          {card('roa', 'Return on assets', 'Net profit ÷ Total assets (YTD profit, not annualised)')}
          {card('roe', 'Return on equity', 'Net profit ÷ Total equity (YTD profit, not annualised)')}
          {card('roce', 'Return on capital employed', 'Income before Zakat ÷ (Total assets − Current liabilities)')}
        </div>
        <div className="grid grid-12">
          <div className="span-4 stack">
            <KpiCard accent label="Receivable outstanding" value={fmtCompact(k.receivable)} unit={cur} exact={exact(k.receivable, cur)} compare={<span>LY {fmtCompact(lk?.receivable)}</span>} delta={lk?.receivable && k.receivable != null ? <Delta value={k.receivable / lk.receivable - 1} sense="lower-better" /> : undefined} />
            <KpiCard accent label="Unbilled revenue balance" value={fmtCompact(k.unbilled)} unit={cur} exact={exact(k.unbilled, cur)} info="Contract assets" compare={<span>LY {fmtCompact(lk?.unbilled)}</span>} delta={lk?.unbilled && k.unbilled != null ? <Delta value={k.unbilled / lk.unbilled - 1} sense="lower-better" /> : undefined} />
          </div>
          <Panel className="span-8" title="Working-capital cycle" sub={`${period.label} vs ${ly?.label ?? 'LY'} · days on a ${f.basis === 'workbook' ? (period.kind === 'ytd' ? '182-day (workbook)' : '365-day') : `${periodDays(period, 'elapsed')}-day elapsed`} basis`}>
            <Chart ariaLabel="Working capital days" height={240} option={compareBarsOption(t, wcCats, { name: period.label, values: wcVals(k) }, lk ? { name: ly!.label, values: wcVals(lk) } : null, 'days', null)} />
          </Panel>
        </div>
        {f.basis === 'workbook' && period.kind === 'ytd' && (
          <Alert kind="warn">The source workbook calculates YTD DSO, DPO and DIO on a fixed 182-day basis. {period.label} covers {periodDays(period, 'elapsed')} days. Switch the day basis to “Elapsed days” to see the time-weighted figures.</Alert>
        )}

        <Panel title="KPI matrix" sub="Every KPI across all reporting periods · selected period highlighted. Budget and reforecast columns carry only P&L-based ratios, as in the workbook." flush>
          <div className="table-wrap">
            <table className="dt">
              <thead>
                <tr><th>KPI</th>{matrixPeriods.map((p) => <th key={p.key} className="num" style={p.key === period.key ? { color: 'var(--accent-ink)' } : undefined}>{p.label}</th>)}</tr>
              </thead>
              <tbody>
                {KPI_ROWS.map((r, i) => (
                  <tr key={r.key} style={i > 0 && KPI_ROWS[i - 1].group !== r.group ? { borderTop: '2px solid var(--border)' } : undefined}>
                    <td><span className="cell-strong">{r.label}</span><span className="cell-sub">{r.group}</span></td>
                    {matrixPeriods.map((p) => {
                      const val = computeKpis(p, periods, f.basis)[r.key] as number | null;
                      return <td key={p.key} className={`num ${val != null && val < 0 ? 'neg' : ''}`} style={p.key === period.key ? { background: 'var(--accent-soft)', fontWeight: 600 } : undefined}>{fmtKpi(val, r.format)}{r.format === 'days' && val != null ? ' d' : ''}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <div className="grid grid-2">
          <Panel title="Liquidity" sub={`${period.label} vs ${ly?.label ?? 'LY'}`}>
            <dl className="stat-list">
              {(['currentRatio', 'quickRatio', 'cashRatio', 'wcTurnover', 'assetTurnover'] as const).map((key) => {
                const r = KPI_ROWS.find((x) => x.key === key)!;
                return (
                  <div key={key} style={{ display: 'contents' }}>
                    <dt>{r.label}</dt>
                    <dd>{fmtKpi(k[key], r.format)} <span className="quiet" style={{ fontWeight: 400, marginLeft: 8 }}>LY {fmtKpi(lk?.[key], r.format)}</span></dd>
                  </div>
                );
              })}
            </dl>
          </Panel>
          <Panel title="Statement inputs" sub={`Figures behind the ratios · ${period.label}`}>
            <dl className="stat-list">
              {INPUT_LABELS.slice(0, 10).map(([key, label]) => (
                <div key={key} style={{ display: 'contents' }}><dt>{label}</dt><dd>{fmtAmount(period.inputs[key] ?? null, 0)}</dd></div>
              ))}
            </dl>
          </Panel>
        </div>

        <div className="page-head" style={{ marginTop: 12, marginBottom: 0 }}>
          <div>
            <div className="eyebrow">Channel analysis</div>
            <h2 style={{ fontSize: 18 }}>Revenue & gross profit by channel — YTD {cm}</h2>
          </div>
        </div>
        <div className="grid grid-kpi">
          <KpiCard label="YTD revenue — actual" value={fmtCompact(tot('ytdActualRevenue'))} unit={cur} exact={exact(tot('ytdActualRevenue'), cur)} delta={<Delta value={safeDiv(tot('ytdActualRevenue') - tot('ytdBudgetRevenue'), tot('ytdBudgetRevenue'))} sense="higher-better" />} compare={<span>vs budget {fmtCompact(tot('ytdBudgetRevenue'))}</span>} />
          <KpiCard label="YTD gross profit — actual" value={fmtCompact(tot('ytdActualGp'))} unit={cur} exact={exact(tot('ytdActualGp'), cur)} delta={<Delta value={safeDiv(tot('ytdActualGp') - tot('ytdBudgetGp'), tot('ytdBudgetGp'))} sense="higher-better" />} compare={<span>vs budget {fmtCompact(tot('ytdBudgetGp'))}</span>} />
          <KpiCard label="YTD GP margin" value={fmtPct(safeDiv(tot('ytdActualGp'), tot('ytdActualRevenue')))} compare={<span>Budget {fmtPct(safeDiv(tot('ytdBudgetGp'), tot('ytdBudgetRevenue')))}</span>} />
          <KpiCard label={`${ds.planYear} expected revenue`} value={fmtCompact(tot('expectedRevenue'))} unit={cur} exact={exact(tot('expectedRevenue'), cur)} info="YTD actual + remaining-period forecast" delta={<Delta value={safeDiv(tot('expectedRevenue') - tot('priorYearRevenue'), tot('priorYearRevenue'))} sense="higher-better" />} compare={<span>vs {ds.priorYear} {fmtCompact(tot('priorYearRevenue'))}</span>} />
        </div>
        <div className="grid grid-2">
          <Panel title={`Revenue — YTD ${cm}`} sub="Budget vs actual by channel">
            <Chart ariaLabel="Revenue budget vs actual" height={260} option={pairedBarsOption(t, names, { name: 'Budget', values: lines.map((l) => l.ytdBudgetRevenue) }, { name: 'Actual', values: lines.map((l) => l.ytdActualRevenue) }, { currency: cur })} />
          </Panel>
          <Panel title={`Gross profit — YTD ${cm}`} sub="Budget vs actual by channel">
            <Chart ariaLabel="Gross profit budget vs actual" height={260} option={pairedBarsOption(t, names, { name: 'Budget', values: lines.map((l) => l.ytdBudgetGp) }, { name: 'Actual', values: lines.map((l) => l.ytdActualGp) }, { currency: cur })} />
          </Panel>
          <Panel title="Expected revenue — remaining period" sub={`Months after ${cm}: budget vs forecast`}>
            <Chart ariaLabel="Remaining revenue budget vs forecast" height={260} option={pairedBarsOption(t, names, { name: 'Budget', values: lines.map((l) => l.remBudgetRevenue) }, { name: 'Forecast', values: lines.map((l) => l.remForecastRevenue) }, { currency: cur })} />
          </Panel>
          <Panel title="Expected gross profit — remaining period" sub={`Months after ${cm}: budget vs forecast`}>
            <Chart ariaLabel="Remaining GP budget vs forecast" height={260} option={pairedBarsOption(t, names, { name: 'Budget', values: lines.map((l) => l.remBudgetGp) }, { name: 'Forecast', values: lines.map((l) => l.remForecastGp) }, { currency: cur })} />
          </Panel>
        </div>
        <Panel title="Channel revenue split" sub={`${ds.planYear} expected (YTD actual + forecast) vs ${ds.priorYear} actual`}>
          <div className="grid grid-12" style={{ alignItems: 'start' }}>
            <div className="span-7">
              <Chart ariaLabel="Channel revenue split" height={260} option={pairedBarsOption(t, names, { name: `${ds.priorYear} actual`, values: lines.map((l) => l.priorYearRevenue) }, { name: `${ds.planYear} expected`, values: lines.map((l) => l.expectedRevenue) }, { currency: cur })} />
            </div>
            <div className="span-5" style={{ overflowX: 'auto' }}>
              <table className="dt">
                <thead><tr><th>Channel</th><th className="num">{ds.planYear} exp.</th><th className="num">Share</th><th className="num">{ds.priorYear}</th><th className="num">Share</th></tr></thead>
                <tbody>{lines.map((l) => <tr key={l.channel}><td>{l.channel}</td><td className="num">{fmtCompact(l.expectedRevenue)}</td><td className="num">{fmtPct(safeDiv(l.expectedRevenue, tot('expectedRevenue')))}</td><td className="num">{fmtCompact(l.priorYearRevenue)}</td><td className="num">{fmtPct(safeDiv(l.priorYearRevenue, tot('priorYearRevenue')))}</td></tr>)}</tbody>
                <tfoot><tr><td>Total</td><td className="num">{fmtCompact(tot('expectedRevenue'))}</td><td className="num">100%</td><td className="num">{fmtCompact(tot('priorYearRevenue'))}</td><td className="num">100%</td></tr></tfoot>
              </table>
            </div>
          </div>
        </Panel>
        <Panel title="Channel performance detail" sub={`YTD ${cm} · totals respect the channel filter`} flush>
          <DataTable caption="Channel performance" rows={lines} columns={chanCols} rowKey={(l) => l.channel} searchable={false} initialSort={{ key: 'aRev', dir: 'desc' }} />
        </Panel>
      </div>
    </>
  );
}

export type { KpiPeriod };
