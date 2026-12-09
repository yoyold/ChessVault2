import { describe, expect, it, vi } from 'vitest';
import { ensureIsolation, IsolationEnv } from './isolation';

function store(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: k => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: k => void m.delete(k),
    clear: () => m.clear(), key: () => null, get length() { return m.size; },
  };
}

function env(over: Partial<IsolationEnv> = {}): IsolationEnv & { reload: ReturnType<typeof vi.fn>; register: ReturnType<typeof vi.fn> } {
  const register = vi.fn(async () => ({}));
  const sw = { register, ready: Promise.resolve({}) } as unknown as ServiceWorkerContainer;
  return { isolated: false, secure: true, sw, local: store(), session: store(), reload: vi.fn(), register, ...over } as any;
}

describe('cross-origin isolation', () => {
  it('does nothing when the page is isolated already', async () => {
    const e = env({ isolated: true });
    expect(await ensureIsolation(e)).toBe(false);
    expect(e.register).not.toHaveBeenCalled();
  });

  it('does nothing without a service worker or a secure context', async () => {
    expect(await ensureIsolation(env({ sw: undefined }))).toBe(false);
    const e = env({ secure: false });
    expect(await ensureIsolation(e)).toBe(false);
    expect(e.register).not.toHaveBeenCalled();
  });

  it('registers the worker and reloads once', async () => {
    const e = env();
    expect(await ensureIsolation(e)).toBe(true);
    expect(e.register).toHaveBeenCalledWith('./coi-sw.js', { scope: './' });
    expect(e.reload).toHaveBeenCalledTimes(1);
  });

  it('gives up for good when the reload did not help', async () => {
    const e = env();
    await ensureIsolation(e);
    // after the reload: still not isolated
    expect(await ensureIsolation({ ...e, reload: e.reload })).toBe(false);
    expect(e.local.getItem('caissa.coiFailed')).toBe('1');
    // a later visit does not try again
    const later = env({ local: e.local });
    expect(await ensureIsolation(later)).toBe(false);
    expect(later.register).not.toHaveBeenCalled();
    expect(e.reload).toHaveBeenCalledTimes(1);
  });

  it('starts the app when the registration fails', async () => {
    const e = env();
    e.register.mockRejectedValueOnce(new Error('blocked'));
    expect(await ensureIsolation(e)).toBe(false);
    expect(e.reload).not.toHaveBeenCalled();
  });
});
