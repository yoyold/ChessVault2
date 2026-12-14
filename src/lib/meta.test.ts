import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { detectOnline, dupKeys, editions, eventKey, isEngineGame, isOnline, metaFromPgn, nameKey, normalizeDate, originOf, timeClass } from './meta';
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
  it('reads the player titles', () => {
    const m = metaFromPgn('[White "A"]\n[Black "B"]\n[WhiteTitle "gm"]\n[BlackTitle "-"]\n[Result "*"]\n\n1. e4 *', 'x');
    expect(m).toMatchObject({ whiteTitle: 'GM', blackTitle: '' });
    expect(metaFromPgn(SCHOLARS_MATE, 'x')).toMatchObject({ whiteTitle: '', blackTitle: '' });
  });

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

describe('games against Stockfish', () => {
  const vs = (extra: string) => `[Event "Gegen Stockfish"]\n[White "Dony, Lukas"]\n[Black "Stockfish (1500)"]\n[Result "*"]\n[Date "2026.12.14"]\n${extra}\n1. e4 e5 *\n`;

  it('reads the strength and the game it was played out from', () => {
    const m = metaFromPgn(vs('[VsEngine "1500"]\n[Origin "abc123"]\n[OriginPath "d4 d5 c4"]'), 'Eingabe');
    expect(m).toMatchObject({ vsEngine: 1500, origin: 'abc123', originPly: 3 });
    expect(isEngineGame(m)).toBe(true);
    // full strength is 0, still an engine game
    expect(isEngineGame(metaFromPgn(vs('[VsEngine "0"]'), 'Eingabe'))).toBe(true);
  });

  it('leaves every other game without those fields', () => {
    const m = metaFromPgn(SCHOLARS_MATE, 'PGN');
    expect('vsEngine' in m || 'origin' in m || 'originPly' in m).toBe(false);
    expect(isEngineGame(m)).toBe(false);
  });

  it('tells two games started at different moments apart, and only engine games', () => {
    const a = metaFromPgn(vs('[VsEngine "1500"]\n[UTCDate "2026.12.14"]\n[UTCTime "10:00:00"]'), 'Eingabe');
    const b = metaFromPgn(vs('[VsEngine "1500"]\n[UTCDate "2026.12.14"]\n[UTCTime "10:05:00"]'), 'Eingabe');
    expect(a.hash).not.toBe(b.hash);
    // an imported game keeps its plain hash, which is what finds a duplicate
    const c = metaFromPgn(vs('[UTCTime "10:00:00"]'), 'PGN');
    const d = metaFromPgn(vs('[UTCTime "10:05:00"]'), 'PGN');
    expect(c.hash).toBe(d.hash);
  });

  it('reads the origin out of the headers', () => {
    expect(originOf({ Origin: ' u1 ', OriginPath: 'e4  e5 ' })).toEqual({ uid: 'u1', path: ['e4', 'e5'] });
    expect(originOf({ Origin: 'u1' })).toEqual({ uid: 'u1', path: [] });
    expect(originOf({ OriginPath: 'e4' })).toBeNull();
  });
});

describe('editions', () => {
  const split = (name: string, dates: string[]) => editions(name, dates, d => d);

  it('keeps a name with a year or season together however long the pauses are', () => {
    expect(split('smm 2011/12', ['2011.03.13', '2011.09.25', '2012.01.22'])).toHaveLength(1);
    expect(split('smm 2010/11', ['2011.02.13', '2011.10.16'])).toHaveLength(1);
    expect(split('club open 2024', ['2024.01.05', '2024.12.20'])).toHaveLength(1);
    expect(split('vm 23/24', ['2023.09.01', '2024.06.01'])).toHaveLength(1);
  });

  it('splits a name without a year by the pauses between games', () => {
    // across New Year with a short break: one season
    expect(split('vereinsmeisterschaft', ['2023.10.01', '2023.12.10', '2024.02.01'])).toHaveLength(1);
    // a winter break over 100 days that crosses New Year starts a new edition
    expect(split('vereinsmeisterschaft', ['2023.09.25', '2024.01.22'])).toHaveLength(2);
    // over 240 days always does
    expect(split('vereinsmeisterschaft', ['2023.02.13', '2023.10.16'])).toHaveLength(2);
    // February to September of one year stays together
    expect(split('vereinsmeisterschaft', ['2023.02.01', '2023.09.20'])).toHaveLength(1);
  });

  it('puts undated games into the latest edition', () => {
    expect(split('vereinsmeisterschaft', ['2022.03.01', '????.??.??', '2023.03.01'])).toEqual([['2022.03.01'], ['2023.03.01', '????.??.??']]);
    expect(split('vereinsmeisterschaft', ['????.??.??'])).toEqual([['????.??.??']]);
    expect(split('vereinsmeisterschaft', [])).toEqual([]);
  });

  describe('properties', () => {
    const date = fc.tuple(fc.integer({ min: 2000, max: 2030 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }))
      .map(([y, m, d]) => `${y}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}`);
    const item = fc.oneof(date, fc.constant('????.??.??'));
    const name = fc.constantFrom('vereinsmeisterschaft', 'smm 2011/12', 'open 2024', 'blitz');

    it('partitions the games into non-empty editions', () => {
      fc.assert(fc.property(name, fc.array(item, { maxLength: 30 }), (n, dates) => {
        const eds = split(n, dates);
        expect(eds.every(e => e.length > 0)).toBe(true);
        expect(eds.flat().sort()).toEqual([...dates].sort());
      }));
    });
  });
});
