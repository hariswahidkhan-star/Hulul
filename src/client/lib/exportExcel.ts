import { buildWorkbook, workbookToBuffer, type ReportSpec } from '@shared/export';

/** Builds the workbook in the browser (ExcelJS is loaded on demand) and triggers a download. */
export async function downloadReport(spec: ReportSpec): Promise<void> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = buildWorkbook(ExcelJS, spec);
  const buf = await workbookToBuffer(wb);
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = spec.fileName.endsWith('.xlsx') ? spec.fileName : `${spec.fileName}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function stamp(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}
