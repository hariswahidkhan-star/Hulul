/**
 * Browser checks for the AI assistant UI (run against a server whose chat provider is a local mock):
 * orb + shortcut, streamed answer with source chip and chart card, notes, action card approval round trip,
 * open_page navigation, history, admin agent mode, voice-call fallback states, AI owner page tabs, CSP, mobile.
 * Env: E2E_BASE_URL, E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_OUT (screenshots).
 */
const { chromium } = require('playwright');
const B = process.env.E2E_BASE_URL || 'http://localhost:4200';
const OUT = process.env.E2E_OUT || '.';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log('FAIL', name, extra); } };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => {
    window.__spoken = []; window.__heard = ['What is the AP total?'];
    class FakeRec { constructor() { this.lang = ''; } start() { const q = window.__heard.shift(); setTimeout(() => { if (q) this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: q }], { isFinal: true, 0: { transcript: q } })] }); this.onend?.(); }, q ? 200 : 600); } stop() {} abort() {} }
    window.webkitSpeechRecognition = FakeRec; window.SpeechRecognition = FakeRec;
    Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [{ name: 'Google US English', lang: 'en-US', localService: false }], speak(u) { window.__spoken.push(u.text); setTimeout(() => { u.onstart?.(); setTimeout(() => u.onend?.(), 30); }, 5); }, cancel() {}, addEventListener() {}, removeEventListener() {} } });
    window.SpeechSynthesisUtterance = function (t) { this.text = t; };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused/.test(m.text())) errors.push(m.text()); });
  await page.goto(B + '/login');
  await page.fill('input[type=email]', process.env.E2E_ADMIN_EMAIL);
  await page.fill('input[type=password]', process.env.E2E_ADMIN_PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForSelector('.hero');

  await page.goto(B + '/d/ap-aging');
  await page.waitForSelector('.ai-orb-launch');
  ok('orb launcher visible', await page.isVisible('.ai-orb-launch'));
  await page.keyboard.press('Control+k');
  await page.waitForSelector('.ai-panel');
  ok('Ctrl+K opens the panel', await page.isVisible('.ai-panel'));
  await page.fill('.ai-input', 'What are AP payables?');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.ai-assistant .md strong', { timeout: 15000 });
  await page.waitForSelector('.ai-assistant .ai-msg-actions button', { timeout: 15000 });
  ok('answer streamed', (await page.textContent('.ai-assistant .md')).includes('17,851,183.84'));
  ok('tool step shown', (await page.textContent('.ai-steps')).includes('Reading AP Aging'));
  ok('source chip with dashboard and version', (await page.textContent('.ai-sources')).includes('Accounts Payable Aging · v2'));
  ok('chart card rendered from the table', await page.isVisible('.ai-chart svg'));
  await page.screenshot({ path: `${OUT}/ai-panel-answer.png` });

  await page.click('.ai-assistant .ai-msg-actions button[aria-label="Save to my notes"]');
  await page.click('.ai-head-actions button[aria-label="My notes"]');
  await page.waitForSelector('.ai-note');
  ok('note saved', (await page.textContent('.ai-note')).includes('17,851,183.84'));
  await page.click('.ai-body button:has-text("Hulul AI")');

  await page.fill('.ai-input', 'Please comment on payment request 1');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.ai-action-card', { timeout: 15000 });
  ok('action card shows the change', (await page.textContent('.ai-action-card')).includes('Please attach the delivery note'));
  await page.screenshot({ path: `${OUT}/ai-action-card.png` });
  await page.click('.ai-action-card button:has-text("Confirm")');
  await page.waitForSelector('.ai-action-card .ai-test.ok', { timeout: 10000 });
  const pr = await page.evaluate(async () => (await fetch('/api/payments/1')).json());
  ok('confirmed change made through the platform endpoint', pr.events.some((e) => e.action === 'comment' && e.text === 'Please attach the delivery note'));

  await page.fill('.ai-input', 'open the data issues page');
  await page.keyboard.press('Enter');
  await page.waitForURL(B + '/issues', { timeout: 15000 });
  ok('open_page navigated', page.url().endsWith('/issues'));

  await page.click('.ai-head-actions button[aria-label="Conversations"]');
  await page.waitForSelector('.ai-conv');
  ok('history lists the conversation', (await page.locator('.ai-conv').count()) >= 1);
  await page.click('.ai-conv-open >> nth=0');
  await page.waitForSelector('.ai-msg');
  ok('history reopens messages', (await page.locator('.ai-msg').count()) >= 4);

  await page.goto(B + '/admin');
  await page.waitForSelector('.ai-orb-launch');
  await page.click('.ai-orb-launch');
  await page.waitForSelector('.ai-panel');
  ok('admin agent mode on admin pages', await page.isVisible('.ai-mode-badge'));

  // Voice call (no realtime provider configured → browser fallback)
  await page.click('.ai-call-btn');
  await page.waitForFunction(() => window.__spoken.length >= 1, null, { timeout: 15000 });
  ok('voice call answered aloud', (await page.evaluate(() => window.__spoken.join(' '))).includes('17,851,183.84'));
  await page.click('.ai-ctl-end');
  await page.waitForSelector('.ai-input');
  ok('voice transcript kept in the chat', (await page.textContent('.ai-body')).includes('What is the AP total?'));

  // AI owner page tabs
  await page.goto(B + '/admin/ai');
  await page.waitForSelector('.ai-prov-grid');
  for (const tab of ['Monitoring', 'Assistant settings', 'Instructions', 'Knowledge base', 'Voices', 'Routing & models', 'Limits, prices & usage']) {
    await page.click(`.pay-tab:has-text("${tab}")`);
    await page.waitForTimeout(400);
    ok(`AI page tab ${tab}`, !(await page.isVisible('.error-boundary')));
  }
  await page.click('.pay-tab:has-text("Knowledge base")');
  await page.setInputFiles('input[type=file][accept*=".pdf"]', { name: 'policy.txt', mimeType: 'text/plain', buffer: Buffer.from('Retention is released after the defects liability period. '.repeat(20)) });
  await page.waitForSelector('td .badge-good', { timeout: 20000 });
  ok('knowledge document indexed', (await page.textContent('table')).includes('policy.txt'));
  await page.click('.pay-tab:has-text("Monitoring")');
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/ai-monitoring.png`, fullPage: true });

  await page.goto(B + '/privacy');
  await page.waitForSelector('.privacy');
  ok('privacy notice lists the provider in use', (await page.textContent('.privacy')).includes('Anthropic'));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(B + '/d/ap-aging');
  await page.waitForSelector('.ai-orb-launch');
  await page.click('.ai-orb-launch');
  await page.waitForSelector('.ai-panel');
  ok('mobile: no horizontal overflow with the panel open', !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
  await page.screenshot({ path: `${OUT}/ai-mobile.png` });

  ok('no page errors or CSP violations', errors.length === 0, JSON.stringify(errors));
  console.log(`${pass}/${pass + fail} passed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
