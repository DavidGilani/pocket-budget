import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2], 'utf8');
const grab = (start, end) => src.slice(src.indexOf(start), src.indexOf(end));
const code = [
  grab('export function deriveIsDebit', '\n}\n') + '\n}\n',
  grab('const activeOn', 'export function knownMoneyReason'),
  grab('export function knownMoneyReason', '\n}\n', ) ,
].join('\n').replace(/export /g, '');
const body = src.slice(src.indexOf('export function knownMoneyReason'));
const kmr = body.slice(0, body.indexOf('\n}\n') + 3).replace('export ', '');
const fnSrc = (name) => { const b = src.slice(src.indexOf('export function ' + name)); return b.slice(0, b.indexOf('\n}\n') + 3).replace('export ', ''); };
const fn = new Function(fnSrc('deriveIsDebit') + grab('const activeOn', 'export function knownMoneyReason') + fnSrc('knownMoneyReason') + '; return knownMoneyReason;')();
const known = {
  recExp: [{ description: 'Council tax', amount: 180, startDate: '2026-01-01', endDate: '4001-01-01' },
           { description: 'Water', amount: 15, startDate: '2026-01-01', endDate: '4001-01-01' },
           { description: 'Energy', amount: 120, isShared: true, sharePercent: 50, startDate: '2026-01-01', endDate: '4001-01-01' }],
  recInc: [{ description: 'Salary', amount: 4200, startDate: '2026-01-01', endDate: '4001-01-01' }],
  overpay: [{ date: '2026-12-01', myAmount: 1000 }],
  transfers: [{ date: '2026-12-10', amount: 500 }],
};
const A = (o) => ({ accountKind: 'account', date: '2026-12-12', bankType: 'DEBIT', ...o });
const cases = [
  ['card repayment', A({ amount: -350.75, description: 'LLOYDS BANK CRDT CARD' })],
  ['own transfer', A({ amount: -200, description: 'TO SAVINGS', bankCategory: 'TRANSFER' })],
  ['council tax DD', A({ amount: -180, description: 'LBH COUNCIL TAX', bankCategory: 'DIRECT_DEBIT' })],
  ['energy full bill (shared)', A({ amount: -120, description: 'OCTOPUS ENERGY' })],
  ['salary (slightly different)', A({ amount: 4250, bankType: 'CREDIT', description: 'EMPLOYER LTD SALARY' })],
  ['mortgage overpayment', A({ amount: -1000, description: 'BARCLAYS MORTGAGE', date: '2026-12-02' })],
  ['logged transfer', A({ amount: -500, description: 'TRANSFER', date: '2026-12-11' })],
  ['water bill DD', A({ amount: -15, description: 'Direct debit AFFINITY WATER CCP' })],
  ['charity, same amount as water', A({ amount: -15, description: 'Direct debit CHARITY DONATION' })],
  ['one-off spend', A({ amount: -42.99, description: 'JOHN LEWIS' })],
  ['friend pays me back', A({ amount: 25, bankType: 'CREDIT', description: 'ALEX SMITH' })],
  ['credit card item (never skipped)', { accountKind: 'card', amount: -180, date: '2026-12-12', bankType: 'DEBIT', description: 'X' }],
];
for (const [name, it] of cases) console.log(name.padEnd(34), '->', fn(it, known) || 'REVIEW');
