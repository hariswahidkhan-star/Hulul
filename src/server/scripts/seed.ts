/**
 * CLI ingestion (same pipeline as the admin upload screen).
 *   npm run seed -- <moduleId> <workbook> [--publish] [--force]
 * --publish publishes the new version if validation has no failures (--force publishes regardless).
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { bootstrapAdmin } from '../auth';
import { ingest, publish } from '../datasets';

const args = process.argv.slice(2);
const [moduleId, file] = args.filter((a) => !a.startsWith('--'));
if (!moduleId || !file) {
  console.error('Usage: npm run seed -- <ap-aging|ar-aging|financial-kpis> <workbook.xlsx> [--publish] [--force]');
  process.exit(2);
}
const boot = bootstrapAdmin();
if (boot?.generated) console.log(`Initial administrator created: ${boot.email} / ${boot.password}`);
const { meta, report } = await ingest(moduleId, basename(file), await readFile(file), 'cli-seed');
console.log(`Uploaded ${meta.moduleId} v${meta.version}: ${meta.rowCount} rows, validation ${report.status}`, report.summary);
if (args.includes('--publish')) {
  if (report.status === 'fail' && !args.includes('--force')) {
    console.error('Validation failed — not published (use --force to override).');
    process.exit(1);
  }
  publish(meta.id, 'cli-seed', args.includes('--force'));
  console.log('Published.');
}
