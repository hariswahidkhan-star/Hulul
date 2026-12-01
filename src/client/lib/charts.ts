import type { EChartsCoreOption } from 'echarts/core';
import { fmtAmount, fmtCompact, fmtPct } from '@shared/util';
import { axisBase, tooltipBase, type ChartTokens } from '../components/Chart';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const swatch = (color: string) => `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${color};margin-right:6px"></span>`;

/** Line/area trend with crosshair tooltip showing value and change vs prior point. */
export function trendOption(
  t: ChartTokens,
  labels: string[],
  series: { name: string; values: number[]; color?: string; area?: boolean; changes?: (number | null)[] }[],
  opts: { selectedIndex?: number; currency?: string } = {},
): EChartsCoreOption {
  const cur = opts.currency ?? 'SAR';
  return {
    grid: { left: 8, right: 36, top: series.length > 1 ? 36 : 22, bottom: 4, containLabel: true },
    legend: series.length > 1 ? { top: 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { color: t.textMuted, fontSize: 12 } } : undefined,
    tooltip: {
      ...tooltipBase(t),
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: t.axis } },
      formatter: (ps: { dataIndex: number; seriesName: string; color: string; value: number; axisValueLabel: string; seriesIndex: number }[]) => {
        const i = ps[0]?.dataIndex ?? 0;
        let html = `<div style="font-weight:600;margin-bottom:4px">${esc(ps[0]?.axisValueLabel ?? '')}</div>`;
        for (const p of ps) {
          const ch = series[p.seriesIndex].changes?.[i];
          html += `<div style="display:flex;justify-content:space-between;gap:16px">${swatch(p.color)}<span style="flex:1">${esc(p.seriesName)}</span><b>${cur} ${fmtAmount(p.value, 0)}</b></div>`;
          if (ch != null) html += `<div style="color:${t.textMuted};font-size:11px;text-align:right">${ch > 0 ? '▲' : ch < 0 ? '▼' : '▬'} ${fmtPct(Math.abs(ch))} vs prior month</div>`;
        }
        return html;
      },
    },
    xAxis: { type: 'category', data: labels, boundaryGap: false, ...axisBase(t), splitLine: { show: false } },
    yAxis: { type: 'value', ...axisBase(t), axisLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, formatter: (v: number) => fmtCompact(v) } },
    series: series.map((s, si) => ({
      name: s.name,
      type: 'line',
      data: s.values,
      smooth: 0.25,
      symbol: 'circle',
      symbolSize: 7,
      showSymbol: true,
      lineStyle: { width: 2, color: s.color ?? t.series[si] },
      itemStyle: { color: s.color ?? t.series[si], borderColor: t.surface, borderWidth: 2 },
      areaStyle: s.area ? { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: (s.color ?? t.series[si]) + '33' }, { offset: 1, color: (s.color ?? t.series[si]) + '00' }] } } : undefined,
      emphasis: { focus: 'series' },
      // Selective direct label: the selected point only.
      label: {
        show: true,
        position: 'top',
        color: t.text,
        fontSize: 11,
        fontWeight: 600,
        formatter: (p: { dataIndex: number; value: number }) => (p.dataIndex === (opts.selectedIndex ?? s.values.length - 1) && si === 0 ? fmtCompact(p.value) : ''),
      },
    })),
  };
}

