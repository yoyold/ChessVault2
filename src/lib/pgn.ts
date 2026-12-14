import { Game, Node, Shape, addMove, newRoot, START_FEN } from './tree';
import { BOT_MARK, BOT_RE, isBotAnnotator } from './annotator';
import { pgnClock } from './clock';

/** Splits a PGN text into individual games. */
export function splitPgn(text: string): string[] {
  const games: string[] = [];
  const lines = text.replace(/\r/g, '').replace(/^\uFEFF/, '').split('\n');
  let cur: string[] = [];
  let seenMoves = false;
  let inComment = false;
  const flush = () => {
    const s = cur.join('\n').trim();
    if (s) games.push(s);
    cur = []; seenMoves = false;
  };
  for (const line of lines) {
    const isHeader = !inComment && /^\s*\[[A-Za-z0-9_]+\s+"/.test(line);
    if (isHeader && seenMoves) flush();
    if (!isHeader && line.trim()) {
      seenMoves = true;
      for (const ch of line) { if (ch === '{') inComment = true; else if (ch === '}') inComment = false; }
    }
    cur.push(line);
  }
  flush();
  return games;
}

const HEADER_RE = /^\s*\[([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm;

export function parseHeaders(pgn: string): Record<string, string> {
  const h: Record<string, string> = {};
  HEADER_RE.lastIndex = 0;
  let m;
  while ((m = HEADER_RE.exec(pgn))) h[m[1]] = m[2].replace(/\\(["\\])/g, '$1');
  return h;
}

/**
 * Sets header values in a stored PGN without parsing the moves: a line that is there is replaced in
 * place, a missing one goes in after the last header (or on top when there is none). Everything else –
 * the other headers, their order, the movetext – stays byte for byte as it was.
 */
export function setHeaders(pgn: string, values: Record<string, string>): string {
  let out = pgn;
  for (const [tag, value] of Object.entries(values)) {
    const line = `[${tag} "${value.replace(/(["\\])/g, '\\$1')}"]`;
    const re = new RegExp(`^([ \\t]*)\\[${tag}\\s+"(?:[^"\\\\]|\\\\.)*"\\]([ \\t\\r]*)$`, 'm');
    if (re.test(out)) { out = out.replace(re, (_m, indent: string, tail: string) => indent + line + tail); continue; }
    // After the last line of the header block, which ends at the first line that is no header.
    const lines = out.split('\n');
    let last = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*\[[A-Za-z0-9_]+\s+"(?:[^"\\]|\\.)*"\]\s*$/.test(lines[i])) last = i;
      else if (lines[i].trim() || last >= 0) break;
    }
    lines.splice(last + 1, 0, line);
    out = lines.join('\n');
  }
  return out;
}

export function movetextOf(pgn: string): string {
  return pgn.replace(HEADER_RE, '').trim();
}

/** Fast extraction of the main line (no legality check) – for bulk import. */
export function quickMainline(movetext: string): string[] {
  let s = movetext.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  let prev;
  do { prev = s; s = s.replace(/\([^()]*\)/g, ' '); } while (s !== prev);
  const out: string[] = [];
  for (let t of s.split(/\s+/)) {
    t = t.replace(/^\d+\.+/, '');
    if (!t || t[0] === '$' || /^(1-0|0-1|1\/2-1\/2|\*|\d+\.*)$/.test(t)) continue;
    t = t.replace(/0/g, 'O').replace(/[+#!?]/g, '');
    if (/^([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?|O-O(-O)?)$/.test(t)) out.push(t);
    else break;
  }
  return out;
}

const SUFFIX_NAG: Record<string, number> = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6 };
export const NAG_SYMBOL: Record<number, string> = {
  1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!', 7: '□', 146: 'N',
  10: '=', 13: '∞', 14: '⩲', 15: '⩱', 16: '±', 17: '∓', 18: '+−', 19: '−+', 44: '=/∞',
  22: '⊙', 32: '⟳', 26: '○', 36: '↑', 40: '→', 132: '⇆', 138: '⊕', 140: '∆', 142: '⌓',
};

/**
 * The move evaluation among a node's NAGs – 1 to 6 are !, ?, !!, ??, !? and ?!, the only ones that judge
 * the move itself; everything above judges the position or names a motif.
 */
export const moveNag = (nags?: number[]): number | undefined => nags?.find(n => n >= 1 && n <= 6);

/** Selection as in ChessBase: at most one symbol per group and move. (Labels are UI text and stay German.) */
export const NAG_GROUPS: { title: string; items: [number, string][] }[] = [
  { title: 'Zug', items: [[1, 'Guter Zug'], [2, 'Fehler'], [3, 'Glänzender Zug'], [4, 'Grober Fehler'], [5, 'Interessanter Zug'], [6, 'Zweifelhafter Zug'], [7, 'Einziger Zug'], [146, 'Neuerung']] },
  { title: 'Stellung', items: [[18, 'Weiß steht auf Gewinn'], [16, 'Weiß steht klar besser'], [14, 'Weiß steht etwas besser'], [10, 'Ausgeglichen'], [13, 'Unklar'], [44, 'Mit Kompensation'], [15, 'Schwarz steht etwas besser'], [17, 'Schwarz steht klar besser'], [19, 'Schwarz steht auf Gewinn']] },
  { title: 'Motiv', items: [[36, 'Mit Initiative'], [40, 'Mit Angriff'], [132, 'Mit Gegenspiel'], [22, 'Zugzwang'], [32, 'Entwicklungsvorsprung'], [26, 'Raumvorteil'], [138, 'Zeitnot'], [140, 'Mit der Idee'], [142, 'Besser ist']] },
];

const BRUSH_LETTER: Record<string, string> = { green: 'G', red: 'R', blue: 'B', yellow: 'Y' };
const LETTER_BRUSH: Record<string, string> = { G: 'green', R: 'red', B: 'blue', Y: 'yellow', O: 'yellow', C: 'blue' };

const clockSec = (v: string) => {
  const m = v.trim().match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  return m ? (m[1] ? +m[1] * 3600 : 0) + +m[2] * 60 + +m[3] : undefined;
};

/**
 * Separates the machine-readable commands of a comment from its text: graphical annotations
 * ([%cal …] arrows, [%csl …] squares), clock times and the engine score ([%eval …]).
 * None of them is a comment someone wrote, so a comment that holds nothing else comes back empty.
 */
function splitShapes(c: string): { text: string; shapes: Shape[]; clk?: number; emt?: number; ev?: number; evMate?: number } {
  const shapes: Shape[] = [];
  let clk: number | undefined, emt: number | undefined, ev: number | undefined, evMate: number | undefined;
  const text = c.replace(/\[%eval\s+([^\]]*)\]/g, (m, v: string) => {
    const t = v.trim();
    const mate = t.match(/^#([+-]?\d+)$/);
    if (mate) { evMate = +mate[1]; return ''; }
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(t)) return m; // not a score we understand – leave it in the text
    ev = parseFloat(t);
    return '';
  }).replace(/\[%(clk|emt)\s+([^\]]*)\]/g, (m, k: string, v: string) => {
    const sec = clockSec(v);
    if (sec == null) return m;
    if (k === 'clk') clk = sec; else emt = sec;
    return '';
  }).replace(/\[%c(al|sl)\s+([^\]]*)\]/g, (_m, _k, list: string) => {
    for (const t of list.split(',')) {
      const m = t.trim().match(/^([A-Z])([a-h][1-8])([a-h][1-8])?$/);
      if (m) shapes.push({ brush: LETTER_BRUSH[m[1]] ?? 'green', orig: m[2], ...(m[3] ? { dest: m[3] } : {}) });
    }
    return '';
  }).replace(/\s+/g, ' ').trim();
  return { text, shapes, clk, emt, ev, evMate };
}

/** The machine-readable commands of a node, written back in Lichess' order. */
function cmdTags(n: Node): string {
  const ev = n.ev != null ? `[%eval ${n.ev.toFixed(2)}]` : n.evMate != null ? `[%eval #${n.evMate}]` : '';
  return ev + (n.clk != null ? `[%clk ${pgnClock(n.clk)}]` : '') + (n.emt != null ? `[%emt ${pgnClock(n.emt)}]` : '');
}

function shapeTags(shapes?: Shape[]): string {
  if (!shapes?.length) return '';
  const sq = shapes.filter(s => !s.dest).map(s => (BRUSH_LETTER[s.brush] ?? 'G') + s.orig);
  const ar = shapes.filter(s => s.dest).map(s => (BRUSH_LETTER[s.brush] ?? 'G') + s.orig + s.dest);
  return (sq.length ? `[%csl ${sq.join(',')}]` : '') + (ar.length ? `[%cal ${ar.join(',')}]` : '');
}

/** Full parser with variations, comments and NAGs. */
export function parseGame(pgn: string): Game {
  const headers = parseHeaders(pgn);
  const text = movetextOf(pgn);
  // a bot-annotated game without markers yet: everything in it was written by the bot
  const allBot = isBotAnnotator(headers.Annotator) && !text.includes(BOT_MARK);
  let pendingBot = false;
  const root = newRoot(headers.FEN && headers.FEN.split(' ').length >= 4 ? headers.FEN : START_FEN);
  let cur: Node = root;
  const stack: Node[] = [];
  let i = 0;
  const n = text.length;
  let broken = false;
  let pendingPre = ''; // a comment right after "(" belongs before the first move of the variation
  let afterOpen = false;
  while (i < n && !broken) {
    const ch = text[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '{') {
      const end = text.indexOf('}', i);
      let raw = text.slice(i + 1, end < 0 ? n : end).replace(/\s+/g, ' ').trim();
      const marked = raw.includes(BOT_MARK);
      const bot = allBot || marked;
      raw = raw.replace(BOT_RE, ' ');
      const { text: c, shapes, clk, emt, ev, evMate } = splitShapes(raw);
      // only an explicit marker makes a variation machine-made: a bot-named Annotator says who wrote the
      // comments, not that every line in the game was found by an engine
      if (afterOpen) { if (c) pendingPre = pendingPre ? pendingPre + ' ' + c : c; if (marked) pendingBot = true; }
      else {
        if (c && bot) cur.botComment = cur.botComment ? cur.botComment + ' ' + c : c;
        else if (c) cur.comment = cur.comment ? cur.comment + ' ' + c : c;
        if (shapes.length) cur.shapes = [...(cur.shapes ?? []), ...shapes];
        if (clk != null) cur.clk = clk;
        if (emt != null) cur.emt = emt;
        if (ev != null) cur.ev = ev;
        if (evMate != null) cur.evMate = evMate;
      }
      i = end < 0 ? n : end + 1; continue;
    }
    if (ch === ';' || (ch === '%' && (i === 0 || text[i - 1] === '\n'))) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? n : end + 1; continue;
    }
    if (ch === '(') { stack.push(cur); if (cur.parent) cur = cur.parent; i++; afterOpen = true; pendingPre = ''; pendingBot = false; continue; }
    if (ch === ')') { const p = stack.pop(); if (p) cur = p; i++; afterOpen = false; continue; }
    let j = i;
    while (j < n && !/[\s{}()]/.test(text[j])) j++;
    let tok = text.slice(i, j);
    i = j;
    if (tok[0] === '$') { const v = parseInt(tok.slice(1), 10); if (v) (cur.nags ??= []).push(v); continue; }
    if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) continue;
    tok = tok.replace(/^\d+\.+/, '');
    if (!tok || /^\.+$/.test(tok)) continue;
    const sm = tok.match(/[!?]+$/);
    if (sm) tok = tok.slice(0, -sm[0].length);
    if (!tok) { if (sm && SUFFIX_NAG[sm[0]]) (cur.nags ??= []).push(SUFFIX_NAG[sm[0]]); continue; }
    tok = tok.replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O');
    const child = addMove(cur, tok);
    if (!child) { broken = true; break; }
    if (afterOpen && pendingPre && !child.pre) child.pre = pendingPre;
    if (afterOpen && pendingBot && child.parent && child.parent.children[0] !== child) child.vBot = true;
    afterOpen = false; pendingPre = ''; pendingBot = false;
    if (sm && SUFFIX_NAG[sm[0]] && !(child.nags ?? []).includes(SUFFIX_NAG[sm[0]])) (child.nags ??= []).push(SUFFIX_NAG[sm[0]]);
    cur = child;
  }
  return { headers, root };
}

const SEVEN = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result'];

export function serializeGame(g: Game): string {
  const h = { ...g.headers };
  for (const k of SEVEN) if (!h[k]) h[k] = k === 'Date' ? '????.??.??' : k === 'Result' ? '*' : '?';
  const keys = [...SEVEN, ...Object.keys(h).filter(k => !SEVEN.includes(k))];
  const head = keys.map(k => `[${k} "${String(h[k]).replace(/(["\\])/g, '\\$1')}"]`).join('\n');
  const out: string[] = [];
  { const c = [g.root.comment, shapeTags(g.root.shapes), cmdTags(g.root)].filter(Boolean).join(' '); if (c) out.push(`{${c.replace(/}/g, ')')}}`); }
  if (g.root.botComment) out.push(`{${BOT_MARK} ${g.root.botComment.replace(/}/g, ')')}}`);
  const before = out.length;
  writeLine(g.root, out, true);
  // A bot-named Annotator without any marker would make the next read treat every comment as the bot's –
  // including the owner's. One empty marker keeps the markers authoritative.
  if (isBotAnnotator(h.Annotator) && !out.some(t => t.includes(BOT_MARK))) out.splice(before, 0, `{${BOT_MARK}}`);
  out.push(h.Result);
  // wrap lines at ~80 characters; variation brackets hug their neighbours ("(1... c5)"). This works on the
  // tokens, not the finished text, so brackets inside comments keep their spaces.
  const lines: string[] = [];
  let line = '';
  let prev = '';
  for (const t of out) {
    const tight = t === ')' || prev === '(';
    if (line && tight) line += t;
    else if (line.length + t.length + 1 > 80 && line) { lines.push(line); line = t; }
    else line = line ? line + ' ' + t : t;
    prev = t;
  }
  if (line) lines.push(line);
  return head + '\n\n' + lines.join('\n') + '\n';
}

function moveTok(n: Node, force: boolean): string {
  const no = Math.floor((n.ply + 1) / 2);
  const pre = n.ply % 2 === 1 ? `${no}. ` : force ? `${no}... ` : '';
  return pre + n.san;
}

function annot(n: Node, out: string[]): boolean {
  for (const g of n.nags ?? []) out.push('$' + g);
  const c = [n.comment, shapeTags(n.shapes), cmdTags(n)].filter(Boolean).join(' ');
  let any = false;
  if (c) { out.push(`{${c.replace(/}/g, ')')}}`); any = true; }
  if (n.botComment) { out.push(`{${BOT_MARK} ${n.botComment.replace(/}/g, ')')}}`); any = true; }
  return any;
}

function writeLine(from: Node, out: string[], force: boolean) {
  let cur = from;
  while (cur.children.length) {
    const [main, ...vars] = cur.children;
    out.push(moveTok(main, force));
    force = annot(main, out);
    for (const v of vars) {
      out.push('(');
      if (v.pre || v.vBot) out.push(`{${[v.vBot ? BOT_MARK : '', (v.pre ?? '').replace(/}/g, ')')].filter(Boolean).join(' ')}}`);
      out.push(moveTok(v, true));
      writeLine(v, out, annot(v, out));
      out.push(')');
      force = true;
    }
    cur = main;
  }
}

/** Strips Lichess/Chess.com control tags such as [%clk …] for display. */
export const cleanComment = (c?: string) => (c ?? '').replace(/\[%[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
