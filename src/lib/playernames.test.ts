import { describe, expect, it } from 'vitest';
import { nameVariants, nameWords, renameInGame, suggestMerges, type NameVariant } from './playernames';
import { nameKey } from './meta';
import { parseHeaders } from './pgn';
import { meta, SCHOLARS_MATE } from '../test/fixtures';

const v = (name: string, games = 1): NameVariant => ({ key: nameKey(name), name, games });
const targets = (vs: NameVariant[]) => suggestMerges(vs).map(g => [g.reason, g.target, g.variants.map(x => x.name)]);

describe('nameWords', () => {
  it('drops case, accents, punctuation and a leading title', () => {
    expect(nameWords('GM Ding, Lirén')).toEqual(['ding', 'liren']);
    expect(nameWords('  Nepomniachtchi,Ian. ')).toEqual(['nepomniachtchi', 'ian']);
    expect(nameWords('?')).toEqual([]);
  });
});

describe('nameVariants', () => {
  it('counts every spelling of one name as one, takes the most frequent and skips the given keys', () => {
    const games = [
      meta({ white: 'Carlsen, Magnus', black: 'Me' }),
      meta({ white: 'Carlsen,Magnus', black: 'Caruana' }),
      meta({ white: 'Caruana', black: 'Carlsen, Magnus' }),
      meta({ white: '?', black: 'Solo' }),
      meta({ white: 'Self', black: 'Self' }),
    ];
    expect(nameVariants(games, [nameKey('Me')])).toEqual([
      { key: 'carlsen,magnus', name: 'Carlsen, Magnus', games: 3 },
      { key: 'caruana', name: 'Caruana', games: 2 },
      { key: 'self', name: 'Self', games: 1 },
      { key: 'solo', name: 'Solo', games: 1 },
    ]);
  });
});

describe('suggestMerges', () => {
  it('groups the same words in another order or with other accents', () => {
    expect(targets([v('Carlsen, Magnus', 5), v('Magnus Carlsen', 2), v('Ding, Liren', 1), v('Ding Lirén', 1)])).toEqual([
      ['order', 'Carlsen, Magnus', ['Carlsen, Magnus', 'Magnus Carlsen']],
      ['order', 'Ding, Liren', ['Ding, Liren', 'Ding Lirén']], // a tie goes to the comma form
    ]);
  });

  it('joins an initial to the one full name it fits', () => {
    expect(targets([v('Carlsen, Magnus', 3), v('Carlsen, M.', 4), v('M Carlsen', 1), v('Magnus Carlsen', 1)])).toEqual([
      ['initial', 'Carlsen, Magnus', ['Carlsen, M.', 'Carlsen, Magnus', 'Magnus Carlsen', 'M Carlsen']],
    ]);
  });

  it('leaves an initial alone where two full names fit, and single names out', () => {
    expect(targets([v('Carlsen, Magnus'), v('Carlsen, Mia'), v('Carlsen, M.'), v('Hikaru'), v('Anand, V')])).toEqual([]);
  });

  it('puts the largest group first', () => {
    const g = suggestMerges([v('A, Bb', 1), v('Bb A', 1), v('Tal, Mikhail', 9), v('Mikhail Tal', 1)]);
    expect(g.map(x => [x.target, x.games])).toEqual([['Tal, Mikhail', 10], ['A, Bb', 2]]);
  });
});

describe('renameInGame', () => {
  const keys = new Set([nameKey('Carlsen,M'), nameKey('Magnus Carlsen')]);
  const pgn = SCHOLARS_MATE.replace(/\[White "[^"]*"\]/, '[White "Carlsen, M"]');

  it('renames the side that matches, in the record and the PGN', () => {
    const r = renameInGame(meta({ white: 'Carlsen, M', black: 'Muster' }), pgn, keys, 'Carlsen, Magnus')!;
    expect(r.patch).toEqual({ white: 'Carlsen, Magnus' });
    expect(parseHeaders(r.pgn)).toMatchObject({ White: 'Carlsen, Magnus', Black: parseHeaders(pgn).Black });
  });

  it('renames both sides and gives null when nothing changes', () => {
    const both = renameInGame(meta({ white: 'Carlsen, M', black: 'Magnus Carlsen' }), '', keys, 'X')!;
    expect(both).toEqual({ patch: { white: 'X', black: 'X' }, pgn: '' });
    expect(renameInGame(meta({ white: 'Other', black: 'Muster' }), pgn, keys, 'X')).toBeNull();
    expect(renameInGame(meta({ white: 'Magnus Carlsen', black: 'Muster' }), pgn, keys, 'Magnus Carlsen')).toBeNull();
  });
});
