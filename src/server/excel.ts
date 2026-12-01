/**
 * Workbook reading helpers built on ExcelJS. Everything here is label-driven:
 * tables are located by their header names and figures by their row/column labels,
 * so a re-exported workbook with re-ordered columns or renamed sheets still ingests.
 */
import ExcelJS from 'exceljs';
import { monthKeyFromDate, normKey, type MonthKey } from '../shared/util';

export type Cell = string | number | boolean | Date | null;

export function cellValue(v: ExcelJS.CellValue): Cell {
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return cellValue((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');
    if ('text' in v) return String((v as ExcelJS.CellHyperlinkValue).text);
    if ('error' in v) return null;
    if ('sharedFormula' in v) return cellValue((v as { result?: ExcelJS.CellValue }).result ?? null);
    return null;
  }
  return v as Cell;
}

export function getCell(ws: ExcelJS.Worksheet, row: number, col: number): Cell {
  return cellValue(ws.getRow(row).getCell(col).value);
}

export function asNumber(v: Cell): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = v.replace(/,/g, '').trim();
    if (t === '' || t === '-') return null;
    const neg = /^\(.*\)$/.test(t);
    const num = Number(t.replace(/[()]/g, ''));
    return Number.isFinite(num) ? (neg ? -num : num) : null;
  }
  return null;
}

export function asText(v: Cell): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
}

export function asMonth(v: Cell): MonthKey | null {
  if (v instanceof Date) return monthKeyFromDate(v);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // Excel serial date
    return monthKeyFromDate(new Date(Math.round((v - 25569) * 86400000)));
  }
  if (typeof v === 'string') {
    const m = v.match(/^(\d{4})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}`;
  }
  return null;
}

export interface LocatedTable {
  ws: ExcelJS.Worksheet;
  headerRow: number;
  /** normalised header -> 1-based column index */
  cols: Map<string, number>;
  lastRow: number;
}

/** Finds the first worksheet containing a header row with all of the given headers. */
export function findTable(wb: ExcelJS.Workbook, required: string[], scanRows = 15): LocatedTable | null {
  const req = required.map(normKey);
  for (const ws of wb.worksheets) {
    for (let r = 1; r <= Math.min(scanRows, ws.rowCount); r++) {
      const row = ws.getRow(r);
      const cols = new Map<string, number>();
      const max = Math.min(row.cellCount, 200);
      for (let c = 1; c <= max; c++) {
        const t = normKey(asText(cellValue(row.getCell(c).value)));
        if (t && !cols.has(t)) cols.set(t, c);
      }
      if (req.every((h) => cols.has(h))) {
        let lastRow = ws.rowCount;
        // trim trailing empty rows
        const firstCol = cols.get(req[0])!;
        while (lastRow > r && getCell(ws, lastRow, firstCol) == null) lastRow--;
        return { ws, headerRow: r, cols, lastRow };
      }
    }
  }
  return null;
}

export function sheetByName(wb: ExcelJS.Workbook, ...names: string[]): ExcelJS.Worksheet | null {
  const wanted = names.map(normKey);
  return wb.worksheets.find((w) => wanted.includes(normKey(w.name))) ?? null;
}

/** Locate the first cell (row, col) on a sheet whose text equals the label. */
export function findLabel(ws: ExcelJS.Worksheet, label: string, opts: { col?: number; fromRow?: number; toRow?: number; maxCol?: number } = {}): { row: number; col: number } | null {
  const want = normKey(label);
  const from = opts.fromRow ?? 1;
  const to = Math.min(opts.toRow ?? ws.rowCount, ws.rowCount);
  for (let r = from; r <= to; r++) {
    const row = ws.getRow(r);
    if (opts.col) {
      if (normKey(asText(cellValue(row.getCell(opts.col).value))) === want) return { row: r, col: opts.col };
      continue;
    }
    const max = Math.min(row.cellCount, opts.maxCol ?? 60);
    for (let c = 1; c <= max; c++) {
      if (normKey(asText(cellValue(row.getCell(c).value))) === want) return { row: r, col: c };
    }
  }
  return null;
}

export function colLetter(c: number): string {
  let s = '';
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}

export function ref(ws: ExcelJS.Worksheet, row: number, col: number): string {
  return `${ws.name.trim()}!${colLetter(col)}${row}`;
}

export async function loadWorkbook(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  // ExcelJS types expect an ArrayBuffer-like Buffer.
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}
