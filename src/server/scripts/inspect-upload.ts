/** CLI: parse a workbook with a module parser and print the validation report. Usage: tsx inspect-upload.ts <moduleId> <file> */
import { readFile } from 'node:fs/promises';
import { loadWorkbook } from '../excel';
import { getModule } from '../modules/registry';
import { summarise } from '../../shared/types';

const [moduleId, file] = process.argv.slice(2);
const mod = getModule(moduleId);
if (!mod || !file) {
  console.error('Usage: tsx src/server/scripts/inspect-upload.ts <ap-aging|ar-aging|financial-kpis> <file.xlsx>');
  process.exit(2);
}
const t = Date.now();
const wb = await loadWorkbook(await readFile(file));
const out = mod.parse(wb);
const rep = summarise(out.checks);
console.log(`${mod.title}: ${out.rowCount} rows, period ${out.periodLabel}, parsed in ${Date.now() - t}ms`);
for (const c of rep.checks) console.log(`[${c.status.toUpperCase().padEnd(7)}] ${c.label}${c.source ? `  <${c.source}>` : ''}${c.expected != null ? `  exp=${c.expected} act=${c.actual}` : ''}${c.detail ? `\n           ${c.detail}` : ''}`);
console.log('SUMMARY', rep.status, JSON.stringify(rep.summary));
