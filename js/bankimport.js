// Bank import: turn raw Lloyds card transactions (queued in Firestore by the
// nightly GitHub Action) into clean, categorised Pocket Ledger transactions.
//
// This module is pure logic + Firestore IO — no DOM. The review UI lives in
// app.js (renderBankImport) and calls into here.
//
// Flow:
//   • The nightly job writes raw rows to users/<uid>/importQueue (status
//     'pending'), only for dates after the go-live cutoff.
//   • proposeForItem() cleans the merchant name and picks a category, using a
//     seed rule pack + rules the user has taught by confirming past items.
//   • Fully-known merchants (high confidence, no extra detail needed) are
//     auto-accepted; everything else waits in the in-app review inbox.
//   • Deduplication is permanent: a confirmed transaction carries the bank's
//     transaction id, and we never import the same id twice.

import { db, getSetting } from './db.js';
import { auth, firestore, collection, doc, getDocs, setDoc, query, where } from './firebase.js';
import { queueWrite, queueDelete } from './sync.js';

// ── Seed rules ────────────────────────────────────────────────────────────────
// `match` is tested (as a substring) against the normalised descriptor. Order
// matters: put more specific entries first (e.g. "uber eats" before "uber").
// Category ids come from SEED_CATEGORIES in db.js.
export const SEED_RULES = [
  // Groceries (cat 2)
  { match: 'tesco', name: 'Tesco', categoryId: 2 },
  { match: 'sainsbury', name: "Sainsbury's", categoryId: 2 },
  { match: 'asda', name: 'Asda', categoryId: 2 },
  { match: 'aldi', name: 'Aldi', categoryId: 2 },
  { match: 'lidl', name: 'Lidl', categoryId: 2 },
  { match: 'waitrose', name: 'Waitrose', categoryId: 2 },
  { match: 'morrison', name: 'Morrisons', categoryId: 2 },
  { match: 'ocado', name: 'Ocado', categoryId: 2 },
  { match: 'iceland', name: 'Iceland', categoryId: 2 },
  { match: 'co op', name: 'Co-op', categoryId: 2 },
  { match: 'coop', name: 'Co-op', categoryId: 2 },
  // Transport (cat 1)
  { match: 'tfl', name: 'Transport for London', categoryId: 1,
    // A single bus fare (£1.85 from 2026; £1.75 before) is a bus trip; any
    // other TfL amount is treated as Tube.
    amountRules: [ { match: 'eq', value: 1.85, name: 'Bus', categoryId: 1 },
                   { match: 'eq', value: 1.75, name: 'Bus', categoryId: 1 },
                   { match: 'default', name: 'Tube', categoryId: 1 } ] },
  { match: 'trainline', name: 'Trainline', categoryId: 1 },
  { match: 'national rail', name: 'Train', categoryId: 1 },
  { match: 'ubereats', name: 'Uber Eats', categoryId: 6 },
  { match: 'uber eats', name: 'Uber Eats', categoryId: 6 },
  { match: 'uber', name: 'Uber', categoryId: 1 },
  { match: 'bolt', name: 'Bolt', categoryId: 1 },
  { match: 'shell', name: 'Shell (fuel)', categoryId: 1 },
  { match: 'esso', name: 'Esso (fuel)', categoryId: 1 },
  { match: 'texaco', name: 'Texaco (fuel)', categoryId: 1 },
  // Takeaway (cat 6) / food out (cat 3) / restaurant (cat 4)
  { match: 'deliveroo', name: 'Deliveroo', categoryId: 6 },
  { match: 'just eat', name: 'Just Eat', categoryId: 6 },
  { match: 'justeat', name: 'Just Eat', categoryId: 6 },
  { match: 'mcdonald', name: "McDonald's", categoryId: 6 },
  { match: 'greggs', name: 'Greggs', categoryId: 3 },
  { match: 'pret', name: 'Pret', categoryId: 3 },
  { match: 'costa', name: 'Costa', categoryId: 3 },
  { match: 'starbucks', name: 'Starbucks', categoryId: 3 },
  { match: 'caffe nero', name: 'Caffè Nero', categoryId: 3 },
  { match: 'nando', name: "Nando's", categoryId: 4 },
  // Entertainment / subscriptions (cat 5)
  { match: 'netflix', name: 'Netflix', categoryId: 5 },
  { match: 'spotify', name: 'Spotify', categoryId: 5 },
  { match: 'disney', name: 'Disney+', categoryId: 5 },
  { match: 'youtube', name: 'YouTube', categoryId: 5 },
  { match: 'cineworld', name: 'Cineworld', categoryId: 5 },
  { match: 'odeon', name: 'Odeon', categoryId: 5 },
  { match: 'amazon prime', name: 'Amazon Prime', categoryId: 5 },
  // Health & beauty (8), clothing (10), household (9)
  { match: 'boots', name: 'Boots', categoryId: 8 },
  { match: 'superdrug', name: 'Superdrug', categoryId: 8 },
  { match: 'primark', name: 'Primark', categoryId: 10 },
  { match: 'uniqlo', name: 'Uniqlo', categoryId: 10 },
  { match: 'ikea', name: 'IKEA', categoryId: 9 },
  { match: 'screwfix', name: 'Screwfix', categoryId: 9 },
  { match: 'argos', name: 'Argos', categoryId: 9 },
  // Catch-alls that need a note (name known, but spend could be anything)
  { match: 'amzn', name: 'Amazon', categoryId: 28, promptDetail: true },
  { match: 'amazon', name: 'Amazon', categoryId: 28, promptDetail: true },
  { match: 'paypal', name: 'PayPal', categoryId: 28, promptDetail: true },
  { match: 'apple', name: 'Apple', categoryId: 28, promptDetail: true },
  { match: 'sumup', name: 'SumUp', categoryId: 28, promptDetail: true },
  { match: 'zettle', name: 'Zettle', categoryId: 28, promptDetail: true },
];

