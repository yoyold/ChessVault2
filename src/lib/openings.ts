import { Chess } from 'chess.js';
import { posKey } from './posindex';
import data from './openings.json';

const table = data as unknown as Record<string, [string, string]>;

/** Longest line in the dataset; nothing past it can still be book. */
const MAX_PLY = 36;

export interface OpeningHit { eco: string; name: string; ply: number }

/**
 * Names the opening of a line of play: the last position along it that the table knows.
 *
 * The table is keyed by position, not by move order, so a line that reaches a known opening through a
 * different order of moves is recognised as that opening – 1.d4 Nf6 2.Nf3 e6 3.g3 d5 4.Bg2 Be7 5.O-O
 * O-O 6.c4 c6 is the Closed Catalan, not the Indian Defense its first three moves alone would suggest.
 *
 * `fens` holds the position after each move, the starting position excluded.
 */
export function findOpening(fens: string[]): OpeningHit | null {
  let hit: OpeningHit | null = null;
  const max = Math.min(fens.length, MAX_PLY);
  for (let i = 0; i < max; i++) {
    const e = table[posKey(fens[i])];
    if (e) hit = { eco: e[0], name: e[1], ply: i + 1 };
  }
  return hit;
}

/** The same from a bare move list (SAN without +/#), which has to be replayed to get the positions. */
export function openingOfMoves(sans: string[]): OpeningHit | null {
  const c = new Chess();
  const fens: string[] = [];
  for (const san of sans.slice(0, MAX_PLY)) {
    try { c.move(san, { strict: false }); } catch { break; }
    fens.push(c.fen());
  }
  return findOpening(fens);
}
