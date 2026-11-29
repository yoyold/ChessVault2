/**
 * Lichess masters database: about 3 million over-the-board games of players rated 2200+, queried by
 * position through the public opening explorer. Read-only and kept apart from the user's own games –
 * nothing from here is ever stored, synced or mixed into `state.games`.
 *
 * Anonymous requests are allowed (they were token-only for a while after the DDoS of early 2026) and
 * the endpoint sends CORS headers, so the browser can ask directly. Lichess allows 20 requests per
 * minute and indexes 50 plies deep; both limits are enforced here.
 */
import { posKey } from './posindex';

const API = 'https://explorer.lichess.ovh/masters';
const EXPORT = 'https://lichess.org/game/export';

/** Depth the explorer indexes; beyond it every position is empty. */
export const MAX_PLIES = 50;
/** Requests per minute Lichess asks us to stay under. */
const PER_MINUTE = 20;
const MOVES = 15; // candidate moves per position
const TOP_GAMES = 10;

export interface MasterMove {
  san: string;
  uci: string;
  n: number; // games that continued with this move
  w: number;
  d: number;
  b: number;
  elo: number; // average rating of both players, 0 when unknown
  eco: string;
  opening: string;
}

export interface MasterGame {
  id: string; // Lichess game id, for the PGN export
  white: string;
  whiteElo: number;
  black: string;
  blackElo: number;
  result: string; // '1-0' | '0-1' | '1/2-1/2', as in GameMeta
  year: number;
}

export interface MasterData {
  total: number;
  w: number;
  d: number;
  b: number;
  moves: MasterMove[];
  games: MasterGame[];
}

interface RawMove {
  san: string; uci: string; white: number; draws: number; black: number;
  averageRating: number | null; opening: { eco: string; name: string } | null;
}
interface RawGame {
  id: string; winner: 'white' | 'black' | null; year: number;
  white: { name: string; rating: number }; black: { name: string; rating: number };
}
interface Raw { white: number; draws: number; black: number; moves: RawMove[]; topGames: RawGame[] }

/** Answers already received, by position – the explorer is move-order blind, so transpositions hit too. */
const cache = new Map<string, MasterData>();
/** When the recent requests were sent, to stay under `PER_MINUTE`. */
const sent: number[] = [];

/** The answer for a position if it has been fetched before, so a revisit renders without a flicker. */
export const cachedMasters = (fen: string): MasterData | undefined => cache.get(posKey(fen));

const aborted = (e: unknown) => e instanceof Error && e.name === 'AbortError';

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((ok, fail) => {
    const stop = () => { clearTimeout(timer); fail(new DOMException('Aborted', 'AbortError')); };
    if (signal?.aborted) return stop();
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); ok(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Waits until another request fits into the rate limit, then books it. */
async function slot(signal?: AbortSignal): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0] > 60_000) sent.shift();
    if (sent.length < PER_MINUTE) { sent.push(now); return; }
    await sleep(60_000 - (now - sent[0]) + 50, signal);
  }
}

const parse = (raw: Raw): MasterData => ({
  total: raw.white + raw.draws + raw.black,
  w: raw.white,
  d: raw.draws,
  b: raw.black,
  moves: (raw.moves ?? []).map(m => ({
    san: m.san,
    uci: m.uci,
    n: m.white + m.draws + m.black,
    w: m.white,
    d: m.draws,
    b: m.black,
    elo: m.averageRating ?? 0,
    eco: m.opening?.eco ?? '',
    opening: m.opening?.name ?? '',
  })),
  games: (raw.topGames ?? []).map(g => ({
    id: g.id,
    white: g.white.name,
    whiteElo: g.white.rating,
    black: g.black.name,
    blackElo: g.black.rating,
    result: g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '1/2-1/2',
    year: g.year,
  })),
});

/** Which moves masters played from this position, and the most notable games that reached it. */
export async function fetchMasters(fen: string, signal?: AbortSignal): Promise<MasterData> {
  const key = posKey(fen);
  const hit = cache.get(key);
  if (hit) return hit;
  await slot(signal);
  const p = new URLSearchParams({ fen, moves: String(MOVES), topGames: String(TOP_GAMES) });
  let res: Response;
  try {
    res = await fetch(`${API}?${p}`, { signal });
  } catch (e) {
    if (aborted(e)) throw e;
    throw new Error('Meisterdatenbank nicht erreichbar.');
  }
  if (res.status === 429) throw new Error('Lichess meldet zu viele Anfragen – bitte eine Minute warten.');
  if (!res.ok) throw new Error(`Lichess-Fehler ${res.status}`);
  const data = parse(await res.json());
  cache.set(key, data);
  return data;
}

/** The PGN of a master game, to look at it on the board. */
export async function fetchMasterPgn(id: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${EXPORT}/${encodeURIComponent(id)}`, { headers: { Accept: 'application/x-chess-pgn' } });
  } catch {
    throw new Error('Meisterpartie nicht erreichbar.');
  }
  if (!res.ok) throw new Error(`Lichess-Fehler ${res.status}`);
  return res.text();
}