// ── Descriptor cleaning ───────────────────────────────────────────────────────
// Strip Lloyds noise (URLs, country codes, digits, punctuation, company suffixes)
// down to a lowercase token stream we can match rules against.
export function normaliseDescriptor(raw) {
  return (raw || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b[\w.-]+\.(co\.uk|com|org|net|gov\.uk|io|uk)\b/g, ' ')
    .replace(/[^a-z ]+/g, ' ')                       // drop digits & punctuation
    .replace(/\b(ltd|limited|plc|gb|uk|the|card|purchase|payment)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleCase(s) {
  return (s || '').split(' ').filter(Boolean).slice(0, 3)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// The day the spend actually happened. Usually the bank's date, but TfL
// contactless travel is billed overnight as one "TFL TRAVEL CH" charge dated
// the day AFTER the journeys, so that's moved back a day to the day of travel.
// Only the travel charge is shifted (not e.g. Oyster top-ups, paid same-day).
export function spendDateFor(item) {
  if (!item?.date) return item?.date;
  const norm = normaliseDescriptor(item.description || item.merchant || '');
  return /\btfl travel\b/.test(norm) ? shiftDate(item.date, -1) : item.date;
}

// Cost or income? The bank's transaction_type is authoritative: DEBIT is a
// cost, CREDIT (a refund or payment) is income. Only fall back to the amount
// sign when the type is missing — on a credit card the sign alone is ambiguous.
export function deriveIsDebit(item) {
  const type = (item.bankType || '').toUpperCase();
  if (type === 'DEBIT') return true;
  if (type === 'CREDIT') return false;
  return (Number(item.amount) || 0) < 0;
}

// ── Proposal ──────────────────────────────────────────────────────────────────
// Given a queue item and the learned rules, return the suggested name, category,
// whether it needs a note, a confidence level, and the derived amount fields.
export function proposeForItem(item, learnedRules = []) {
  const raw = Number(item.amount) || 0;
  const isDebit = deriveIsDebit(item);
  const absAmount = Math.abs(raw);
  const signedAmount = isDebit ? -absAmount : absAmount;   // expense negative
  const type = isDebit ? 'expense' : 'income';
  const desc = item.description || item.merchant || '';
  const norm = normaliseDescriptor(desc);

  const base = { token: norm, isDebit, signedAmount, absAmount, type };

  // Learned rules win over seed rules (the user's own choices).
  for (const r of learnedRules) {
    if (r.token && norm.includes(r.token)) {
      return { ...base, name: r.name, categoryId: r.categoryId, promptDetail: false, confidence: 'high' };
    }
  }
  for (const r of SEED_RULES) {
    if (norm.includes(r.match)) {
      let name = r.name, categoryId = r.categoryId;
      if (r.amountRules) {
        const hit = r.amountRules.find(a => a.match === 'eq' && Math.abs(absAmount - a.value) < 0.005)
          || r.amountRules.find(a => a.match === 'default');
        if (hit) { name = hit.name ?? name; categoryId = hit.categoryId ?? categoryId; }
      }
      return { ...base, name, categoryId, promptDetail: !!r.promptDetail, confidence: 'high' };
    }
  }
  // No rule matched — best-effort name, must be reviewed.
  const guess = (item.merchant || '').trim() || titleCase(norm) || desc.slice(0, 24) || 'Unknown';
  return { ...base, name: guess, categoryId: 28, promptDetail: true, confidence: 'low' };
}

// ── Firestore IO ──────────────────────────────────────────────────────────────
function importQueueRef() {
  return collection(firestore, 'users', auth.currentUser.uid, 'importQueue');
}
function bankMetaRef() {
  return doc(firestore, 'users', auth.currentUser.uid, 'meta', 'bankConnection');
}

// Bank connection status. Each connected bank has its own meta doc
// ('bankConnection' = Lloyds, 'bankConnection_<bank>' = others). Returns the
// Lloyds doc's fields (which hold the shared import cutoff) plus a summary of
// every connection: needsReconsent if ANY bank's consent has expired (with
// their names in reconsentLabels), and the most recent lastSyncAt.
export async function getBankMeta() {
  if (!auth.currentUser) return null;
  try {
    const snap = await getDocs(query(collection(firestore, 'users', auth.currentUser.uid, 'meta')));
    const conns = snap.docs.filter(d => d.id === 'bankConnection' || d.id.startsWith('bankConnection_'))
      .map(d => ({ id: d.id, ...d.data() }));
    if (!conns.length) return null;
    const main = conns.find(c => c.id === 'bankConnection') || {};
    const expired = conns.filter(c => c.needsReconsent);
    const lastSyncAt = conns.map(c => c.lastSyncAt).filter(Boolean).sort().pop() || null;
    return {
      ...main,
      connections: conns.map(({ id, label, needsReconsent, lastSyncAt }) => ({ id, label: label || (id === 'bankConnection' ? 'Lloyds credit card' : id), needsReconsent: !!needsReconsent, lastSyncAt })),
      needsReconsent: expired.length > 0,
      reconsentLabels: expired.map(c => c.label || (c.id === 'bankConnection' ? 'Lloyds credit card' : c.id)),
      lastSyncAt,
    };
  } catch { return null; }
}

// Current-account items auto-skipped in the last `days` days (they're stored as
// ignored with an `autoSkip` reason), newest first — so the review screen can
// show what was skipped and why.
export async function recentAutoSkips(days = 14) {
  if (!auth.currentUser) return [];
  const since = new Date(Date.now() - days * 86400000).toISOString();
  try {
    const snap = await getDocs(query(importQueueRef(), where('status', '==', 'ignored')));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(r => r.autoSkip && (r.actionedAt || '') >= since)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  } catch { return []; }
}

// ── Current-account money the app already knows about ────────────────────────
// A current account carries a lot of money that's already in the budget in
// another form: paying off the credit card (whose spend is imported directly),
// moving money between your own accounts, salary and bills that are set up as
// recurring income/expenses, mortgage overpayments and logged transfers.
// Importing those would double count, so they're skipped automatically and only
// genuinely one-off current-account spend/income comes through for review.
async function loadKnownMoney() {
  const [recExp, recInc, overpay, transfers] = await Promise.all([
    db.recurringExpenses.toArray(), db.recurringIncome.toArray(),
    db.mortgageOverpayments.toArray(), db.accountTransfers.toArray(),
  ]);
  return { recExp, recInc, overpay, transfers };
}

const activeOn = (r, d) => r.isActive !== false && (!r.startDate || r.startDate <= d)
  && (!r.endDate || r.endDate === '4001-01-01' || r.endDate >= d);

// Words that say nothing about who a payment is to/from.
const GENERIC_WORDS = new Set(['direct','debit','bank','credit','payment','payments','bacs','ltd','limited','via','the','and','for','monthly','bill','bills','plc','faster','standing','order','ref','transfer','card','account','gocardless','uk']);
const nameWords = s => String(s || '').toLowerCase().replace(/[^a-z]+/g, ' ').split(' ')
  .filter(w => w.length >= 3 && !GENERIC_WORDS.has(w));
// A recurring item only explains a bank line if their names share a real word
// (e.g. "Water" and "AFFINITY WATER"). Matching on amount alone wrongly
// skipped a £15 charity donation as the £15 water bill.
function namesMatch(recurringDesc, bankDesc) {
  const bank = nameWords(bankDesc);
  return nameWords(recurringDesc).some(w => bank.some(b => b.includes(w) || w.includes(b)));
}

export function knownMoneyReason(item, known) {
  if (item.accountKind !== 'account') return null;   // card spend is always reviewed
  const amt = Math.abs(Number(item.amount) || 0);
  const isDebit = deriveIsDebit(item);
  const d = item.date || '';
  const desc = String(item.description || '') + ' ' + String(item.merchant || '');
  const near = (a, days) => a && d && Math.abs((new Date(a + 'T12:00:00') - new Date(d + 'T12:00:00')) / 86400000) <= days;
  const same = (x, tol = 0.01) => Math.abs((Number(x) || 0) - amt) <= tol;

  if (String(item.bankCategory || '').toUpperCase() === 'TRANSFER') return 'transfer between your accounts';
  if (isDebit && (/lloyds/i.test(desc) || /cre?di?t\s*card|card\s*(pmt|payment|repayment)/i.test(desc))) return 'credit card repayment';
  if (isDebit) {
    const r = known.recExp.find(r => activeOn(r, d) && namesMatch(r.description, desc) && (same(r.amount)
      || (r.isShared && same((Number(r.amount) || 0) * (r.sharePercent ?? 50) / 100))));
    if (r) return `recurring expense: ${r.description || ''}`.trim();
    if (known.overpay.some(o => same(o.myAmount) && near(o.date, 7))) return 'mortgage overpayment';
  } else {
    // Salary etc. can vary a little month to month: allow 2%.
    const r = known.recInc.find(r => activeOn(r, d) && namesMatch(r.description, desc) && same(r.amount, Math.max(0.01, Math.abs(Number(r.amount) || 0) * 0.02)));
    if (r) return `recurring income: ${r.description || ''}`.trim();
  }
  if (known.transfers.some(t => same(t.amount) && near(t.date, 3))) return 'logged transfer';
  return null;
}

// Set the go-live cutoff (transactions on/before this date are never imported).
export async function setImportCutoff(dateIso) {
  if (!auth.currentUser) return;
  await setDoc(bankMetaRef(), { importCutoffDate: dateIso }, { merge: true });
}

// Does a manually-entered transaction already look like this bank row? Same
// (rounded) amount within a day either side, not itself an imported row.
export async function findPossibleDuplicate(item) {
  const amt = Math.round(Math.abs(Number(item.amount) || 0) * 100);
  if (!amt || !item.date) return false;
  const d = item.date;
  const from = shiftDate(d, -1), to = shiftDate(d, 1);
  const near = await db.transactions.where('date').between(from, to, true, true).toArray();
  return near.some(t => t.source !== 'truelayer'
    && Math.round(Math.abs(Number(t.amount) || 0) * 100) === amt);
}

function shiftDate(iso, days) {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// How long a pending card charge can take to settle into its booked version.
const SETTLE_WINDOW_DAYS = 7;

function daysApart(a, b) {
  if (!a || !b) return Infinity;
  return Math.abs((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 86400000);
}

const pence = v => Math.round(Math.abs(Number(v) || 0) * 100);

// The date the BANK gave an imported record, for matching. The user may move
// a transaction's date (e.g. into last month), so `date` can't be trusted for
// this. New imports store `bankDate`; older ones fall back to when they were
// created (≈ when the pending charge was confirmed), then to `date`.
const bankDatesOf = r => [r.bankDate, r.createdAt ? String(r.createdAt).slice(0, 10) : null, r.date || r.startDate]
  .filter(Boolean);

// Find the imported PENDING record this booked row is the settlement of: same
// amount, still marked pending, and its BANK date up to a week before the booked
// row (a charge is authorised first, then settles; one day of slack allows for
// timestamp quirks) — regardless of any date the user has since given it. A
// fingerprint (amount + merchant) match is preferred, else amount alone,
// covering merchant text that drifts between pending and booked. Closest wins.
// Looks at single transactions and at distributions created from a pending import.
async function findPendingTwin(item) {
  const amt = pence(item.amount);
  if (!amt || !item.date) return null;
  const from = shiftDate(item.date, -SETTLE_WINDOW_DAYS), to = shiftDate(item.date, 1);
  const fp = fingerprintFor(item);
  const inWindow = r => bankDatesOf(r).some(d => d >= from && d <= to);
  const gap = r => Math.min(...bankDatesOf(r).map(d => daysApart(d, item.date)));
  const pick = list => {
    const ok = list.filter(inWindow).sort((a, b) => gap(a) - gap(b));
    return ok.find(r => r.bankFingerprint === fp) || ok[0] || null;
  };

  // Only imported transactions carry a bankFingerprint, so read those through
  // its index (a few hundred rows) rather than scanning every transaction —
  // the full scan made the review list take tens of seconds with ~20k rows.
  // Not by date: the user may have moved a pending charge's date anywhere.
  const txns = await db.transactions.where('bankFingerprint').above('')
    .filter(t => t.bankStatus === 'pending' && pence(t.amount) === amt).toArray();
  const t = pick(txns);
  if (t) return { table: 'transactions', row: t };

  const dists = await db.distributions.filter(d => d.bankStatus === 'pending' && pence(d.totalAmount) === amt).toArray();
  const d = pick(dists);
  if (d) return { table: 'distributions', row: d };
  return null;
}

// Is this booked row the settled version of an already-imported pending one?
export async function hasPendingTwin(item) {
  return !!(await findPendingTwin(item));
}

export async function fetchPending() {
  if (!auth.currentUser) return [];
  const snap = await getDocs(query(importQueueRef(), where('status', '==', 'pending')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

// The go-live cutoff: transactions on/before it are never offered.
export function cutoffFrom(meta) {
  return meta?.importCutoffDate || (meta?.connectedAt ? String(meta.connectedAt).slice(0, 10) : null);
}

// Pending rows that are actually reviewable (after the cutoff). This is the
// single source of truth for the badge, the review screen and auto-accept, so
// they can never disagree about what's outstanding.
// The review list is asked for by several things at once (Balance stack, the
// background auto-accept pass, the Settings badge). Share one in-flight fetch so
// they don't each repeat the Firestore reads and matching work.
let reviewableInFlight = null;
export function fetchReviewable() {
  if (!auth.currentUser) return fetchReviewableUncached();   // don't share a signed-out (empty) result
  if (!reviewableInFlight) reviewableInFlight = fetchReviewableUncached().finally(() => { reviewableInFlight = null; });
  // Re-check rows actioned while a shared fetch was already running.
  return reviewableInFlight.then(r => ({ ...r, items: r.items.filter(i => !actionedIds.has(String(i.id))) }));
}

async function fetchReviewableUncached() {
  const [meta, fetched, ignoreRules, learned] = await Promise.all([
    getBankMeta(), fetchPending(), loadIgnoreRules(), loadLearnedRules(),
  ]);
  // Drop anything already confirmed/ignored in this session, even if Firestore
  // hasn't caught up yet.
  const pending = fetched.filter(i => !actionedIds.has(String(i.id)));
  const cutoff = cutoffFrom(meta);
  const afterCutoff = cutoff ? pending.filter(i => (i.date || '') > cutoff) : pending;

  // Auto-settle duplicates: a booked row that is the settled version of an
  // already-imported PENDING transaction (same amount + date, previously
  // pending) is reconciled in place and never shown — regardless of the
  // auto-accept setting or the merchant being "needs detail".
  const settled = new Set();
  for (const it of afterCutoff) {
    if ((it.bankStatus || 'booked') === 'booked' && await hasPendingTwin(it)) {
      await confirmImport(it, proposeForItem(it, learned)); // reconcile branch
      settled.add(it.id);
    }
  }

  let items = afterCutoff.filter(i => !settled.has(i.id));
  if (ignoreRules.length) {
    items = items.filter(i => {
      return !ignoreRules.some(r => ignoreRuleMatches(r, i));
    });
  }
  // Current-account items the budget already knows about (card repayments,
  // own-account transfers, recurring bills/income, overpayments): auto-ignore,
  // recording why, so they never need reviewing.
  let autoSkipped = 0;
  if (items.some(i => i.accountKind === 'account')) {
    const known = await loadKnownMoney();
    items = items.filter(i => {
      const why = knownMoneyReason(i, known);
      if (!why) return true;
      markImport(i.id, 'ignored', { autoSkip: why });
      autoSkipped++;
      return false;
    });
  }
  // `hidden` reflects only pre-cutoff rows (used for the "older transactions
  // hidden" note); ignored/settled rows are silently dropped.
  return { meta, cutoff, items, autoSkipped, hidden: pending.length - afterCutoff.length };
}

// Mark a queue row as imported (used when a distribution is created from an
// import, which bypasses confirmImport).
export async function markImported(id, importedTxId) {
  await markImport(id, 'imported', importedTxId != null ? { importedTxId } : {});
}

// Ask the secure trigger (Cloudflare Worker) to run the bank pull now. The
// Worker verifies this user's Firebase login before touching GitHub, so no
// secret ever lives in the app.
export async function requestBankPullNow() {
  const url = await getSetting('bankPullUrl');
  if (!url) throw new Error('No pull endpoint set');
  if (!auth.currentUser) throw new Error('Not signed in');
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${idToken}` } });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return true;
}

// After requestBankPullNow(): wait for the GitHub job to finish. Each bank's
// meta doc gets a fresh lastSyncAt when its sync completes, so poll until every
// connection that isn't awaiting re-consent has synced since `startIso` (or a
// bank newly needs re-consent, or we time out). Then return the queue rows the
// job created since `startIso`.
export async function waitForBankPull(startIso, { timeoutMs = 240000, intervalMs = 8000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let meta = null, finished = false;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, intervalMs));
    meta = await getBankMeta();
    const conns = (meta && meta.connections) || [];
    const live = conns.filter(c => !c.needsReconsent);
    if (conns.length && live.every(c => c.lastSyncAt && c.lastSyncAt > startIso)) { finished = true; break; }
    if (meta && meta.needsReconsent && live.every(c => c.lastSyncAt && c.lastSyncAt > startIso)) { finished = true; break; }
  }
  let created = [];
  if (finished && auth.currentUser) {
    try {
      const snap = await getDocs(query(importQueueRef(), where('createdAt', '>=', startIso)));
      created = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (e) { console.warn('new-row check failed', e?.message); }
  }
  return { finished, created, meta };
}

// Queue rows actioned in this app session (confirmed/ignored). Remembered
// locally so the review lists drop them straight away, even before Firestore
// has written the new status.
const actionedIds = new Set();

// Mark a queue row as actioned. Recorded locally at once; the Firestore write
// is not awaited, because its promise only settles when the server
// acknowledges it — on a patchy phone connection that stalled Confirm/Ignore
// for a long time, leaving the screen unchanged. Firestore keeps the write and
// sends it when it can.
async function markImport(id, status, extra = {}) {
  actionedIds.add(String(id));
  if (!auth.currentUser) return;
  setDoc(doc(firestore, 'users', auth.currentUser.uid, 'importQueue', String(id)),
    { status, actionedAt: new Date().toISOString(), ...extra }, { merge: true })
    .catch(e => console.warn('importQueue status write failed', id, e?.message));
}

// ── Learned rules ─────────────────────────────────────────────────────────────
export async function loadLearnedRules() {
  try { return (await db.merchantRules.toArray()).filter(r => !r.ignore); } catch { return []; }
}

export async function loadIgnoreRules() {
  try { return (await db.merchantRules.toArray()).filter(r => r.ignore); } catch { return []; }
}

// Remember a merchant to always auto-ignore (future charges never surface).
// Default tolerance for an amount-limited ignore rule: regular payments such as
// a monthly share of the bills vary a little month to month.
export const IGNORE_AMOUNT_TOLERANCE_PCT = 10;

// Does an ignore rule cover this queue item? Merchant must match; if the rule is
// limited to an amount, the item must be within its tolerance.
export function ignoreRuleMatches(r, item) {
  if (!r.token) return false;
  const norm = normaliseDescriptor(item.merchant || item.description || '');
  if (!norm.includes(r.token)) return false;
  if (r.amount == null) return true;
  const amt = Math.abs(Number(item.amount) || 0);
  const tol = Math.abs(r.amount) * (r.tolerancePct ?? IGNORE_AMOUNT_TOLERANCE_PCT) / 100;
  return Math.abs(amt - Math.abs(r.amount)) <= tol + 0.005;
}

// Always ignore a merchant. With `amount`, only payments of about that amount
// (± tolerance) are ignored — e.g. Rich's monthly bills payment — and other
// amounts from them still come through. These are stored as their own rows so
// the merchant's learned name/category is kept for everything else.
export async function addIgnoreRule(token, label, amount = null) {
  if (!token) return;
  if (amount != null) {
    const id = await db.merchantRules.add({ token, ignore: true, amount: Math.abs(amount),
      tolerancePct: IGNORE_AMOUNT_TOLERANCE_PCT, name: label || '', createdAt: new Date().toISOString() });
    queueWrite('merchantRules', id).catch(() => {});
    return;
  }
  const existing = await db.merchantRules.where('token').equals(token).filter(r => r.amount == null).first();
  if (existing) {
    await db.merchantRules.update(existing.id, { ignore: true, name: label || existing.name });
    queueWrite('merchantRules', existing.id).catch(() => {});
  } else {
    const id = await db.merchantRules.add({ token, ignore: true, name: label || '', createdAt: new Date().toISOString() });
    queueWrite('merchantRules', id).catch(() => {});
  }
}

// Stop an ignore rule. An amount-limited rule is its own row, so it's deleted;
// a merchant-wide rule may share its row with a learned name/category, so it's
// just switched off (deleted only if it holds nothing else).
export async function removeIgnoreRule(id) {
  const r = await db.merchantRules.get(id);
  if (!r) return;
  if (r.amount == null && r.categoryId != null) {
    await db.merchantRules.update(id, { ignore: false });
    queueWrite('merchantRules', id).catch(() => {});
  } else {
    await db.merchantRules.delete(id);
    queueDelete('merchantRules', id).catch(() => {});
  }
}

export async function upsertLearnedRule(token, { name, categoryId }) {
  if (!token) return;
  // Skip amount-limited ignore rows: they're separate from the learned rule.
  const existing = await db.merchantRules.where('token').equals(token).filter(r => r.amount == null).first();
  if (existing) {
    await db.merchantRules.update(existing.id, { name, categoryId, hits: (existing.hits || 0) + 1 });
    queueWrite('merchantRules', existing.id).catch(() => {});
  } else {
    const id = await db.merchantRules.add({ token, name, categoryId, hits: 1, createdAt: new Date().toISOString() });
    queueWrite('merchantRules', id).catch(() => {});
  }
}

// Amount + cleaned-merchant fingerprint, used to reconcile a pending import with
// its later booked version (and to catch same-status duplicates). Prefer the
// tidier merchant_name; fall back to the raw descriptor.
export function fingerprintFor(item) {
  const pence = Math.round(Math.abs(Number(item.amount) || 0) * 100);
  const tok = normaliseDescriptor(item.merchant || item.description || '')
    .split(' ').filter(Boolean).slice(0, 2).join(' ');
  return `${pence}:${tok}`;
}

// ── Creating the transaction ──────────────────────────────────────────────────
// Idempotent and pending-aware:
//   • same bank id already imported                          -> skip
//   • booked row settles an imported pending (≤ 7 days)      -> upgrade in place
//   • pending row = same merchant/amount/day already logged  -> skip (re-seen)
//   • anything else (incl. a 2nd same-amount pending)        -> new transaction
export async function confirmImport(item, { name, categoryId, note, type, date }) {
  const raw = Number(item.amount) || 0;
  // Honour an explicit cost/income override from the review card; otherwise
  // classify from the bank's transaction type.
  const isDebit = type ? (type === 'expense') : deriveIsDebit(item);
  const signedAmount = isDebit ? -Math.abs(raw) : Math.abs(raw);
  const bankStatus = item.bankStatus || 'booked';
  const bankId = item.bankTransactionId ? String(item.bankTransactionId) : null;
  const fp = fingerprintFor(item);
  const now = new Date().toISOString();

  if (bankId) {
    const byId = await db.transactions.where('bankTransactionId').equals(bankId).count();
    if (byId > 0) { await markImport(item.id, 'imported', { note: 'already existed' }); return null; }
  }

  if (bankStatus === 'booked') {
    // A booked charge that settles a pending one we already imported (same
    // amount, pending dated up to a week earlier) is the SAME spend: upgrade
    // that record in place rather than creating a second one.
    const twin = await findPendingTwin(item);
    if (twin?.table === 'transactions') {
      const pendingMatch = twin.row;
      // Keep the user's category and note, and the EARLIER date — the pending
      // row carries the day the spend was made; the booked date is often the
      // later day it settled.
      // If the user moved the date (it differs from the bank's), keep theirs.
      const userMoved = pendingMatch.bankDate && pendingMatch.date !== pendingMatch.bankDate;
      const spendDate = userMoved ? pendingMatch.date
        : ([pendingMatch.date, spendDateFor(item)].filter(Boolean).sort()[0] || item.date);
      await db.transactions.update(pendingMatch.id, {
        amount: signedAmount, date: spendDate, bankTransactionId: bankId,
        bankFingerprint: fp, bankStatus: 'booked', updatedAt: now,
      });
      queueWrite('transactions', pendingMatch.id).catch(() => {});
      await markImport(item.id, 'imported', { importedTxId: pendingMatch.id, reconciled: true });
      return pendingMatch.id;
    }
    if (twin?.table === 'distributions') {
      // The pending charge was spread as a big expense — just mark it settled.
      await db.distributions.update(twin.row.id, { bankTransactionId: bankId, bankStatus: 'booked' });
      queueWrite('distributions', twin.row.id).catch(() => {});
      await markImport(item.id, 'imported', { reconciled: true, distributionId: twin.row.id });
      return null;
    }
    // No pending twin: a distinct booked charge (re-seen booked rows are already
    // caught by the bank-id check above), so fall through and create it.
  } else {
    // A PENDING charge is a new spend unless it's literally the same charge seen
    // again (same merchant, same amount, same day — e.g. re-fetched under a new
    // id). A second pending charge on another day, even for an identical amount,
    // is a genuine second spend and must come through.
    const seenDates = [item.date, spendDateFor(item)];
    const sameCharge = fp ? (await db.transactions.where('bankFingerprint').equals(fp).toArray())
      .some(t => seenDates.includes(t.date) || (t.bankDate && seenDates.includes(t.bankDate))) : false;
    if (sameCharge) {
      await markImport(item.id, 'imported', { note: 'same pending charge re-seen' });
      return null;
    }
  }

  const txn = {
    date: date || spendDateFor(item), amount: signedAmount, categoryId,
    note: (note != null ? note : name || '').trim(),
    type: isDebit ? 'expense' : 'income', distributionId: null,
    bankTransactionId: bankId, bankFingerprint: fp, bankStatus, source: 'truelayer',
    bankDate: item.date,   // the bank's own date, kept for matching even if `date` is moved
    createdAt: now, updatedAt: now, syncStatus: 'pending',
  };
  const txId = await db.transactions.add(txn);
  queueWrite('transactions', txId).catch(() => {});
  await markImport(item.id, 'imported', { importedTxId: txId });
  return txId;
}

export async function ignoreImport(id) {
  await markImport(id, 'ignored');
}

// ── Auto-accept pass ──────────────────────────────────────────────────────────
// Import every fully-known item (high confidence, no note needed) automatically.
// Returns the number accepted. Items needing review are left in the queue.
export async function processAutoAccepts(pending, learnedRules, cutoff = null) {
  let accepted = 0;
  for (const item of pending) {
    if (cutoff && item.date && item.date <= cutoff) continue;   // pre go-live
    const p = proposeForItem(item, learnedRules);
    if (p.confidence !== 'high' || p.promptDetail) continue;     // needs review
    if (await findPossibleDuplicate(item)) continue;             // looks manual
    await confirmImport(item, { name: p.name, categoryId: p.categoryId });
    accepted++;
  }
  return accepted;
}

export async function isAutoAcceptOn() {
  return (await getSetting('bankAutoAccept')) === true;
}
