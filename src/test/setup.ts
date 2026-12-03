// Test environment: jsdom plus an in-memory IndexedDB, so the Dexie database (`caissa`) works as in the browser.
import 'fake-indexeddb/auto';
import { afterEach } from 'vitest';

afterEach(() => {
  localStorage.clear();
});

// Browser APIs jsdom does not provide. `matchMedia` answers max-width queries as narrow while a test sets
// `window.__narrow`, so the phone layout can be tested.
if (!window.matchMedia) {
  window.matchMedia = (query: string) => {
    const narrow = !!(window as any).__narrow && /max-width/.test(query);
    return {
      matches: narrow, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
      dispatchEvent: () => false,
    } as MediaQueryList;
  };
}
if (!('ResizeObserver' in window)) {
  (window as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.scrollTo || /not implemented/i.test(String(window.scrollTo))) window.scrollTo = () => {};
Element.prototype.scrollIntoView ??= function () {};
URL.createObjectURL ??= () => 'blob:test';
URL.revokeObjectURL ??= () => {};
