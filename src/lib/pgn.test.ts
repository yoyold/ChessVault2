import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { Chess } from 'chess.js';
import { cleanComment, moveNag, movetextOf, parseGame, parseHeaders, quickMainline, serializeGame, setHeaders, splitPgn } from './pgn';
import { addMove, mainline, newGame, type Game, type Node } from './tree';
import { ANNOTATED, SCHOLARS_MATE } from '../test/fixtures';

describe('splitPgn', () => {
  it('splits a file into games at the next header block', () => {
    const parts = splitPgn(SCHOLARS_MATE + '\n' + ANNOTATED);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain('Qxf7#');
    expect(parts[1]).toContain('[Event "Training"]');
  });

  it('copes with CRLF line ends and a byte order mark', () => {
    const parts = splitPgn('﻿' + SCHOLARS_MATE.replace(/\n/g, '\r\n'));
    expect(parts).toHaveLength(1);
    expect(parseHeaders(parts[0]).White).toBe('Dony, Lukas');
  });

  it('does not split at a header-like line inside a comment', () => {
    const pgn = '[Event "x"]\n\n1. e4 {a comment\n[Event "not a header"]\n} e5 *\n';
    expect(splitPgn(pgn)).toHaveLength(1);
  });

  it('returns nothing for empty input', () => {
    expect(splitPgn('  \n\n')).toEqual([]);
  });
});

describe('headers and movetext', () => {
  it('reads headers and unescapes quotes', () => {
    const h = parseHeaders('[White "O\\"Brien"]\n[Black "B"]\n\n1. e4 *');
    expect(h).toEqual({ White: 'O"Brien', Black: 'B' });
  });

  it('strips the header block from the movetext', () => {
    expect(movetextOf(SCHOLARS_MATE)).toBe('1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6?? 4. Qxf7# 1-0');
  });
});

describe('quickMainline', () => {
  it('drops comments, variations, NAGs and move numbers', () => {
    expect(quickMainline(movetextOf(ANNOTATED))).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
  });

  it('normalises zero-castling and strips check marks', () => {
    expect(quickMainline('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6 5. Re1+ *')).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O', 'Nf6', 'Re1']);
  });

  it('stops at the first token that is no move', () => {
    expect(quickMainline('1. e4 e5 garbage 2. Nf3')).toEqual(['e4', 'e5']);
  });
});

