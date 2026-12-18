import { chromium } from 'playwright';
import fs from 'node:fs';
const [baseUrl, stubsDir, depsDir] = process.argv.slice(2);
const read = p => fs.readFileSync(p, 'utf8');
const q = (id, o) => [`users/u1/importQueue/${id}`, { bankStatus: 'booked', status: 'pending', bankType: 'DEBIT', merchant: '', ...o }];
const NW = { connection: 'nationwide', accountKind: 'account', accountLabel: 'Nationwide current account' };
const seed = (expired) => Object.fromEntries([
  ['users/u1', { initializedAt: 1 }],
  ['users/u1/meta/bankConnection', { importCutoffDate: '2026-12-01', lastSyncAt: '2026-12-13T13:00:22Z', label: 'Lloyds credit card' }],
  ['users/u1/meta/bankConnection_nationwide', { importCutoffDate: '2026-12-10', lastSyncAt: '2026-12-13T13:00:30Z', label: 'Nationwide current account', needsReconsent: expired }],
  q('c1', { bankTransactionId: 'c1', date: '2026-12-12', amount: -23.1, description: 'TESCO STORES 1234' }),
  q('nw_r1', { bankTransactionId: 'nw_r1', date: '2026-12-12', amount: -350.75, description: 'LLOYDS BANK CRDT CARD', ...NW }),
  q('nw_r2', { bankTransactionId: 'nw_r2', date: '2026-12-12', amount: -180, description: 'LBH COUNCIL TAX', bankCategory: 'DIRECT_DEBIT', ...NW }),
  q('nw_r3', { bankTransactionId: 'nw_r3', date: '2026-12-12', amount: -42.99, description: 'JOHN LEWIS', ...NW }),
]);
const browser = await chromium.launch();
async function run(expired) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(s => { window.__fsStore = new Map(Object.entries(s)); }, seed(expired));
  for (const f of ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'])
    await ctx.route(`**/firebasejs/**/${f}`, r => r.fulfill({ contentType: 'text/javascript', body: read(`${stubsDir}/${f}`) }));
  await ctx.route('https://unpkg.com/dexie@3.2.4/dist/dexie.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/dexie/dist/dexie.js`) }));
  await ctx.route('https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.js', r => r.fulfill({ contentType: 'text/javascript', body: read(`${depsDir}/node_modules/chart.js/dist/chart.umd.js`) }));
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`${baseUrl}/index.html`);
  await page.waitForSelector('.balance-screen', { timeout: 15000 });
  await page.evaluate(async () => { const d = await new Dexie('PocketLedger').open();
    await d.table('recurringExpenses').add({ description: 'Council tax', amount: 180, frequency: 'monthly', startDate: '2026-01-01', endDate: '4001-01-01', isActive: true }); });
  await page.evaluate(() => window.app.navigate('balance'));
  await page.waitForTimeout(1500);
  const r = { expired, balanceHost: (await page.locator('#bal-review-host').textContent()).replace(/\s+/g, ' ').trim().slice(0, 90) };
  await page.evaluate(() => window.app.navigate('bankImport'));
  await page.waitForTimeout(1500);
  const text = (await page.locator('.settings-screen').first().textContent()).replace(/\s+/g, ' ');
  r.title = await page.locator('.screen-title').first().textContent();
  r.lastChecked = (text.match(/Lloyds:[^·]*·\s*Nationwide:[^R↻]*/) || [''])[0].trim();
  r.autoSkipNote = (text.match(/\d+ current-account items? skipped automatically[^)]*\)/) || [null])[0]; await page.locator('details summary').first().click().catch(()=>{}); r.skipList = await page.locator('details').first().textContent().then(t => t.replace(/\s+/g,' ').trim()).catch(() => null);
  r.cards = await page.locator('.bi-confirm').count();
  r.cardTexts = await page.locator('.settings-card:has(.bi-confirm)').evaluateAll(els => els.map(e => e.textContent.replace(/\s+/g, ' ').match(/(Nationwide · )?[A-Z][A-Z ]+\d*/)?.[0]));
  r.expiredBanner = (text.match(/⚠️ [^.]*expired/) || [null])[0];
  r.autoSkipStored = await page.evaluate(() => [...window.__fsStore].filter(([k, v]) => v.autoSkip).map(([k, v]) => `${k.split('/').pop()}: ${v.autoSkip}`));
  r.errors = errors;
  await ctx.close();
  return r;
}
console.log(JSON.stringify([await run(false), await run(true)], null, 1));
await browser.close();
