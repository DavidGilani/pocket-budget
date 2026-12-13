// One-time (and every-90-days) bank connect step.
//
// Takes a fresh TrueLayer authorization CODE (from the browser consent flow,
// read out of the redirect URL) and exchanges it for a long-lived refresh
// token, which is stored privately in Firestore. After this runs, the nightly
// sync can fetch transactions on its own until the ~90-day consent expires.
//
// Triggered manually from the GitHub Actions "Bank connect" workflow, which
// passes the code as the CODE env var.

import { tokenRequest, userRef, TL, CONNECTIONS } from './lib.mjs';

// Which bank this consent is for (the workflow's "bank" choice).
const bankKey = (process.env.BANK || 'lloyds').toLowerCase();
const CONN = CONNECTIONS[bankKey];
if (!CONN) { console.error(`Unknown bank "${bankKey}". Use one of: ${Object.keys(CONNECTIONS).join(', ')}`); process.exit(1); }

const code = (process.env.CODE || '').trim();
if (!code) { console.error('No CODE provided.'); process.exit(1); }

const redirectUri = process.env.TL_REDIRECT_URI || 'https://console.truelayer.com/redirect-page';

const tok = await tokenRequest({
  grant_type: 'authorization_code',
  redirect_uri: redirectUri,
  code,
});

if (!tok.refresh_token) {
  throw new Error('Exchange succeeded but no refresh_token was returned (was "offline_access" in the auth scope?).');
}

// Only import transactions dated AFTER the cutoff, so nothing already logged
// manually before go-live gets duplicated. Set once, on first connect, and
// preserved across later reconnects (don't move the cutoff backwards/forwards
// under the user).
const connRef = userRef().collection('meta').doc(CONN.doc);
const existing = await connRef.get();
const cutoff = existing.exists && existing.data().importCutoffDate
  ? existing.data().importCutoffDate
  : new Date().toISOString().slice(0, 10);

await connRef.set({
  refreshToken: tok.refresh_token,
  env: TL.env,
  bank: bankKey,
  label: CONN.label,
  connectedAt: new Date().toISOString(),
  importCutoffDate: cutoff,
  needsReconsent: false,
  lastError: null,
}, { merge: true });

console.log(`${CONN.label} connected (${TL.env}). Refresh token stored securely in Firestore. Importing from ${cutoff}.`);
console.log('You can now run "Bank sync" to pull transactions.');
