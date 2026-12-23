// Deals & rate changes planner. The clock is fixed at 23 Dec 2026. Synthetic data.
import { chromium } from 'playwright';
import fs from 'node:fs';
const [baseUrl, stubsDir, depsDir] = process.argv.slice(2);
const read = p => fs.readFileSync(p, 'utf8');
const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
await ctx.addInitScript(() => { window.__fsStore = new Map(Object.entries({ 'users/u1': { initializedAt: 1 } })); });
for (const f of ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'])
  await ctx.route(`**/firebasejs/**/${f}`, r => r.fulfill({ contentType: 'text/javascript', body: read(`${stubsDir}/${f}`) }));
await ctx.route('https://unpkg.com/dexie@3.2.4/dist/dexie.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/dexie/dist/dexie.js`) }));
await ctx.route('https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/chart.js/dist/chart.umd.js`) }));
const page = await ctx.newPage();
const errors = []; page.on('pageerror', e => errors.push(String(e)));
page.on('dialog', d => d.accept());
const check = (name, got, want) => { r[name] = got; if (JSON.stringify(got) !== JSON.stringify(want)) errors.push(`${name}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); };
const r = {};
const pause = ms => page.waitForTimeout(ms);
const go = async (v, p) => { await page.evaluate(([v, p]) => window.app.navigate(v, p || {}), [v, p]); await pause(350); };
const sheets = () => page.locator('.sheet-overlay').count();
const clearSheets = () => page.evaluate(() => document.querySelectorAll('.sheet-overlay').forEach(e => e.remove()));
const db = (fn, arg) => page.evaluate(`(async a => { const d = await new Dexie('PocketLedger').open(); try { return await (${fn})(d, a); } finally { d.close(); } })(${JSON.stringify(arg ?? null)})`);
await page.clock.setFixedTime(new Date('2026-12-23T12:00:00Z'));
await page.goto(`${baseUrl}/index.html`);
await page.waitForSelector('.balance-screen', { timeout: 15000 });
await pause(800);

const file = deals => ({ name: 'd.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ deals })) });
await db(`async d => {
  await d.table('accountRates').clear();
  await d.table('accountRates').bulkAdd([
    { accountId: 3, rate: 4, startDate: '2020-01-01', endDate: '2026-09-01' }, { accountId: 3, rate: 5, startDate: '2026-09-02', endDate: '2027-09-01' },
    { accountId: 4, rate: 3, startDate: '2020-01-01', endDate: '2026-09-01' }, { accountId: 4, rate: 2, startDate: '2026-09-02', endDate: null },
  ]);
}`);
await go('settings'); await page.locator('#nav-deals').click(); await pause(400);
const deals = [
  { name: 'Example card', type: 'card', terms: '1% cashback', after: '0.25%', endDate: '2027-05-11' },
  { name: 'Example insurance', type: 'insurance', endDate: '2025-06-20', lookWeeks: 4, repeatsYearly: true },
  { name: 'Open thing', type: 'other' },
];
await page.setInputFiles('#deal-file', file(deals)); await pause(500);
await page.setInputFiles('#deal-file', { ...file(deals), name: 'e.json' }); await pause(500);
check('importedOnce', await db(`d => d.table('deals').count()`), 3);
check('syncedToCloud', await page.evaluate(() => [...window.__fsStore.keys()].filter(k => k.includes('/deals/')).length), 3);
const planner = () => page.evaluate(() => { const o = {}; let m; for (const e of document.querySelectorAll('.deal-month, .deal-month ~ .deal-row')) {
  if (e.matches('.deal-month')) m = e.dataset.month; else (o[m] ??= []).push(e.innerText.replace(/\s+/g, ' ').match(/(\S+ \S+) (Start looking|Ends) (\S+)/).slice(1).join(' ')); } return o; });
check('planner', await planner(), {
  '2027-03': ['Example card Start looking 30/03/2027'], '2027-05': ['Example card Ends 11/05/2027', 'Example insurance Start looking 23/05/2027'],
  '2027-06': ['Example insurance Ends 20/06/2027'], '2027-07': ['Vida ISA Start looking 21/07/2027'], '2027-09': ['Vida ISA Ends 01/09/2027'] });
await go('balance'); check('noReminderYet', await page.locator('#deals-banner').count(), 0);

await page.clock.setFixedTime(new Date('2027-04-01T12:00:00Z'));
await go('balance'); check('reminder', (await page.locator('#deals-banner').innerText()).includes('Example card ends 11/05/2027'), true);
await page.locator('#deals-banner').click(); await pause(400);
await page.locator('.deal-row', { hasText: 'Example card' }).first().click();
await page.fill('#dl-name', 'Example "gold" card'); await page.locator('#dl-save').click(); await pause(400);
check('edited', [await sheets(), await db(`async d => (await d.table('deals').toArray()).map(x => x.name)[0]`)], [0, 'Example "gold" card']);
await page.locator('.deal-row', { hasText: 'Vida' }).first().click(); await pause(300);
check('rateEditorOpens', await page.locator('#rpf-rate').inputValue(), '5');
await clearSheets();
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: false });
await go('balance'); await page.locator('#deals-banner-hide').click(); await go('settings'); await go('balance');
check('hiddenForAWeek', await page.locator('#deals-banner').count(), 0);

r.errors = errors;
console.log(JSON.stringify(r, null, 1));
await browser.close();
