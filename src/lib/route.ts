import { useEffect, useRef } from 'react';
import type { View } from './store';

/**
 * The address bar as part of the state: which view is open, and which game the analysis board holds.
 * Everything sits in the hash (`#/db`, `#/game/42`) because the app is built with `base: './'` and
 * runs under any sub-path on hosts that serve no rewrites (GitHub Pages); a path would 404 on reload.
 */
export interface Route {
  view: View;
  gameId?: number;
  /** The player whose dossier is open; without one the players view shows its index. */
  player?: string;
}

const VIEWS: View[] = ['home', 'db', 'analysis', 'repertoire', 'training', 'notes', 'tournaments', 'players', 'stats', 'settings'];

/** `#/db`, `#/game/42`, `#/player/Carlsen,%20Magnus` → route; an empty or unknown hash → null. */
export function parseRoute(hash: string): Route | null {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (!parts.length) return null;
  if (parts[0] === 'game') {
    const id = parseInt(parts[1] ?? '', 10);
    return Number.isInteger(id) && id > 0 ? { view: 'analysis', gameId: id } : null;
  }
  if (parts[0] === 'player') {
    let name = '';
    try { name = decodeURIComponent(parts.slice(1).join('/')); } catch { name = ''; }
    return { view: 'players', player: name.trim() || undefined };
  }
  const view = VIEWS.find(v => v === parts[0]);
  return view ? { view } : null;
}

export const routeHash = (r: Route) =>
  r.gameId != null ? `#/game/${r.gameId}` : r.player ? `#/player/${encodeURIComponent(r.player)}` : `#/${r.view}`;

/** Writes the route into the address bar. The same address is never stacked twice. */
export function writeRoute(r: Route, replace = false) {
  const hash = routeHash(r);
  const entry = { route: hash };
  const url = location.pathname + location.search + hash;
  if (replace || location.hash === hash) history.replaceState(entry, '', url);
  else history.pushState(entry, '', url);
}

export function onRoute(cb: (r: Route | null) => void) {
  window.addEventListener('popstate', () => cb(parseRoute(location.hash)));
}

// ---------- Back closes an overlay ----------
// One spare history entry stands in for every open overlay: going back pops that entry, which closes
// the topmost overlay instead of leaving the view – the behaviour a phone's back gesture is expected
// to have. The entry is added and taken away in a microtask, so an overlay that opens in the same
// render in which another one closes (a dialog out of a sheet) keeps it instead of flickering.
const overlays: { close: () => void }[] = [];
let guard = false; // our entry is on the stack
let dropping = false; // we are taking it off ourselves; the popstate it causes is not the user's
let pending = false;
let wired = false;
let waiters: (() => void)[] = []; // see overlaysClosed()
const release = () => { const w = waiters; waiters = []; w.forEach(f => f()); };

function syncGuard() {
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    if (overlays.length && !guard) {
      history.pushState({ ...history.state, overlay: true }, '');
      guard = true;
    } else if (!overlays.length && guard) {
      guard = false;
      // Only when our entry is still the current one. Something navigated on top of it (a view
      // picked from an open sheet) leaves it buried, where it holds exactly the address going back
      // should lead to anyway – taking it off there would undo that navigation.
      if (history.state?.overlay) { dropping = true; history.back(); }
    }
    if (!dropping) release();
  });
}

/**
 * Settles once a closed overlay's spare entry is off the history. Taking it off is a `history.back()`,
 * which lands only later; an address written before that would be the one it goes back from, and the
 * view would jump back to where the overlay was opened. So an action that closes a dialog and then
 * navigates waits for this first – after one task, so that the dialog's own cleanup has run.
 */
export async function overlaysClosed(): Promise<void> {
  await new Promise(r => setTimeout(r));
  if (!dropping && !pending) return;
  await new Promise<void>(r => {
    waiters.push(r);
    setTimeout(r, 1000); // should the browser never report the step back
  });
}

function onOverlayPop() {
  if (dropping) { dropping = false; release(); return; }
  if (!guard) return; // a real route change – the store's handler deals with it
  guard = false;
  overlays[overlays.length - 1]?.close();
  syncGuard(); // a nested overlay is still open and gets an entry of its own
}

/**
 * While `open`, the back gesture (or the browser's back button) closes this overlay rather than
 * leaving the view. Closing it from inside the app takes the extra entry off again.
 */
export function useBackClose(open: boolean, close: () => void) {
  const fn = useRef(close);
  fn.current = close;
  useEffect(() => {
    if (!open) return;
    if (!wired) { wired = true; window.addEventListener('popstate', onOverlayPop); }
    const entry = { close: () => fn.current() };
    overlays.push(entry);
    syncGuard();
    return () => {
      const i = overlays.indexOf(entry);
      if (i >= 0) overlays.splice(i, 1);
      syncGuard();
    };
  }, [open]);
}
