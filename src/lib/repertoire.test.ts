// What the repertoire reads out of the games: the statistics by position, the repertoire as positions,
// the gaps, the suggestions and the preparation against an opponent. The cases here are the ones that
// only hold because both sides are read by position – a line reached by another move order is the same
// line – plus the thresholds the two walks use.
import { beforeEach, describe, expect, it } from 'vitest';
import { deleteGames } from './db';
import { importPgnText } from './importers';
import { nameKey } from './meta';
import { keysOf, syncIndex } from './posindex';
import { prepare } from './prep';
import {
  addLines, answersAt, createRep, fenAfter, gaps, loadReps, ownStats, posStats, reaches, repEmpty, repIndex,
  suggestionGroups,
} from './repertoire';
import { loadGames, setSettings, state } from './store';
import { START_FEN } from './tree';
import { meta, resetDb } from '../test/fixtures';

const ME = 'Dony, Lukas';

const pgn = (white: string, black: string, moves: string, result = '1-0') =>
  `[Event "Test"]\n[Site "Club"]\n[Date "2024.01.01"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n\n${moves} ${result}\n`;

/** The owner's games with White, one per line of moves. */
const asWhite = (...lines: string[]) => lines.map((moves, i) => pgn(ME, `Gegner ${i}`, moves));

/** Imports the games, loads the store and waits for the position index. */
async function load(pgns: string[]) {
  await importPgnText(pgns.join('\n'), 'PGN');
  await loadGames();
  await settle();
}

/**
 * Waits until the position index holds every game of the store. `loadGames` starts a run of its own,
 * and a call made while one is in flight only queues its games – so waiting for one call to return is
 * not enough, and the state has to still hold after a turn of the event loop.
 */
async function settle() {
  const ready = () => state.allGames.every(g => keysOf(g.id!));
  for (let i = 0; i < 100; i++) {
    await new Promise(r => setTimeout(r));
    await syncIndex(state.allGames);
    if (!ready()) continue;
    await new Promise(r => setTimeout(r)); // let a run that was queued before this one finish
    if (ready()) return;
  }
  throw new Error('the position index did not catch up');
}

/** The position after a line of SAN moves. */
const after = (...sans: string[]) => sans.reduce((fen, san) => fenAfter(fen, san)!, START_FEN);

/** The repertoires of one colour as one position index, as the views read them. */
const idxOf = async (side: 'w' | 'b') => repIndex((await loadReps(side)).map(r => r.game.root));

const lines = (sugg: { open: { sans: string[] }[] }[]) => sugg.flatMap(g => g.open).map(s => s.sans.join(' '));

beforeEach(async () => {
  await resetDb();
  setSettings({ me: ME });
  await loadGames();
  await settle(); // the index is module state: this forgets the previous test's games
});

describe('posStats', () => {
  it('counts a position once, whichever move order reached it', async () => {
    await load(asWhite('1. d4 d5 2. Nf3 Nf6 3. Bf4 e6', '1. d4 Nf6 2. Nf3 d5 3. Bf4 c5'));
    const stats = ownStats(state.allGames, 'w');
    expect(stats.games).toBe(2);
    expect(stats.missing).toBe(0);
    expect(stats.top(START_FEN)).toBe('d4');
    // both games pass through the same position after four moves, and both answer it with Bf4
    expect(stats.at(after('d4', 'd5', 'Nf3', 'Nf6')).get('Bf4')).toBe(2);
  });

  it('counts a game the index has not reached yet as missing instead of guessing', async () => {
    await load(asWhite('1. e4 e5'));
    // a game the index has not seen – as it is while the index still builds
    const stats = posStats([...state.allGames, meta({ id: 9999, moves: 'd4 d5', plies: 2 })]);
    expect(stats.games).toBe(1);
    expect(stats.missing).toBe(1);
    expect(stats.at(after('d4')).size).toBe(0);
  });
});

describe('repIndex', () => {
  it('answers in a position another line of the repertoire reached', async () => {
    const id = await createRep('w', 'London');
    await addLines(id, [['d4', 'd5', 'Nf3', 'Nf6', 'Bf4'], ['d4', 'Nf6', 'Nf3', 'd5']]);
    const idx = await idxOf('w');
    expect(repEmpty(idx)).toBe(false);
    // the Indian move order ends where the other line answers Bf4
    expect(answersAt(idx, after('d4', 'Nf6', 'Nf3', 'd5')).map(a => a.san)).toContain('Bf4');
    expect(reaches(idx, after('d4', 'd5', 'Nf3', 'Nf6', 'Bf4'))).toBe(true);
  });

  it('holds nothing for a repertoire without moves', async () => {
    await createRep('w', 'leer');
    const idx = await idxOf('w');
    expect(repEmpty(idx)).toBe(true);
    expect(reaches(idx, after('d4'))).toBe(false);
  });
});

