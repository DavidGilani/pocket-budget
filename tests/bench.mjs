// Usage: node bench.mjs <baseUrl> <stubsDir> <depsDir> <label>
// Loads the app with a large realistic dataset and times startup + screens.
import { chromium } from 'playwright';
import fs from 'node:fs';
const [baseUrl, stubsDir, depsDir, label] = process.argv.slice(2);
const read = p => fs.readFileSync(p, 'utf8');
const fsSeed = { 'users/u1': { initializedAt: 1 },
  'users/u1/meta/bankConnection': { importCutoffDate: '2026-11-01', lastSyncAt: '2026-12-18T07:00:00Z' } };
for (let i = 0; i < 40; i++) {
  const day = String(1 + (i % 17)).padStart(2, '0');
  fsSeed[`users/u1/importQueue/q${i}`] = { status: 'pending', bankStatus: i % 3 ? 'booked' : 'pending', bankType: 'DEBIT',
    bankTransactionId: `q${i}`, date: `2026-12-${day}`, amount: -(5 + i * 1.37), description: `SHOP NUMBER ${i}`, merchant: '',
    connection: 'lloyds', accountKind: 'card' };
}
const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
await ctx.addInitScript(s => { window.__fsStore = new Map(Object.entries(s)); }, fsSeed);
for (const f of ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'])
  await ctx.route(`**/firebasejs/**/${f}`, r => r.fulfill({ contentType: 'text/javascript', body: read(`${stubsDir}/${f}`) }));
await ctx.route('https://unpkg.com/dexie@3.2.4/dist/dexie.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/dexie/dist/dexie.js`) }));
await ctx.route('https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/chart.js/dist/chart.umd.js`) }));
const page = await ctx.newPage();
const errors = []; page.on('pageerror', e => errors.push(String(e)));
// Throttle CPU ~4x to approximate a phone.
const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

await page.goto(`${baseUrl}/index.html`);
await page.waitForSelector('.balance-amount', { timeout: 60000 });
await page.waitForTimeout(3000);
// Seed a large dataset directly into IndexedDB (steady state: children present).
await page.evaluate(async () => {
  const d = await new Dexie('PocketLedger').open();
  const iso = dt => dt.toISOString().slice(0, 10);
  const start = new Date('2021-06-01T12:00:00Z');
  const tx = [];
  for (let i = 0; i < 2000; i++) {   // ~5.5 years of days
    const day = new Date(start.getTime() + i * 86400000);
    for (let k = 0; k < 4; k++) tx.push({ date: iso(day), amount: -(2 + ((i * 7 + k * 13) % 60)), categoryId: 1 + ((i + k) % 12), note: ['Tesco','Pret','Tube','Amazon','Coffee','Lunch'][(i + k) % 6], type: 'expense', distributionId: null, createdAt: day.toISOString(), updatedAt: day.toISOString(), syncStatus: 'synced' });
  }
  for (let i = 0; i < 15; i++) tx.push({ date: `2026-12-${String(1 + i).padStart(2,'0')}`, amount: -(5 + i * 3 * 1.37), categoryId: 2, note: 'Imported', type: 'expense', distributionId: null, bankTransactionId: `imp${i}`, bankFingerprint: `x${i}`, bankStatus: 'pending', bankDate: `2026-12-${String(1 + i).padStart(2,'0')}`, source: 'truelayer', createdAt: new Date().toISOString() });
  await d.table('transactions').bulkAdd(tx);
  const dists = [];
  for (let i = 0; i < 300; i++) {
    const s = new Date(start.getTime() + i * 6 * 86400000); const len = 20 + (i % 40);
    const e = new Date(s.getTime() + len * 86400000);
    dists.push({ description: `Big expense ${i}`, totalAmount: 100 + i * 3, categoryId: 9, startDate: iso(s), endDate: iso(e), isIncome: i % 10 === 0, isFinished: true });
  }
  const ids = await d.table('distributions').bulkAdd(dists, { allKeys: true });
  const kids = [];
  dists.forEach((x, j) => { let t = new Date(x.startDate + 'T12:00:00Z'); const end = new Date(x.endDate + 'T12:00:00Z');
    const n = Math.round((end - t) / 86400000) + 1; while (t <= end) { kids.push({ date: iso(t), amount: (x.isIncome ? 1 : -1) * x.totalAmount / n, categoryId: x.categoryId, note: x.description, type: x.isIncome ? 'distributed_income' : 'distributed_expense', distributionId: ids[j], createdAt: '', updatedAt: '', syncStatus: 'pending' }); t = new Date(t.getTime() + 86400000); } });
  await d.table('transactions').bulkAdd(kids);
  for (let i = 0; i < 25; i++) await d.table('recurringExpenses').add({ description: `Bill ${i}`, amount: 20 + i * 11, frequency: i % 5 ? 'monthly' : 'yearly', startDate: '2021-01-01', endDate: '4001-01-01', isActive: true });
  for (let i = 0; i < 3; i++) await d.table('recurringIncome').add({ description: `Income ${i}`, amount: 1500 + i * 900, frequency: 'monthly', startDate: '2021-01-01', endDate: '4001-01-01', isActive: true });
  const accts = await d.table('accounts').toArray(); const snaps = [];
  for (let m = 0; m < 40; m++) { const dt = new Date(Date.UTC(2021, 5 + m * 2 / 1, 1)).toISOString().slice(0, 10);
    for (const a of accts) snaps.push({ accountId: a.id, date: dt, balance: a.isAsset ? 1000 + m * 50 + a.id * 10 : -(200000 - m * 1500) / (a.type === 'mortgage' ? 1 : 100) }); }
  await d.table('accountSnapshots').bulkAdd(snaps);
  for (let h = 0; h < 6; h++) { const hid = await d.table('friendHoldings').add({ name: `Friend ${h}`, isActive: true });
    const ft = []; for (let i = 0; i < 70; i++) ft.push({ holdingId: hid, date: iso(new Date(start.getTime() + i * 25 * 86400000)), amount: 50 + i, isInterest: false });
    await d.table('friendTransactions').bulkAdd(ft); }
  for (let i = 0; i < 20; i++) await d.table('mortgageOverpayments').add({ date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-0${1 + (i % 8)}`, myAmount: 500, richAmount: 500 });
  window.__counts = { tx: await d.table('transactions').count(), dists: await d.table('distributions').count() };
});
const counts = await page.evaluate(() => window.__counts);

// Time a screen: navigate and wait until the spinner is gone and content rendered.
const timeView = (view, params) => page.evaluate(async ([view, params]) => {
  const vc = document.getElementById('view'); const t0 = performance.now();
  const legacy = !window.__hasRenderedEvent;
  const done = new Promise(res => {
    document.addEventListener('pl:rendered', e => { if (e.detail === view) { window.__hasRenderedEvent = true; res(); } }, { once: false });
    // Old builds have no event: fall back to "spinner gone".
    const tick = () => { if (legacy && vc.querySelector('.spinner') === null && vc.children.length && performance.now() - t0 > 30 && !window.__hasRenderedEvent) res(); else if (!window.__hasRenderedEvent) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  window.app.navigate(view, params || {});
  await done;
  return Math.round(performance.now() - t0);
}, [view, params]);

const r = { label, counts };
// Cold start (reload: init + sync pull + post-pull work happen now)
const t0 = Date.now();
await page.reload();
await page.waitForSelector('.balance-amount', { timeout: 60000 });
r.coldStartToBalance = Date.now() - t0;
r.transactionsRightAfterStart = await timeView('transactions');
// Wait for background work (post-sync regeneration etc.) to settle
const settle = Date.now();
// The rebuild records its signatures once it has finished.
await page.waitForFunction(n => Object.keys(JSON.parse(localStorage.getItem('pl.distChildSigs') || '{}')).length >= n, counts.dists, { timeout: 60000 });
r.backgroundSettledMs = Date.now() - settle;
r.views = {};
for (const v of ['balance', 'transactions', 'analysis', 'breakdown', 'distributions', 'netWealth', 'mortgageFree', 'bankGilulu', 'settings', 'bankImport', 'yearlyTrends', 'recurring', 'taxReturns']) {
  r.views[v] = await timeView(v);
}
r.balanceAgain = await timeView('balance');
// Second open: post-sync rebuild should now only touch changed big expenses.
const t1 = Date.now();
await page.reload();
await page.waitForSelector('.balance-amount', { timeout: 60000 });
r.secondOpenToBalance = Date.now() - t1;
const s2 = Date.now();
r.secondOpenFirstSwitch = await timeView('transactions');
await page.evaluate(async () => { const d = await new Dexie('PocketLedger').open(); let last = -1, same = 0;
  while (same < 4) { await new Promise(r => setTimeout(r, 250)); const c = await d.table('transactions').count(); same = c === last ? same + 1 : 0; last = c; } });
r.secondOpenSettledMs = Date.now() - s2 - 1000;
r.txCountAfter = await page.evaluate(async () => (await new Dexie('PocketLedger').open()).table('transactions').count());
// Taps that open something: entry sheet with its note suggestions, month picker,
// and "All" search on the transactions page.
const timeUntil = (act, cond) => page.evaluate(async ([act, cond]) => { const t0 = performance.now(); eval(act);
  while (!eval(cond) && performance.now() - t0 < 30000) await new Promise(r => setTimeout(r, 10));
  const ms = Math.round(performance.now() - t0); document.querySelectorAll('.sheet-overlay').forEach(e => e.remove()); return ms; }, [act, cond]);
await timeView('transactions'); await page.waitForTimeout(300);
r.entrySuggestionsMs = await timeUntil(`document.querySelector('.txn-row[data-txn-id]').click()`, `document.querySelector('#note-suggestions')?.children.length`);
r.monthPickerMs = await timeUntil(`document.querySelector('#month-picker-btn').click()`, `document.querySelector('.month-pick-row')`);
r.searchAllMs = await timeUntil(`document.querySelector('#txn-search-all').checked = true; document.querySelector('#txn-search-all').dispatchEvent(new Event('change')); const i = document.querySelector('#txn-search'); i.value = 'coffee'; i.dispatchEvent(new Event('input'))`, `/Searching all/.test(document.querySelector('.transactions-screen')?.innerText)`);
r.searchAllRows = await page.locator('.txn-row').count();
// Review stack ready time on balance
r.reviewStackMs = await page.evaluate(async () => { const t0 = performance.now(); window.app.navigate('balance');
  await new Promise(res => { const tick = () => { const h = document.querySelector('#bal-review-host'); if (h && h.children.length) res(); else setTimeout(tick, 20); }; tick(); });
  return Math.round(performance.now() - t0); });
await cdp.send('Profiler.enable'); await cdp.send('Profiler.start');
r.analysisProfiled = await timeView('analysis');
const { profile } = await cdp.send('Profiler.stop');
const self = {}; const dt = profile.timeDeltas; const byId = new Map(profile.nodes.map(n => [n.id, n]));
profile.samples.forEach((id, i) => { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`; self[k] = (self[k] || 0) + (dt[i] || 0); });
r.analysisHot = Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${Math.round(v / 1000)}ms ${k}`);
r.errors = errors.slice(0, 5);
console.log(JSON.stringify(r, null, 1));
await browser.close();
