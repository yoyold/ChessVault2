import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildCards, buildQueue, NEW_PER_DAY, newState, queueOf, review, startOfDayAfter, type Grade } from './training';
import type { Report } from './report';
import { meta } from '../test/fixtures';

const NOON = new Date(2024, 5, 1, 12).getTime();
const DAY = 86400000;

describe('review (SM-2)', () => {
  it('grows the interval 1 → 3 → interval × ease', () => {
    let s = review(newState(), 'good', NOON);
    expect(s.interval).toBe(1);
    expect(s.due).toBe(startOfDayAfter(NOON, 1));
    s = review(s, 'good', NOON + DAY);
    expect(s.interval).toBe(3);
    s = review(s, 'good', NOON + 4 * DAY);
    expect(s.interval).toBe(8); // round(3 * 2.5)
    expect(s.streak).toBe(3);
    expect(s.first).toBe(NOON);
  });

  it('resets on "again", lowers ease and counts a lapse', () => {
    let s = review(review(newState(), 'good', NOON), 'again', NOON + DAY);
    expect(s).toMatchObject({ interval: 0, streak: 0, lapses: 1, ease: 2.3 });
    expect(s.due).toBe(NOON + DAY + 10 * 60 * 1000);
    for (let i = 0; i < 20; i++) s = review(s, 'again', NOON);
    expect(s.ease).toBe(1.3);
  });

  it('caps the interval at a year', () => {
    const s = review({ ...newState(), streak: 5, interval: 300, ease: 2.5 }, 'good', NOON);
    expect(s.interval).toBe(365);
  });
});

describe('queues', () => {
  const card = (state = newState(), cls: 'mistake' | 'blunder' = 'mistake', date = '2024.01.01') => ({ state, cls, date });

  it('puts due reviews first and limits new cards per day', () => {
    const due = card({ ...newState(), reviews: 1, due: NOON - 1, first: NOON - DAY });
    const later = card({ ...newState(), reviews: 1, due: NOON + DAY, first: NOON - DAY });
    const fresh = Array.from({ length: 15 }, () => card());
    const q = queueOf([later, due, ...fresh], NOON, () => 0);
    expect(q.due).toEqual([due]);
    expect(q.queue).toHaveLength(1 + NEW_PER_DAY);
    expect(q.total).toBe(17);
  });

  it('counts cards introduced today against the daily allowance', () => {
    const today = Array.from({ length: 4 }, () => card({ ...newState(), reviews: 1, first: NOON, due: NOON + DAY }));
    const q = queueOf([...today, ...Array.from({ length: 15 }, () => card())], NOON, () => 0);
    expect(q.queue).toHaveLength(NEW_PER_DAY - 4);
  });

  it('orders new mistake cards blunders first, newest games first', () => {
    const cards = [card(undefined, 'mistake', '2024.05.01'), card(undefined, 'blunder', '2023.01.01'), card(undefined, 'blunder', '2024.01.01')];
    const q = buildQueue(cards as any, NOON);
    expect(q.fresh.map(c => `${c.cls} ${c.date}`)).toEqual(['blunder 2024.01.01', 'blunder 2023.01.01', 'mistake 2024.05.01']);
  });
});

describe('buildCards', () => {
  const fenW = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const fenB = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const report: Report = {
    depth: 10, sans: ['f3', 'e5'], accW: 0, accB: 0, created: 0,
    evals: [{ cp: 20, best: 'e2e4', bestSan: 'e4', pv: 'e4 e5' }, { cp: 0, best: 'e7e5', bestSan: 'e5' }, { cp: 0 }],
    moves: [{ cls: 'blunder', loss: 30, acc: 10, fen: fenW, san: 'f3' }, { cls: 'mistake', loss: 15, acc: 40, fen: fenB, san: 'f6' }],
  };

  it('makes a card for every own mistake with a better engine move', () => {
    const g = meta({ id: 1, white: 'Me', black: 'You' });
    const cards = buildCards([g], new Map([[1, report]]), () => 'w');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: '1:0', playedSan: 'f3', bestSan: 'e4', cls: 'blunder', white: true, label: 'Me – You' });
  });

  it('skips removed cards, foreign games and repeated positions', () => {
    const g1 = meta({ id: 1 }), g2 = meta({ id: 2 }), g3 = meta({ id: 3, train: { 1: { ...newState(), removed: true } } });
    const reports = new Map([[1, report], [2, report], [3, report]]);
    expect(buildCards([g1, g2], reports, () => 'w')).toHaveLength(1);
    expect(buildCards([g1], reports, () => null)).toHaveLength(0);
    expect(buildCards([g3], reports, () => 'b')).toHaveLength(0);
  });
});

describe('properties', () => {
  // Any history of grades, reviewed at increasing times.
  const history = fc.array(fc.tuple(fc.constantFrom<Grade>('again', 'good'), fc.integer({ min: 0, max: 40 * DAY })), { maxLength: 30 });

  it('keeps the scheduling invariants over any review history', () => {
    fc.assert(fc.property(history, steps => {
      let s = newState(), now = NOON;
      for (const [grade, wait] of steps) {
        now += wait;
        const prev = s;
        s = review(s, grade, now);
        expect(s.due).toBeGreaterThan(now); // never due in the past
        expect(s.ease).toBeGreaterThanOrEqual(1.3 - 1e-9);
        expect(s.ease).toBeLessThanOrEqual(2.5);
        expect(s.interval).toBeLessThanOrEqual(365);
        expect(s.reviews).toBe(prev.reviews + 1);
        expect(s.first).toBe(prev.first ?? now);
        expect(s.lapses).toBeGreaterThanOrEqual(prev.lapses);
        if (grade === 'good') {
          expect(s.interval).toBeGreaterThanOrEqual(Math.min(365, prev.interval + 1)); // a good answer never shortens
          expect(s.streak).toBe(prev.streak + 1);
          expect(s.due).toBe(startOfDayAfter(now, s.interval));
        } else {
          expect(s).toMatchObject({ interval: 0, streak: 0 });
        }
      }
    }));
  });
});
