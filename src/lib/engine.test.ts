import { describe, expect, it } from 'vitest';
import { formatScore, winPct } from './engine';

describe('engine helpers', () => {
  it('formats scores', () => {
    expect(formatScore(undefined)).toBe('–');
    expect(formatScore({ cp: 35 })).toBe('+0.35');
    expect(formatScore({ cp: -120 })).toBe('−1.20');
    expect(formatScore({ cp: 0 })).toBe('0.00');
    expect(formatScore({ mate: 3 })).toBe('+M3');
    expect(formatScore({ mate: -2 })).toBe('−M2');
    expect(formatScore({ mate: 0.5 })).toBe('1-0');
    expect(formatScore({ mate: -0.5 })).toBe('0-1');
  });

  it('maps scores to a win probability', () => {
    expect(winPct(undefined)).toBe(50);
    expect(winPct({ cp: 0 })).toBe(50);
    expect(winPct({ mate: 1 })).toBe(100);
    expect(winPct({ mate: -1 })).toBe(0);
    expect(winPct({ cp: 100 })).toBeGreaterThan(55);
    expect(winPct({ cp: 5000 })).toBeCloseTo(winPct({ cp: 1500 }));
    expect(winPct({ cp: 300 }) + winPct({ cp: -300 })).toBeCloseTo(100);
  });
});
