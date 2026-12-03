import { describe, expect, it } from 'vitest';
import { parseRoute, routeHash, writeRoute } from './route';

describe('routes', () => {
  it('parses views, games and players', () => {
    expect(parseRoute('#/db')).toEqual({ view: 'db' });
    expect(parseRoute('#/game/42')).toEqual({ view: 'analysis', gameId: 42 });
    expect(parseRoute('#/player/Carlsen%2C%20Magnus')).toEqual({ view: 'players', player: 'Carlsen, Magnus' });
    expect(parseRoute('#/player/')).toEqual({ view: 'players', player: undefined });
  });

  it('rejects unknown or malformed routes', () => {
    expect(parseRoute('')).toBeNull();
    expect(parseRoute('#/nope')).toBeNull();
    expect(parseRoute('#/game/abc')).toBeNull();
    expect(parseRoute('#/game/-1')).toBeNull();
    expect(parseRoute('#/player/%E0%A4%A')).toEqual({ view: 'players', player: undefined });
  });

  it('round-trips through routeHash', () => {
    for (const r of [{ view: 'stats' as const }, { view: 'analysis' as const, gameId: 7 }, { view: 'players' as const, player: 'Ä/B, C' }])
      expect(parseRoute(routeHash(r))).toEqual(r);
  });

  it('does not stack the same address twice', () => {
    const before = history.length;
    writeRoute({ view: 'db' });
    writeRoute({ view: 'db' });
    expect(history.length).toBe(before + 1);
    expect(location.hash).toBe('#/db');
  });
});
