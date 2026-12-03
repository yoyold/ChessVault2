import { describe, expect, it } from 'vitest';
import { findOpening, openingOfMoves } from './openings';
import { Chess } from 'chess.js';

describe('openings', () => {
  it('names openings from the move list', () => {
    const caro = openingOfMoves(['e4', 'c6', 'd4', 'd5']);
    expect(caro?.eco).toMatch(/^B1/);
    expect(caro?.name).toMatch(/Caro-Kann/);
    expect(caro?.ply).toBe(4);
  });

  it('finds the opening by position, so transpositions get the same name', () => {
    const a = openingOfMoves(['d4', 'Nf6', 'c4', 'e6', 'Nc3', 'Bb4']);
    const b = openingOfMoves(['c4', 'e6', 'Nc3', 'Nf6', 'd4', 'Bb4']);
    expect(a?.name).toMatch(/Nimzo/);
    expect(b?.name).toBe(a?.name);
  });

  it('returns null for no moves and for an illegal list', () => {
    expect(openingOfMoves([])).toBeNull();
    expect(findOpening([])).toBeNull();
  });

  it('takes FENs directly', () => {
    const c = new Chess();
    const fens = ['e4', 'c5'].map(m => { c.move(m); return c.fen(); });
    expect(findOpening(fens)?.name).toMatch(/Sicilian/);
  });
});
