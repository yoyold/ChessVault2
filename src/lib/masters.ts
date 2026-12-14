/**
 * Lichess masters database: about 3 million over-the-board games of players rated 2200+, queried by
 * position through the public opening explorer. Read-only and kept apart from the user's own games –
 * nothing from here is ever stored, synced or mixed into `state.games`.
 *
 * Anonymous requests are allowed (they were token-only for a while after the DDoS of early 2026) and
 * the endpoint sends CORS headers, so the browser can ask directly. Lichess allows 20 requests per
 * minute and indexes 50 plies deep; both limits are enforced here.
 *
 * The Lichess database (`/lichess`, the games played on lichess.org, by speed and rating) answers only
 * with a Lichess access token. The token needs no scope; it is kept in this browser alone
 * (`caissa.lichessToken`) and sent to the explorer only. Both databases share the one rate limit.
 */
import { posKey } from './posindex';

const API = 'https://explorer.lichess.ovh/masters';
const LICHESS_API = 'https://explorer.lichess.ovh/lichess';
const TOKEN_KEY = 'caissa.lichessToken';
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
  speed?: string; // Lichess games only: bullet, blitz, rapid, …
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
  id: string; winner: 'white' | 'black' | null; year?: number; month?: string; speed?: string;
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
    year: g.year ?? (parseInt(g.month ?? '', 10) || 0),
    ...(g.speed ? { speed: g.speed } : {}),
  })),
});

/** Sends one explorer request inside the rate limit and caches the answer under `key`. */
async function ask(url: string, key: string, init: RequestInit, unreachable: string, signal?: AbortSignal): Promise<MasterData> {
  const hit = cache.get(key);
  if (hit) return hit;
  await slot(signal);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (e) {
    if (aborted(e)) throw e;
    throw new Error(unreachable);
  }
  if (res.status === 401) throw new Error('Lichess hat das Zugriffstoken abgelehnt – bitte in den Einstellungen prüfen.');
  if (res.status === 429) throw new Error('Lichess meldet zu viele Anfragen – bitte eine Minute warten.');
  if (!res.ok) throw new Error(`Lichess-Fehler ${res.status}`);
  const data = parse(await res.json());
  cache.set(key, data);
  return data;
}

/** Which moves masters played from this position, and the most notable games that reached it. */
export async function fetchMasters(fen: string, signal?: AbortSignal): Promise<MasterData> {
  const p = new URLSearchParams({ fen, moves: String(MOVES), topGames: String(TOP_GAMES) });
  return ask(`${API}?${p}`, posKey(fen), {}, 'Meisterdatenbank nicht erreichbar.', signal);
}

// ---- The Lichess database ----

/** Speeds the explorer knows, in the order the panel shows them. */
export const SPEEDS = ['ultraBullet', 'bullet', 'blitz', 'rapid', 'classical', 'correspondence'] as const;
export type Speed = typeof SPEEDS[number];
/** Rating groups: each stands for the games from that rating up to the next group. */
export const RATINGS = [400, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500] as const;

export interface LichessQuery { speeds: string[]; ratings: number[] }

export function getLichessToken(): string {
  try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; }
}
export function setLichessToken(t: string) {
  const v = t.trim();
  if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY);
}

/** The query as the explorer wants it; an empty choice means all of them, as on lichess.org. */
function lichessParams(fen: string, q: LichessQuery): URLSearchParams {
  const speeds = SPEEDS.filter(s => q.speeds.includes(s));
  const ratings = RATINGS.filter(r => q.ratings.includes(r));
  const p = new URLSearchParams({ variant: 'standard', fen, moves: String(MOVES), topGames: String(TOP_GAMES), recentGames: '0' });
  if (speeds.length) p.set('speeds', speeds.join(','));
  if (ratings.length) p.set('ratings', ratings.join(','));
  return p;
}

const lichessKey = (fen: string, q: LichessQuery) => {
  const p = lichessParams(fen, q);
  return `li|${posKey(fen)}|${p.get('speeds') ?? ''}|${p.get('ratings') ?? ''}`;
};

/** The answer for a position and choice if it has been fetched before. */
export const cachedLichess = (fen: string, q: LichessQuery): MasterData | undefined => cache.get(lichessKey(fen, q));

/** Which moves were played on lichess.org from this position, for the chosen speeds and ratings. */
export async function fetchLichessDb(fen: string, q: LichessQuery, signal?: AbortSignal): Promise<MasterData> {
  const token = getLichessToken();
  if (!token) throw new Error('Für die Lichess-Datenbank ist ein Lichess-Zugriffstoken nötig (Einstellungen → Lichess).');
  return ask(`${LICHESS_API}?${lichessParams(fen, q)}`, lichessKey(fen, q), { headers: { Authorization: `Bearer ${token}` } },
    'Lichess-Datenbank nicht erreichbar.', signal);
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
