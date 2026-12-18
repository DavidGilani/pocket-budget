const user = { uid: 'u1', email: 'test@example.com', getIdToken: async () => 'tok' };
const auth = { currentUser: user };
export function getAuth() { return auth; }
export class GoogleAuthProvider {}
export async function signInWithPopup() {}
export async function signInWithRedirect() {}
export async function getRedirectResult() { return null; }
export async function signOut() {}
export function onAuthStateChanged(_a, cb) { setTimeout(() => cb(user), 0); return () => {}; }
