/**
 * Endgame tablebase: perfect play for positions with at most seven men, asked of Lichess' public
 * Syzygy service. Read-only and never stored – like the masters database, nothing from here ends up
 * in the user's games.
 *
 * The service answers with the verdict for the side to move and one entry per legal move. A move's
 * category is read from the point of view of the player who is to move *after* it, so the moves that
 * win for us are the ones marked as a loss for them.
 */
import { posKey } from './posindex';

const API = 'https://tablebase.lichess.ovh/standard';
/** Syzygy covers up to seven men, kings included. */
export const MAX_MEN = 7;
/** Requests per minute we keep under, as with the masters explorer. */
const PER_MINUTE = 30;

/** Men on the board – the tablebase only answers for `MAX_MEN` or fewer. */
export function menOf(fen: string): number {
  return (fen.split(' ')[0].match(/[pnbrqkPNBRQK]/g) ?? []).length;
}

export type Category = 'win' | 'cursed-win' | 'maybe-win' | 'draw' | 'blessed-loss' | 'maybe-loss' | 'loss' | 'unknown';

export interface TbMove {
  uci: string;
  san: string;
  category: Category; // from the point of view of the side that moves after it
  dtz: number | null;
  dtm: number | null;
  zeroing: boolean;
  checkmate: boolean;
  stalemate: boolean;
}

export interface TbResult {
  category: Category; // for the side to move
  dtz: number | null;
  dtm: number | null;
  checkmate: boolean;
  stalemate: boolean;
  insufficient: boolean;
  moves: TbMove[]; // best first, as the service sorts them
}

/** German name of a verdict, from the point of view of the side it is given for. */
export function categoryLabel(c: Category): string {
  switch (c) {
    case 'win': return 'Gewinn';
    case 'cursed-win': return 'Gewinn, aber remis nach der 50-Züge-Regel';
    case 'maybe-win': return 'Gewinn (ohne 50-Züge-Regel sicher)';
    case 'draw': return 'Remis';
    case 'blessed-loss': return 'Verlust, aber remis nach der 50-Züge-Regel';
    case 'maybe-loss': return 'Verlust (ohne 50-Züge-Regel sicher)';
    case 'loss': return 'Verlust';
    default: return 'unbekannt';
  }
}

/** How good a move is for the side playing it – its category is the one of the side that answers. */
export const moveOutcome = (c: Category): 'win' | 'draw' | 'loss' | 'unknown' =>
  c === 'loss' || c === 'maybe-loss' || c === 'blessed-loss' ? 'win'
    : c === 'draw' ? 'draw'
      : c === 'win' || c === 'maybe-win' || c === 'cursed-win' ? 'loss' : 'unknown';

const cache = new Map<string, TbResult>();
const sent: number[] = [];

/** The answer for a position if it has been fetched before, so a revisit renders without a flicker. */
export const cachedTablebase = (fen: string): TbResult | undefined => cache.get(posKey(fen));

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

interface RawMove { uci: string; san: string; category: Category; dtz: number | null; dtm: number | null; zeroing: boolean; checkmate: boolean; stalemate: boolean }
interface Raw {
  category: Category; dtz: number | null; dtm: number | null;
  checkmate: boolean; stalemate: boolean; insufficient_material: boolean; moves: RawMove[];
}

/** The tablebase verdict for a position and for every legal move out of it. */
export async function fetchTablebase(fen: string, signal?: AbortSignal): Promise<TbResult> {
  const key = posKey(fen);
  const hit = cache.get(key);
  if (hit) return hit;
  await slot(signal);
  let res: Response;
  try {
    res = await fetch(`${API}?fen=${encodeURIComponent(fen)}`, { signal });
  } catch (e) {
    if (aborted(e)) throw e;
    throw new Error('Tablebase nicht erreichbar.');
  }
  if (res.status === 429) throw new Error('Lichess meldet zu viele Anfragen – bitte eine Minute warten.');
  if (!res.ok) throw new Error(`Tablebase-Fehler ${res.status}`);
  const raw: Raw = await res.json();
  const out: TbResult = {
    category: raw.category ?? 'unknown',
    dtz: raw.dtz ?? null,
    dtm: raw.dtm ?? null,
    checkmate: !!raw.checkmate,
    stalemate: !!raw.stalemate,
    insufficient: !!raw.insufficient_material,
    moves: (raw.moves ?? []).map(m => ({
      uci: m.uci, san: m.san, category: m.category ?? 'unknown',
      dtz: m.dtz ?? null, dtm: m.dtm ?? null,
      zeroing: !!m.zeroing, checkmate: !!m.checkmate, stalemate: !!m.stalemate,
    })),
  };
  cache.set(key, out);
  return out;
}
