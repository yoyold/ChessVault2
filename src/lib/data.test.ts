// Integration tests over the IndexedDB layer: import, duplicates, merge, delete, backup, the store,
// repertoires, notes and the position index – everything that touches stored data.
import { beforeEach, describe, expect, it } from 'vitest';
import { db, deleteGames, shardOf, updateGame } from './db';
import { importPgnText } from './importers';
import { exportBackup, importBackup } from './sync';
import { loadGames, mergePlayers, mySide, openGame, readTitles, setPlayer, setPool, setSettings, setView, state } from './store';
import { findPosition, posKey, syncIndex } from './posindex';
import { addLines, createRep, ensureRep, loadRep, loadReps, removeLine, renameRep, repIndex, repName, repsOf, targetRep, deleteRep, gaps, ownStats, suggestionGroups } from './repertoire';
import { deleteNote, noteFor, parseTags, saveNote } from './notes';
import { openingReport } from './openingreport';
import { prepare } from './prep';
import { parseGame, parseHeaders } from './pgn';
import { mainline, START_FEN } from './tree';
import { nameKey } from './meta';
import { ANNOTATED, resetDb, SCHOLARS_MATE } from '../test/fixtures';

const game = (white: string, black: string, moves: string, result = '1-0', extra = '') =>
  `[Event "Test"]\n[Site "Club"]\n[Date "2024.01.01"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n${extra}\n${moves} ${result}\n`;

beforeEach(async () => {
  await resetDb();
  setSettings({ me: 'Dony, Lukas' });
  await loadGames();
});

describe('readTitles', () => {
  it('reads the titles of games stored before they were kept in the record, once', async () => {
    await importPgnText(game('Carlsen', 'Muster', '1. e4 e5', '1-0', '[WhiteTitle "GM"]') + '\n' + game('A', 'B', '1. d4 d5'), 'PGN');
    // records as an older version stored them, and the flag not yet set
    await db.games.toCollection().modify(g => { delete g.whiteTitle; delete g.blackTitle; });
    await db.kv.delete('titlesRead');
    const games = await db.games.toArray();
    await readTitles(games);
    const byWhite = Object.fromEntries((await db.games.toArray()).map(g => [g.white, g]));
    expect(byWhite.Carlsen).toMatchObject({ whiteTitle: 'GM', blackTitle: '' });
    expect(byWhite.A.whiteTitle).toBeUndefined(); // nothing to write, so it is not marked for upload
    expect(games.find(g => g.white === 'Carlsen')!.whiteTitle).toBe('GM');
    // the second run reads nothing
    await db.games.toCollection().modify(g => { delete g.whiteTitle; });
    await readTitles(games);
    expect((await db.games.toArray()).find(g => g.white === 'Carlsen')!.whiteTitle).toBeUndefined();
  });
});

describe('importPgnText', () => {
  it('imports games and skips duplicates and garbage', async () => {
    const r1 = await importPgnText(SCHOLARS_MATE + '\n' + ANNOTATED, 'PGN', undefined, ['Verein']);
    expect(r1).toMatchObject({ added: 2, duplicates: 0, failed: 0 });
    const r2 = await importPgnText(SCHOLARS_MATE.replace('Dony, Lukas', 'Dony,Lukas'), 'PGN');
    expect(r2).toMatchObject({ added: 0, duplicates: 1 });
    expect(await db.games.count()).toBe(2);
    expect((await db.games.toArray()).every(g => g.tags.includes('Verein') && g.dirty === 1)).toBe(true);
    const r3 = await importPgnText('this is not a pgn', 'PGN');
    expect(r3.failed).toBe(1);
  });

  it('counts a duplicate inside one file once', async () => {
    const r = await importPgnText(SCHOLARS_MATE + '\n' + SCHOLARS_MATE, 'PGN');
    expect(r).toMatchObject({ added: 1, duplicates: 1 });
  });

  it('merges annotations into a stored game when asked to', async () => {
    await importPgnText(SCHOLARS_MATE, 'PGN');
    const annotated = SCHOLARS_MATE.replace('3. Qh5', '3. Qh5 {[%bot] threatens mate}').replace('[Result "1-0"]', '[Result "1-0"]\n[Annotator "Hermes"]');
    const r = await importPgnText(annotated, 'Eingang', undefined, [], true);
    expect(r.merged).toBe(1);
    const row = (await db.pgns.toArray())[0];
    const g = parseGame(row.pgn);
    expect(mainline(g.root)[4].botComment).toBe('threatens mate');
    expect(g.headers.Annotator).toBe('Hermes');
    // the same annotations again change nothing
    expect((await importPgnText(annotated, 'Eingang', undefined, [], true)).merged).toBe(0);
  });

  it('imports a deleted game again', async () => {
    await importPgnText(SCHOLARS_MATE, 'PGN');
    const [g] = await db.games.toArray();
    await deleteGames([g.id!]);
    expect((await importPgnText(SCHOLARS_MATE, 'PGN')).added).toBe(1);
    const rows = await db.games.toArray();
    expect(rows.filter(r => !r.deleted)).toHaveLength(1);
  });
});