/** Grouped vertical bars: current vs comparison period (ordinal light→dark of one hue). */
export function compareBarsOption(
  t: ChartTokens,
  categories: string[],
  current: { name: string; values: number[] },
  previous: { name: string; values: number[] } | null,
  currency = 'SAR',
  clickHint: string | null = 'Click to filter by this bucket',
): EChartsCoreOption {
  const fv = (v: number) => (currency === 'days' ? `${v.toFixed(1)} days` : `${currency} ${fmtAmount(v, 0)}`);
  const series = [
    ...(previous ? [{ ...previous, color: t.prev }] : []),
    { ...current, color: t.series[0] },
  ];
  return {
    grid: { left: 8, right: 8, top: 36, bottom: 4, containLabel: true },
    legend: { top: 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { color: t.textMuted, fontSize: 12 } },
    tooltip: {
      ...tooltipBase(t),
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: t.grid + '88' } },
      formatter: (ps: { seriesName: string; color: string; value: number; axisValueLabel: string }[]) => {
        let html = `<div style="font-weight:600;margin-bottom:4px">${esc(ps[0]?.axisValueLabel ?? '')}</div>`;
        for (const p of ps) html += `<div style="display:flex;gap:16px;justify-content:space-between">${swatch(p.color)}<span style="flex:1">${esc(p.seriesName)}</span><b>${fv(p.value)}</b></div>`;
        if (ps.length === 2) {
          const d = ps[1].value - ps[0].value;
          html += `<div style="color:${t.textMuted};font-size:11px;margin-top:3px;text-align:right">Change ${d >= 0 ? '+' : ''}${currency === 'days' ? d.toFixed(1) + ' days' : fmtCompact(d)}</div>`;
        }
        return html + (clickHint ? `<div style="color:${t.textMuted};font-size:11px;margin-top:4px">${clickHint}</div>` : '');
      },
    },
    xAxis: { type: 'category', data: categories, ...axisBase(t), splitLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, interval: 0, hideOverlap: true } },
    yAxis: { type: 'value', ...axisBase(t), axisLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, formatter: (v: number) => fmtCompact(v) } },
    series: series.map((s) => ({
      name: s.name,
      type: 'bar',
      data: s.values,
      barMaxWidth: 22,
      barGap: '12%',
      itemStyle: { color: s.color, borderRadius: [4, 4, 0, 0] },
      emphasis: { itemStyle: { opacity: 0.85 } },
    })),
  };
}

/** Ranked horizontal bars (one series, one colour). */
export function rankBarsOption(
  t: ChartTokens,
  items: { label: string; value: number; sub?: string; muted?: boolean }[],
  opts: { currency?: string; shareOf?: number; clickHint?: string } = {},
): EChartsCoreOption {
  const cur = opts.currency ?? 'SAR';
  const data = [...items].reverse();
  return {
    grid: { left: 8, right: 64, top: 4, bottom: 4, containLabel: true },
    tooltip: {
      ...tooltipBase(t),
      trigger: 'item',
      formatter: (p: { dataIndex: number }) => {
        const it = data[p.dataIndex];
        const share = opts.shareOf ? ` · ${fmtPct(it.value / opts.shareOf)}` : '';
        return `<div style="font-weight:600">${esc(it.label)}</div>${it.sub ? `<div style="color:${t.textMuted};font-size:11px">${esc(it.sub)}</div>` : ''}<div style="margin-top:4px"><b>${cur} ${fmtAmount(it.value, 2)}</b>${share}</div>${opts.clickHint ? `<div style="color:${t.textMuted};font-size:11px;margin-top:4px">${opts.clickHint}</div>` : ''}`;
      },
    },
    xAxis: { type: 'value', splitNumber: 4, ...axisBase(t), axisLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, hideOverlap: true, formatter: (v: number) => fmtCompact(v) } },
    yAxis: {
      type: 'category',
      data: data.map((d) => d.label),
      ...axisBase(t),
      splitLine: { show: false },
      axisLabel: { ...axisBase(t).axisLabel, color: t.text, width: 170, overflow: 'truncate', fontSize: 11.5 },
    },
    series: [
      {
        type: 'bar',
        data: data.map((d) => ({ value: d.value, itemStyle: { color: d.muted ? t.axis : t.series[0], borderRadius: d.value >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] } })),
        barMaxWidth: 16,
        label: { show: true, position: 'right', color: t.textMuted, fontSize: 11, formatter: (p: { value: number }) => fmtCompact(p.value) },
      },
    ],
  };
}

