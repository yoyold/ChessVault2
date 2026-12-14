// The masters database against a fake of Lichess' opening explorer: the query it sends, how an answer
// is read, the cache by position, the PGN export and the rate limit – the last one is the code both
// external services share, so it is pinned here once.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedLichess, cachedMasters, fetchLichessDb, fetchMasterPgn, fetchMasters, getLichessToken, MAX_PLIES, setLichessToken } from './masters';

/** One position per test, so the module's cache keeps them apart. */
const pos = (n: number) => `rnbqkbnr/pppppppp/8/8/8/${n}N5/PPPPPPPP/R1BQKBNR b KQkq - 0 1`.replace(`${n}N5`, n ? `${n}N${7 - n}` : 'N7');
const [A, B, C, D, E, F] = [0, 1, 2, 3, 4, 5].map(pos);

const ANSWER = {
  white: 10, draws: 6, black: 4,
  moves: [
    { san: 'e4', uci: 'e2e4', white: 5, draws: 3, black: 2, averageRating: 2531, opening: { eco: 'B00', name: "King's Pawn Game" } },
    { san: 'd4', uci: 'd2d4', white: 5, draws: 3, black: 2, averageRating: null, opening: null },
  ],
  topGames: [
    { id: 'abcd1234', winner: 'white', year: 1997, white: { name: 'Kasparov, G', rating: 2820 }, black: { name: 'Karpov, A', rating: 2745 } },
    { id: 'efgh5678', winner: null, year: 2001, white: { name: 'Kramnik, V', rating: 2800 }, black: { name: 'Anand, V', rating: 2790 } },
    { id: 'ijkl9012', winner: 'black', year: 2010, white: { name: 'Carlsen, M', rating: 2826 }, black: { name: 'Nakamura, H', rating: 2741 } },
  ],
};

