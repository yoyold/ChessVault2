// The game report with a scripted engine instead of Stockfish: classification, accuracy and error counts.
import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import type { AnalyzeOpts, PV } from './engine';

// Scores per position (by FEN prefix) the fake engine returns; anything else is level.
const scripted = new Map<string, PV[]>();
/** The options of every search the report asked for. */
const searches: AnalyzeOpts[] = [];
vi.mock('./engine', async orig => {
  const real = await orig<typeof import('./engine')>();
  return {
    ...real,
    engine: {
      analyze: (fen: string, opts: AnalyzeOpts) => {
        searches.push(opts);
        const key = fen.split(' ').slice(0, 2).join(' ');
        const c = new Chess(fen);
        const first = c.moves({ verbose: true })[0];
        const fallback: PV[] = [{ depth: 10, cp: 0, pv: [first.from + first.to] }];
        return { job: { cancel() {} }, done: Promise.resolve(scripted.get(key) ?? fallback) };
      },
    },
  };
});

const { analyzeGame, countClasses, errorCounts, gamePhases, isError, phaseAccuracy, reportMovetime } = await import('./report');
type Report = import('./report').Report;
const { parseGame } = await import('./pgn');
const { mainline, START_FEN } = await import('./tree');

const keyAfter = (sans: string[]) => { const c = new Chess(); sans.forEach(s => c.move(s)); return c.fen().split(' ').slice(0, 2).join(' '); };

describe('analyzeGame', () => {
  it('classifies book moves, the best move and a blunder', async () => {
    // 1.e4 e5 are book; after 2.Qh5 the engine wants Nc6 – Black plays 2...Ke7?? which loses
    scripted.set(keyAfter(['e4', 'e5', 'Qh5']), [{ depth: 10, cp: 30, pv: ['b8c6'] }, { depth: 10, cp: 40, pv: ['g8f6'] }]);
    scripted.set(keyAfter(['e4', 'e5', 'Qh5', 'Ke7']), [{ depth: 10, cp: 900, pv: ['h5e5'] }]);
    scripted.set(keyAfter(['e4', 'e5']), [{ depth: 10, cp: 0, pv: ['d1h5'] }]);
    const g = parseGame('1. e4 e5 2. Qh5 Ke7 *');
    const progress = vi.fn();
    const r = (await analyzeGame(START_FEN, mainline(g.root), 10, progress, { cancelled: false }))!;
    expect(r.sans).toEqual(['e4', 'e5', 'Qh5', 'Ke7']);
    expect(r.evals).toHaveLength(5);
    expect(progress).toHaveBeenLastCalledWith(5, 5);
    expect(r.moves[0].cls).toBe('book');
    expect(r.moves[2].cls).toBe('book'); // the Parham attack is in the opening table
    expect(r.moves[3].cls).toBe('blunder');
    expect(r.moves[3]).toMatchObject({ san: 'Ke7', prev: 'd1h5' });
    expect(r.evals[2].bestSan).toBe('Qh5');
    expect(r.accW).toBeGreaterThan(r.accB);

    expect(errorCounts(r, true)).toEqual({ w: [0, 0, 0], b: [0, 0, 1] });
    expect(countClasses(r, true).blunder).toEqual([0, 1]);
  });

  it('scores checkmate and forced moves without the engine', async () => {
    scripted.clear();
    const g = parseGame('1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# *');
    const r = (await analyzeGame(START_FEN, mainline(g.root), 10, () => {}, { cancelled: false }))!;
    expect(r.evals[7].mate).toBe(0.5); // White has mated (positive = White mates)
  });

  it('judges a move against the engine outside the book: best, great (only move) and forced', async () => {
    scripted.clear();
    // K+R vs K, not a standard start, so no move is book
    const key = (f: string) => f.split(' ').slice(0, 2).join(' ');
    // a level position where only one move keeps the balance
    const fen = '4k3/8/8/8/8/8/4P3/4K2R w - - 0 1';
    scripted.set(key(fen), [{ depth: 10, cp: 50, pv: ['h1h8'] }, { depth: 10, cp: -400, pv: ['e2e4'] }]);
    scripted.set(key('4k2R/8/8/8/8/8/4P3/4K3 b - - 1 1'), [{ depth: 10, cp: 50, pv: ['e8e7'] }]);
    const g = parseGame(`[FEN "${fen}"]\n[SetUp "1"]\n\n1. Rh8+ *`);
    const r = (await analyzeGame(fen, mainline(g.root), 10, () => {}, { cancelled: false }))!;
    expect(r.moves[0].cls).toBe('great');
    expect(r.moves[0].acc).toBeGreaterThan(99);

    const fen2 = '7k/8/8/8/8/8/8/K6R w - - 0 1';
    scripted.set(key(fen2), [{ depth: 10, cp: 900, pv: ['h1h2'] }, { depth: 10, cp: 895, pv: ['h1h3'] }]);
    const g2 = parseGame(`[FEN "${fen2}"]\n[SetUp "1"]\n\n1. Rh2 *`);
    const r2 = (await analyzeGame(fen2, mainline(g2.root), 10, () => {}, { cancelled: false }))!;
    expect(r2.moves[0].cls).toBe('best');

    // Black king in the corner with a single legal move (Kg8)
    const fen3 = '7k/8/6K1/8/8/8/8/R7 b - - 0 1';
    const g3 = parseGame(`[FEN "${fen3}"]\n[SetUp "1"]\n\n1... Kg8 *`);
    const r3 = (await analyzeGame(fen3, mainline(g3.root), 10, () => {}, { cancelled: false }))!;
    expect(r3.moves[0]).toMatchObject({ cls: 'forced', acc: 100 });
  });

  it('searches with one thread and a time limit, so a position that never reaches the depth cannot stall the report', async () => {
    scripted.clear();
    const g = parseGame('1. e4 e5 *');
    for (const depth of [10, 14, 18, 22]) {
      searches.length = 0;
      await analyzeGame(START_FEN, mainline(g.root), depth, () => {}, { cancelled: false });
      expect(searches).toEqual(Array(3).fill({ depth, movetime: reportMovetime(depth), multipv: 2, threads: 1 }));
      expect(reportMovetime(depth)).toBeGreaterThan(0);
    }
    expect(reportMovetime(22)).toBeGreaterThan(reportMovetime(14)); // a deeper report may take longer
  });

  it('returns null when cancelled', async () => {
    const g = parseGame('1. e4 e5 *');
    expect(await analyzeGame(START_FEN, mainline(g.root), 10, () => {}, { cancelled: true })).toBeNull();
  });

  it('knows which classes are errors', () => {
    expect(isError('mistake')).toBe(true);
    expect(isError('good')).toBe(false);
  });
});

