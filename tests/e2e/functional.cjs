/**
 * Browser functional suite (production build). Requires a running server whose database has the
 * October 2026 workbooks published, an admin account, and Playwright available.
 *   E2E_BASE_URL=http://localhost:4000 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... HULUL_FIXTURES=/secure/workbooks node tests/e2e/functional.cjs
 * Screenshots and downloads are written to E2E_OUT (default: OS temp dir).
 */
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const fs = require('fs'); const path = require('path'); const os = require('os');
const S = process.env.E2E_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'hulul-e2e-'));
fs.mkdirSync(S + '/shots', { recursive: true }); fs.mkdirSync(S + '/run', { recursive: true });
const B = process.env.E2E_BASE_URL || 'http://localhost:4000';
const ADMIN = process.env.E2E_ADMIN_EMAIL || 'admin@test.local'; const PASS = process.env.E2E_ADMIN_PASSWORD || 'TestAdmin123';
const VIEWER = `viewer-${Date.now()}@test.local`;
const FIX = process.env.HULUL_FIXTURES; const AP_FILE = FIX && path.join(FIX, fs.readdirSync(FIX).find((f) => /^ap.*\.xlsx$/i.test(f)));
const results = []; const ok = (name, cond, info = '') => { results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); };
const num = (s) => Number(String(s).replace(/[^0-9.\-()]/g, '').replace(/^\((.*)\)$/, '-$1'));
async function kpiExact(page, label) {
  const card = page.locator('.kpi', { has: page.locator('.kpi-label', { hasText: new RegExp('^' + label.replace(/[()]/g, '\\$&') + '$') }) }).first();
  return num((await card.locator('.kpi-exact').innerText()).replace('SAR', ''));
}
async function pickMulti(page, label, option) {
  const f = page.locator('.field.ms', { has: page.locator('.field-label', { hasText: label }) });
  await f.locator('.ms-trigger').click();
  const s = f.locator('.ms-search input');
  if (await s.count()) await s.fill(option);
  await f.locator('.ms-item', { hasText: option }).first().locator('input').check();
  await page.keyboard.press('Escape');
}
async function selectField(page, label, value) {
  await page.locator('label.field', { has: page.locator('.field-label', { hasText: new RegExp('^' + label.replace(/[()]/g, '\\$&') + '$') }) }).locator('select').selectOption(value);
}
async function download(page) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button.btn-export')]);
  const p = `${S}/run/${dl.suggestedFilename()}`; await dl.saveAs(p);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(p); return { wb, name: dl.suggestedFilename() };
}
function keyFigure(wb, label) {
  const ws = wb.getWorksheet('Summary'); let v = null;
  ws.eachRow((r) => { if (r.getCell(2).value === label) v = r.getCell(3).value; });
  return v;
}
function sheetTotal(wb, sheet, header) {
  const ws = wb.getWorksheet(sheet); let col = 0;
  ws.getRow(4).eachCell((c, i) => { if (c.value === header) col = i; });
  const last = ws.getRow(ws.rowCount).getCell(col).value; return last && last.result !== undefined ? last.result : last;
}
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(B + '/login');
  await page.fill('input[type=email]', ADMIN); await page.fill('input[type=password]', PASS); await page.click('button[type=submit]');
  await page.waitForSelector('.hero');

  // ---------------- AP
  await page.goto(B + '/d/ap-aging'); await page.waitForSelector('.kpi-exact');
  ok('AP net payables = workbook M5', Math.abs(await kpiExact(page, 'Payables (net of advances)') - 17851183.84) < 0.01);
  ok('AP advances = workbook P5', Math.abs(await kpiExact(page, 'Advances (included)') - 748462.56) < 0.01);
  await pickMulti(page, 'Category (G/L)', 'Acc Pay  Foregin 3rd');
  const foreign = await kpiExact(page, 'Payables (net of advances)');
  ok('AP category filter recalculates KPI (= Working!C55)', Math.abs(foreign - 1957281.14) < 0.01, String(foreign));
  ok('AP active filter chip shown', await page.locator('.chip', { hasText: 'Foregin' }).count() === 1);
  await pickMulti(page, 'Aging bucket', '91 D - 180 D');
  const combo = await kpiExact(page, 'Payables (net of advances)');
  ok('AP combined filters (foreign × 91–180) = Account-wise pivot D11', Math.abs(combo - 881895.71) < 0.01, String(combo));
  // export with filters
  let { wb, name } = await download(page);
  ok('AP export downloaded', /AP-Aging-2026-10/.test(name), name);
  ok('AP export key figure = filtered dashboard', Math.abs(keyFigure(wb, 'Payables (net of advances)') - combo) < 0.01);
  ok('AP export vendor sheet total = dashboard', Math.abs(sheetTotal(wb, 'Vendor Aging', 'Total') - combo) < 0.01, String(sheetTotal(wb, 'Vendor Aging', 'Total')));
  ok('AP export lists filters', JSON.stringify(wb.getWorksheet('Summary').getSheetValues()).includes('Foregin'));
  ok('AP export has 9 sheets', wb.worksheets.length === 9, wb.worksheets.map((w) => w.name).join(' | '));
  await page.click('button:has-text("Reset")');
  ok('AP reset restores totals', Math.abs(await kpiExact(page, 'Payables (net of advances)') - 17851183.84) < 0.01);
  // month change
  await selectField(page, 'As at month', '2026-09');
  ok('AP month filter (Sep-26) = workbook trend V30', Math.abs(await kpiExact(page, 'Payables (net of advances)') - 12965089.15) < 0.01);
  await page.click('button:has-text("Reset")');
  // balance segmented
  await page.click('.seg button:has-text("Advances")');
  ok('AP balance=Advances shows only debit balances', (await kpiExact(page, 'Payables (net of advances)')) < 0);
  await page.click('button:has-text("Reset")');
  // search & sort & drilldown
  const vendorPanel = page.locator('section.panel', { hasText: 'Vendor-wise aging' });
  await vendorPanel.locator('input.input-search').fill('infraroad');
  ok('AP table search', (await vendorPanel.locator('tbody tr').count()) === 1, await vendorPanel.locator('.table-tools .muted').innerText());
  await vendorPanel.locator('input.input-search').fill('');
  await vendorPanel.locator('th', { hasText: 'Total' }).click();
  const firstAsc = await vendorPanel.locator('tbody tr').first().locator('td').nth(10).innerText();
  ok('AP sort toggles (ascending puts negative first)', firstAsc.includes('('), firstAsc);
  await vendorPanel.locator('tbody tr').first().click();
  await page.waitForSelector('.drawer');
  ok('AP vendor drill-down drawer opens', await page.locator('.drawer h2').count() > 0, await page.locator('.drawer h2').first().innerText());
  await page.screenshot({ path: `${S}/shots/20-ap-drawer.png` });
  await page.keyboard.press('Escape');
  // validation drawer
  await page.click('.page-sub button.btn-link');
  await page.waitForSelector('.check-row');
  ok('Validation report visible to users', (await page.locator('.check-row').count()) > 10);
  await page.keyboard.press('Escape');

  // ---------------- AR
  await page.goto(B + '/d/ar-aging'); await page.waitForSelector('.kpi-exact');
  ok('AR receivable = workbook L6', Math.abs(await kpiExact(page, 'Receivable (incl. retention)') - 35426192.97) < 0.01);
  ok('AR retention = workbook O6', Math.abs(await kpiExact(page, 'Retention') - 11944431.14) < 0.01);
  ok('AR net = workbook R6', Math.abs(await kpiExact(page, 'Receivable (net of retention)') - 23481761.83) < 0.01);
  await pickMulti(page, 'Customer type', 'Government');
  ok('AR customer type filter = Working!C73', Math.abs(await kpiExact(page, 'Receivable (incl. retention)') - 1659681.58) < 0.01);
  await page.click('button:has-text("Reset")');
  await selectField(page, 'As at month', '2026-09');
  ok('AR Sep-26 = workbook C67', Math.abs(await kpiExact(page, 'Receivable (incl. retention)') - 29097526.29) < 0.01);
  ok('AR Sep-26 retention = workbook C68', Math.abs(await kpiExact(page, 'Retention') - 11080141.67) < 0.01);
  await page.click('button:has-text("Reset")');
  ({ wb } = await download(page));
  ok('AR export key figure = dashboard', Math.abs(keyFigure(wb, 'Receivable (incl. retention)') - 35426192.967) < 0.01);
  ok('AR export customer sheet total = dashboard', Math.abs(sheetTotal(wb, 'Customer Aging', 'Total') - 35426192.967) < 0.01);
  ok('AR export retention sheet total = retention KPI', Math.abs(sheetTotal(wb, 'Retention Detail', 'Total Grand') - 11944431.1388) < 0.01);
  await page.click('.seg button:has-text("Retention")');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${S}/shots/21-ar-retention-aging.png` });

  // ---------------- KPI
  await page.goto(B + '/d/financial-kpis'); await page.waitForSelector('.kpi-value');
  const gp = await page.locator('.kpi', { hasText: 'Gross profit margin' }).first().locator('.kpi-value').innerText();
  ok('KPI GP margin Oct YTD = 36.02%', gp.includes('36.02%'), gp);
  await selectField(page, 'KPI period', '2025');
  const gp25 = await page.locator('.kpi', { hasText: 'Gross profit margin' }).first().locator('.kpi-value').innerText();
  ok('KPI period filter (2025 → 26.74%)', gp25.includes('26.74%'), gp25);
  await selectField(page, 'KPI period', '2026-10-YTD');
  const dsoWb = await page.locator('td', { hasText: /^181 d$/ }).count();
  await page.click('.seg button:has-text("Elapsed days")');
  const dsoEl = await page.locator('td', { hasText: /^302 d$/ }).count();
  ok('KPI day-basis toggle recalculates DSO (181 → 302 d)', dsoWb > 0 && dsoEl > 0);
  await page.click('.seg button:has-text("Workbook")');
  await pickMulti(page, 'Channels', 'Projects');
  const ytd = await kpiExact(page, 'YTD revenue — actual');
  ok('KPI channel filter = Projects actual (Working!D22)', Math.abs(ytd - 76258438.31) < 0.01, String(ytd));
  await page.click('button:has-text("Reset")');
  await selectField(page, 'Channel period (YTD to)', '2026-06');
  ok('KPI channel period Jun → actual revenue = Source Data H129', Math.abs(await kpiExact(page, 'YTD revenue — actual') - 56721309.46) < 0.01);
  await page.click('button:has-text("Reset")');
  ({ wb } = await download(page));
  ok('KPI export GP% key figure', Math.abs(keyFigure(wb, 'Gross profit margin %') - 0.360235470256227) < 1e-9);
  ok('KPI export channel YTD total = Working!D22:D26', Math.abs(sheetTotal(wb, 'Channel YTD', 'Revenue actual') - 91278348.11) < 0.01);


  // ---------------- Cash flow
  await page.goto(B + '/d/cash-flow'); await page.waitForSelector('.kpi-exact');
  ok('CF opening Jan = workbook C7', Math.abs(await kpiExact(page, 'Opening balance Jan-26') - 2311210.47) < 0.01);
  ok('CF closing Dec = workbook N10', Math.abs(await kpiExact(page, 'Closing balance Dec-26') - 3776686.54) < 0.01);
  await selectField(page, 'To month', '2026-06');
  ok('CF month range recalculates closing (Jun = H10)', Math.abs(await kpiExact(page, 'Closing balance Jun-26') - 2581781.34) < 0.01);
  ok('CF range receipts = Σ Jan–Jun (H41)', Math.abs(await kpiExact(page, 'Receipts') - 47981974.0) < 1);
  await page.click('button:has-text("Reset")');
  await pickMulti(page, 'Receipt categories', 'Receipts From Projects');
  ok('CF category filter → receipts = row 23 total', Math.abs(await kpiExact(page, 'Receipts') - 82179912) < 5);
  await page.click('button:has-text("Reset")');
  await page.locator('table.dt tbody tr', { hasText: 'Gosi' }).first().click();
  await page.waitForSelector('.drawer');
  ok('CF statement line drill-down opens transactions', (await page.locator('.drawer .kpi').count()) === 3);
  await page.keyboard.press('Escape');
  await page.click('.seg button:has-text("Transactions")');
  ok('CF transactions tab lists ledger rows', (await page.locator('.table-tools .muted').first().innerText()).includes('1,717'));
  await page.click('.seg button:has-text("Current month")');
  ok('CF current-month position shows bank & pipelines', (await page.locator('text=Opening Balance — SNB').count()) > 0);
  ({ wb } = await download(page));
  ok('CF export closing = dashboard', Math.abs(keyFigure(wb, 'Closing balance') - 3776686.54) < 0.01);
  ok('CF export has statement + pipeline sheets', ['Cash Flow Statement', 'Transactions', 'Collections Pipeline', 'Vendor Payments Pipeline', 'Billing Outlook', 'Bank Position'].every((n) => wb.getWorksheet(n)));

  // ---------------- Unbilled revenue
  await page.goto(B + '/d/unbilled-revenue'); await page.waitForSelector('.kpi-exact');
  ok('UB balance = −pivot grand total', Math.abs(await kpiExact(page, 'Unbilled revenue balance') - 53830275.77) < 0.01);
  await pickMulti(page, 'Aging bucket', '> 730 Days');
  ok('UB bucket filter (>730 = ledger column total)', Math.abs(await kpiExact(page, 'Unbilled revenue balance') - 20422536.48) < 0.01);
  await page.click('button:has-text("Reset")');
  await pickMulti(page, 'Customer', 'Infra Road');
  const infra = await kpiExact(page, 'Unbilled revenue balance');
  ok('UB customer filter = pivot row (Infra Road)', Math.abs(infra - 28632522.09) < 0.01, String(infra));
  ({ wb } = await download(page));
  ok('UB export balance = filtered dashboard', Math.abs(keyFigure(wb, 'Unbilled revenue balance') - infra) < 0.01);
  ok('UB export ledger detail total = balance', Math.abs(sheetTotal(wb, 'Ledger Detail', 'Unbilled balance') - infra) < 0.01);
  await page.click('button:has-text("Reset")');
  await page.locator('section.panel', { hasText: 'Aging detail' }).locator('tbody tr').first().click();
  await page.waitForSelector('.drawer');
  ok('UB customer drill-down', (await page.locator('.drawer table').count()) >= 1);
  await page.keyboard.press('Escape');

  // ---------------- Projects & POC
  await page.goto(B + '/d/projects-poc'); await page.waitForSelector('.kpi-exact');
  ok('POC unbilled = Summary!H6', Math.abs(await kpiExact(page, 'Unbilled revenue') - 56866760.37) < 0.01);
  ok('POC revenue booked Oct = Summary!J6 / P&L', Math.abs(await kpiExact(page, 'Revenue booked Oct-26') - 6775079.66) < 0.01);
  await pickMulti(page, 'Group', 'Open Projects');
  ok('POC group filter = Summary!H3 (open projects)', Math.abs(await kpiExact(page, 'Unbilled revenue') - 52906014.96) < 0.01);
  ({ wb } = await download(page));
  ok('POC export unbilled = filtered dashboard', Math.abs(keyFigure(wb, 'Unbilled revenue') - 52906014.96) < 0.01);
  ok('POC export Projects sheet total = dashboard', Math.abs(sheetTotal(wb, 'Projects', 'Unbilled') - 52906014.96) < 0.01);
  ok('POC export lists workbook adjustments', wb.getWorksheet('Adjustments').rowCount >= 6);
  await page.click('button:has-text("Reset")');
  await page.locator('section.panel', { hasText: 'Project register' }).locator('input.input-search').fill('P-177');
  await page.locator('section.panel', { hasText: 'Project register' }).locator('tbody tr', { hasText: 'P-177 ·' }).first().click();
  await page.waitForSelector('.drawer');
  ok('POC project drill-down shows workbook adjustment', (await page.locator('.drawer .alert-warn').count()) === 1);
  await page.keyboard.press('Escape');
  await page.click('.seg button:has-text("P&L performance")');
  await page.waitForSelector('text=Full-year scenarios');
  const consRev = async () => num(await page.locator('section.panel', { hasText: 'Full-year scenarios' }).locator('tbody tr').first().locator('td').nth(5).innerText());
  ok('P&L conservative revenue = Income Statement!I6', Math.abs((await consRev()) - 106829055) < 1);
  await page.locator('label.field', { hasText: 'Conservative' }).locator('input').fill('10');
  ok('Scenario % input recalculates (10% → base × 0.9)', Math.abs((await consRev()) - 112451637.31 * 0.9) < 1);
  await page.click('.seg button:has-text("Full-year outlook")');
  ok('P&L view switch (full-year outlook revenue)', Math.abs(await kpiExact(page, 'Revenue — outlook') - 112451637.31) < 0.01);

  // ---------------- Cross-dashboard consistency
  await page.goto(B + '/admin'); await page.waitForSelector('#consistency tbody tr');
  ok('Admin consistency panel lists shared figures', (await page.locator('#consistency tbody tr').count()) >= 5);
  await page.screenshot({ path: `${S}/shots/40-consistency.png`, fullPage: true });
  // ---------------- Admin flow
  await page.goto(B + '/admin/data?module=ap-aging');
  await page.setInputFiles('input[type=file]', AP_FILE);
  await page.waitForURL(/admin\/data\/\d+/, { timeout: 60000 });
  await page.waitForSelector('.check-row', { timeout: 30000 });
  ok('Admin upload → version detail with report', (await page.locator('.check-row').count()) > 10);
  await page.click('button:has-text("Publish to dashboard")'); await page.click('.modal button:has-text("Confirm")');
  await page.waitForSelector('.badge:has-text("Live")');
  ok('Admin publish makes version live', true);
  await page.goto(B + '/admin/data?module=ap-aging'); await page.waitForSelector('tbody tr');
  const rows = await page.locator('tbody tr').allInnerTexts();
  ok('Version history: newest Live, previous Archived', /Live/.test(rows[0]) && /Archived/.test(rows[1]));
  const prevVer = rows[1].match(/v\d+/)[0];
  await page.locator('tbody tr').nth(1).locator('button:has-text("Restore")').click();
  await page.waitForTimeout(800);
  const rows2 = await page.locator('tbody tr').allInnerTexts();
  ok(`Rollback restores ${prevVer}`, /Live/.test(rows2[1]) && /Archived/.test(rows2[0]));
  await page.screenshot({ path: `${S}/shots/22-admin-versions.png`, fullPage: true });
  // bad upload
  require('fs').writeFileSync(`${S}/run/fake.xlsx`, 'not a workbook');
  await page.setInputFiles('input[type=file]', `${S}/run/fake.xlsx`);
  await page.waitForSelector('.alert-bad');
  ok('Invalid file rejected with message', (await page.locator('.alert-bad').innerText()).includes('not a valid Excel'));
  // dashboard disable
  await page.goto(B + '/admin/dashboards'); await page.waitForSelector('.toggle');
  await page.locator('tr', { hasText: 'Financial KPIs' }).locator('.toggle').click();
  await page.click('button:has-text("Save changes")'); await page.waitForTimeout(600);
  ok('Disabled dashboard removed from nav', (await page.locator('.nav a', { hasText: 'Financial KPIs' }).count()) === 0);
  await page.locator('tr', { hasText: 'Financial KPIs' }).locator('.toggle').click();
  await page.click('button:has-text("Save changes")'); await page.waitForTimeout(600);
  // create viewer
  await page.goto(B + '/admin/users'); await page.click('button:has-text("Add user")');
  await page.fill('#new-user input >> nth=0', 'Finance Viewer'); await page.fill('#new-user input[type=email]', VIEWER);
  await page.fill('#new-user input[type=password]', 'TempPass1234'); await page.click('button:has-text("Create user")');
  await page.waitForSelector(`td:has-text("${VIEWER}")`);
  ok('Admin created viewer user', true);

  // ---------------- Viewer
  const vctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const vp = await vctx.newPage();
  await vp.goto(B + '/login'); await vp.fill('input[type=email]', VIEWER); await vp.fill('input[type=password]', 'TempPass1234'); await vp.click('button[type=submit]');
  await vp.waitForURL(/account\/password/);
  ok('Viewer forced to change temporary password', true);
  const pw = vp.locator('input[type=password]');
  await pw.nth(0).fill('TempPass1234'); await pw.nth(1).fill('NewViewerPass99'); await pw.nth(2).fill('NewViewerPass99'); await vp.click('button:has-text("Update password")');
  await vp.waitForSelector('.hero');
  await vp.goto(B + '/admin/data'); await vp.waitForTimeout(800);
  ok('Viewer blocked from admin pages', !vp.url().includes('/admin'));
  const api = await vp.request.get(B + '/api/admin/datasets');
  ok('Viewer blocked from admin API (403)', api.status() === 403);
  await vp.goto(B + '/d/ap-aging'); await vp.waitForSelector('.kpi-exact');
  await vp.screenshot({ path: `${S}/shots/23-mobile-ap.png`, fullPage: false });
  const overflow = await vp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  ok('Mobile: no horizontal page overflow', !overflow);
  const unauth = await (await browser.newContext()).request.get(B + '/api/modules/ap-aging/data');
  ok('Unauthenticated data request rejected (401)', unauth.status() === 401);


  // ---------------- Access control (API-level enforcement)
  {
    const actx = await browser.newContext(); const ar = actx.request;
    await ar.post(B + '/api/auth/login', { data: { email: ADMIN, password: PASS } });
    const email = `acl-${Date.now()}@test.local`;
    const cr = await ar.post(B + '/api/admin/users', { data: { email, name: 'ACL Test', password: 'AclTest12345', role: 'viewer', permissions: { dashboards: { 'ap-aging': 'none', 'unbilled-revenue': 'summary', 'cash-flow': 'summary', 'ar-aging': 'export' }, defaultLevel: 'none', capabilities: ['audit'] } } });
    ok('ACL: admin creates user with per-dashboard levels', cr.status() === 201);
    const uctx = await browser.newContext(); const ur = uctx.request;
    await ur.post(B + '/api/auth/login', { data: { email, password: 'AclTest12345' } });
    const plat = await (await ur.get(B + '/api/platform')).json();
    ok('ACL: only granted dashboards visible', JSON.stringify(plat.dashboards.map((d) => d.moduleId).sort()) === JSON.stringify(['ar-aging', 'cash-flow', 'unbilled-revenue']));
    ok('ACL: no-access dashboard data refused (403)', (await ur.get(B + '/api/modules/ap-aging/data')).status() === 403);
    const ub = await (await ur.get(B + '/api/modules/unbilled-revenue/data')).json();
    ok('ACL: summary level strips ledger documents server-side', ub.rows.every((r) => !r.docNumber) && Math.abs(ub.rows.reduce((a, r) => a + r.amount, 0) + 53830275.77) < 0.01);
    const cfd = await (await ur.get(B + '/api/modules/cash-flow/data')).json();
    ok('ACL: summary level strips cash-flow transactions', cfd.transactions.length === 0 && cfd.vendorPayments === null);
    ok('ACL: granted admin right works (audit 200)', (await ur.get(B + '/api/admin/audit')).status() === 200);
    ok('ACL: ungranted admin rights refused (403)', (await Promise.all(['datasets', 'users', 'settings'].map((x) => ur.get(B + '/api/admin/' + x)))).every((r) => r.status() === 403));
    ok('ACL: user cannot promote self', (await ur.patch(B + '/api/admin/users/1', { data: { role: 'admin' } })).status() === 403);
    await actx.close(); await uctx.close();
  }
  ok('No uncaught page errors', errors.length === 0, errors.join(' | '));
  console.log(results.join('\n'));
  console.log(`\n${results.filter((r) => r.startsWith('PASS')).length}/${results.length} passed`);
  await browser.close();
})().catch((e) => { console.log(results.join('\n')); console.error(e); process.exit(1); });
