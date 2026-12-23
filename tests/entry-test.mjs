// Closing editors: the ✓ must close the sheet first time — even when the cloud
// never answers, after a screen has been drawn several times, and when tapped
// repeatedly — without duplicating anything. Also: list refresh after an edit,
// day "+" date, slice deletion and self-healing of daily entries. Synthetic data.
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
const kids = id => db(`async (d, id) => { const k = await d.table('transactions').where('distributionId').equals(id).toArray(); return [k.length, Math.round(k.reduce((s, t) => s + t.amount, 0) * 100) / 100]; }`, id);

await page.goto(`${baseUrl}/index.html`);
await page.waitForSelector('.balance-screen', { timeout: 15000 });
await pause(800);
const iso = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const day = iso(-3);
const ids = await db(`async (d, [day, end]) => {
  const single = await d.table('transactions').add({ date: day, amount: 40, categoryId: 13, note: 'From a friend', type: 'income', distributionId: null, createdAt: '2020-01-01T00:00:00Z' });
  const dist = await d.table('distributions').add({ description: 'Spread income', totalAmount: 100, categoryId: 13, startDate: day, endDate: end, isIncome: true });
  return { single, dist };
}`, [day, iso(6)]);
await page.reload(); await page.waitForSelector('.balance-screen'); await pause(800);
check('childrenAtStart', await kids(ids.dist), [10, 100]);

// Tax returns drawn several times: one tap opens one sheet, one ✓ closes it.
for (let i = 0; i < 3; i++) { await go('taxReturns'); await go('settings'); }
await go('taxReturns');
await page.locator('.tax-entry-row[data-kind="txn"]').click(); await pause(400);
check('sheetsOpenedByOneTap', await sheets(), 1);
await page.locator('.sheet-overlay').last().locator('#cat-collapsed').click();
await page.locator('.cat-item[data-cat="29"]').last().click();
await page.locator('.sheet-overlay').last().locator('#entry-save').click(); await pause(600);
check('sheetsAfterOneTick', await sheets(), 0);
check('rowGoneFromTaxReturns', await page.locator('.tax-entry-row[data-kind="txn"]').count(), 0);
check('createdAtKept', await db(`async (d, id) => (await d.table('transactions').get(id)).createdAt`, ids.single), '2020-01-01T00:00:00Z');
await clearSheets();

// Cloud never answers: spread items must still save and close, once.
await page.evaluate(() => { window.__fsHang = true; });
await go('extraIncomes');
await page.locator('.dist-card').first().click(); await pause(300);
await page.locator('#entry-save').first().evaluate(b => { b.click(); b.click(); b.click(); }); await pause(600);
check('spreadClosesWithoutCloud', await sheets(), 0);
check('childrenAfterTripleTick', await kids(ids.dist), [10, 100]);
await clearSheets();
await page.locator('#extra-add-btn').click(); await pause(300);
for (const k of ['5', '0', '0', '0']) await page.locator(`.numpad-key[data-key="${k}"]`).click();
await page.fill('#entry-note', 'New one');
await page.locator('#entry-save').evaluate(b => { b.click(); b.click(); }); await pause(600);
check('newSpreadCreatedOnce', await db(`async d => (await d.table('distributions').toArray()).filter(x => x.description === 'New one').length`), 1);
await clearSheets();
await go('recurring');
const before = await db(`async d => d.table('recurringExpenses').count()`);
await page.evaluate(() => document.querySelector('#rec-add-btn, .rec-add, [id*="add"]')?.click()); await pause(300);
if (await page.locator('#rec-save').count()) {
  await page.fill('#rec-desc', '19" screen'); await page.fill('#rec-amount', '5');
  await page.locator('#rec-save').evaluate(b => { b.click(); b.click(); }); await pause(500);
  check('recurringSavedOnce', [await sheets(), (await db(`async d => (await d.table('recurringExpenses').count()) + (await d.table('recurringIncome').count())`)) > 0], [0, true]);
}
await clearSheets();
await page.evaluate(() => { window.__fsHang = false; });

// The + beside a day logs to that day.
await go('transactions', { txnMonth: day.slice(0, 7) });
await page.locator(`.day-add-btn[data-date="${day}"]`).click(); await pause(300);
check('dayAddDate', await page.locator('#entry-date-display').innerText(),
  await page.evaluate(async d => (await import('./js/utils.js')).fmtDate(d), day));
await clearSheets();

// Swiping away one day of a spread item must not delete it or tell other devices to.
const child = await db(`async (d, id) => (await d.table('transactions').where('distributionId').equals(id).first())?.id ?? null`, ids.dist);
await page.evaluate(id => document.querySelector(`.txn-row[data-txn-id="${id}"] .txn-delete-zone`)?.click(), child); await pause(400);
check('sliceDelete', [await page.evaluate(id => !!window.__fsStore.get(`users/u1/transactions/${id}`), child), (await kids(ids.dist))[0]], [false, 10]);

// Duplicated / missing daily entries are put right on the next open.
await db(`async (d, id) => { const k = await d.table('transactions').where('distributionId').equals(id).toArray(); await d.table('transactions').bulkAdd(k.slice(0, 4).map(({ id, ...x }) => x)); }`, ids.dist);
await page.reload(); await page.waitForSelector('.balance-screen'); await pause(1500);
check('duplicatesHealed', await kids(ids.dist), [10, 100]);

// A search still running when you leave Transactions must not replace the new screen.
await go('transactions');
await page.evaluate(() => { const c = document.querySelector('#txn-search-all'); c.checked = true; c.dispatchEvent(new Event('change')); window.app.navigate('balance'); });
await pause(600);
check('lateSearchIgnored', await page.locator('.balance-screen').count(), 1);

// The backup file covers every table and survives an import.
await go('settings');
await db(`d => d.table('taxExpenses').add({ taxYear: 2026, date: '2026-05-01', supplier: 'Shop', amount: 5 })`);
const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.settings-row', { hasText: /export/i }).first().click()]);
const backup = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
check('backupTables', ['taxExpenses', 'accountTransfers', 'mortgageOverpayments', 'settings'].map(t => Array.isArray(backup[t])), [true, true, true, true]);
await db(`d => d.table('taxExpenses').clear()`);
await go('import');
await page.setInputFiles('#import-file', await dl.path()); await pause(1200);
check('backupRestores', await db(`d => d.table('taxExpenses').count()`), 1);

r.errors = errors;
console.log(JSON.stringify(r, null, 1));
await browser.close();
