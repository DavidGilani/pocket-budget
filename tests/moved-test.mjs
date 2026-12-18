import { chromium } from 'playwright';
import fs from 'node:fs';
const [baseUrl, stubsDir, depsDir] = process.argv.slice(2);
const read = p => fs.readFileSync(p, 'utf8');
const base = { status: 'pending', bankType: 'DEBIT', merchant: '', connection: 'lloyds', accountKind: 'card' };
const seed = {
  'users/u1': { initializedAt: 1 },
  'users/u1/meta/bankConnection': { importCutoffDate: '2026-11-01', lastSyncAt: '2026-12-15T07:00:00Z' },
  'users/u1/importQueue/p_pend1': { ...base, bankTransactionId: 'pend1', bankStatus: 'pending', date: '2026-12-14', amount: -64.2, description: 'WAITROSE 123' },
};
const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
await ctx.addInitScript(s => { window.__fsStore = new Map(Object.entries(s)); }, seed);
for (const f of ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'])
  await ctx.route(`**/firebasejs/**/${f}`, r => r.fulfill({ contentType: 'text/javascript', body: read(`${stubsDir}/${f}`) }));
await ctx.route('https://unpkg.com/dexie@3.2.4/dist/dexie.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/dexie/dist/dexie.js`) }));
await ctx.route('https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/chart.js/dist/chart.umd.js`) }));
const page = await ctx.newPage();
const errors = []; page.on('pageerror', e => errors.push(String(e)));
await page.goto(`${baseUrl}/index.html`);
await page.waitForSelector('.balance-screen', { timeout: 15000 });
const txns = () => page.evaluate(async () => (await new Dexie('PocketLedger').open()).table('transactions').toArray());
const r = {};
// 1. Confirm the pending Waitrose charge, moving its date back to 28 Nov.
await page.evaluate(() => window.app.navigate('bankImport'));
await page.waitForSelector('.bi-confirm');
await page.locator('.bi-date').first().click();
// navigate picker back one month to November
await page.locator('#dp-prev').click();
await page.locator('.datepick-day[data-date="2026-11-28"]').click();
await page.locator('.bi-confirm').first().click(); await page.waitForTimeout(1200);
let w = (await txns()).find(t => t.bankTransactionId === 'pend1');
r.afterConfirm = { date: w?.date, bankDate: w?.bankDate, bankStatus: w?.bankStatus };
// Also add a LEGACY pending txn (no bankDate) moved to last month, created 13 Dec.
await page.evaluate(async () => { const d = await new Dexie('PocketLedger').open();
  await d.table('transactions').add({ date: '2026-11-20', amount: -12.5, categoryId: 2, note: 'Pret', type: 'expense', distributionId: null,
    bankTransactionId: 'legacy1', bankFingerprint: '1250:pret', bankStatus: 'pending', source: 'truelayer', createdAt: '2026-12-13T09:00:00Z' }); });
// 2. The booked versions arrive (16 Dec), different ids.
await page.evaluate(() => {
  const b = { status: 'pending', bankType: 'DEBIT', merchant: '', connection: 'lloyds', accountKind: 'card', bankStatus: 'booked' };
  window.__fsStore.set('users/u1/importQueue/book1', { ...b, bankTransactionId: 'book1', date: '2026-12-16', amount: -64.2, description: 'WAITROSE 123' });
  window.__fsStore.set('users/u1/importQueue/book2', { ...b, bankTransactionId: 'book2', date: '2026-12-15', amount: -12.5, description: 'PRET A MANGER' });
});
await page.evaluate(() => window.app.navigate('balance')); await page.waitForTimeout(400);
await page.evaluate(() => window.app.navigate('bankImport')); await page.waitForTimeout(1500);
r.cardsShownForBooked = await page.locator('.bi-confirm').count();
const all = await txns();
w = all.find(t => t.bankTransactionId === 'book1');
const p = all.find(t => t.bankTransactionId === 'book2');
r.waitrose = { date: w?.date, bankStatus: w?.bankStatus, copies: all.filter(t => Math.abs(t.amount) === 64.2).length };
r.legacyPret = { date: p?.date, bankStatus: p?.bankStatus, copies: all.filter(t => Math.abs(t.amount) === 12.5).length };
r.errors = errors;
console.log(JSON.stringify(r, null, 1));
await browser.close();
