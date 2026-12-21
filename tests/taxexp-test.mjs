// Business expenses (Tax returns → Expenses): import, monthly pro-rating,
// business-use %, missing sterling amount, duplicate-safe re-import. Synthetic data.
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
await page.goto(`${baseUrl}/index.html`);
await page.waitForSelector('.balance-screen', { timeout: 15000 });
const file = { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ taxExpenses: [
  { taxYear: 2026, date: '2026-04-20', supplier: 'Example Society', category: 'other', amount: 10, recurringMonthly: true },
  { taxYear: 2026, date: '2026-06-01', supplier: 'Shop', description: 'Phone', category: 'equipment', amount: 200, businessPct: 50 },
  { taxYear: 2026, date: '2026-07-01', supplier: 'API Co', category: 'office', amount: null, origAmount: '$10.00' },
] })) };
await page.evaluate(() => window.app.navigate('taxExpenses', { taxExpYear: 2026 }));
await page.waitForSelector('#taxexp-import');
const r = {};
await page.setInputFiles('#taxexp-file', file); await page.waitForTimeout(800);
r.rows = await page.locator('.taxexp-row').count();
r.total = (await page.locator('.settings-screen').innerText()).match(/Allowable expenses claimed\s*(£[\d,.]+)/)?.[1];
await page.setInputFiles('#taxexp-file', { ...file, name: 'y.json' }); await page.waitForTimeout(800);
r.rowsAfterReimport = await page.locator('.taxexp-row').count();
await page.evaluate(() => window.app.navigate('taxReturns')); await page.waitForTimeout(800);
r.taxReturnsRow = (await page.locator('.settings-screen').innerText()).match(/Business expenses[^\n]*\n?[^\n]*£[\d,.]+/)?.[0]?.replace(/\s+/g, ' ');
r.errors = errors;
console.log(JSON.stringify(r, null, 1));
await browser.close();
