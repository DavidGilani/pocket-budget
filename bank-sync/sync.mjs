// Scheduled sync: for each connected bank, refresh -> fetch transactions ->
// queue for review.
//
// For every bank connection (see CONNECTIONS in lib.mjs) that has been set up,
// reads its stored refresh token, gets a fresh access token, pulls booked and
// pending transactions for every card AND every current/savings account on
// that consent, and writes any not-seen-before ones into
// users/<uid>/importQueue with status 'pending'. The app then shows those for
// review (auto-skipping money it already knows about) and, on confirm, turns
// them into real transactions.
//
// Each connection is independent: its own 90-day consent, go-live cutoff and
// error state. One bank failing (e.g. consent expired) never stops the other
// from syncing; the run is marked failed at the end if any connection failed.
//
// Privacy: only counts are logged, never transaction contents. Deduplication is
// by the bank's stable transaction id (the Firestore doc id), and we use
// create() so a row the app has already actioned is never overwritten.

import { tokenRequest, userRef, TL, CONNECTIONS } from './lib.mjs';

const ref = userRef();
const queue = ref.collection('importQueue');

// A light fingerprint (amount + first words of the descriptor) used to give
// pending rows a stable id and to match a pending row to its booked version.
function fingerprint(t) {
  const pence = Math.round(Math.abs(Number(t.amount) || 0) * 100);
  const tok = (t.description || t.merchant_name || '')
    .toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 2).join(' ');
  return `${pence}:${tok}`;
}

