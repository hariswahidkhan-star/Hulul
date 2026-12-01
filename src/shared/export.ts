/**
 * Report → Excel workbook builder (ExcelJS). Shared so that exports can be verified in
 * automated tests exactly as users receive them. Every dashboard describes its export as a
 * ReportSpec built from the same view model that renders the screen, which guarantees the
 * downloaded figures reconcile to what is displayed.
 */
import type ExcelJSNs from 'exceljs';

type ExcelJSModule = typeof ExcelJSNs;

export type ColFormat = 'text' | 'amount' | 'amount0' | 'pct' | 'int' | 'days' | 'ratio' | 'month' | 'date';

export interface ColSpec {
  key: string;
  header: string;
  format?: ColFormat;
  width?: number;
  /** Include a SUBTOTAL row for this column (default: true for amount/int columns). */
  total?: boolean;
}

export interface SheetSpec {
  name: string;
  title: string;
  description?: string;
  columns: ColSpec[];
  rows: ReadonlyArray<object>;
  totals?: boolean;
  totalLabel?: string;
  freezeColumns?: number;
  /** Row property holding a ColFormat that overrides numeric cell formats for that row (mixed-unit tables). */
  rowFormatKey?: string;
}

export interface ReportSpec {
  fileName: string;
  title: string;
  company: string;
  currency: string;
  period: string;
  filters: { label: string; value: string }[];
  keyFigures: { label: string; value: number | string | null; format?: ColFormat; note?: string }[];
  source: { version: number; fileName: string; uploadedAt: string; validation: string };
  generatedBy?: string;
  notes?: string[];
  sheets: SheetSpec[];
}

const FMT: Record<ColFormat, string> = {
  text: '@',
  amount: '#,##0.00_);[Red](#,##0.00);"–"_)',
  amount0: '#,##0_);[Red](#,##0);"–"_)',
  pct: '0.0%;[Red]-0.0%;"–"',
  int: '#,##0',
  days: '#,##0.0" d"',
  ratio: '0.00"×"',
  month: 'mmm-yy',
  date: 'dd-mmm-yyyy',
};

const INK = 'FF111827';
const MUTED = 'FF6B7280';
const HEADER_FILL = 'FF14213D';
const BAND_FILL = 'FFF4F6FA';
const TOTAL_FILL = 'FFE8EEF9';
const BORDER = { style: 'thin' as const, color: { argb: 'FFD9DEE7' } };

/** Excel sheet names: ≤31 chars, no []:*?/\ */
export function safeSheetName(name: string, used: Set<string>): string {
  let n = name.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').slice(0, 31).trim() || 'Sheet';
  let i = 2;
  while (used.has(n.toLowerCase())) n = `${n.slice(0, 28)} ${i++}`;
  used.add(n.toLowerCase());
  return n;
}

function colLetter(c: number): string {
  let s = '';
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}

function toCellValue(v: unknown, fmt: ColFormat | undefined): ExcelJSNs.CellValue {
  if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return null;
  if (fmt === 'month' && typeof v === 'string' && /^\d{4}-\d{2}$/.test(v)) {
    const [y, m] = v.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0));
  }
  if (fmt === 'date' && typeof v === 'string') return new Date(v);
  return v as ExcelJSNs.CellValue;
}

