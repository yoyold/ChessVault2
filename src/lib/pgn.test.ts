import { describe, expect, it } from 'vitest';
import { cleanComment, moveNag, movetextOf, parseGame, parseHeaders, quickMainline, serializeGame, splitPgn } from './pgn';
import { mainline } from './tree';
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
