// Makes the page cross-origin isolated so the multi-threaded engine can run (see engine.ts).
// A host that sends COOP/COEP itself (the dev server, see vite.config.ts) needs nothing here.
// Elsewhere the service worker public/coi-sw.js adds the headers; it only takes effect for
// documents loaded through it, so the very first visit reloads once. A browser where even
// that does not help is remembered and left alone – the engine then runs single-threaded.

const FAILED_KEY = 'caissa.coiFailed';
const RELOAD_KEY = 'caissa.coiReload'; // sessionStorage: the reload has been tried in this tab
const READY_TIMEOUT = 3000;

export interface IsolationEnv {
  isolated: boolean;
  secure: boolean;
  sw?: ServiceWorkerContainer;
  local: Pick<Storage, 'getItem' | 'setItem'>;
  session: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  reload: () => void;
}

function browserEnv(): IsolationEnv {
  return {
    isolated: globalThis.crossOriginIsolated === true,
    secure: globalThis.isSecureContext === true,
    sw: typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
    local: localStorage,
    session: sessionStorage,
    reload: () => location.reload(),
  };
}

/** Resolves true when the page is about to reload – the app should not start then. */
export async function ensureIsolation(env: IsolationEnv = browserEnv()): Promise<boolean> {
  try {
    if (env.isolated) { env.session.removeItem(RELOAD_KEY); return false; }
    if (!env.secure || !env.sw || env.local.getItem(FAILED_KEY)) return false;
    if (env.session.getItem(RELOAD_KEY)) {
      // Reloaded through the worker and still not isolated: this browser cannot be helped.
      env.local.setItem(FAILED_KEY, '1');
      env.session.removeItem(RELOAD_KEY);
      return false;
    }
    await env.sw.register('./coi-sw.js', { scope: './' });
    const ready = await Promise.race([
      env.sw.ready.then(() => true),
      new Promise<boolean>(r => setTimeout(() => r(false), READY_TIMEOUT)),
    ]);
    if (!ready) return false; // try again on the next visit
    env.session.setItem(RELOAD_KEY, '1');
    env.reload();
    return true;
  } catch {
    return false;
  }
}