export function buildWorkbook(ExcelJS: ExcelJSModule, spec: ReportSpec): ExcelJSNs.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = `${spec.company} Financial Intelligence`;
  wb.created = new Date();
  wb.title = spec.title;
  const used = new Set<string>();

  // ---------------- Summary sheet
  const ws = wb.addWorksheet(safeSheetName('Summary', used), { views: [{ showGridLines: false }], properties: { tabColor: { argb: 'FF1F5FD6' } } });
  ws.columns = [{ width: 3 }, { width: 44 }, { width: 26 }, { width: 60 }];
  ws.getCell('B2').value = spec.company.toUpperCase();
  ws.getCell('B2').font = { size: 10, bold: true, color: { argb: 'FF1F5FD6' } };
  ws.getCell('B3').value = spec.title;
  ws.getCell('B3').font = { size: 18, bold: true, color: { argb: INK } };
  ws.getCell('B4').value = `Reporting period: ${spec.period}   ·   Currency: ${spec.currency}`;
  ws.getCell('B4').font = { size: 10, color: { argb: MUTED } };
  let r = 6;
  const section = (title: string) => {
    ws.getCell(`B${r}`).value = title;
    ws.getCell(`B${r}`).font = { bold: true, size: 11, color: { argb: INK } };
    ws.getCell(`B${r}`).border = { bottom: { style: 'medium', color: { argb: 'FF1F5FD6' } } };
    ws.getCell(`C${r}`).border = { bottom: { style: 'medium', color: { argb: 'FF1F5FD6' } } };
    ws.getCell(`D${r}`).border = { bottom: { style: 'medium', color: { argb: 'FF1F5FD6' } } };
    r += 1;
  };
  const kv = (label: string, value: ExcelJSNs.CellValue, fmt?: ColFormat, note?: string) => {
    ws.getCell(`B${r}`).value = label;
    ws.getCell(`B${r}`).font = { color: { argb: 'FF374151' } };
    const c = ws.getCell(`C${r}`);
    c.value = value;
    c.alignment = { horizontal: typeof value === 'number' ? 'right' : 'left' };
    if (fmt && typeof value === 'number') c.numFmt = FMT[fmt];
    c.font = { bold: typeof value === 'number' };
    if (note) {
      ws.getCell(`D${r}`).value = note;
      ws.getCell(`D${r}`).font = { size: 9, color: { argb: MUTED } };
    }
    for (const col of ['B', 'C', 'D']) ws.getCell(`${col}${r}`).border = { bottom: BORDER };
    r += 1;
  };
  section('Key figures');
  for (const k of spec.keyFigures) kv(k.label, k.value as ExcelJSNs.CellValue, k.format ?? 'amount', k.note);
  r += 1;
  section('Filters applied');
  if (spec.filters.length) for (const f of spec.filters) kv(f.label, f.value);
  else kv('Filters', 'None — all data included');
  r += 1;
  section('Report information');
  kv('Generated', new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }));
  if (spec.generatedBy) kv('Generated by', spec.generatedBy);
  kv('Source dataset', `Version ${spec.source.version} — ${spec.source.fileName}`);
  kv('Source uploaded', new Date(spec.source.uploadedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }));
  kv('Validation status', spec.source.validation);
  kv('Worksheets', spec.sheets.map((s) => s.name).join(', '));
  if (spec.notes?.length) {
    r += 1;
    section('Notes');
    for (const n of spec.notes) {
      ws.mergeCells(`B${r}:D${r}`);
      const c = ws.getCell(`B${r}`);
      c.value = n;
      c.alignment = { wrapText: true, vertical: 'top' };
      c.font = { size: 9.5, color: { argb: 'FF374151' } };
      ws.getRow(r).height = Math.max(15, Math.ceil(n.length / 110) * 13);
      r += 1;
    }
  }

  // ---------------- Data sheets
  for (const s of spec.sheets) {
    const sh = wb.addWorksheet(safeSheetName(s.name, used), { views: [{ state: 'frozen', xSplit: s.freezeColumns ?? 0, ySplit: 4, showGridLines: false }] });
    const ncol = s.columns.length;
    sh.getCell(1, 1).value = s.title;
    sh.getCell(1, 1).font = { bold: true, size: 13, color: { argb: INK } };
    sh.getCell(2, 1).value = [s.description, `${spec.period} · ${spec.currency}`, spec.filters.length ? `Filters: ${spec.filters.map((f) => `${f.label} = ${f.value}`).join('; ')}` : 'No filters'].filter(Boolean).join('   |   ');
    sh.getCell(2, 1).font = { size: 9, color: { argb: MUTED } };
    const hdr = sh.getRow(4);
    s.columns.forEach((c, i) => {
      const cell = hdr.getCell(i + 1);
      cell.value = c.header;
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
      cell.alignment = { vertical: 'middle', horizontal: c.format && c.format !== 'text' ? 'right' : 'left', wrapText: true };
      cell.border = { bottom: BORDER };
      const width = c.width ?? (c.format === 'text' || !c.format ? Math.min(48, Math.max(12, c.header.length + 2)) : Math.max(14, c.header.length + 2));
      sh.getColumn(i + 1).width = width;
      if (c.format) sh.getColumn(i + 1).numFmt = FMT[c.format];
    });
    hdr.height = 30;
    const first = 5;
    (s.rows as ReadonlyArray<Record<string, unknown>>).forEach((row, ri) => {
      const xr = sh.getRow(first + ri);
      s.columns.forEach((c, ci) => {
        const cell = xr.getCell(ci + 1);
        cell.value = toCellValue(row[c.key], c.format);
        const rf = s.rowFormatKey ? (row[s.rowFormatKey] as ColFormat | undefined) : undefined;
        if (rf && typeof cell.value === 'number') cell.numFmt = FMT[rf];
        else if (c.format) cell.numFmt = FMT[c.format];
        if (ri % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BAND_FILL } };
        cell.border = { bottom: { style: 'hair', color: { argb: 'FFE5E7EB' } } };
      });
    });
    const last = first + s.rows.length - 1;
    if (s.rows.length) sh.autoFilter = { from: { row: 4, column: 1 }, to: { row: last, column: ncol } };
    if (s.totals !== false && s.rows.length) {
      const tr = sh.getRow(last + 1);
      tr.getCell(1).value = s.totalLabel ?? 'Total';
      s.columns.forEach((c, ci) => {
        const cell = tr.getCell(ci + 1);
        const totalable = c.total ?? (c.format === 'amount' || c.format === 'amount0' || c.format === 'int');
        if (ci > 0 && totalable) {
          const L = colLetter(ci + 1);
          const result = (s.rows as ReadonlyArray<Record<string, unknown>>).reduce((a, row) => a + (typeof row[c.key] === 'number' && Number.isFinite(row[c.key] as number) ? (row[c.key] as number) : 0), 0);
          cell.value = { formula: `SUBTOTAL(9,${L}${first}:${L}${last})`, result };
          cell.numFmt = FMT[c.format ?? 'amount'];
        }
        cell.font = { bold: true };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_FILL } };
        cell.border = { top: { style: 'thin', color: { argb: 'FF1F5FD6' } }, bottom: { style: 'double', color: { argb: 'FF1F5FD6' } } };
      });
    }
    if (!s.rows.length) {
      sh.getCell(5, 1).value = 'No records match the selected filters.';
      sh.getCell(5, 1).font = { italic: true, color: { argb: MUTED } };
    }
    sh.pageSetup = { orientation: ncol > 7 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '4:4' };
  }
  return wb;
}

export async function workbookToBuffer(wb: ExcelJSNs.Workbook): Promise<ArrayBuffer> {
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