describe('gaps', () => {
  const games = asWhite('1. d4 d5 2. Nf3 Nf6 3. Bf4 e6 4. e3', '1. d4 Nf6 2. Nf3 d5 3. Bf4 c5');

  it('stops being a gap once another line of the repertoire answers that position', async () => {
    await load(games);
    const id = await createRep('w', 'London');
    await addLines(id, [['d4', 'Nf6', 'Nf3']]); // the Indian move order, with no answer to 2… d5 yet
    const stats = ownStats(state.allGames, 'w');
    expect(gaps(await idxOf('w'), stats, 'w', 1).map(g => g.reply)).toContain('d5');

    await addLines(id, [['d4', 'd5', 'Nf3', 'Nf6', 'Bf4']]); // the same position, reached the other way
    const holes = gaps(await idxOf('w'), stats, 'w', 1);
    expect(holes.map(g => g.reply)).not.toContain('d5');
    // what is left are the replies after 3. Bf4, and each carries the move the owner usually plays
    expect(holes.map(g => g.reply).sort()).toEqual(['c5', 'e6']);
    expect(holes.find(g => g.reply === 'e6')?.answer).toBe('e3');
  });

  it('has nothing to report without a repertoire', async () => {
    await load(games);
    await createRep('w', 'leer');
    expect(gaps(await idxOf('w'), ownStats(state.allGames, 'w'), 'w', 1)).toEqual([]);
  });
});

describe('suggestionGroups', () => {
  it('offers a second opening of the same colour when it carries its share of the games', async () => {
    await load(asWhite(
      '1. d4 d5 2. Nf3 Nf6 3. Bf4 e6', '1. d4 d5 2. Nf3 Nf6 3. Bf4 c5',
      '1. d4 d5 2. Nf3 Nf6 3. Bf4 Bf5', '1. d4 d5 2. Nf3 c5 3. e3',
      '1. d4 d5 2. c4 e6 3. Nc3 Nf6', '1. d4 d5 2. c4 e6 3. Nc3 c6',
    ));
    const groups = suggestionGroups(ownStats(state.allGames, 'w'), 'w', 2, []);
    // 2. c4 is played in two of the six games – few, but a fifth of the position's games
    expect(lines(groups).some(l => l.startsWith('d4 d5 Nf3'))).toBe(true);
    expect(lines(groups).some(l => l.startsWith('d4 d5 c4'))).toBe(true);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.every(g => g.name.length > 0)).toBe(true);
    // the blocks come in the order of the games behind them
    expect(groups.map(g => g.games)).toEqual([...groups.map(g => g.games)].sort((a, b) => b - a));
  });

  it('leaves out an alternative that is too rare in that position', async () => {
    await load(asWhite(
      '1. d4 d5 2. Nf3 Nf6', '1. d4 d5 2. Nf3 e6', '1. d4 d5 2. Nf3 c5',
      '1. d4 d5 2. Nf3 Bf5', '1. d4 d5 2. Nf3 c6', '1. d4 d5 2. c4 e6',
    ));
    const groups = suggestionGroups(ownStats(state.allGames, 'w'), 'w', 1, []);
    expect(lines(groups).some(l => l.startsWith('d4 d5 Nf3'))).toBe(true);
    expect(lines(groups).some(l => l.includes('c4'))).toBe(false); // one game in six is under a fifth
  });

  it('offers two move orders that end in the same position only once', async () => {
    await load(asWhite('1. d4 d5 2. Nf3 Nf6 3. Bf4 e6 4. e3', '1. d4 Nf6 2. Nf3 d5 3. Bf4 c5'));
    const groups = suggestionGroups(ownStats(state.allGames, 'w'), 'w', 1, []);
    expect(lines(groups)).toHaveLength(2); // not four, one per move order
  });

  it('marks a line one of the repertoires already holds instead of offering it again', async () => {
    await load(asWhite('1. d4 d5 2. Nf3 Nf6 3. Bf4 e6 4. e3'));
    const id = await createRep('w', 'London');
    await addLines(id, [['d4', 'Nf6', 'Nf3', 'd5', 'Bf4', 'e6', 'e3']]); // the other move order
    const groups = suggestionGroups(ownStats(state.allGames, 'w'), 'w', 1, [{ name: 'London', idx: await idxOf('w') }]);
    expect(lines(groups)).toEqual([]);
    const covered = groups.flatMap(g => g.covered);
    expect(covered).toHaveLength(1);
    expect(covered[0].inRep).toBe('London');
    expect(groups[0].where).toEqual(['London']);
  });
});

