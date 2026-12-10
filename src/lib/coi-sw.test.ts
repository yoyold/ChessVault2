import { describe, expect, it, vi } from 'vitest';
import src from '../../public/coi-sw.js?raw';

// Runs public/coi-sw.js against a stand-in for the worker global and hands back its fetch handler.
function loadWorker(fetchImpl: (req: Request) => Promise<Response>) {
  const handlers: Record<string, (e: any) => void> = {};
  const self = {
    location: { origin: 'https://example.test' },
    addEventListener: (type: string, fn: (e: any) => void) => { handlers[type] = fn; },
  };
  new Function('self', 'fetch', src)(self, fetchImpl);
  return (url: string) => {
    let responded: Promise<Response> | undefined;
    handlers.fetch({ request: new Request(url), respondWith: (p: Promise<Response>) => { responded = p; } });
    return responded;
  };
}

describe('cross-origin isolation worker', () => {
  it('adds COOP and COEP to same-origin responses', async () => {
    const onFetch = loadWorker(async () => new Response('ok', { status: 200 }));
    const res = await onFetch('https://example.test/index.html')!;
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(res.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(await res.text()).toBe('ok');
  });

  it('leaves cross-origin requests to the browser', () => {
    const fetchImpl = vi.fn();
    expect(loadWorker(fetchImpl)('https://lichess.org/api')).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('answers a failed fetch with a network error instead of a rejection', async () => {
    const onFetch = loadWorker(() => Promise.reject(new TypeError('Failed to fetch')));
    const res = await onFetch('https://example.test/')!;
    expect(res.type).toBe('error');
  });
});