/** Stubs the explorer with one answer and hands back the spy, for the URL it was asked for. */
function serve(body: unknown, status = 200) {
  const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', f);
  return f;
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('fetchMasters', () => {
  it('asks the explorer for the position with the limits the views count on', async () => {
    const f = serve(ANSWER);
    await fetchMasters(A);
    const url = new URL(String(f.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://explorer.lichess.ovh/masters');
    expect(url.searchParams.get('fen')).toBe(A);
    expect(url.searchParams.get('moves')).toBe('15');
    expect(url.searchParams.get('topGames')).toBe('10');
    expect(MAX_PLIES).toBe(50); // deeper than this the explorer answers nothing, and the view stops asking
  });

  it('reads the moves and the games out of the answer', async () => {
    serve(ANSWER);
    const d = await fetchMasters(B);
    expect(d).toMatchObject({ total: 20, w: 10, d: 6, b: 4 });
    expect(d.moves.map(m => m.san)).toEqual(['e4', 'd4']);
    expect(d.moves[0]).toMatchObject({ uci: 'e2e4', n: 10, w: 5, d: 3, b: 2, elo: 2531, eco: 'B00', opening: "King's Pawn Game" });
    // a move the explorer knows no rating or opening for
    expect(d.moves[1]).toMatchObject({ elo: 0, eco: '', opening: '' });
    expect(d.games.map(g => g.result)).toEqual(['1-0', '1/2-1/2', '0-1']); // winner null is the draw
    expect(d.games[0]).toMatchObject({ id: 'abcd1234', white: 'Kasparov, G', whiteElo: 2820, black: 'Karpov, A', blackElo: 2745, year: 1997 });
  });

  it('reads a position the explorer knows nothing about', async () => {
    serve({ white: 0, draws: 0, black: 0 });
    const d = await fetchMasters(C);
    expect(d).toMatchObject({ total: 0, moves: [], games: [] });
  });

  it('keeps an answer by position, so the move counters do not fetch it again', async () => {
    const f = serve(ANSWER);
    const first = await fetchMasters(D);
    const later = D.replace('0 1', '14 27'); // the same position, further on in the game
    expect(cachedMasters(later)).toBe(first);
    expect(await fetchMasters(later)).toBe(first);
    expect(f).toHaveBeenCalledTimes(1);
    expect(cachedMasters(E)).toBeUndefined(); // a position nobody has asked for yet
  });

  it('turns a refusal into a message the panel can show, and caches nothing', async () => {
    serve({}, 429);
    await expect(fetchMasters(E)).rejects.toThrow('zu viele Anfragen');
    serve({}, 503);
    await expect(fetchMasters(F)).rejects.toThrow('Lichess-Fehler 503');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(fetchMasters(pos(6))).rejects.toThrow('Meisterdatenbank nicht erreichbar.');
    expect(cachedMasters(E)).toBeUndefined();
  });

  it('lets an abort through as an abort, so a left position is no error', async () => {
    // What the browser throws is a DOMException, which is an Error there; jsdom's is not, so the
    // abort is modelled by the shape the code goes by.
    const abort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw abort; }));
    await expect(fetchMasters(pos(7))).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('fetchMasterPgn', () => {
  it('asks for the game as PGN', async () => {
    const f = vi.fn(async () => new Response('[Event "It"]\n\n1. e4 e5 *', { status: 200 }));
    vi.stubGlobal('fetch', f);
    expect(await fetchMasterPgn('abcd1234')).toContain('1. e4 e5');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe('https://lichess.org/game/export/abcd1234');
    expect(init.headers).toMatchObject({ Accept: 'application/x-chess-pgn' });
  });

  it('says so when the game is not to be had', async () => {
    serve('', 404);
    await expect(fetchMasterPgn('nope')).rejects.toThrow('Lichess-Fehler 404');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(fetchMasterPgn('nope')).rejects.toThrow('Meisterpartie nicht erreichbar.');
  });
});

describe('fetchLichessDb', () => {
  const Q = { speeds: ['rapid', 'blitz'], ratings: [2000, 1800] };
  afterEach(() => setLichessToken(''));

  it('keeps the token in this browser alone, and an empty one removes it', () => {
    setLichessToken('  lip_abc ');
    expect(getLichessToken()).toBe('lip_abc');
    expect(localStorage.getItem('caissa.lichessToken')).toBe('lip_abc');
    setLichessToken('');
    expect(getLichessToken()).toBe('');
    expect(localStorage.getItem('caissa.lichessToken')).toBeNull();
  });

  it('asks nothing without a token and says where to put one', async () => {
    const f = serve(ANSWER);
    await expect(fetchLichessDb(pos(8), Q)).rejects.toThrow('Zugriffstoken');
    expect(f).not.toHaveBeenCalled();
  });

  it('sends the token and the choice of speeds and ratings, in the explorer\'s order', async () => {
    setLichessToken('lip_abc');
    const f = serve({ ...ANSWER, topGames: [{ id: 'q1', winner: 'black', month: '2024-03', speed: 'blitz', white: { name: 'a', rating: 2010 }, black: { name: 'b', rating: 2050 } }] });
    const d = await fetchLichessDb(pos(9), Q);
    const [u, init] = f.mock.calls[0];
    const url = new URL(String(u));
    expect(url.origin + url.pathname).toBe('https://explorer.lichess.ovh/lichess');
    expect(url.searchParams.get('speeds')).toBe('blitz,rapid');
    expect(url.searchParams.get('ratings')).toBe('1800,2000');
    expect(url.searchParams.get('recentGames')).toBe('0');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer lip_abc' });
    // Lichess games carry the month instead of the year, and their speed
    expect(d.games[0]).toMatchObject({ id: 'q1', result: '0-1', year: 2024, speed: 'blitz' });
  });

  it('leaves the speeds and ratings out when none is chosen, which means all', async () => {
    setLichessToken('lip_abc');
    const f = serve(ANSWER);
    await fetchLichessDb(pos(10), { speeds: [], ratings: [] });
    const url = new URL(String(f.mock.calls[0][0]));
    expect(url.searchParams.has('speeds')).toBe(false);
    expect(url.searchParams.has('ratings')).toBe(false);
  });

  it('caches by position and choice, apart from the masters', async () => {
    setLichessToken('lip_abc');
    const f = serve(ANSWER);
    const fen = pos(11);
    const d = await fetchLichessDb(fen, Q);
    expect(cachedLichess(fen, { speeds: ['blitz', 'rapid'], ratings: [1800, 2000] })).toBe(d); // order does not matter
    expect(cachedLichess(fen, { speeds: ['blitz'], ratings: [1800, 2000] })).toBeUndefined();
    expect(cachedMasters(fen)).toBeUndefined();
    await fetchLichessDb(fen, Q);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('names a refused token', async () => {
    setLichessToken('lip_bad');
    serve({}, 401);
    await expect(fetchLichessDb(pos(12), Q)).rejects.toThrow('Zugriffstoken abgelehnt');
  });
});

// Last in the file: it leaves the sent requests in the module's window, which would make a later test wait.
describe('rate limit', () => {
  /** Positions that only have to differ from each other – nothing here looks at them. */
  const spots = (n: number) => Array.from({ length: n }, (_, i) => {
    const rows = ['8', '8', '8', '8', '8', '8', '8', '8'];
    const file = i % 8;
    rows[Math.floor(i / 8)] = `${file || ''}k${7 - file || ''}`;
    return `${rows.join('/')} w - - 0 1`;
  });

  it('holds the twentieth request back until the minute is up', async () => {
    // A plain answer rather than a `Response`: reading a real one waits on timers of its own, which
    // the fake clock would hold up.
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ANSWER } as unknown as Response));
    vi.stubGlobal('fetch', f);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(Date.now() + 120_000); // the requests of the tests above have left the window
    const fens = spots(21);
    await Promise.all(fens.slice(0, 20).map(fen => fetchMasters(fen)));
    expect(f).toHaveBeenCalledTimes(20); // Lichess allows twenty a minute

    let done = false;
    const next = fetchMasters(fens[20]).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f).toHaveBeenCalledTimes(20);
    expect(done).toBe(false);

    await vi.advanceTimersByTimeAsync(60_000); // the window has moved on
    await next;
    expect(f).toHaveBeenCalledTimes(21);
  });
});