describe('nagColor', () => {
  it('colours the owner\'s move symbols like the report classes they stand for', async () => {
    const { CLASS_INFO, INTERESTING_COLOR, nagColor } = await import('./report');
    expect(nagColor(1)).toBe(CLASS_INFO.great.color);
    expect(nagColor(3)).toBe(CLASS_INFO.brilliant.color);
    expect(nagColor(2)).toBe(CLASS_INFO.mistake.color);
    expect(nagColor(4)).toBe(CLASS_INFO.blunder.color);
    expect(nagColor(6)).toBe(CLASS_INFO.inaccuracy.color);
    expect(nagColor(5)).toBe(INTERESTING_COLOR);
    expect(nagColor(14)).toBeUndefined();
  });
});

describe('game phases', () => {
  const fensOf = (sans: string[]) => { const c = new Chess(); return [c.fen(), ...sans.map(s => (c.move(s), c.fen()))]; };

  it('starts in the opening and stays there while both back ranks are full', () => {
    expect(gamePhases(fensOf(['e4', 'e5', 'Nf3', 'Nc6']))).toEqual(Array(5).fill('opening'));
  });

  it('reaches the middlegame once a side has cleared its back rank', () => {
    const sans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'd3', 'd6', 'Be3', 'Be6', 'Nc3', 'Nf6', 'Qd2'];
    const p = gamePhases(fensOf(sans));
    // after Nc3 White's back rank still holds R, Q, K, R – four, not yet sparse
    expect(p[11]).toBe('opening');
    // Qd2 leaves R, K, R
    expect(p[13]).toBe('middlegame');
  });

  it('calls six pieces or fewer an endgame, and a phase never goes back', () => {
    const fens = ['4k3/8/8/8/8/8/8/R3K2R w - - 0 1', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'];
    expect(gamePhases(fens)).toEqual(['endgame', 'endgame']);
    expect(gamePhases(['r3k2r/8/8/8/8/8/8/R2QK2R w - - 0 1'])).toEqual(['endgame']);
    expect(gamePhases(['rn2k2r/8/8/8/8/8/8/RN1QK2R w - - 0 1'])).toEqual(['middlegame']); // seven pieces, sparse back ranks
  });
});

describe('phaseAccuracy', () => {
  const move = (acc: number) => ({ cls: 'best' as const, loss: 0, acc });
  const rep = (accs: number[]): Report => ({ depth: 10, sans: [], evals: [], moves: accs.map(move), accW: 0, accB: 0, created: 0 });
  const OPEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const OPEN_B = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const END_W = '4k3/8/8/8/8/8/8/R3K3 w - - 0 1';
  const END_B = '4k3/8/8/8/8/8/8/R3K3 b - - 0 1';

  it('splits the moves by phase and side', () => {
    const out = phaseAccuracy(rep([100, 80, 60, 40]), [OPEN, OPEN_B, END_W, END_B]);
    expect(out.opening).toEqual({ w: 100, b: 80 });
    expect(out.endgame).toEqual({ w: 60, b: 40 });
    expect(out.middlegame).toBeUndefined();
  });

  it('leaves out a side without a move in that phase', () => {
    const out = phaseAccuracy(rep([90]), [END_B]);
    expect(out).toEqual({ endgame: { b: 90 } });
  });

  it('agrees with the whole-game accuracy of a real report', async () => {
    const g = parseGame('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 *');
    const line = mainline(g.root);
    const r = (await analyzeGame(START_FEN, line, 10, () => {}, { cancelled: false }))!;
    const out = phaseAccuracy(r, [START_FEN, ...line.slice(0, -1).map(n => n.fen)]);
    expect(out.opening).toEqual({ w: r.accW, b: r.accB });
  });
});
