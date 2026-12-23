const store = window.__fsStore || (window.__fsStore = new Map());
export function initializeFirestore() { return {}; }
export function persistentLocalCache() { return {}; }
export function collection(_db, ...segs) { return { path: segs.join('/') }; }
export function doc(_db, ...segs) { return { path: segs.join('/'), id: segs[segs.length - 1] }; }
export function query(col, ...conds) { return { ...col, conds }; }
export function where(f, op, v) { return { f, op, v }; }
export async function getDocs(q) {
  const prefix = q.path + '/'; const docs = [];
  for (const [k, v] of store) {
    if (!k.startsWith(prefix)) continue;
    const rest = k.slice(prefix.length); if (rest.includes('/')) continue;
    if ((q.conds || []).some(c => c.op === '==' && v[c.f] !== c.v)) continue;
    if ((q.conds || []).some(c => c.op === '>' && typeof v[c.f] === 'number' && !(v[c.f] > c.v))) continue;
    docs.push({ id: rest, data: () => ({ ...v }) });
  }
  // window.__fsOffline simulates no connection: Firestore answers from its cache.
  if (window.__fsOffline) return { docs: [], empty: true, size: 0, metadata: { fromCache: true } };
  return { docs, empty: docs.length === 0, size: docs.length, metadata: { fromCache: false } };
}
export async function getDoc(r) { const v = store.get(r.path); return { exists: () => !!v, data: () => v }; }
// window.__fsHang simulates a slow/offline connection: writes never acknowledge.
export function setDoc(r, data, opts) { if (window.__fsHang) return new Promise(() => {}); const prev = store.get(r.path) || {}; store.set(r.path, opts?.merge ? { ...prev, ...data } : { ...data }); return Promise.resolve(); }
export async function deleteDoc(r) { store.delete(r.path); }
export function writeBatch() { return { set() {}, delete() {}, commit: async () => {} }; }
export function serverTimestamp() { return null; }
export const Timestamp = { fromMillis: m => m };
export async function getCountFromServer() { return { data: () => ({ count: 0 }) }; }
