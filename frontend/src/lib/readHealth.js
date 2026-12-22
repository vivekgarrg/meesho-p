/**
 * Which of the open page's reads failed (server error, or no connection). Every
 * request passes through lib/authFetch.js, which reports here, so no page can
 * show "0" or "nothing yet" for something that never loaded without
 * shell/LoadNotice.jsx saying so. A read that then succeeds is taken off.
 */
let failed = new Map(); // address without its query → the page that asked
const listeners = new Set();
const set = (next) => { failed = next; listeners.forEach((f) => f()); };

// Not part of what a page shows: the shell's own background checks.
const QUIET = [/\/login-state\//, /\/nav-visibility\//];

export function reportRead(url, page, ok) {
  const key = String(url).split("?")[0];
  if (ok ? !failed.has(key) : QUIET.some((q) => q.test(key))) return;
  const next = new Map(failed);
  if (ok) next.delete(key); else next.set(key, page);
  set(next);
}

export const clearFailedReads = () => { if (failed.size) set(new Map()); };
export const failedReads = () => failed;
export const watchReads = (f) => { listeners.add(f); return () => listeners.delete(f); };