describe('db', () => {
  it('deletes as a tombstone and drops PGN and report', async () => {
    await importPgnText(SCHOLARS_MATE, 'PGN');
    const [g] = await db.games.toArray();
    await updateGame(g.id!, { fav: true }, undefined, { depth: 1, sans: [], evals: [], moves: [], accW: 0, accB: 0, created: 0 });
    expect(await db.reports.count()).toBe(1);
    await deleteGames([g.id!]);
    const after = await db.games.get(g.id!);
    expect(after).toMatchObject({ deleted: true, moves: '', dirty: 1 });
    expect(await db.pgns.count()).toBe(0);
    expect(await db.reports.count()).toBe(0);
  });

  it('spreads uids over 64 shards deterministically', () => {
    expect(shardOf('abc')).toBe(shardOf('abc'));
    const shards = new Set(Array.from({ length: 500 }, (_, i) => shardOf('uid' + i)));
    expect(shards.size).toBeGreaterThan(50);
    expect(Math.max(...shards)).toBeLessThan(64);
  });
});

describe('backup', () => {
  it('round-trips games, PGN and tombstones', async () => {
    await importPgnText(SCHOLARS_MATE + '\n' + ANNOTATED, 'PGN');
    const [a] = await db.games.toArray();
    await deleteGames([a.id!]);
    const text = await exportBackup();
    expect(JSON.parse(text)).toMatchObject({ app: 'caissa', format: 1 });
    await resetDb();
    // the tombstone is restored too, but only live games count as applied
    expect(await importBackup(text)).toBe(1);
    const rows = await db.games.toArray();
    expect(rows.filter(r => r.deleted)).toHaveLength(1);
    const live = rows.find(r => !r.deleted)!;
    expect((await db.pgns.get(live.id!))?.pgn).toContain('[Event');
    // importing again applies nothing: the stored versions are as new
    expect(await importBackup(text)).toBe(0);
  });

  it('rejects files that are no backup', async () => {
    await expect(importBackup('{"app":"other"}')).rejects.toThrow('keine ChessVault2-Sicherungsdatei');
  });
});

