// Cross-origin isolation for hosts that cannot send headers of their own (GitHub Pages).
// The multi-threaded Stockfish build needs SharedArrayBuffer, which the browser only grants
// to a page served with COOP/COEP. This worker adds both headers to every same-origin
// response; it caches nothing. Registered by src/lib/isolation.ts.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (new URL(req.url).origin !== self.location.origin) return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  e.respondWith(fetch(req).then(res => {
    if (res.status === 0) return res; // opaque (e.g. a redirect): pass it through untouched
    const headers = new Headers(res.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }, () => Response.error())); // offline or aborted: the same network error as without the worker,
                               // but no unhandled rejection
});
