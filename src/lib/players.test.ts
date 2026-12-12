import { describe, expect, it } from 'vitest';
import { dossier, playerIndex, scoreOf } from './players';
import { nameKey } from './meta';
import { meta } from '../test/fixtures';

const me = [nameKey('Dony, Lukas')];
const games = [
  meta({ id: 1, white: 'Dony, Lukas', black: 'Muster, Max', result: '1-0', year: 2020, date: '2020.01.01', blackElo: 1700, event: 'Open A', opening: 'Sizilianisch: Najdorf' }),
  meta({ id: 2, white: 'Muster,Max', black: 'Dony, Lukas', result: '1/2-1/2', year: 2022, date: '2022.06.01', whiteElo: 1800, event: 'Open A' }),
  meta({ id: 3, white: 'Muster, Max', black: 'Other', result: '0-1', year: 2021, date: '2021.01.01' }),
  meta({ id: 4, white: 'Muster, Max', black: 'Other', result: '*', year: 2023, date: '2023.01.01' }),
];

describe('playerIndex', () => {
  const rows = playerIndex(games, me);
  const max = rows.find(r => r.key === nameKey('Muster, Max'))!;

  it('groups spellings and shows the most frequent one', () => {
    expect(max.name).toBe('Muster, Max');
    expect(max.games).toBe(4);
    expect(rows[0]).toBe(max);
  });

  it('tallies results, ignoring unfinished games', () => {
    expect(max.t).toEqual({ n: 3, w: 0, d: 1, l: 2 });
    expect(scoreOf(max.t)).toBe(17);
  });

  it('records the owner\'s score against the player', () => {
    expect(max.vs).toEqual({ n: 2, w: 1, d: 1, l: 0 });
    expect(rows.find(r => r.own)?.key).toBe(me[0]);
  });

  it('tracks rating, years and last game', () => {
    expect(max).toMatchObject({ elo: 1800, from: 2020, to: 2023, last: '2023.01.01' });
  });
});

describe('titles', () => {
  const titled = [
    meta({ id: 1, white: 'Muster, Max', black: 'X', date: '2019.01.01', whiteTitle: 'FM' }),
    meta({ id: 2, white: 'Y', black: 'Muster, Max', date: '2021.01.01', blackTitle: 'IM' }),
    meta({ id: 3, white: 'Muster, Max', black: 'Z', date: '2023.01.01' }), // no header: keeps the title
  ];
  it('shows the title of the most recent game that names one', () => {
    expect(playerIndex(titled).find(r => r.key === nameKey('Muster, Max'))!.title).toBe('IM');
    expect(dossier(titled, 'Muster, Max').title).toBe('IM');
    expect(playerIndex(titled).find(r => r.key === 'x')!.title).toBe('');
  });
});

describe('dossier', () => {
  it('describes one player', () => {
    const d = dossier(games, 'Muster, Max', me);
    expect(d).toBeTruthy();
    expect(JSON.stringify(d)).toContain('Open A');
  });
});
