import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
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

  it('filters by player title, either side, bots apart', () => {
    const titled = [
      meta({ id: 1, whiteTitle: 'GM' }), meta({ id: 2, blackTitle: 'im' }),
      meta({ id: 3, whiteTitle: 'BOT' }), meta({ id: 4 }), meta({ id: 5, whiteTitle: '', blackTitle: '' }),
    ];
    const pick = (title: string) => titled.filter(buildPredicate({ ...emptyFilter(), title })).map(g => g.id);
    expect(pick('')).toEqual([1, 2, 3, 4, 5]);
    expect(pick('any')).toEqual([1, 2]);
    expect(pick('IM')).toEqual([2]);
    expect(pick('BOT')).toEqual([3]);
    expect(countActive({ ...emptyFilter(), title: 'GM' })).toBe(1);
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

describe('origin filter', () => {
  it('keeps the engine games played out from one game', () => {
    const list = [meta({ id: 1, origin: 'u1' }), meta({ id: 2, origin: 'u2' }), meta({ id: 3 })];
    expect(list.filter(buildPredicate({ ...emptyFilter(), origin: 'u1' })).map(g => g.id)).toEqual([1]);
    expect(list.filter(buildPredicate(emptyFilter())).map(g => g.id)).toEqual([1, 2, 3]);
    expect(countActive({ ...emptyFilter(), origin: 'u1' })).toBe(1);
  });
});

describe('properties', () => {
  const name = fc.constantFrom('Dony, Lukas', 'Müller, Jörg', 'MÜLLER, Anna', 'Carlsen, Magnus', '?');
  const gameArb = fc.record({
    white: name, black: name, result: fc.constantFrom('1-0', '0-1', '1/2-1/2', '*'), year: fc.integer({ min: 0, max: 2030 }),
    whiteElo: fc.constantFrom(0, 1500, 1900, 2400), blackElo: fc.constantFrom(0, 1600, 2000, 2700),
    eco: fc.constantFrom('', 'A00', 'B12', 'C45', 'E99'), opening: fc.constantFrom('', 'Caro-Kann', 'Sizilianisch', 'Königsgambit'),
    moves: fc.constantFrom('', 'e4', 'e4 c6', 'e4 c6 d4', 'd4 d5'), plies: fc.nat(120), tc: fc.constantFrom('', 'Blitz', 'Klassisch'),
    tags: fc.subarray(['Verein', 'Turnier']), fav: fc.boolean(), accW: fc.option(fc.constant(90), { nil: undefined }),
    whiteTitle: fc.constantFrom(undefined, '', 'GM', 'BOT'), blackTitle: fc.constantFrom(undefined, 'IM'),
    origin: fc.constantFrom(undefined, 'u1', 'u2'),
  }).map(p => meta(p));

  // One constraint per filter field, each with a value that matters for the games above.
  const fields: Record<string, fc.Arbitrary<Partial<Filter>>> = {
    q: fc.constantFrom('müller', 'DONY', 'caro', 'b12').map(q => ({ q })),
    white: fc.constantFrom('dony', 'muller; carlsen').map(white => ({ white })),
    black: fc.constantFrom('jorg', 'anna').map(black => ({ black })),
    ignoreColors: fc.constant({ ignoreColors: false }),
    res: fc.record({ w: fc.boolean(), d: fc.boolean(), b: fc.boolean() }).map(res => ({ res })),
    own: fc.record({ w: fc.boolean(), d: fc.boolean(), l: fc.boolean() }).map(own => ({ own })),
    yearFrom: fc.integer({ min: 1990, max: 2030 }).map(y => ({ yearFrom: String(y) })),
    yearTo: fc.integer({ min: 1990, max: 2030 }).map(y => ({ yearTo: String(y) })),
    eloMin: fc.constantFrom('1500', '2000').map(eloMin => ({ eloMin })),
    eloMax: fc.constantFrom('1800', '2500').map(eloMax => ({ eloMax })),
    ecoFrom: fc.constantFrom('B', 'C4', 'A00').map(ecoFrom => ({ ecoFrom })),
    opening: fc.constantFrom('kann', 'konigs').map(opening => ({ opening })),
    moves: fc.constantFrom('1. e4', 'e4 c6').map(moves => ({ moves })),
    movesMin: fc.constantFrom('10', '30').map(movesMin => ({ movesMin })),
    movesMax: fc.constantFrom('10', '30').map(movesMax => ({ movesMax })),
    tc: fc.constantFrom('Blitz', 'Klassisch').map(tc => ({ tc })),
    tag: fc.constant({ tag: 'Verein' }),
    title: fc.constantFrom('any', 'GM', 'BOT').map(title => ({ title })),
    origin: fc.constantFrom('u1', 'u2').map(origin => ({ origin })),
    favOnly: fc.constant({ favOnly: true }),
    analyzedOnly: fc.constant({ analyzedOnly: true }),
  };
  const filterOf = (parts: Partial<Filter>[]): Filter => Object.assign(emptyFilter(), ...parts);
  const names = ['dony, lukas'];

  it('lets every game through the empty filter', () => {
    fc.assert(fc.property(gameArb, g => { expect(buildPredicate(emptyFilter(), undefined, names)(g)).toBe(true); }));
  });

  // ecoTo is left out: it widens a range opened by ecoFrom, so it is not a narrowing field on its own.
  it('only narrows when one more field is set', () => {
    const keys = Object.keys(fields);
    fc.assert(fc.property(
      // the extra field is one the base filter leaves empty – overwriting a set value may well widen
      fc.subarray(keys, { maxLength: keys.length - 1 }).chain(on => fc.tuple(
        fc.tuple(...on.map(k => fields[k])),
        fc.constantFrom(...keys.filter(k => !on.includes(k))).chain(k => fields[k]),
      )),
      fc.array(gameArb, { maxLength: 20 }),
      ([base, extra], games) => {
        const wide = buildPredicate(filterOf(base), undefined, names);
        const narrow = buildPredicate(filterOf([...base, extra]), undefined, names);
        for (const g of games) if (narrow(g)) expect(wide(g)).toBe(true);
      },
    ), { numRuns: 300 });
  });

  it('matches the year range exactly', () => {
    fc.assert(fc.property(gameArb, fc.integer({ min: 1990, max: 2030 }), fc.integer({ min: 1990, max: 2030 }), (g, from, to) => {
      const p = buildPredicate(filterOf([{ yearFrom: String(from), yearTo: String(to) }]));
      expect(p(g)).toBe(g.year >= from && g.year <= to);
    }));
  });

  it('finds a game under either colour while colours are ignored', () => {
    fc.assert(fc.property(gameArb, fields.white, fields.black, (g, w, b) => {
      const p = buildPredicate(filterOf([w, b]));
      expect(p(g)).toBe(p({ ...g, white: g.black, black: g.white }));
    }));
  });

  it('normalises typed moves idempotently', () => {
    fc.assert(fc.property(fc.stringOf(fc.constantFrom('1.', '2...', ' ', 'e4', 'Nf3+', 'O-O', '0-0-0', '!?', '#', 'c5')), s => {
      expect(normMoves(normMoves(s))).toBe(normMoves(s));
    }));
  });
});
