// The Chess.com import against a stubbed `fetch`: Chess.com writes no titles into its PGN, so they are
// looked up in its titled-player lists and added as headers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addTitles, chessComTitles, fetchChessCom } from './importers';
import { metaFromPgn } from './meta';

const pgn = (white: string, black: string, extra = '') =>
  `[Event "Live Chess"]\n[Site "Chess.com"]\n[White "${white}"]\n[Black "${black}"]\n[Result "1-0"]${extra}\n\n1. e4 e5 1-0`;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Serves the archive list, one month and the titled lists; `GM` fails when `brokenGm` is set. */
function stub(brokenGm = false) {
  const f = vi.fn(async (url: string) => {
    if (url.endsWith('/games/archives')) return json({ archives: ['https://api.chess.com/m1'] });
    if (url.endsWith('/m1')) return json({ games: [{ pgn: pgn('Hikaru', 'someone') }, { pgn: pgn('x', 'y'), rules: 'chess960' }] });
    if (url.endsWith('/titled/GM')) return brokenGm ? json({}, 500) : json({ players: ['hikaru'] });
    if (url.endsWith('/titled/WNM')) return json({ players: ['Someone'] });
    if (url.includes('/titled/')) return json({ players: [] });
    return json({}, 404);
  });
  vi.stubGlobal('fetch', f);
  return f;
}

afterEach(() => vi.unstubAllGlobals());

describe('addTitles', () => {
  const titles = new Map([['hikaru', 'GM'], ['someone', 'WNM']]);

  it('adds the titles at the end of the header block, by name in any case', () => {
    const out = addTitles(pgn('Hikaru', 'SomeOne'), titles);
    expect(out).toContain('[Result "1-0"]\n[WhiteTitle "GM"]\n[BlackTitle "WNM"]\n\n1. e4');
    expect(metaFromPgn(out, 'Chess.com')).toMatchObject({ whiteTitle: 'GM', blackTitle: 'WNM' });
  });

  it('keeps a title the PGN already names and leaves untitled games alone', () => {
    const own = pgn('Hikaru', 'nobody', '\n[WhiteTitle "IM"]');
    expect(addTitles(own, titles)).toBe(own);
    expect(addTitles(pgn('a', 'b'), titles)).toBe(pgn('a', 'b'));
    expect(addTitles('1. e4 *', titles)).toBe('1. e4 *');
  });
});

describe('fetchChessCom', () => {
  it('adds the titles from the titled lists to the fetched games', async () => {
    const f = stub();
    const text = await fetchChessCom('me', 1, () => {});
    expect(text).toContain('[WhiteTitle "GM"]');
    expect(text).toContain('[BlackTitle "WNM"]');
    expect(text).not.toContain('chess960');
    expect(f.mock.calls.filter(c => String(c[0]).includes('/titled/'))).toHaveLength(10);
  });

  it('still imports when a list fails, and asks for no list without games', async () => {
    stub(true);
    expect([...(await chessComTitles()).entries()]).toEqual([['someone', 'WNM']]);
    const f = vi.fn(async (url: string) => url.endsWith('/archives') ? json({ archives: [] }) : json({ players: ['x'] }));
    vi.stubGlobal('fetch', f);
    expect(await fetchChessCom('me', 1, () => {})).toBe('');
    expect(f).toHaveBeenCalledTimes(1);
  });
});
