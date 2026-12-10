import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Chess } from 'chess.js';
import { fenHash, keyHash, posKey } from './posindex';

// The index stores a game's positions as 53-bit hashes in a Float64Array and compares them by value
// (the database runs against it in data.test.ts); these properties pin the hash itself.
describe('position keys (properties)', () => {
  /** The position after a random legal line from the start. */
  const position = fc.array(fc.nat(), { maxLength: 30 }).map(picks => {
    const c = new Chess();
    for (const p of picks) { const m = c.moves(); if (!m.length) break; c.move(m[p % m.length]); }
    return c.fen();
  });

  it('hashes to an exact 53-bit integer', () => {
    fc.assert(fc.property(fc.string({ maxLength: 90 }), s => {
      const h = keyHash(s);
      expect(Number.isSafeInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(new Float64Array([h])[0]).toBe(h);
    }));
  });

  it('ignores the move counters', () => {
    fc.assert(fc.property(position, fc.nat(99), fc.integer({ min: 1, max: 300 }), (fen, half, full) => {
      const moved = fen.split(' ').slice(0, 4).concat(String(half), String(full)).join(' ');
      expect(posKey(moved)).toBe(posKey(fen));
      expect(fenHash(moved)).toBe(fenHash(fen));
    }));
  });

  it('tells positions apart that differ in placement, side to move or castling rights', () => {
    fc.assert(fc.property(position, position, (a, b) => {
      if (posKey(a) !== posKey(b)) expect(fenHash(a)).not.toBe(fenHash(b));
    }), { numRuns: 500 });
  });

  it('gives transposed move orders the same key', () => {
    const orders = [['Nf3', 'Nf6', 'g3', 'g6'], ['g3', 'g6', 'Nf3', 'Nf6'], ['Nf3', 'g6', 'g3', 'Nf6']];
    const fens = orders.map(o => { const c = new Chess(); o.forEach(m => c.move(m)); return c.fen(); });
    expect(new Set(fens.map(fenHash)).size).toBe(1);
  });
});