describe('prepare', () => {
  const THEM = 'Opp, One';
  // Their move order is the Indian one; the repertoire answers 4. Bg5 only in its queen's-gambit line.
  const theirGame = pgn(THEM, ME, '1. d4 Nf6 2. c4 e6 3. Nf3 d5 4. Bg5 Be7');
  const indian = ['d4', 'Nf6', 'c4', 'e6', 'Nf3', 'd5'];
  const queensGambit = ['d4', 'd5', 'c4', 'e6', 'Nf3', 'Nf6', 'Bg5', 'Be7'];
  const against = async (rep: Awaited<ReturnType<typeof idxOf>> | null) =>
    prepare({ games: state.allGames, key: nameKey(THEM), side: 'w', rep, mine: ownStats(state.allGames, 'b') });

  it('follows their line into the answer a repertoire line holds under another move order', async () => {
    await load([theirGame]);
    const id = await createRep('b', 'gegen d4');
    await addLines(id, [indian]);
    const open = await against(await idxOf('b'));
    expect(open.total).toBe(1);
    expect(open.gaps.map(g => g.sans.join(' '))).toEqual(['d4 Nf6 c4 e6 Nf3 d5 Bg5']);

    // the same position, reached the other way round: 4. Bg5 is answered after all
    await addLines(id, [queensGambit]);
    const closed = await against(await idxOf('b'));
    expect(closed.gaps).toEqual([]);
    expect(closed.covered.map(c => c.sans.join(' '))).toContain('d4 Nf6 c4 e6 Nf3 d5 Bg5 Be7');
    expect(closed.seen).toBe(1);
  });

  it('offers the move the owner usually plays for a gap', async () => {
    await load([pgn(THEM, ME, '1. Nf3 d5 2. d4 Nf6')]);
    const id = await createRep('b', 'gegen d4');
    await addLines(id, [['d4', 'd5']]);
    const p = await against(await idxOf('b'));
    expect(p.gaps.map(g => g.sans.join(' '))).toEqual(['Nf3']);
    expect(p.gaps[0].usual).toBe('d5'); // from the owner's own games with Black
  });

  it('marks a line they have never been taken down as untested', async () => {
    await load([pgn(THEM, ME, '1. d4 d5 2. c4')]);
    const id = await createRep('b', 'gegen d4');
    await addLines(id, [['d4', 'd5', 'c4', 'e6', 'Nf3', 'Nf6']]);
    const p = await against(await idxOf('b'));
    expect(p.gaps).toEqual([]);
    // the repertoire answers 2. c4 with e6, but no game of theirs ever went on from there
    expect(p.covered).toHaveLength(1);
    expect(p.covered[0]).toMatchObject({ sans: ['d4', 'd5', 'c4'], untested: true });
  });

  it('says when there is no repertoire and when none of their games ever met it', async () => {
    await load([pgn(ME, 'Opp, Two', '1. e4 c5 2. Nf3 d6')]);
    const id = await createRep('w', 'd4');
    await addLines(id, [['d4', 'd5']]);
    const opts = { games: state.allGames, key: nameKey('Opp, Two'), side: 'b' as const };
    const p = prepare({ ...opts, rep: await idxOf('w') });
    expect(p.noRep).toBe(false);
    expect(p.unmet).toBe(true); // they have never faced 1. d4
    const none = prepare({ ...opts, rep: null });
    expect(none.noRep).toBe(true);
    expect(none.unmet).toBeUndefined();
  });
});

describe('position index', () => {
  it('indexes a game set up from a position, which carries no move list', async () => {
    const setup = `[Event "Stellung"]\n[Site "?"]\n[Date "2024.02.02"]\n[White "${ME}"]\n[Black "A"]\n[Result "1-0"]\n[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n\n1. e4 Kd7 2. e5 1-0\n`;
    await load([setup]);
    const [g] = state.allGames;
    expect(g.moves).toBe(''); // read from the PGN instead
    expect(keysOf(g.id!)).toHaveLength(4); // the position it starts from and one per move
  });

  it('forgets a game that was deleted', async () => {
    await load(asWhite('1. e4 e5'));
    const [g] = state.allGames;
    expect(keysOf(g.id!)).toBeDefined();
    await deleteGames([g.id!]);
    await loadGames();
    await syncIndex(state.allGames);
    expect(keysOf(g.id!)).toBeUndefined();
  });
});
