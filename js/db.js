// Database schema and operations via Dexie.js

const db = new Dexie('PocketLedger');

db.version(1).stores({
  transactions:      '++id, date, categoryId, type, distributionId, syncStatus',
  categories:        '++id, sortOrder, isArchived, isIncome',
  recurringIncome:   '++id, isActive, startDate',
  recurringExpenses: '++id, isActive, startDate, isShared',
  savingsTargets:    '++id, startDate',
  distributions:     '++id, isFinished, startDate',
  accounts:          '++id, sortOrder, isActive',
  accountSnapshots:  '++id, accountId, date',
  friendHoldings:    '++id, isActive',
  friendTransactions:'++id, holdingId, date',
  syncQueue:         '++id, status, tableName',
  settings:          'key',
});

db.version(2).stores({
  accountRates:     '++id, accountId',
  accountTransfers: '++id, date, fromAccountId, toAccountId',
}).upgrade(async tx => {
  await tx.table('accountRates').bulkAdd([
    { accountId: 3,  rate: 4.23, startDate: '2020-01-01', endDate: '2026-09-19' },
    { accountId: 4,  rate: 4.28, startDate: '2020-01-01', endDate: '2026-10-30' },
    { accountId: 5,  rate: 6.50, startDate: '2020-01-01', endDate: '2027-02-20' },
    { accountId: 6,  rate: 4.75, startDate: '2020-01-01', endDate: '2027-05-04' },
    { accountId: 12, rate: 3.91, startDate: '2020-01-01', endDate: '2030-12-31', monthlyPayment: 1073.17 },
  ]);
});

// Financial goals: mortgage overpayment log. Each row records David's own
// contribution and Rich's contribution for a single overpayment event.
db.version(3).stores({
  mortgageOverpayments: '++id, date',
});

// Financial goals: Help to Buy equity buy-back log, and investment contribution
// log. Both mirror the mortgage overpayment pattern.
db.version(4).stores({
  helpToBuyPayments:       '++id, date',
  investmentContributions: '++id, date, accountId',
});

// Financial goals: charity donations. Each row is a monthly commitment to a
// charity, active over [startDate, endDate] (endDate null = ongoing).
db.version(5).stores({
  charityDonations: '++id, charity, startDate',
});

// Financial goals: pension maximising. Each row is an APC (Additional Pension
// Contribution) purchase — extra annual pension bought into the LGPS pension.
db.version(6).stores({
  apcPurchases: '++id, date',
});

// MoneyFriendOwe: informal money lent to friends (tickets, holidays, etc.) that
// they need to pay back. Distinct from Bank of Gilulu (which holds their money
// with interest). Each row: who owes, how much, when it was lent, and whether
// it's been paid back.
db.version(7).stores({
  friendLoans: '++id, date, isPaid, person',
});

// Trip splitter: split shared costs on a group trip. A `trip` has a set of
// `tripPeople` and a list of `tripSpends` (amount, who paid, how it's split).
// Balances and settlement transfers are computed as running totals.
db.version(8).stores({
  trips:      '++id, createdAt',
  tripPeople: '++id, tripId',
  tripSpends: '++id, tripId',
});

// Bank import (TrueLayer): a `bankTransactionId` index on transactions for
// permanent dedupe of imported card spend, and `merchantRules` — the learned
// name/category mappings that make auto-categorisation improve over time.
db.version(9).stores({
  transactions:  '++id, date, categoryId, type, distributionId, syncStatus, bankTransactionId',
  merchantRules: '++id, token',
});

// Pending card transactions: a `bankFingerprint` index so a pending import can
// be reconciled with (and upgraded by) its later "booked" version instead of
// creating a duplicate.
db.version(10).stores({
  transactions: '++id, date, categoryId, type, distributionId, syncStatus, bankTransactionId, bankFingerprint',
});

// v11: business expenses for Self Assessment (consultancy), one row per receipt
// or per recurring monthly cost, filed against the tax year it is claimed in.
db.version(11).stores({
  taxExpenses: '++id, taxYear, date',
});

// v12: offers and contracts with an end date (card cashback, insurance, …) for
// the "Deals & rate changes" planner.
db.version(12).stores({
  deals: '++id, endDate',
});