/** Grouped horizontal bars comparing two measures (e.g. budget vs actual) per category. */
export function pairedBarsOption(
  t: ChartTokens,
  categories: string[],
  a: { name: string; values: number[] },
  b: { name: string; values: number[] },
  opts: { currency?: string; format?: 'amount' | 'pct' } = {},
): EChartsCoreOption {
  const cur = opts.currency ?? 'SAR';
  const f = (v: number) => (opts.format === 'pct' ? fmtPct(v) : fmtCompact(v));
  const cats = [...categories].reverse();
  const av = [...a.values].reverse(), bv = [...b.values].reverse();
  return {
    grid: { left: 8, right: 56, top: 32, bottom: 4, containLabel: true },
    legend: { top: 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { color: t.textMuted, fontSize: 12 } },
    tooltip: {
      ...tooltipBase(t),
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: t.grid + '88' } },
      formatter: (ps: { seriesName: string; color: string; value: number; axisValueLabel: string }[]) => {
        let html = `<div style="font-weight:600;margin-bottom:4px">${esc(ps[0]?.axisValueLabel ?? '')}</div>`;
        for (const p of ps) html += `<div style="display:flex;gap:16px;justify-content:space-between">${swatch(p.color)}<span style="flex:1">${esc(p.seriesName)}</span><b>${opts.format === 'pct' ? fmtPct(p.value) : `${cur} ${fmtAmount(p.value, 0)}`}</b></div>`;
        if (ps.length === 2 && opts.format !== 'pct' && ps[0].value) {
          const v = ps[1].value / ps[0].value - 1;
          html += `<div style="color:${t.textMuted};font-size:11px;margin-top:3px;text-align:right">${esc(ps[1].seriesName)} vs ${esc(ps[0].seriesName)}: ${v >= 0 ? '+' : ''}${fmtPct(v)}</div>`;
        }
        return html;
      },
    },
    xAxis: { type: 'value', ...axisBase(t), axisLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, formatter: (v: number) => f(v) } },
    yAxis: { type: 'category', data: cats, ...axisBase(t), splitLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, color: t.text } },
    series: [
      { name: a.name, type: 'bar', data: av, barMaxWidth: 12, barGap: '18%', itemStyle: { color: t.prev, borderRadius: [0, 4, 4, 0] } },
      { name: b.name, type: 'bar', data: bv, barMaxWidth: 12, itemStyle: { color: t.series[0], borderRadius: [0, 4, 4, 0] }, label: { show: true, position: 'right', color: t.textMuted, fontSize: 11, formatter: (p: { value: number }) => f(p.value) } },
    ],
  };
}

/** Sequential cell shading for heat tables (one hue, light→dark), returns a CSS background. */
export function heatColor(value: number, max: number, dark: boolean): string | undefined {
  if (!max || value <= 0) return undefined;
  const r = Math.min(1, value / max);
  const alpha = 0.06 + r * (dark ? 0.5 : 0.42);
  return dark ? `rgba(77,138,240,${alpha.toFixed(3)})` : `rgba(37,125,224,${alpha.toFixed(3)})`;
}

/** Grouped vertical bars for 1–4 categorical series (fixed slot order: colour follows the series). */
export function groupedBarsOption(
  t: ChartTokens,
  categories: string[],
  series: { name: string; values: number[]; slot?: number }[],
  opts: { currency?: string; clickHint?: string; format?: 'amount' | 'count' } = {},
): EChartsCoreOption {
  const cur = opts.currency ?? 'SAR';
  const fv = (v: number) => (opts.format === 'count' ? v.toLocaleString('en-US') : `${cur} ${fmtAmount(v, 0)}`);
  return {
    grid: { left: 8, right: 8, top: series.length > 1 ? 36 : 16, bottom: 4, containLabel: true },
    legend: series.length > 1 ? { top: 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { color: t.textMuted, fontSize: 12 } } : undefined,
    tooltip: {
      ...tooltipBase(t),
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: t.grid + '88' } },
      formatter: (ps: { seriesName: string; color: string; value: number; axisValueLabel: string }[]) => {
        let html = `<div style="font-weight:600;margin-bottom:4px">${esc(ps[0]?.axisValueLabel ?? '')}</div>`;
        for (const p of ps) html += `<div style="display:flex;gap:16px;justify-content:space-between">${swatch(p.color)}<span style="flex:1">${esc(p.seriesName)}</span><b>${fv(p.value)}</b></div>`;
        return html + (opts.clickHint ? `<div style="color:${t.textMuted};font-size:11px;margin-top:4px">${opts.clickHint}</div>` : '');
      },
    },
    xAxis: { type: 'category', data: categories, ...axisBase(t), splitLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, hideOverlap: true } },
    yAxis: { type: 'value', ...axisBase(t), axisLine: { show: false }, axisLabel: { ...axisBase(t).axisLabel, formatter: (v: number) => (opts.format === 'count' ? String(v) : fmtCompact(v)) } },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'bar',
      data: s.values.map((v) => ({ value: v, itemStyle: { borderRadius: v >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] } })),
      barMaxWidth: series.length > 1 ? 16 : 26,
      barGap: '12%',
      itemStyle: { color: t.series[s.slot ?? i] },
    })),
  };
}
