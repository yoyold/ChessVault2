import { describe, expect, it } from 'vitest';
import { describeTimeControl, fmtClock, formatTimeControl, hasTimes, moveTimes, parseDuration, parseTimeControl, pgnClock, summarize } from './clock';
import { parseGame } from './pgn';
import { mainline } from './tree';

describe('time controls', () => {
  it('parses single- and multi-stage controls', () => {
    expect(parseTimeControl('300+2')).toEqual([{ moves: undefined, base: 300, inc: 2 }]);
    expect(parseTimeControl('40/5400+30:1800+30')).toEqual([{ moves: 40, base: 5400, inc: 30 }, { moves: undefined, base: 1800, inc: 30 }]);
    expect(parseTimeControl('?')).toEqual([]);
    expect(parseTimeControl(undefined)).toEqual([]);
  });

  it('formats back to the PGN form', () => {
    expect(formatTimeControl(parseTimeControl('40/5400+30:1800+30'))).toBe('40/5400+30:1800+30');
  });

  it('describes a control in German', () => {
    expect(describeTimeControl(parseTimeControl('40/5400+30:1800+30'))).toBe('90 min / 40 Züge + 30 min, +30 s pro Zug');
    expect(describeTimeControl([])).toBe('ohne Angabe');
  });
});

describe('durations and clocks', () => {
  it('parses durations', () => {
    expect(parseDuration('1:05:03')).toBe(3903);
    expect(parseDuration('4:07')).toBe(247);
    expect(parseDuration('2,5')).toBe(150);
    expect(parseDuration('abc')).toBeNull();
    expect(parseDuration('')).toBeNull();
  });

  it('formats clocks for display and for PGN', () => {
    expect(fmtClock(3903)).toBe('1:05:03');
    expect(fmtClock(247)).toBe('4:07');
    expect(fmtClock(9.4)).toBe('0:09.4');
    expect(fmtClock(-5)).toBe('−0:05');
    expect(pgnClock(247)).toBe('0:04:07');
    expect(pgnClock(9.4)).toBe('0:00:09.4');
    expect(pgnClock(-3)).toBe('0:00:00');
  });
});

describe('moveTimes', () => {
  const g = parseGame(`[TimeControl "60+1"]

1. e4 {[%clk 0:01:00]} e5 {[%clk 0:01:00]} 2. Nf3 {[%clk 0:00:55]} Nc6 {[%clk 0:00:41]} 3. Bb5 {[%emt 0:00:10]} *`);
  const line = mainline(g.root);
  const stages = parseTimeControl('60+1');

  it('derives the time used from the clock and the increment', () => {
    const t = moveTimes(line, stages);
    expect(t[0].used).toBe(0); // the unstarted first move
    expect(t[2].used).toBe(6); // 60 - 55 + 1
    expect(t[3].used).toBe(20); // 60 - 41 + 1
    expect(t[4].used).toBe(10);
    expect(t[4].clock).toBe(46); // 55 - 10 + 1
  });

  it('summarises a side', () => {
    const s = summarize(moveTimes(line, stages), true, stages);
    expect(s.moves).toBe(3);
    expect(s.total).toBe(16);
    expect(s.longest?.used).toBe(10);
    expect(hasTimes(line)).toBe(true);
  });

  it('adds the next stage\'s time after the move that completes a stage', () => {
    const g2 = parseGame('1. e4 {[%emt 0:00:30]} e5 *');
    const t = moveTimes(mainline(g2.root), parseTimeControl('1/100:50'));
    expect(t[0].bonus).toBe(50);
    expect(t[0].clock).toBe(120);
  });
});
