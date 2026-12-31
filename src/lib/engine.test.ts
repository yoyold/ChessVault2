import { describe, expect, it } from 'vitest';
import { ELO_MAX, ELO_MIN, engineSetup, formatScore, goCommand, strengthCommands, winPct } from './engine';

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

describe('engine setup', () => {
  it('runs single-threaded without cross-origin isolation', () => {
    expect(engineSetup({ isolated: false, cores: 8, memory: 8 })).toEqual({ file: 'stockfish-19-lite-single.js', threads: 1, hash: 128 });
  });

  it('uses all cores but one when isolated', () => {
    expect(engineSetup({ isolated: true, cores: 8, memory: 8 })).toEqual({ file: 'stockfish-19-lite.js', threads: 7, hash: 128 });
    expect(engineSetup({ isolated: true, cores: 64 }).threads).toBe(16);
    expect(engineSetup({ isolated: true, cores: 2 })).toMatchObject({ file: 'stockfish-19-lite.js', threads: 1 });
  });

  it('takes the thread count the user picked, also past what the browser reports', () => {
    expect(engineSetup({ isolated: true, cores: 8, wanted: 3 }).threads).toBe(3);
    expect(engineSetup({ isolated: true, cores: 8, wanted: 8 }).threads).toBe(8);
    expect(engineSetup({ isolated: true, cores: 18, wanted: 20 }).threads).toBe(20);
    expect(engineSetup({ isolated: true, cores: 4, wanted: 40 }).threads).toBe(32);
    expect(engineSetup({ isolated: true, cores: 64, wanted: 48 }).threads).toBe(48);
    expect(engineSetup({ isolated: true, cores: 8, wanted: 0 }).threads).toBe(7);
    expect(engineSetup({ isolated: false, cores: 8, wanted: 4 }).threads).toBe(1);
  });

  it('sizes the hash by the device memory', () => {
    expect(engineSetup({ isolated: false, memory: 2 }).hash).toBe(32);
    expect(engineSetup({ isolated: false, memory: 4 }).hash).toBe(64);
    expect(engineSetup({ isolated: false }).hash).toBe(64);
    expect(engineSetup({ isolated: false, touch: true }).hash).toBe(32);
  });
});

describe('search command', () => {
  it('searches by depth, by time, or by depth with a time limit', () => {
    expect(goCommand({})).toBe('go depth 16');
    expect(goCommand({ depth: 26 })).toBe('go depth 26');
    expect(goCommand({ movetime: 700 })).toBe('go movetime 700');
    expect(goCommand({ depth: 14, movetime: 5000 })).toBe('go depth 14 movetime 5000');
  });
});

describe('playing strength', () => {
  it('limits the engine to the rating asked for, inside the range it accepts', () => {
    expect(strengthCommands(1500, false)).toEqual(['setoption name UCI_LimitStrength value true', 'setoption name UCI_Elo value 1500']);
    expect(strengthCommands(800, true)[1]).toBe(`setoption name UCI_Elo value ${ELO_MIN}`);
    expect(strengthCommands(4000, false)[1]).toBe(`setoption name UCI_Elo value ${ELO_MAX}`);
  });

  it('lifts the limit again for full strength, and sends nothing when there is none', () => {
    expect(strengthCommands(undefined, true)).toEqual(['setoption name UCI_LimitStrength value false']);
    expect(strengthCommands(0, true)).toEqual(['setoption name UCI_LimitStrength value false']);
    expect(strengthCommands(undefined, false)).toEqual([]);
  });
});
