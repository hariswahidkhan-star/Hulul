/**
 * Module registry — the single place where a reporting module is declared.
 * Adding a dashboard = add metadata here, a parser in this folder, an engine in
 * shared/engines, and a page in client/dashboards. Nothing else needs to change:
 * navigation, admin uploads, versioning, publishing and access are all generic.
 */
import type ExcelJS from 'exceljs';
import type { AnyDataset, Headline, ModuleId, ModuleMeta, ValidationCheck } from '../../shared/types';
import { MODULES } from '../../shared/modules';
import { parseAp } from './ap';
import { parseAr } from './ar';
import { parseKpi } from './kpi';

export interface ParseOutcome<T extends AnyDataset = AnyDataset> {
  data: T;
  checks: ValidationCheck[];
  rowCount: number;
  periodLabel: string;
  headline: Headline[];
}

export interface ModuleDef extends ModuleMeta {
  parse: (wb: ExcelJS.Workbook) => ParseOutcome;
}

const PARSERS: Record<ModuleId, (wb: ExcelJS.Workbook) => ParseOutcome> = {
  'ap-aging': parseAp,
  'ar-aging': parseAr,
  'financial-kpis': parseKpi,
};

export const REGISTRY: ModuleDef[] = MODULES.map((m) => ({ ...m, parse: PARSERS[m.id] }));

export function getModule(id: string): ModuleDef | undefined {
  return REGISTRY.find((m) => m.id === id);
}
