import { describe, expect, it } from 'vitest';
import { addMove, deleteNode, isMainline, lastOfLine, mainline, moveNumber, newGame, newRoot, pathTo, promote, START_FEN, stripSan } from './tree';

const play = (sans: string[], from = newRoot()) => {
  let n = from;
  for (const s of sans) n = addMove(n, s)!;
  return n;
};

describe('tree', () => {
  it('adds legal moves and rejects illegal ones', () => {
    const root = newRoot();
    const e4 = addMove(root, 'e4')!;
    expect(e4.uci).toBe('e2e4');
    expect(e4.ply).toBe(1);
    expect(addMove(root, 'e5')).toBeNull();
    expect(addMove(root, 'nonsense')).toBeNull();
  });

  it('accepts from/to moves including promotion', () => {
    const root = newRoot('8/P7/8/8/8/8/8/k6K w - - 0 1');
    const q = addMove(root, { from: 'a7', to: 'a8', promotion: 'q' })!;
    expect(q.san).toBe('a8=Q+');
    expect(q.uci).toBe('a7a8q');
  });

  it('returns the existing child for a repeated move', () => {
    const root = newRoot();
    const a = addMove(root, 'e4');
    const b = addMove(root, { from: 'e2', to: 'e4' });
    expect(a).toBe(b);
    expect(root.children).toHaveLength(1);
  });

  it('counts plies from the FEN move number and side to move', () => {
    expect(newRoot('8/8/8/8/8/8/8/k6K b - - 0 12').ply).toBe(23);
    expect(newRoot().ply).toBe(0);
  });

  it('walks main line, paths and line ends', () => {
    const root = newRoot();
    const end = play(['e4', 'e5', 'Nf3'], root);
    const alt = addMove(root.children[0], 'c5')!;
    expect(mainline(root).map(n => n.san)).toEqual(['e4', 'e5', 'Nf3']);
    expect(pathTo(end).map(n => n.san)).toEqual(['e4', 'e5', 'Nf3']);
    expect(isMainline(end)).toBe(true);
    expect(isMainline(alt)).toBe(false);
    expect(lastOfLine(root)).toBe(end);
  });

  it('promotes a variation one level at a time', () => {
    const root = newRoot();
    play(['e4', 'e5'], root);
    const d4 = addMove(root, 'd4')!;
    const c4 = addMove(root, 'c4')!;
    promote(c4);
    expect(root.children.map(c => c.san)).toEqual(['c4', 'e4', 'd4']);
    promote(d4);
    expect(root.children[0]).toBe(d4);
  });

  it('deletes a node and returns its parent', () => {
    const root = newRoot();
    const e4 = addMove(root, 'e4')!;
    const e5 = addMove(e4, 'e5')!;
    expect(deleteNode(e5)).toBe(e4);
    expect(e4.children).toEqual([]);
  });

  it('newGame sets SetUp/FEN only for a non-standard start', () => {
    expect(newGame().headers.FEN).toBeUndefined();
    const fen = '4k3/8/8/8/8/8/8/4K3 w - - 0 1';
    expect(newGame(fen).headers).toMatchObject({ SetUp: '1', FEN: fen });
    expect(newGame().root.fen).toBe(START_FEN);
  });

  it('formats move numbers and strips SAN decorations', () => {
    const e4 = addMove(newRoot(), 'e4')!;
    const e5 = addMove(e4, 'e5')!;
    expect(moveNumber(e4)).toBe('1.');
    expect(moveNumber(e5)).toBe('');
    expect(moveNumber(e5, true)).toBe('1…');
    expect(stripSan('Qxf7#!?')).toBe('Qxf7');
  });
});
