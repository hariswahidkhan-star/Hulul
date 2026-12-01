import { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';
import { token, useTheme } from '../lib/theme';

echarts.use([BarChart, LineChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, SVGRenderer]);

export interface ChartTokens {
  series: string[];
  prev: string;
  text: string;
  textMuted: string;
  grid: string;
  axis: string;
  surface: string;
  neg: string;
  good: string;
  font: string;
}

export function readTokens(): ChartTokens {
  return {
    series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => token(`--series-${i}`)),
    prev: token('--seq-prev'),
    text: token('--text-primary'),
    textMuted: token('--text-tertiary'),
    grid: token('--chart-grid'),
    axis: token('--chart-axis'),
    surface: token('--surface-1'),
    neg: token('--neg'),
    good: token('--good'),
    font: token('--font') || 'Inter, sans-serif',
  };
}

/** Theme-aware chart tokens; recomputed when the theme changes. */
export function useChartTokens(): ChartTokens {
  const [theme] = useTheme();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => readTokens(), [theme]);
}

/** Common tooltip styling. */
export function tooltipBase(t: ChartTokens) {
  return {
    backgroundColor: t.surface,
    borderColor: t.axis,
    borderWidth: 1,
    padding: [8, 12],
    textStyle: { color: t.text, fontSize: 12, fontFamily: t.font },
    extraCssText: 'box-shadow: 0 8px 24px rgba(15,23,42,0.14); border-radius: 8px;',
  };
}

export function axisBase(t: ChartTokens) {
  return {
    axisLine: { lineStyle: { color: t.axis } },
    axisTick: { show: false },
    axisLabel: { color: t.textMuted, fontSize: 11, fontFamily: t.font },
    splitLine: { lineStyle: { color: t.grid } },
  };
}

interface Props {
  option: EChartsCoreOption;
  height?: number;
  onClick?: (p: { name: string; dataIndex: number; seriesIndex: number; data: unknown }) => void;
  ariaLabel: string;
}

export function Chart({ option, height = 300, onClick, ariaLabel }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<echarts.ECharts | null>(null);
  const clickRef = useRef(onClick);
  clickRef.current = onClick;

  useEffect(() => {
    if (!ref.current) return;
    const c = echarts.init(ref.current, undefined, { renderer: 'svg' });
    inst.current = c;
    c.on('click', (p) => clickRef.current?.(p as never));
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      c.dispose();
      inst.current = null;
    };
  }, []);

  useEffect(() => {
    inst.current?.setOption({ animationDuration: 350, animationDurationUpdate: 300, ...option }, { notMerge: true });
  }, [option]);

  useEffect(() => {
    if (ref.current) ref.current.style.cursor = onClick ? 'pointer' : 'default';
  }, [onClick]);

  return <div ref={ref} role="img" aria-label={ariaLabel} style={{ width: '100%', height }} />;
}
