import { describe, expect, it } from 'vitest';
import { buildPredicate, countActive, nGames, normMoves, resultLabel } from './filter';
import { emptyFilter, type Filter } from './store';
import { meta } from '../test/fixtures';

const games = [
  meta({ id: 1, white: 'Dony, Lukas', black: 'Müller, Jörg', result: '1-0', year: 2014, whiteElo: 1900, blackElo: 1800, eco: 'B12', opening: 'Caro-Kann', moves: 'e4 c6 d4 d5', plies: 4, tc: 'Klassisch', tags: ['Verein'], fav: true }),
  meta({ id: 2, white: 'Müller, Jörg', black: 'Dony, Lukas', result: '0-1', year: 2020, whiteElo: 2100, blackElo: 2000, eco: 'D10', opening: 'Slav', moves: 'd4 d5 c4 c6', plies: 60, tc: 'Blitz' }),
  meta({ id: 3, white: 'X', black: 'Y', result: '1/2-1/2', year: 0, moves: 'e4 e5', plies: 2, accW: 90 }),
];
const run = (p: Partial<Filter>, hits?: Set<number>) => games.filter(buildPredicate({ ...emptyFilter(), ...p }, hits)).map(g => g.id);

describe('buildPredicate', () => {
  it('passes everything with the empty filter', () => expect(run({})).toEqual([1, 2, 3]));

  it('searches free text across fields, accent-insensitive', () => {
    expect(run({ q: 'muller caro' })).toEqual([1]);
    expect(run({ q: 'verein' })).toEqual([1]);
  });

  it('filters by player names with alternatives and colour swap', () => {
    expect(run({ white: 'dony', ignoreColors: false })).toEqual([1]);
    expect(run({ white: 'nobody; dony', ignoreColors: false })).toEqual([1]);
    expect(run({ white: 'dony' })).toEqual([1, 2]); // colours are ignored by default
    expect(run({ white: 'dony', black: 'x', ignoreColors: false })).toEqual([]);
  });

  it('filters results, years, ratings, ECO and moves', () => {
    expect(run({ res: { w: true, d: false, b: false } })).toEqual([1]);
    expect(run({ yearFrom: '2015' })).toEqual([2]);
    expect(run({ yearTo: '2015' })).toEqual([1]);
    expect(run({ eloMin: '2000' })).toEqual([2]);
    expect(run({ eloMax: '1950' })).toEqual([1]);
    expect(run({ ecoFrom: 'B' })).toEqual([1]);
    expect(run({ ecoFrom: 'B00', ecoTo: 'D99' })).toEqual([1, 2]);
    expect(run({ moves: '1. e4 c6' })).toEqual([1]);
    expect(run({ moves: 'e4' })).toEqual([1, 3]);
    expect(run({ movesMin: '10' })).toEqual([2]);
    expect(run({ movesMax: '2' })).toEqual([1, 3]);
  });

  it("filters by the owner's result, only in games the owner played", () => {
    const me = ['dony, lukas'];
    const own = (o: Partial<Filter['own']>) => games.filter(buildPredicate({ ...emptyFilter(), own: { w: true, d: true, l: true, ...o } }, undefined, me)).map(g => g.id);
    expect(own({})).toEqual([1, 2, 3]); // untouched filter keeps everyone's games
    expect(own({ d: false, l: false })).toEqual([1, 2]); // won with White and with Black
    expect(own({ w: false })).toEqual([]); // no draw or loss of the owner; game 3 is someone else's
    const lost = [meta({ id: 4, white: 'Dony, Lukas', black: 'Z', result: '0-1' }), meta({ id: 5, white: 'Z', black: 'Dony, Lukas', result: '1/2-1/2' })];
    expect(lost.filter(buildPredicate({ ...emptyFilter(), own: { w: false, d: false, l: true } }, undefined, me)).map(g => g.id)).toEqual([4]);
    expect(lost.filter(buildPredicate({ ...emptyFilter(), own: { w: false, d: true, l: false } }, undefined, me)).map(g => g.id)).toEqual([5]);
  });

  it('filters time control, tag, favourites, analysed games and positions', () => {
    expect(run({ tc: 'Blitz' })).toEqual([2]);
    expect(run({ tag: 'Verein' })).toEqual([1]);
    expect(run({ favOnly: true })).toEqual([1]);
    expect(run({ analyzedOnly: true })).toEqual([3]);
    expect(run({ fen: 'some fen' }, new Set([2]))).toEqual([2]);
  });
});

describe('filter helpers', () => {
  it('counts active criteria', () => {
    expect(countActive(emptyFilter())).toBe(0);
    expect(countActive({ ...emptyFilter(), white: 'x', favOnly: true, res: { w: true, d: false, b: true } })).toBe(3);
    expect(countActive({ ...emptyFilter(), own: { w: true, d: true, l: false } })).toBe(1);
  });

  it('normalises typed moves', () => expect(normMoves('1. e4 c5 2. Nf3+ 0-0')).toBe('e4 c5 Nf3 O-O'));

  it('formats counts and results in German', () => {
    expect(nGames(1)).toBe('1 Partie');
    expect(nGames(1234)).toBe('1.234 Partien');
    expect(resultLabel('1/2-1/2')).toBe('½–½');
    expect(resultLabel('1-0')).toBe('1–0');
  });
});