describe('parseGame', () => {
  it('builds the main line with SAN, UCI and NAG suffixes', () => {
    const g = parseGame(SCHOLARS_MATE);
    const line = mainline(g.root);
    expect(line.map(n => n.san)).toEqual(['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
    expect(line[6].uci).toBe('h5f7');
    expect(line[5].nags).toEqual([4]);
  });

  it('reads variations, comments, clock, eval and graphical annotations', () => {
    const g = parseGame(ANNOTATED);
    expect(g.root.comment).toBe('Start');
    const [e4] = g.root.children;
    expect(e4.comment).toBe("King's pawn");
    expect(e4.clk).toBe(300);
    expect(e4.ev).toBe(0.3);
    expect(e4.children.map(c => c.san)).toEqual(['e5', 'c5']);
    const [e5, c5] = e4.children;
    expect(e5.nags).toEqual([1]);
    expect(c5.comment).toBe('Sicilian');
    expect(c5.children.map(c => c.san)).toEqual(['Nf3', 'c3']);
    expect(c5.children[1].nags).toEqual([5]);
    const nf3 = e5.children[0];
    expect(nf3.shapes).toHaveLength(3);
    expect(nf3.shapes).toEqual(expect.arrayContaining([
      { brush: 'yellow', orig: 'e4' },
      { brush: 'green', orig: 'g1', dest: 'f3' },
      { brush: 'red', orig: 'e7', dest: 'e5' },
    ]));
    expect(nf3.comment).toBeUndefined();
  });

  it('reads a mate score', () => {
    const g = parseGame('[Event "x"]\n\n1. e4 {[%eval #-3]} *');
    expect(g.root.children[0].evMate).toBe(-3);
  });

  it('starts from the FEN header', () => {
    const fen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const g = parseGame(`[FEN "${fen}"]\n[SetUp "1"]\n\n1. e4 *`);
    expect(g.root.fen).toBe(fen);
    expect(g.root.children[0].san).toBe('e4');
  });

  it('stops at an illegal move and keeps what came before', () => {
    const g = parseGame('[Event "x"]\n\n1. e4 e5 2. Ke3 Nc6 *');
    expect(mainline(g.root).map(n => n.san)).toEqual(['e4', 'e5']);
  });

  it('puts a comment at the start of a variation before its first move', () => {
    const g = parseGame('[Event "x"]\n\n1. e4 (1. d4 {after} ) ({before} 1. c4) *');
    const c4 = g.root.children[2];
    expect(c4.san).toBe('c4');
    expect(c4.pre).toBe('before');
  });
});

describe('bot comments', () => {
  it('reads [%bot] comments apart from the owner\'s', () => {
    const g = parseGame('[Event "x"]\n\n1. e4 {mine} {[%bot] engine says +0.3} *');
    const e4 = g.root.children[0];
    expect(e4.comment).toBe('mine');
    expect(e4.botComment).toBe('engine says +0.3');
  });

  it('treats every comment as the bot\'s when the Annotator is a bot and no marker exists', () => {
    const g = parseGame('[Annotator "Stockfish 17"]\n\n1. e4 {good move} *');
    expect(g.root.children[0].botComment).toBe('good move');
    expect(g.root.children[0].comment).toBeUndefined();
  });

  it('marks a variation as machine-made only through an explicit marker', () => {
    const g = parseGame('[Event "x"]\n\n1. e4 ({[%bot]} 1. d4) (1. c4) *');
    expect(g.root.children[1].vBot).toBe(true);
    expect(g.root.children[2].vBot).toBeUndefined();
  });

  it('keeps the owner\'s comments the owner\'s after a round trip under a bot Annotator', () => {
    const g = parseGame('[Event "x"]\n\n1. e4 {mine} *');
    g.headers.Annotator = 'Hermes';
    const again = parseGame(serializeGame(g));
    expect(again.root.children[0].comment).toBe('mine');
    expect(again.root.children[0].botComment).toBeUndefined();
  });
});

describe('serializeGame', () => {
  it('round-trips everything the parser reads', () => {
    const g = parseGame(ANNOTATED);
    const text = serializeGame(g);
    const again = parseGame(text);
    expect(serializeGame(again)).toBe(text);
    expect(again.root.children[0].children[1].children[1].nags).toEqual([5]);
    expect(again.root.children[0].clk).toBe(300);
  });

  it('fills the seven-tag roster and writes the result', () => {
    const g = parseGame('1. e4 e5 *');
    const text = serializeGame(g);
    for (const k of ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result']) expect(text).toContain(`[${k} `);
    expect(text.trim().endsWith('*')).toBe(true);
  });

  it('escapes quotes in headers and closing braces in comments', () => {
    const g = parseGame('1. e4 *');
    g.headers.White = 'A "B" C';
    g.root.children[0].comment = 'a } b';
    const text = serializeGame(g);
    expect(parseHeaders(text).White).toBe('A "B" C');
    expect(parseGame(text).root.children[0].comment).toBe('a ) b');
  });

  it('leaves spaces around parentheses inside comments alone', () => {
    const g = parseGame('1. e4 *');
    g.root.children[0].comment = 'see ( b )';
    expect(parseGame(serializeGame(g)).root.children[0].comment).toBe('see ( b )');
  });

  it('writes variation brackets tight against their moves', () => {
    const text = serializeGame(parseGame('[Event "x"]\n\n1. e4 (1. d4 d5) (1. c4 {English}) e5 *'));
    expect(text).toContain('(1. d4 d5)');
    expect(text).toContain('(1. c4 {English})');
  });

  it('wraps lines at about 80 characters', () => {
    const moves = '1. Nf3 Nf6 2. Ng1 Ng8 '.repeat(20) + '*';
    const text = serializeGame(parseGame(moves));
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(90);
  });
});

describe('helpers', () => {
  it('moveNag picks the move evaluation only', () => {
    expect(moveNag([14, 2])).toBe(2);
    expect(moveNag([14])).toBeUndefined();
    expect(moveNag()).toBeUndefined();
  });

  it('cleanComment strips control tags', () => {
    expect(cleanComment('nice [%clk 0:01:00]  move')).toBe('nice move');
    expect(cleanComment(undefined)).toBe('');
  });
});

// ---------- Properties ----------
// Random games (moves, variations, comments of both authors, NAGs, arrows, clocks, scores) written out and read
// back. The tree is built from a list of choices, so fast-check shrinks a failure to a short game.

/** Comment text: everything PGN makes awkward, but no literal `[%…]` command (that is read as one, by design). */
const commentArb = fc.stringOf(fc.constantFrom('a', 'Z', 'ä', ' ', '\n', '\t', '}', '{', '(', ')', ';', '%', '[', ']', '"', '\\', '$1', '1-0', '*', '1.', 'e4', '!', '?'), { maxLength: 12 })
  .filter(s => !s.includes('[%'));
const shapeArb = fc.record({
  orig: fc.constantFrom('a1', 'e4', 'h8', 'd5'),
  dest: fc.option(fc.constantFrom('b2', 'e5', 'g7'), { nil: undefined }),
  brush: fc.constantFrom('green', 'red', 'blue', 'yellow'),
});
const nodeArb = fc.record({
  pick: fc.nat(), branch: fc.nat(9), comment: fc.option(commentArb, { nil: undefined }), botComment: fc.option(commentArb, { nil: undefined }),
  pre: fc.option(commentArb, { nil: undefined }), vBot: fc.boolean(), nags: fc.array(fc.integer({ min: 1, max: 255 }), { maxLength: 2 }),
  shapes: fc.array(shapeArb, { maxLength: 2 }), clk: fc.option(fc.nat(36000 * 10), { nil: undefined }), emt: fc.option(fc.nat(6000), { nil: undefined }),
  ev: fc.option(fc.integer({ min: -9999, max: 9999 }), { nil: undefined }), mate: fc.option(fc.integer({ min: -20, max: 20 }).filter(n => n !== 0), { nil: undefined }),
});
const gameArb = fc.record({ root: fc.option(commentArb, { nil: undefined }), rootBot: fc.option(commentArb, { nil: undefined }), nodes: fc.array(nodeArb, { maxLength: 40 }) })
  .map(({ root: rc, rootBot, nodes }) => {
    const g = newGame();
    if (rc) g.root.comment = rc;
    if (rootBot) g.root.botComment = rootBot;
    // a work list of positions to extend: the main line first, side lines (branch == 0) are queued behind it
    const open = [g.root];
    for (const d of nodes) {
      const at = open.shift();
      if (!at) break;
      const legal = new Chess(at.fen).moves();
      if (!legal.length) continue;
      const n = addMove(at, legal[d.pick % legal.length])!;
      if (n.parent!.children.length > 1 && n === n.parent!.children[0]) continue; // move already there
      const side = n.parent!.children[0] !== n;
      if (d.comment) n.comment = d.comment;
      if (d.botComment) n.botComment = d.botComment;
      if (side && d.pre) n.pre = d.pre;
      if (side && d.vBot) n.vBot = true;
      if (d.nags.length) n.nags = d.nags;
      if (d.shapes.length) n.shapes = d.shapes;
      if (d.clk != null) n.clk = d.clk / 10;
      if (d.emt != null) n.emt = d.emt;
      if (d.mate != null) n.evMate = d.mate; else if (d.ev != null) n.ev = d.ev / 100;
      open.unshift(n);
      if (d.branch === 0) open.push(at); // come back later for a variation
    }
    return g;
  });

/** Everything a game holds, comparable: comments with their whitespace collapsed as the parser does, shapes as
 * a set (squares are written before arrows). */
function digest(g: Game) {
  const text = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim().replace(/}/g, ')') || undefined;
  const walk = (n: Node): unknown => ({
    uci: n.uci, comment: text(n.comment), bot: text(n.botComment), pre: text(n.pre), vBot: !!n.vBot, nags: n.nags ?? [],
    shapes: (n.shapes ?? []).map(s => `${s.brush} ${s.orig}${s.dest ?? ''}`).sort(), clk: n.clk, emt: n.emt, ev: n.ev, mate: n.evMate, children: n.children.map(walk),
  });
  return walk(g.root);
}

describe('setHeaders', () => {
  it('replaces a header in place and keeps everything else as it was', () => {
    const out = setHeaders(SCHOLARS_MATE, { White: 'Neu "X"' });
    expect(out).toBe(SCHOLARS_MATE.replace('[White "Dony, Lukas"]', '[White "Neu \\"X\\""]'));
    expect(parseHeaders(out).White).toBe('Neu "X"');
  });

  it('adds a missing header after the header block, or on top without one', () => {
    const out = setHeaders('[Event "E"]\r\n[Result "*"]\r\n\r\n1. e4 *', { White: 'W', Result: '1-0' });
    expect(out).toBe('[Event "E"]\r\n[Result "1-0"]\r\n[White "W"]\n\r\n1. e4 *');
    expect(setHeaders('1. e4 *', { Black: 'B' })).toBe('[Black "B"]\n1. e4 *');
  });
});

describe('properties', () => {
  it('reading a written game gives back the same game', () => {
    fc.assert(fc.property(gameArb, g => {
      expect(digest(parseGame(serializeGame(g)))).toEqual(digest(g));
    }), { numRuns: 300 });
  });

  it('writing is a fixpoint after one round', () => {
    fc.assert(fc.property(gameArb, g => {
      const once = serializeGame(parseGame(serializeGame(g)));
      expect(serializeGame(parseGame(once))).toBe(once);
    }), { numRuns: 200 });
  });

  // Header values with the characters that need escaping, as a game would carry them.
  const value = fc.stringOf(fc.constantFrom('a', 'ß', ' ', '"', '\\', ']', '[', '}', '1'), { minLength: 1, maxLength: 10 })
    .filter(s => s.trim() === s);

  it('keeps header values with quotes and backslashes', () => {
    fc.assert(fc.property(fc.dictionary(fc.constantFrom('White', 'Black', 'Event', 'Opening', 'X_Note'), value), headers => {
      const g = newGame();
      Object.assign(g.headers, headers);
      expect(parseHeaders(serializeGame(g))).toMatchObject(headers);
    }));
  });

  it('setHeaders sets what parseHeaders reads and leaves the moves alone', () => {
    fc.assert(fc.property(fc.dictionary(fc.constantFrom('White', 'Black', 'Event', 'X_Note'), value), headers => {
      const pgn = setHeaders(ANNOTATED, headers);
      expect(parseHeaders(pgn)).toEqual({ ...parseHeaders(ANNOTATED), ...headers });
      expect(movetextOf(pgn)).toBe(movetextOf(ANNOTATED));
    }));
  });
});
