import type { MonthKey } from './util';

// ---------------------------------------------------------------- Validation

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'info' | 'skipped';

export interface ValidationCheck {
  id: string;
  category: 'structure' | 'completeness' | 'reconciliation' | 'source-issue';
  label: string;
  status: CheckStatus;
  /** Workbook reference the expected figure came from, e.g. "AP Dashboards Working!B48". */
  source?: string;
  expected?: number | string | null;
  actual?: number | string | null;
  difference?: number | null;
  detail?: string;
}

export interface ValidationReport {
  status: 'pass' | 'warn' | 'fail';
  checks: ValidationCheck[];
  summary: { pass: number; warn: number; fail: number; info: number; skipped: number };
}

export function summarise(checks: ValidationCheck[]): ValidationReport {
  const summary = { pass: 0, warn: 0, fail: 0, info: 0, skipped: 0 };
  for (const c of checks) summary[c.status]++;
  const status = summary.fail ? 'fail' : summary.warn ? 'warn' : 'pass';
  return { status, checks, summary };
}

// ---------------------------------------------------------------- Module metadata

export type ModuleId = 'ap-aging' | 'ar-aging' | 'financial-kpis';

export interface ModuleMeta {
  id: ModuleId;
  title: string;
  shortTitle: string;
  category: string;
  description: string;
  /** Lucide icon name rendered by the client. */
  icon: string;
  /** Human description of the expected source workbook, shown in the admin upload screen. */
  sourceHint: string;
}

export interface DatasetMeta {
  id: number;
  moduleId: ModuleId;
  version: number;
  fileName: string;
  fileSize: number;
  status: 'draft' | 'published' | 'archived';
  periodLabel: string;
  rowCount: number;
  uploadedBy: string;
  uploadedAt: string;
  publishedAt: string | null;
  publishedBy: string | null;
  validationStatus: 'pass' | 'warn' | 'fail';
  notes: string | null;
  headline: Headline[];
}

export interface Headline {
  label: string;
  value: number | null;
  format: 'amount' | 'pct' | 'days' | 'ratio';
  caption: string;
}

export interface DashboardConfig {
  moduleId: ModuleId;
  title: string;
  description: string;
  enabled: boolean;
  sortOrder: number;
}

// ---------------------------------------------------------------- AP dataset

export interface ApRow {
  vendor: string;
  name: string;
  gl: string;
  glText: string;
  totalOpen: number;
  currency: string;
  month: MonthKey;
  bucket: string;
  value: number;
}

export interface ApDataset {
  kind: 'ap-aging';
  currency: string;
  months: MonthKey[];
  buckets: string[];
  rows: ApRow[];
  /** Month the source workbook's dashboard was set to when it was uploaded. */
  workbookMonth: MonthKey | null;
}

// ---------------------------------------------------------------- AR dataset

export interface ArRow {
  customer: string;
  name: string;
  branch: string;
  gl: string;
  glText: string;
  specialGl: string;
  totalGrand: number;
  custType: string;
  custTypeDesc: string;
  paymentTerms: string;
  month: MonthKey;
  bucket: string;
  value: number;
  recType: string;
}

export interface RetentionRow {
  customer: string;
  name: string;
  nameAr: string;
  gl: string;
  glText: string;
  custTypeDesc: string;
  month: MonthKey;
  total: number;
  /** Amount per aging bucket (keys align with ArDataset.buckets). */
  buckets: Record<string, number>;
}

export interface ArDataset {
  kind: 'ar-aging';
  currency: string;
  months: MonthKey[];
  buckets: string[];
  rows: ArRow[];
  retention: RetentionRow[];
  workbookMonth: MonthKey | null;
}

// ---------------------------------------------------------------- KPI dataset

export type KpiInputKey =
  | 'revenue' | 'gp' | 'ibz' | 'profit' | 'oci' | 'equity' | 'totalAssets' | 'nca' | 'workingCapital'
  | 'receivable' | 'contractAssets' | 'dueFromRpt' | 'currentAssets' | 'currentLiabilities' | 'payables'
  | 'materialCogs' | 'inventory' | 'cash' | 'contractLiabilities' | 'dueToRpt';

export interface KpiPeriod {
  /** Stable key: "2024", "2026-10-YTD", "budget-2026", "reforecast-2026". */
  key: string;
  /** Label as used on the source dashboard: 2024, "Oct-2026 YTD", "Budget 2026", "2026 Reforecast". */
  label: string;
  kind: 'year' | 'ytd' | 'budget' | 'reforecast';
  year: number;
  /** Month key for YTD periods. */
  month?: MonthKey;
  inputs: Partial<Record<KpiInputKey, number | null>>;
}

export interface ChannelSeries {
  months: MonthKey[];
  revenue: number[];
  cost: number[];
}

export interface KpiDataset {
  kind: 'financial-kpis';
  currency: string;
  periods: KpiPeriod[];
  channels: string[];
  budget: Record<string, ChannelSeries>;
  /** Cumulative YTD actuals; cost stored as a positive number. */
  actualCum: Record<string, ChannelSeries>;
  forecast: Record<string, ChannelSeries>;
  /** Full-year 2025 actual revenue by channel. */
  priorYearRevenue: Record<string, number>;
  priorYear: number;
  planYear: number;
  /** Channel period selected in the workbook at upload time. */
  workbookChannelMonth: MonthKey | null;
  workbookKpiPeriod: string | null;
}

export type AnyDataset = ApDataset | ArDataset | KpiDataset;