describe('store', () => {
  it('loads games, keeps reps and notes apart and repairs old dates', async () => {
    await importPgnText(SCHOLARS_MATE, 'PGN');
    const [g] = await db.games.toArray();
    await db.games.update(g.id!, { date: '01.03.2024' });
    await ensureRep('w');
    await saveNote(START_FEN, 'start', []);
    await loadGames();
    expect(state.allGames).toHaveLength(1);
    expect(state.allGames[0].date).toBe('2024.03.01');
    expect(state.reps).toHaveLength(1);
    expect(state.notes).toHaveLength(1);
  });

  it('splits over-the-board and online games into pools', async () => {
    await importPgnText(SCHOLARS_MATE + '\n' + game('a', 'b', '1. d4 d5', '1-0', '[Site "https://lichess.org/abcdEFGH"]'), 'PGN');
    await loadGames();
    setPool('otb');
    expect(state.games.map(g => g.white)).toEqual(['Dony, Lukas']);
    setPool('online');
    expect(state.games.map(g => g.white)).toEqual(['a']);
    setPool('otb');
  });

  it('merges player names in records, PGN, both pools, the open game and the dossier', async () => {
    await importPgnText([
      game('Carlsen, M.', 'Muster', '1. e4 e5'),
      game('Muster', 'Magnus Carlsen', '1. d4 d5', '0-1', '[Site "https://lichess.org/abcdEFGH"]'),
      game('Carlsen, Magnus', 'Other', '1. c4 c5'),
      game('A', 'B', '1. Nf3 Nf6'),
    ].join('\n'), 'PGN');
    await loadGames();
    await db.games.toCollection().modify({ dirty: 0 });
    const first = state.allGames.find(g => g.white === 'Carlsen, M.')!;
    await openGame(first.id!);
    setPlayer('carlsen, m.');
    const n = await mergePlayers(['Carlsen, M.', 'Magnus Carlsen', 'Carlsen, Magnus'], ' Carlsen, Magnus ');
    expect(n).toBe(2); // the third game already carries the name
    const rows = await db.games.toArray();
    const names = rows.map(g => [g.white, g.black, g.dirty]).sort();
    expect(names).toEqual([
      ['A', 'B', 0], ['Carlsen, Magnus', 'Muster', 1], ['Carlsen, Magnus', 'Other', 0], ['Muster', 'Carlsen, Magnus', 1],
    ]);
    for (const r of rows) {
      const h = parseHeaders((await db.pgns.get(r.id!))!.pgn);
      expect([h.White, h.Black]).toEqual([r.white, r.black]);
    }
    expect(state.allGames.filter(g => [g.white, g.black].includes('Carlsen, Magnus'))).toHaveLength(3);
    expect(state.session.game.headers.White).toBe('Carlsen, Magnus');
    expect(state.player).toBe('Carlsen, Magnus');
    expect(await mergePlayers([], 'X')).toBe(0);
    expect(await mergePlayers(['A'], ' ')).toBe(0);
    setView('db');
  });

  it('finds the owner\'s side', () => {
    expect(mySide({ white: 'Dony, Lukas', black: 'X' })).toBe('w');
    expect(mySide({ white: 'X', black: 'dony, lukas' })).toBe('b');
    expect(mySide({ white: 'X', black: 'Y' })).toBeNull();
  });
});

describe('position notes', () => {
  it('creates, updates and removes a note', async () => {
    await saveNote(START_FEN, 'opening thoughts', ['plan']);
    expect(noteFor(START_FEN)?.note).toMatchObject({ text: 'opening thoughts', tags: ['plan'] });
    // the halfmove clock does not make it another position
    expect(noteFor(START_FEN.replace(' 0 1', ' 3 7'))).toBeTruthy();
    await saveNote(START_FEN, 'changed', []);
    expect(noteFor(START_FEN)?.note?.text).toBe('changed');
    await saveNote(START_FEN, '', []);
    expect(noteFor(START_FEN)).toBeUndefined();
  });

  it('deletes by id and parses tags', async () => {
    await saveNote(START_FEN, 'x', []);
    await deleteNote(noteFor(START_FEN)!.id!);
    expect(noteFor(START_FEN)).toBeUndefined();
    expect(parseTags('a, b; a ,,')).toEqual(['a', 'b']);
  });
});

describe('repertoires', () => {
  it('creates the default repertoire once with the fixed uid', async () => {
    const id = await ensureRep('b');
    expect(await ensureRep('b')).toBe(id);
    expect(state.reps[0].uid).toBe('repertoire-b');
    expect(repName(state.reps[0])).toBe('Standard');
    expect(await targetRep('b')).toBe(id);
  });

  it('adds and removes lines, renames, and keeps several per colour', async () => {
    const id = await createRep('w', 'Main');
    expect(state.reps[0].uid).toBe('repertoire-w');
    expect(await addLines(id, [['e4', 'e5', 'Nf3'], ['e4', 'c5', 'Nf3']])).toBe(5);
    expect(await addLines(id, [['e4', 'e5', 'Nf3']])).toBe(0);
    const rep = await loadRep('w');
    expect(rep!.game.root.children[0].children.map(c => c.san)).toEqual(['e5', 'c5']);
    expect(await removeLine(id, ['e4', 'c5'])).toBe(true);
    expect(await removeLine(id, ['d4'])).toBe(false);

    const second = await createRep('w', 'Sideline');
    await renameRep(second, 'London');
    expect(repsOf('w').map(repName)).toEqual(['Main', 'London']);
    expect(await targetRep('w')).toBeNull(); // two to choose from
    expect((await loadReps('w')).length).toBe(2);
    await deleteRep(second);
    expect(repsOf('w')).toHaveLength(1);
  });
});

