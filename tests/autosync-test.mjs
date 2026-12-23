// Auto-sync on returning to the app, and the Backup & repair page. Synthetic data.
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
await page.clock.install({ time: new Date('2026-12-23T12:00:00Z') });
await page.goto(`${baseUrl}/index.html`);
await page.waitForSelector('.balance-screen', { timeout: 15000 });
await pause(800);
// Another device saves a deal; `ago` is how long ago the server stamped it.
const remote = (id, name, ago = 0) => page.evaluate(([id, name, ago]) => {
  const uid = [...window.__fsStore.keys()][0].split('/')[1];
  window.__fsStore.set(`users/${uid}/deals/${id}`, { id, name, type: 'other', endDate: '', _updatedAt: Date.now() - ago });
}, [id, name, ago]);
const later = async s => { await page.clock.fastForward(s * 1000); };
const comeBack = async () => { await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await pause(700); };
const shown = async () => (await page.locator('.deal-row').allInnerTexts()).map(t => t.split('\n').find(x => /^Deal/.test(x))).sort();

await go('deals');
await remote(901, 'Deal A'); await comeBack();
check('notWithinAMinute', await shown(), []);
await later(61); await comeBack();
check('fetchedAndRedrawn', await shown(), ['Deal A']);

// Nothing new: the look-back must not redraw the screen.
await page.evaluate(() => { document.querySelector('.settings-screen').dataset.mark = '1'; });
await later(61); await comeBack();
check('noPointlessRedraw', await page.locator('.settings-screen[data-mark]').count(), 1);

// Wait for an open sheet.
await page.locator('#deal-add').click(); await page.fill('#dl-name', 'Half typed');
await remote(902, 'Deal B'); await later(61); await comeBack();
check('sheetLeftAlone', [await page.inputValue('#dl-name'), await db(`d => d.table('deals').count()`)], ['Half typed', 1]);
await page.locator('#dl-close').click(); await later(2); await pause(700);
check('syncsOnceClosed', await shown(), ['Deal A', 'Deal B']);

// No connection: nothing is skipped, and it catches up by itself.
await page.evaluate(() => { window.__fsOffline = true; });
await later(61); await remote(903, 'Deal C'); await comeBack();
await later(600);
await page.evaluate(() => { window.__fsOffline = false; });
await later(61); await comeBack();
check('offlineThenCaughtUp', await shown(), ['Deal A', 'Deal B', 'Deal C']);

// This device's clock is two minutes ahead of the server's.
await later(61); await comeBack();
await remote(904, 'Deal D', 120000); await later(61); await comeBack();
check('fastClock', await shown(), ['Deal A', 'Deal B', 'Deal C', 'Deal D']);

// Deleted elsewhere.
await page.evaluate(() => { for (const k of window.__fsStore.keys()) if (k.endsWith('/deals/901')) window.__fsStore.set(k, { _deleted: true, _updatedAt: Date.now() }); });
await later(61); await comeBack();
check('deletionArrives', await shown(), ['Deal B', 'Deal C', 'Deal D']);

const ids = sel => page.evaluate(s => [...document.querySelectorAll(s)].map(e => e.id), sel);
await go('settings');
const top = await ids('.settings-row');
check('settingsRows', ['sync-now-btn', 'export-btn', 'nav-backup', 'sign-out-btn', 'nav-import', 'diag-btn', 'clear-btn', 'force-upload-btn', 'force-download-btn'].filter(x => top.includes(x)), ['sync-now-btn', 'export-btn', 'nav-backup', 'sign-out-btn']);
await page.locator('#sync-now-btn').click(); await pause(500);
check('syncNow', await page.getByText('Sync complete').count(), 1);
await page.evaluate(() => { window.__fsOffline = true; }); await page.locator('#sync-now-btn').click(); await pause(500);
check('syncNowOffline', await page.getByText('Couldn\'t reach the cloud').count(), 1);
await page.evaluate(() => { window.__fsOffline = false; });
await page.locator('#nav-backup').click(); await pause(400);
check('repairRows', await ids('.settings-row'), ['diag-btn', 'force-download-btn', 'force-upload-btn', 'nav-import']);
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await page.locator('#diag-btn').click(); await pause(500);
check('diagnosticsOpens', (await page.locator('#diag-rows').innerText()).includes('deals'), true);
await page.locator('#diag-close').click();
await db(`d => d.table('deals').clear()`);
await page.locator('#force-download-btn').click(); await pause(1000);
check('redownload', await db(`d => d.table('deals').count()`), 3);
await page.locator('#nav-import').click(); await pause(300);
await page.setInputFiles('#import-file', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ deals: [{ id: 950, name: 'Deal from backup' }] })) }); await pause(400);
check('restore', await db(`async d => (await d.table('deals').get(950)).name`), 'Deal from backup');
await page.evaluate(() => window.app.goBack()); await pause(300);
check('backToRepair', await page.locator('#diag-btn').count(), 1);

r.errors = errors;
console.log(JSON.stringify(r, null, 1));
await browser.close();
