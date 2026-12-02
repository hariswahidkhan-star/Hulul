/**
 * Workbook reading helpers built on ExcelJS. Everything here is label-driven:
 * tables are located by their header names and figures by their row/column labels,
 * so a re-exported workbook with re-ordered columns or renamed sheets still ingests.
 */
import ExcelJS from 'exceljs';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { monthKeyFromDate, normKey, type MonthKey } from '../shared/util';

export type Cell = string | number | boolean | Date | null;

// ---------------------------------------------------------------------------------------------
// Lightweight, memory-safe workbook model.
// Workbooks are read with ExcelJS's *streaming* reader and only cells that hold a value or a
// formula are kept. Source workbooks often declare up to ~1M formatted-but-empty rows (and
// columns up to XFD); a full in-memory ExcelJS load of those exhausts a 512 MB server.
// The model exposes the small subset of the ExcelJS API that the parsers use.
// ---------------------------------------------------------------------------------------------

const { slideFormula } = createRequire(import.meta.url)('exceljs/lib/utils/shared-formula') as {
  slideFormula: (formula: string, from: string, to: string) => string;
};

export interface LiteCell {
  value: ExcelJS.CellValue;
  /** Formula text (shared formulas translated to this cell), or undefined. */
  formula?: string;
}

const EMPTY_CELL: LiteCell = Object.freeze({ value: null }) as LiteCell;

export class LiteRow {
  readonly cells = new Map<number, LiteCell>();
  cellCount = 0;
  constructor(readonly number: number) {}
  getCell(c: number): LiteCell {
    return this.cells.get(c) ?? EMPTY_CELL;
  }
}

export class Sheet {
  readonly rows = new Map<number, LiteRow>();
  rowCount = 0;
  constructor(readonly name: string) {}
  getRow(r: number): LiteRow {
    return this.rows.get(r) ?? new LiteRow(r);
  }
}

export class Book {
  readonly worksheets: Sheet[] = [];
  getWorksheet(name: string): Sheet | undefined {
    return this.worksheets.find((w) => w.name === name);
  }
}

/** Streams a workbook into the lightweight model. */
export async function loadWorkbook(buf: Buffer): Promise<Book> {
  const book = new Book();
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buf), {
    sharedStrings: 'cache', styles: 'cache', hyperlinks: 'ignore', worksheets: 'emit', entries: 'emit',
  } as never);
  for await (const ws of reader as unknown as AsyncIterable<AsyncIterable<ExcelJS.Row> & { name?: string; id?: number }>) {
    const sheet = new Sheet(ws.name ?? `Sheet${ws.id ?? book.worksheets.length + 1}`);
    const masters = new Map<string, string>();
    for await (const row of ws) {
      let lite: LiteRow | null = null;
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        const v = cell.value as ExcelJS.CellValue;
        if (v == null || v === '') return;
        let formula: string | undefined;
        if (typeof v === 'object' && !(v instanceof Date)) {
          const fv = v as { formula?: string; sharedFormula?: string; shareType?: string };
          if (fv.formula) {
            formula = fv.formula;
            if (fv.shareType === 'shared') masters.set(cell.address, fv.formula);
          } else if (fv.sharedFormula) {
            const master = masters.get(fv.sharedFormula);
            if (master) formula = slideFormula(master, fv.sharedFormula, cell.address);
          }
        }
        const r: LiteRow = lite ?? (lite = new LiteRow(row.number));
        r.cells.set(col, { value: v, formula });
        if (col > r.cellCount) r.cellCount = col;
      });
      if (lite) {
        sheet.rows.set(row.number, lite);
        sheet.rowCount = row.number;
      }
    }
    book.worksheets.push(sheet);
  }
  return book;
}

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

export function getCell(ws: Sheet, row: number, col: number): Cell {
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
  ws: Sheet;
  headerRow: number;
  /** normalised header -> 1-based column index */
  cols: Map<string, number>;
  lastRow: number;
}

/** Finds the first worksheet containing a header row with all of the given headers. */
export function findTable(wb: Book, required: string[], scanRows = 15): LocatedTable | null {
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

export function sheetByName(wb: Book, ...names: string[]): Sheet | null {
  const wanted = names.map(normKey);
  return wb.worksheets.find((w) => wanted.includes(normKey(w.name))) ?? null;
}

/** Locate the first cell (row, col) on a sheet whose text equals the label. */
export function findLabel(ws: Sheet, label: string, opts: { col?: number; fromRow?: number; toRow?: number; maxCol?: number } = {}): { row: number; col: number } | null {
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

export function ref(ws: Sheet, row: number, col: number): string {
  return `${ws.name.trim()}!${colLetter(col)}${row}`;
}
