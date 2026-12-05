// The endgame tablebase against a fake of Lichess' Syzygy service: how an answer is read, how the
// verdict for a single move is turned round, the cache by position and the messages the panel shows
// when the service says no. The rate limit both services share is pinned in `masters.test.ts`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedTablebase, categoryLabel, fetchTablebase, MAX_MEN, menOf, moveOutcome, type Category } from './tablebase';

/** King and pawn against king – one position per test, so the module's cache keeps them apart. */
const pos = (file: string) => `8/8/8/8/8/${file}k4/${file}P4/${file}K4 w - - 0 1`.replace(/\$\{file\}/g, file);
const [A, B, C, D, E, F, G] = ['1', '2', '3', '4', '5', '6', '7'].map(pos);

const ANSWER = {
  category: 'win', dtz: 1, dtm: 17, checkmate: false, stalemate: false, insufficient_material: false,
  moves: [
    { uci: 'e2e4', san: 'e4', category: 'loss', dtz: -16, dtm: -16, zeroing: true, checkmate: false, stalemate: false },
    { uci: 'e1d2', san: 'Kd2', category: 'draw', dtz: 0, dtm: null, zeroing: false, checkmate: false, stalemate: false },
  ],
};

/** Stubs the service with one answer and hands back the spy, for the URL it was asked for. */
function serve(body: unknown, status = 200) {
  const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', f);
  return f;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('menOf', () => {
  it('counts the men on the board and nothing else of the FEN', () => {
    expect(menOf('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBe(32);
    expect(menOf(A)).toBe(3);
    // the letters of the castling field would count as kings if the whole FEN were read
    expect(menOf('8/8/8/8/8/4k3/4P3/4K3 b kq - 0 1')).toBe(3);
    expect(MAX_MEN).toBe(7); // Syzygy covers no more, and the tab only appears below it
  });
});

describe('the point of view of a verdict', () => {
  it('turns a move around: the service answers for the side that moves after it', () => {
    expect(moveOutcome('loss')).toBe('win');
    expect(moveOutcome('blessed-loss')).toBe('win');
    expect(moveOutcome('maybe-loss')).toBe('win');
    expect(moveOutcome('draw')).toBe('draw');
    expect(moveOutcome('win')).toBe('loss');
    expect(moveOutcome('cursed-win')).toBe('loss');
    expect(moveOutcome('maybe-win')).toBe('loss');
    expect(moveOutcome('unknown')).toBe('unknown');
  });

  it('names every verdict, the 50-move cases included', () => {
    const all: Category[] = ['win', 'cursed-win', 'maybe-win', 'draw', 'blessed-loss', 'maybe-loss', 'loss', 'unknown'];
    expect(all.map(categoryLabel)).toEqual([
      'Gewinn',
      'Gewinn, aber remis nach der 50-Züge-Regel',
      'Gewinn (ohne 50-Züge-Regel sicher)',
      'Remis',
      'Verlust, aber remis nach der 50-Züge-Regel',
      'Verlust (ohne 50-Züge-Regel sicher)',
      'Verlust',
      'unbekannt',
    ]);
  });
});

describe('fetchTablebase', () => {
  it('asks for the position and reads the answer', async () => {
    const f = serve(ANSWER);
    const r = await fetchTablebase(A);
    expect(f).toHaveBeenCalledTimes(1);
    const url = String(f.mock.calls[0][0]);
    expect(url.startsWith('https://tablebase.lichess.ovh/standard?fen=')).toBe(true);
    expect(decodeURIComponent(url.split('fen=')[1])).toBe(A); // the whole FEN, not the position key
    expect(r).toMatchObject({ category: 'win', dtz: 1, dtm: 17, checkmate: false, insufficient: false });
    expect(r.moves.map(m => m.san)).toEqual(['e4', 'Kd2']);
    expect(r.moves[0]).toMatchObject({ uci: 'e2e4', dtz: -16, zeroing: true });
    // 1. e4 is a loss for the side that answers it, so it wins for the one playing it
    expect(moveOutcome(r.moves[0].category)).toBe('win');
  });

  it('fills in what the service leaves out', async () => {
    serve({ moves: [{ uci: 'e2e4', san: 'e4' }] });
    const r = await fetchTablebase(B);
    expect(r).toMatchObject({ category: 'unknown', dtz: null, dtm: null, checkmate: false, stalemate: false, insufficient: false });
    expect(r.moves[0]).toMatchObject({ category: 'unknown', dtz: null, dtm: null, zeroing: false, checkmate: false, stalemate: false });
  });

  it('reads a position the service answers without moves', async () => {
    serve({ category: 'draw', insufficient_material: true, stalemate: true });
    const r = await fetchTablebase(C);
    expect(r).toMatchObject({ category: 'draw', insufficient: true, stalemate: true });
    expect(r.moves).toEqual([]);
  });

  it('keeps an answer by position, so the move counters do not fetch it again', async () => {
    const f = serve(ANSWER);
    const first = await fetchTablebase(D);
    const later = D.replace('0 1', '12 34'); // the same position, further on in the game
    expect(cachedTablebase(later)).toBe(first);
    expect(await fetchTablebase(later)).toBe(first);
    expect(f).toHaveBeenCalledTimes(1);
    expect(cachedTablebase(E)).toBeUndefined(); // a position nobody has asked for yet
  });

  it('turns a refusal into a message the panel can show, and caches nothing', async () => {
    serve({}, 429);
    await expect(fetchTablebase(E)).rejects.toThrow('zu viele Anfragen');
    serve({}, 500);
    await expect(fetchTablebase(F)).rejects.toThrow('Tablebase-Fehler 500');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(fetchTablebase(G)).rejects.toThrow('Tablebase nicht erreichbar.');
    expect(cachedTablebase(E)).toBeUndefined();
  });

  it('lets an abort through as an abort, so a left position is no error', async () => {
    // What the browser throws is a DOMException, which is an Error there; jsdom's is not, so the
    // abort is modelled by the shape the code goes by.
    const abort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw abort; }));
    await expect(fetchTablebase('8/8/8/8/8/8/6kP/6K1 w - - 0 1')).rejects.toMatchObject({ name: 'AbortError' });
  });
});