async function syncConnection(bankKey, CONN) {
  const connDoc = ref.collection('meta').doc(CONN.doc);
  const conn = await connDoc.get();
  if (!conn.exists || !conn.data().refreshToken) return null; // not set up

  // 1. Refresh -> access token. TrueLayer may rotate the refresh token; persist
  // it. An expired consent (~every 90 days) shows up here as "invalid_grant":
  // flag it so the app tells the user to reconnect.
  let tok;
  try {
    tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: conn.data().refreshToken });
  } catch (e) {
    if (/invalid_grant/i.test(String(e.message))) {
      await connDoc.set({ needsReconsent: true, lastError: 'invalid_grant', lastErrorAt: new Date().toISOString() }, { merge: true });
      throw new Error(`${CONN.label}: consent has expired — reconnect via the "Bank connect" workflow.`);
    }
    throw e;
  }
  const accessToken = tok.access_token;
  if (tok.refresh_token && tok.refresh_token !== conn.data().refreshToken) {
    await connDoc.set({ refreshToken: tok.refresh_token }, { merge: true });
  }

  async function api(path) {
    const res = await fetch(`${TL.apiBase}${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 401 || res.status === 403) {
      await connDoc.set({ needsReconsent: true, lastError: res.status, lastErrorAt: new Date().toISOString() }, { merge: true });
      throw new Error(`Access denied (${res.status}). Consent likely expired — reconnect the bank.`);
    }
    if (!res.ok) throw new Error(`GET ${path} failed: ${res.status}`);
    return res.json();
  }
  // Like api(), but a plain "not available on this consent" is just empty (a
  // card-only consent has no accounts and vice versa). Consent failures still throw.
  async function optional(path) {
    try { return (await api(path)).results || []; }
    catch (e) { if (String(e.message).includes('Consent')) throw e; console.log(`${CONN.label}: ${path} unavailable (${e.message})`); return []; }
  }

  // Go-live cutoff for THIS connection: import only transactions dated after
  // it, so nothing logged manually before this bank was connected is re-created.
  const cutoff = conn.data().importCutoffDate
    || (conn.data().connectedAt ? conn.data().connectedAt.slice(0, 10) : '0000-00-00');

  const dayIso = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const txFrom = dayIso(-60), txTo = dayIso(14);

  let seen = 0, queued = 0, skippedPreCutoff = 0, pendingQueued = 0;
  // Booked charges as {fingerprint, date}. A pending is only the same charge as
  // a booked one if they share a fingerprint AND the booked one is dated on or
  // after the pending (authorised, then settles) within a week.
  const bookedTwins = [];
  const bookedTwinNear = (fp, date) => !!date && bookedTwins.some(b => {
    if (b.fp !== fp || !b.date) return false;
    const diff = (new Date(b.date + 'T12:00:00') - new Date(date + 'T12:00:00')) / 86400000;
    return diff >= -1 && diff <= 7;
  });

  async function queueOne(t, acct, kind, bankStatus) {
    const txDate = (t.timestamp || '').slice(0, 10);
    if (txDate && txDate <= cutoff) { skippedPreCutoff++; return; }
    const stableId = t.transaction_id || t.normalised_provider_transaction_id;
    // Pending rows without a stable id are keyed by fingerprint + date, so two
    // separate charges (same shop/amount, different days) don't collide.
    const baseId = bankStatus === 'pending'
      ? `p_${stableId || (fingerprint(t) + '_' + txDate)}`
      : (stableId ? String(stableId) : '');
    if (!baseId || baseId === 'p_') return;
    seen++;
    try {
      await queue.doc(CONN.idPrefix + baseId).create({
        bankTransactionId: stableId ? CONN.idPrefix + String(stableId) : null,
        bankStatus,                                  // 'booked' or 'pending'
        fingerprint: fingerprint(t),
        date: txDate,
        amount: typeof t.amount === 'number' ? t.amount : Number(t.amount) || 0,
        currency: t.currency || 'GBP',
        description: t.description || '',
        merchant: t.merchant_name || '',
        bankType: t.transaction_type || '',          // DEBIT / CREDIT
        bankCategory: t.transaction_category || '',   // e.g. PURCHASE, TRANSFER, DIRECT_DEBIT
        cardId: acct.account_id,
        connection: bankKey,                         // which bank connection
        accountKind: kind,                           // 'card' or 'account'
        accountLabel: CONN.label,
        source: 'truelayer',
        status: 'pending',                           // review status (not bank status)
        createdAt: new Date().toISOString(),
      });
      queued++;
      if (bankStatus === 'pending') pendingQueued++;
    } catch (e) {
      if (!(e && (e.code === 6 || String(e.message).includes('ALREADY_EXISTS')))) throw e;
    }
  }

  // 2. Everything on this consent: credit cards, then current/savings accounts.
  const sources = [
    ...(await optional('/data/v1/cards')).map(a => ({ acct: a, kind: 'card', base: `/data/v1/cards/${a.account_id}` })),
    ...(await optional('/data/v1/accounts')).map(a => ({ acct: a, kind: 'account', base: `/data/v1/accounts/${a.account_id}` })),
  ];

  // 3. Transactions per source -> import queue (booked, then pending).
  for (const { acct, kind, base } of sources) {
    // Ask for an explicit window that runs a fortnight into the future: with no
    // `to`, the API stops at "now", and Nationwide dates weekend credits on the
    // next working day, so those were silently left out until that day.
    const booked = (await api(`${base}/transactions?from=${txFrom}&to=${txTo}`)).results || [];
    for (const t of booked) bookedTwins.push({ fp: fingerprint(t), date: (t.timestamp || '').slice(0, 10) });
    for (const t of booked) await queueOne(t, acct, kind, 'booked');
    // Pending gives near-real-time visibility; not every provider exposes it.
    for (const t of await optional(`${base}/transactions/pending`)) {
      if (bookedTwinNear(fingerprint(t), (t.timestamp || '').slice(0, 10))) continue; // already settled
      await queueOne(t, acct, kind, 'pending');
    }
  }

  // Housekeeping on this connection's still-unreviewed rows (rows from before
  // multi-bank support have no `connection` and belong to Lloyds):
  //  • drop a pending row whose charge has now settled into a booked one;
  //  • drop anything dated on/before the cutoff.
  let supersededPending = 0, cleaned = 0;
  const rows = await queue.where('status', '==', 'pending').get();
  for (const d of rows.docs) {
    const data = d.data();
    if ((data.connection || 'lloyds') !== bankKey) continue;
    if (data.bankStatus === 'pending' && bookedTwinNear(data.fingerprint, data.date)) { await d.ref.delete(); supersededPending++; continue; }
    if (data.date && data.date <= cutoff) { await d.ref.delete(); cleaned++; }
  }

  await connDoc.set({ lastSyncAt: new Date().toISOString(), needsReconsent: false, lastError: null }, { merge: true });
  return `${CONN.label}: ${sources.length} account(s); seen ${seen}; newly queued ${queued} (pending ${pendingQueued}); skipped pre-cutoff ${skippedPreCutoff}; cleaned ${cleaned}; superseded pending ${supersededPending}.`;
}

let failures = 0, ran = 0;
for (const [bankKey, CONN] of Object.entries(CONNECTIONS)) {
  try {
    const summary = await syncConnection(bankKey, CONN);
    if (summary) { ran++; console.log(summary); }
  } catch (e) {
    failures++;
    console.error(`${CONN.label}: sync failed — ${e.message}`);
  }
}
if (!ran && !failures) { console.error('No bank connections found. Run "Bank connect" first.'); process.exit(1); }
console.log(`Sync complete (${TL.env}).`);
if (failures) process.exit(1);
