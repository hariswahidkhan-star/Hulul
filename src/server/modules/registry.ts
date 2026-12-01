/**
 * Module registry — the single place where a reporting module is declared.
 * Adding a dashboard = add metadata here, a parser in this folder, an engine in
 * shared/engines, and a page in client/dashboards. Nothing else needs to change:
 * navigation, admin uploads, versioning, publishing and access are all generic.
 */
import type ExcelJS from 'exceljs';
import type { AnyDataset, CrossCheck, Headline, ModuleId, ModuleMeta, ValidationCheck } from '../../shared/types';
import { MODULES } from '../../shared/modules';
import { parseAp } from './ap';
import { parseAr } from './ar';
import { parseKpi } from './kpi';
import { parseCashFlow } from './cashflow';
import { parseUnbilled } from './unbilled';
import { parsePoc } from './poc';

export interface ParseOutcome<T extends AnyDataset = AnyDataset> {
  data: T;
  checks: ValidationCheck[];
  rowCount: number;
  periodLabel: string;
  headline: Headline[];
  /** Figures that other dashboards also report (used for cross-dashboard consistency checks). */
  crossChecks?: CrossCheck[];
}

/**
 * A module parses either a fully loaded workbook (`parse`) or the raw file (`parseBuffer`), the latter
 * for very large workbooks that must be streamed.
 */
export type Parser = { parse: (wb: ExcelJS.Workbook) => ParseOutcome } | { parseBuffer: (buf: Buffer) => Promise<ParseOutcome> };
export type ModuleDef = ModuleMeta & Parser;

const PARSERS: Record<ModuleId, Parser> = {
  'ap-aging': { parse: parseAp },
  'ar-aging': { parse: parseAr },
  'financial-kpis': { parse: parseKpi },
  'cash-flow': { parse: parseCashFlow },
  'unbilled-revenue': { parseBuffer: parseUnbilled },
  'projects-poc': { parse: parsePoc },
};

export const REGISTRY: ModuleDef[] = MODULES.map((m) => ({ ...m, ...PARSERS[m.id] }));

export async function runParser(mod: ModuleDef, buf: Buffer, load: (b: Buffer) => Promise<ExcelJS.Workbook>): Promise<ParseOutcome> {
  if ('parseBuffer' in mod) return mod.parseBuffer(buf);
  return mod.parse(await load(buf));
}

export function getModule(id: string): ModuleDef | undefined {
  return REGISTRY.find((m) => m.id === id);
}
