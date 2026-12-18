import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2], 'utf8');
const fnSrc = name => { const b = src.slice(src.indexOf('function ' + name + '(')); return b.slice(0, b.indexOf('\n}\n') + 3); };
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const env = new Function('addDays', fnSrc('bgRateOn') + fnSrc('bgDailyFactor') + fnSrc('bgSeries') + `
function oldTotal(txs, ratePeriods, toDate) {
  if (!txs.length) return 0;
  const sorted = [...txs].sort((a, b) => a.date.localeCompare(b.date));
  const rates = [...ratePeriods].sort((a, b) => a.fromDate.localeCompare(b.fromDate));
  const byDate = {}; for (const t of sorted) byDate[t.date] = (byDate[t.date] || 0) + t.amount;
  let balance = 0; let d = sorted[0].date;
  while (d <= toDate) { if (byDate[d]) balance += byDate[d]; if (d < toDate && balance !== 0) balance *= bgDailyFactor(bgRateOn(d, rates)); d = addDays(d, 1); }
  return balance; }
return { bgSeries, oldTotal };`)(addDays);
let maxDiff = 0, checks = 0;
for (let trial = 0; trial < 20; trial++) {
  const txs = []; let d = '2021-03-0' + (1 + trial % 9);
  for (let i = 0; i < 40; i++) { d = addDays(d, 1 + ((i * 7 + trial) % 40)); txs.push({ date: d, amount: (i % 7 === 6 ? -1 : 1) * (50 + i * 13 + trial) }); }
  const rates = [{ fromDate: '2021-01-01', rate: 3 + trial % 3 }, { fromDate: '2023-06-15', rate: 4.5 }, { fromDate: '2025-02-01', rate: 2.75 }];
  const toDate = '2026-12-18';
  const s = env.bgSeries(txs, rates, toDate);
  for (const t of txs) { const o = env.oldTotal(txs.filter(x => x.date <= t.date), rates, t.date); maxDiff = Math.max(maxDiff, Math.abs(o - s(t.date))); checks++; }
  const o = env.oldTotal(txs, rates, toDate); maxDiff = Math.max(maxDiff, Math.abs(o - s(toDate))); checks++;
}
console.log('checks', checks, 'max difference £', maxDiff.toExponential(2));
