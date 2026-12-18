import { chromium } from 'playwright';
import fs from 'node:fs';
const [baseUrl, stubsDir, depsDir] = process.argv.slice(2);
const read = p => fs.readFileSync(p, 'utf8');
const NW = { status: 'pending', bankStatus: 'booked', bankType: 'CREDIT', merchant: '', connection: 'nationwide', accountKind: 'account', accountLabel: 'Nationwide current account' };
const seed = {
  'users/u1': { initializedAt: 1 },
  'users/u1/meta/bankConnection': { importCutoffDate: '2026-11-01', lastSyncAt: '2026-12-15T07:00:00Z' },
  'users/u1/importQueue/nw_r1': { ...NW, bankTransactionId: 'nw_r1', date: '2026-12-12', amount: 912.4, description: 'J SMITH BILLS' },
  'users/u1/importQueue/nw_r2': { ...NW, bankTransactionId: 'nw_r2', date: '2026-12-13', amount: 45, description: 'J SMITH' },
};
const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
await ctx.addInitScript(s => { window.__fsStore = new Map(Object.entries(s)); }, seed);
for (const f of ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'])
  await ctx.route(`**/firebasejs/**/${f}`, r => r.fulfill({ contentType: 'text/javascript', body: read(`${stubsDir}/${f}`) }));
await ctx.route('https://unpkg.com/dexie@3.2.4/dist/dexie.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/dexie/dist/dexie.js`) }));
await ctx.route('https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/chart.js/dist/chart.umd.js`) }));
const page = await ctx.newPage();
const errors = []; page.on('pageerror', e => errors.push(String(e))); page.on('dialog', d => d.accept());
await page.goto(`${baseUrl}/index.html`);
await page.waitForSelector('.balance-screen', { timeout: 15000 });
const cards = () => page.locator('.settings-card:has(.bi-confirm)').evaluateAll(els => els.map(e => e.textContent.replace(/\s+/g, ' ').match(/£[\d,.]+/)?.[0]));
const r = {};
await page.evaluate(() => window.app.navigate('bankImport')); await page.waitForSelector('.bi-confirm');
r.start = await cards();
// Always ignore on the £912.40 card -> "Only payments of about"
await page.locator('.settings-card:has(.bi-confirm)', { hasText: '£912.40' }).locator('.bi-always-ignore').click();
r.choiceTitle = await page.locator('#ig-amount').textContent();
await page.locator('#ig-amount').click(); await page.waitForTimeout(1200);
r.afterIgnore = await cards();
r.friendIncomeToggle = await page.locator('.settings-card:has(.bi-confirm)', { hasText: '£45.00' }).locator('.bi-type[data-type="income"]').evaluate(b => getComputedStyle(b).backgroundColor);
// Next month: £905.10 (within 10%) and £120
await page.evaluate(() => {
  const NW = { status: 'pending', bankStatus: 'booked', bankType: 'CREDIT', merchant: '', connection: 'nationwide', accountKind: 'account', accountLabel: 'Nationwide current account' };
  window.__fsStore.set('users/u1/importQueue/nw_r3', { ...NW, bankTransactionId: 'nw_r3', date: '2026-12-14', amount: 905.1, description: 'J SMITH BILLS' });
  window.__fsStore.set('users/u1/importQueue/nw_r4', { ...NW, bankTransactionId: 'nw_r4', date: '2026-12-14', amount: 120, description: 'J SMITH' });
  window.__fsStore.set('users/u1/importQueue/nw_r5', { ...NW, bankType: 'DEBIT', bankTransactionId: 'nw_r5', date: '2026-12-14', amount: -30, description: 'CAFE NERO' });
});
await page.evaluate(() => window.app.navigate('balance')); await page.waitForTimeout(300);
await page.evaluate(() => window.app.navigate('bankImport')); await page.waitForTimeout(1200);
r.nextMonth = await cards();
r.rulesList = (await page.locator('details', { hasText: 'Ignored merchants' }).textContent()).replace(/\s+/g, ' ').trim();
// Convert: Always ignore "everything" from Cafe Nero, then Limit to £30
await page.locator('.settings-card:has(.bi-confirm)', { hasText: 'CAFE NERO' }).locator('.bi-always-ignore').click();
await page.locator('#ig-all').click(); await page.waitForTimeout(1200);
await page.locator('details', { hasText: 'Ignored merchants' }).locator('summary').click();
await page.locator('.bi-limit').first().click();
for (const k of '3000') await page.locator(`.numpad-key[data-key="${k}"]`).last().click();
await page.locator('#ap-confirm').click(); await page.waitForTimeout(1200);
r.rulesAfterLimit = (await page.locator('details', { hasText: 'Ignored merchants' }).textContent()).replace(/\s+/g, ' ').trim();
r.errors = errors;
console.log(JSON.stringify(r, null, 1));
await browser.close();