describe('position index and what reads it', () => {
  const pgns = [
    game('Dony, Lukas', 'A', '1. e4 c5 2. Nf3 d6'),
    game('Dony, Lukas', 'B', '1. e4 c5 2. Nf3 Nc6'),
    game('Dony, Lukas', 'C', '1. e4 e5 2. Nf3 Nc6'),
    game('Dony, Lukas', 'D', '1. Nf3 c5 2. e4 d6', '0-1'), // transposes to game A
    game('Opp, One', 'Dony, Lukas', '1. d4 d5 2. c4 c6', '1/2-1/2'),
    game('Opp, One', 'X', '1. d4 Nf6 2. c4 e6', '1-0'),
  ];

  beforeEach(async () => {
    await importPgnText(pgns.join('\n'), 'PGN');
    await loadGames();
    await syncIndex(state.allGames);
  });

  it('finds a position regardless of move order', () => {
    const fen = 'rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3';
    expect(findPosition(fen)).toHaveLength(2);
    expect(posKey(fen)).toBe('rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -');
  });

  it('lets a call made during a run wait until its own games are in the index', async () => {
    const before = state.allGames.slice();
    await importPgnText(game('Late', 'Comer', '1. b3 e5'), 'PGN');
    const all = await db.games.toArray();
    // A run that has to drop a game first waits on the database before it indexes anything …
    const running = syncIndex(before.slice(1));
    // … so this call finds it in progress, and must not return before the new game is in.
    await syncIndex(all);
    expect(findPosition('rnbqkbnr/pppppppp/8/8/8/1P6/P1PPPPPP/RNBQKBNR b KQkq - 0 1')).toHaveLength(1);
    expect(findPosition(START_FEN)).toHaveLength(7);
    await running;
  });

  it('builds an opening report for a position', () => {
    const r = openingReport(state.allGames, START_FEN, ['dony, lukas']);
    expect(r.total).toBe(6);
    expect(r.moves.map(m => m.san)).toEqual(expect.arrayContaining(['e4', 'd4', 'Nf3']));
    expect(r.own?.side).toBeDefined();
  });

  it('suggests the owner\'s lines and finds repertoire gaps', async () => {
    const stats = ownStats(state.allGames, 'w');
    expect(stats.games).toBe(4);
    expect(stats.top(START_FEN)).toBe('e4');
    const groups = suggestionGroups(stats, 'w', 1, []);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.flatMap(g => g.open).some(s => s.sans[0] === 'e4')).toBe(true);

    const id = await createRep('w', 'e4');
    await addLines(id, [['e4', 'c5', 'Nf3']]);
    const idx = repIndex((await loadReps('w')).map(r => r.game.root));
    const holes = gaps(idx, stats, 'w', 1);
    expect(holes.map(h => h.reply)).toContain('e5');
    expect(holes.map(h => h.reply)).not.toContain('c5');
    const covered = suggestionGroups(stats, 'w', 1, [{ name: 'e4', idx }]);
    expect(covered.flatMap(g => g.covered).length).toBeGreaterThan(0);
  });

  it('prepares against an opponent', async () => {
    const id = await createRep('b', 'vs d4');
    await addLines(id, [['d4', 'd5']]);
    const idx = repIndex((await loadReps('b')).map(r => r.game.root));
    const p = prepare({ games: state.allGames, key: nameKey('Opp, One'), side: 'w', rep: idx });
    expect(p.total).toBe(2);
    expect(p.noRep).toBe(false);
    expect(p.gaps.length + p.covered.length).toBeGreaterThan(0);
  });
});
