import { describe, expect, it } from 'vitest';
import { detectOnline, dupKeys, eventKey, isOnline, metaFromPgn, nameKey, normalizeDate, timeClass } from './meta';
import { SCHOLARS_MATE } from '../test/fixtures';

describe('normalizeDate', () => {
  it.each([
    ['2024.03.01', '2024.03.01'],
    ['2024-3-1', '2024.03.01'],
    ['01.03.2024', '2024.03.01'],
    ['1/3/2024', '2024.03.01'],
    ['03.2024', '2024.03.??'],
    ['2024', '2024.??.??'],
    ['2024.??.??', '2024.??.??'],
    ['', '????.??.??'],
    ['yesterday', '????.??.??'],
  ])('%s → %s', (raw, want) => expect(normalizeDate(raw)).toBe(want));
});

describe('timeClass', () => {
  it.each([
    ['60+0', 'Bullet'], ['180+2', 'Blitz'], ['600+5', 'Rapid'], ['5400+30', 'Klassisch'],
    ['40/7200:1800', 'Klassisch'], ['1/259200', 'Fernschach'], ['-', 'Fernschach'], ['abc', ''],
  ])('%s → %s', (tc, want) => expect(timeClass(tc)).toBe(want));

  it('falls back to the event name', () => {
    expect(timeClass(undefined, 'Rated Blitz game')).toBe('Blitz');
    expect(timeClass('?', 'Rated Correspondence game')).toBe('Fernschach');
    expect(timeClass(undefined, 'Club night')).toBe('');
  });
});

describe('online detection', () => {
  it('recognises server games', () => {
    expect(detectOnline('https://lichess.org/abcdEFGH', '', 'PGN')).toBe(true);
    expect(detectOnline('Chess.com', 'Live Chess', 'PGN')).toBe(true);
    expect(detectOnline('', '', 'Lichess')).toBe(true);
    expect(detectOnline('https://lichess.org/study/abcdEFGH', 'Club Championship', 'PGN')).toBe(false);
    expect(detectOnline('Ostertal', 'Vereinsmeisterschaft', 'PGN')).toBe(false);
  });

  it('lets an explicit flag win', () => {
    expect(isOnline({ online: false, site: 'lichess.org/abcdEFGH', event: '', source: 'Lichess' })).toBe(false);
  });
});

describe('keys', () => {
  it('nameKey ignores spelling noise and titles', () => {
    expect(nameKey('GM  Carlsen ,  Magnus')).toBe(nameKey('carlsen,magnus'));
    expect(eventKey(' Club  Open ')).toBe('club open');
  });

  it('dupKeys matches the same game in another spelling', () => {
    const a = { hash: 'h1', white: 'Dony, Lukas', black: 'Muster, Max', date: '2024.03.01', result: '1-0', moves: 'e4 e5' };
    const b = { ...a, hash: 'h2', white: 'Dony,Lukas' };
    expect(dupKeys(a)[1]).toBe(dupKeys(b)[1]);
    expect(dupKeys({ ...a, moves: '' })).toEqual(['h1']);
  });
});

describe('metaFromPgn', () => {
  it('extracts the searchable metadata', () => {
    const m = metaFromPgn(SCHOLARS_MATE, 'PGN');
    expect(m).toMatchObject({
      white: 'Dony, Lukas', black: 'Muster, Max', result: '1-0', date: '2024.03.01', year: 2024,
      event: 'Club Championship', site: 'Ostertal', round: '1', moves: 'e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7', plies: 7, tc: 'Klassisch',
    });
    expect(m.eco).toMatch(/^C/);
    expect(m.opening).not.toBe('');
    expect(m.uid).toBe(m.hash);
    expect(m.shard).toBeGreaterThanOrEqual(0);
    expect(m.shard).toBeLessThan(64);
  });

  it('gives the same hash for the same game', () => {
    expect(metaFromPgn(SCHOLARS_MATE, 'A').hash).toBe(metaFromPgn(SCHOLARS_MATE, 'B').hash);
  });

  it('keeps an unknown result as *', () => {
    expect(metaFromPgn('[Result "2-0"]\n\n1. e4 *', 'x').result).toBe('*');
  });
});