const SEED_CATEGORIES = [
  { id:1,  name:'Transportation',          icon:'🚗', colour:'#607D8B', isIncome:false, sortOrder:1,  isArchived:false, legacyId:24 },
  { id:2,  name:'Food / house shop',       icon:'🛒', colour:'#8D6E63', isIncome:false, sortOrder:2,  isArchived:false, legacyId:1  },
  { id:3,  name:'Food out (unplanned)',    icon:'🧁', colour:'#FF9800', isIncome:false, sortOrder:3,  isArchived:false, legacyId:14 },
  { id:4,  name:'Restaurant',              icon:'🍽️', colour:'#F44336', isIncome:false, sortOrder:4,  isArchived:false, legacyId:34 },
  { id:5,  name:'Entertainment',           icon:'🎬', colour:'#9C27B0', isIncome:false, sortOrder:5,  isArchived:false, legacyId:23 },
  { id:6,  name:'Takeaway',               icon:'🥡', colour:'#FF5722', isIncome:false, sortOrder:6,  isArchived:false, legacyId:10 },
  { id:7,  name:'Charity / gifts',         icon:'🎁', colour:'#E91E63', isIncome:false, sortOrder:7,  isArchived:false, legacyId:12 },
  { id:8,  name:'Health and beauty',       icon:'💊', colour:'#00ACC1', isIncome:false, sortOrder:8,  isArchived:false, legacyId:33 },
  { id:9,  name:'Household',               icon:'🏠', colour:'#43A047', isIncome:false, sortOrder:9,  isArchived:false, legacyId:16 },
  { id:10, name:'Clothing',               icon:'👕', colour:'#1E88E5', isIncome:false, sortOrder:10, isArchived:false, legacyId:15 },
  { id:11, name:'Leisure',                icon:'🏖️', colour:'#00BCD4', isIncome:false, sortOrder:11, isArchived:false, legacyId:32 },
  { id:12, name:'Education',              icon:'📚', colour:'#3F51B5', isIncome:false, sortOrder:12, isArchived:false, legacyId:25 },
  { id:13, name:'Extra income',           icon:'💰', colour:'#43A047', isIncome:true,  sortOrder:13, isArchived:false, legacyId:27 },
  { id:14, name:'Expenses', icon:'💼', colour:'#009688', isIncome:true,  sortOrder:14, isArchived:false, legacyId:6  },
  { id:15, name:'Socializing',   icon:'🍻', colour:'#FF9800', isIncome:false, sortOrder:99, isArchived:true, legacyId:3  },
  { id:16, name:'Health',        icon:'🏥', colour:'#F44336', isIncome:false, sortOrder:99, isArchived:true, legacyId:22 },
  { id:17, name:'Bills',         icon:'📋', colour:'#607D8B', isIncome:false, sortOrder:99, isArchived:true, legacyId:20 },
  { id:18, name:'Personal Care', icon:'💆', colour:'#E91E63', isIncome:false, sortOrder:99, isArchived:true, legacyId:7  },
  { id:19, name:'Drinks',        icon:'☕', colour:'#795548', isIncome:false, sortOrder:99, isArchived:true, legacyId:26 },
  { id:20, name:'Sale',          icon:'🏷️', colour:'#9E9E9E', isIncome:true,  sortOrder:16, isArchived:false, legacyId:21 },
  { id:21, name:'Investment',    icon:'📈', colour:'#43A047', isIncome:true,  sortOrder:99, isArchived:true, legacyId:9  },
  { id:22, name:'General',       icon:'📦', colour:'#9E9E9E', isIncome:false, sortOrder:99, isArchived:true, legacyId:28 },
  { id:23, name:'Fuel',          icon:'⛽', colour:'#FF9800', isIncome:false, sortOrder:99, isArchived:true, legacyId:29 },
  { id:24, name:'Hobby',         icon:'🎨', colour:'#9C27B0', isIncome:false, sortOrder:99, isArchived:true, legacyId:13 },
  { id:25, name:'Groceries',     icon:'🥦', colour:'#8D6E63', isIncome:false, sortOrder:99, isArchived:true, legacyId:2  },
  { id:26, name:'Coffee',        icon:'☕', colour:'#795548', isIncome:false, sortOrder:99, isArchived:true, legacyId:11 },
  { id:27, name:'Bonus',         icon:'⭐', colour:'#FFC107', isIncome:true,  sortOrder:99, isArchived:true, legacyId:30 },
  { id:28, name:'Misc',          icon:'📦', colour:'#9E9E9E', isIncome:false, sortOrder:13, isArchived:false },
  { id:29, name:'Gift',          icon:'🎁', colour:'#4CAF50', isIncome:true,  sortOrder:17, isArchived:false },
];

const SEED_ACCOUNTS = [
  { id:1,  name:'Current account',          type:'bank',       isAsset:true,  sortOrder:1,  isActive:true  },
  { id:2,  name:'Credit cards',             type:'credit',     isAsset:false, sortOrder:2,  isActive:true  },
  { id:3,  name:'Vida ISA',                 type:'savings',    isAsset:true,  sortOrder:3,  isActive:true  },
  { id:4,  name:'Trading 212 cash ISA',     type:'savings',    isAsset:true,  sortOrder:4,  isActive:true  },
  { id:5,  name:'Flex saver',               type:'savings',    isAsset:true,  sortOrder:5,  isActive:true  },
  { id:6,  name:'Tembo',                    type:'savings',    isAsset:true,  sortOrder:6,  isActive:true  },
  { id:7,  name:'SJP stocks ISA',           type:'investment', isAsset:true,  sortOrder:7,  isActive:true  },
  { id:8,  name:'Trading 212 stocks ISA',   type:'investment', isAsset:true,  sortOrder:8,  isActive:true  },
  { id:9,  name:'Student loan',             type:'loan',       isAsset:false, sortOrder:9,  isActive:true  },
  { id:10, name:'APCs',                     type:'pension',    isAsset:true,  sortOrder:10, isActive:true  },
  { id:11, name:'Property',                 type:'property',   isAsset:true,  sortOrder:11, isActive:true  },
  { id:12, name:'Mortgage',                 type:'mortgage',   isAsset:false, sortOrder:12, isActive:true  },
  { id:13, name:'Bank of Gilulu',           type:'holding',    isAsset:false, sortOrder:13, isActive:true  },
];

async function initDB() {
  const count = await db.categories.count();
  if (count === 0) {
    await db.categories.bulkAdd(SEED_CATEGORIES);
    await db.accounts.bulkAdd(SEED_ACCOUNTS);
    await db.settings.bulkAdd([
      { key: 'cycleStartDay', value: 1 },
      { key: 'currency', value: 'GBP' },
      { key: 'savingsAmount', value: 1500 },
      { key: 'lastSnapshotReminder', value: null },
    ]);
  }
}

async function getSetting(key) {
  const row = await db.settings.get(key);
  return row ? row.value : null;
}

async function setSetting(key, value) {
  await db.settings.put({ key, value });
}

async function buildCategoryLegacyMap() {
  const cats = await db.categories.toArray();
  const map = {};
  cats.forEach(c => { if (c.legacyId != null) map[c.legacyId] = c.id; });
  return map;
}

export { db, initDB, getSetting, setSetting, buildCategoryLegacyMap, SEED_CATEGORIES };
