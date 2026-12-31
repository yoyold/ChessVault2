import { Chess, Move } from 'chess.js';
import { engine, Job, PV, winPct } from './engine';
import { Node, stripSan } from './tree';
import { findOpening } from './openings';

export type MoveClass =
  | 'book' | 'brilliant' | 'great' | 'best' | 'excellent' | 'good' | 'forced'
  | 'inaccuracy' | 'mistake' | 'blunder';

export const CLASS_INFO: Record<MoveClass, { label: string; symbol: string; color: string }> = {
  brilliant: { label: 'Brillant', symbol: '!!', color: '#17a266' },
  great: { label: 'Starker Zug', symbol: '!', color: '#62a63a' },
  best: { label: 'Bester Zug', symbol: '★', color: '#4c8a50' },
  excellent: { label: 'Ausgezeichnet', symbol: '✓', color: '#6a9a62' },
  good: { label: 'Gut', symbol: '·', color: '#8a9a80' },
  book: { label: 'Theorie', symbol: 'T', color: '#8a8073' },
  forced: { label: 'Erzwungen', symbol: '□', color: '#79818c' },
  inaccuracy: { label: 'Ungenauigkeit', symbol: '?!', color: '#c98a2b' },
  mistake: { label: 'Fehler', symbol: '?', color: '#cf6a34' },
  blunder: { label: 'Patzer', symbol: '??', color: '#bf4334' },
};
/** The colour of the owner's own move evaluation (NAG 1–6), taken from the report class it stands for. */
const NAG_CLASS: Record<number, MoveClass> = { 1: 'great', 2: 'mistake', 3: 'brilliant', 4: 'blunder', 6: 'inaccuracy' };
/** "!?" has no report class of its own – a speculative move, neither error nor highlight. */
export const INTERESTING_COLOR = '#8e6cc0';
export const nagColor = (nag: number): string | undefined =>
  nag === 5 ? INTERESTING_COLOR : NAG_CLASS[nag] ? CLASS_INFO[NAG_CLASS[nag]].color : undefined;
export const CLASS_ORDER: MoveClass[] = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced', 'inaccuracy', 'mistake', 'blunder'];

/** A move the player got wrong – the ones the key moments and the training cards are built from. */
export const isError = (c: MoveClass) => c === 'inaccuracy' || c === 'mistake' || c === 'blunder';
/** A move worth showing off: a sound sacrifice, or the only move that held the position. */
export const isHighlight = (c: MoveClass) => c === 'brilliant' || c === 'great';

// ---- Classification thresholds, in win-percentage points unless noted ----
/** How much worse the second best move must be before the played one is "the only move". */
const ONLY_MOVE_GAP = 12;
/** A second engine line this close to the first is just as good – the engine names only one. */
const EQUAL_BEST = 1;
/** Material (centipawns) a brilliant move has to give up for good. */
const SAC_MIN = 150;
/** A brilliant move must still be near-best, keep the position balanced, and not come from a won one. */
const BRILLIANT_LOSS = 2, BRILLIANT_AFTER = 45, BRILLIANT_BEFORE = 85;

// The king only ever shows up as an attacker, never as a capture – its value just keeps it last in line.
const VAL: Record<string, number> = { p: 100, n: 300, b: 325, r: 500, q: 900, k: 1e4 };

/**
 * Static exchange evaluation on one square: the material the side to move wins
 * there when both sides keep capturing with their least valuable attacker and
 * either may stop as soon as carrying on would cost them.
 */
function see(c: Chess, sq: string): number {
  let low: Move | null = null;
  for (const m of c.moves({ verbose: true }))
    if (m.to === sq && m.captured && (!low || VAL[m.piece] < VAL[low.piece])) low = m;
  if (!low) return 0;
  const gain = VAL[low.captured!] + (low.promotion ? VAL[low.promotion] - VAL.p : 0);
  c.move({ from: low.from, to: low.to, promotion: low.promotion });
  const back = see(c, sq);
  c.undo();
  return Math.max(0, gain - back);
}

/** The most material the side to move can win by a forced capture sequence anywhere on the board. */
function bestCapture(c: Chess): number {
  const seen: Record<string, true> = {};
  let best = 0;
  for (const m of c.moves({ verbose: true })) {
    if (!m.captured || m.isEnPassant() || seen[m.to]) continue;
    seen[m.to] = true;
    best = Math.max(best, see(c, m.to));
  }
  return best;
}

/**
 * Net material a move is worth to its mover, in centipawns: what it wins minus
 * what the opponent takes straight back. Clearly negative means a sacrifice.
 */
function netMaterial(fen: string, uci: string): number {
  const c = new Chess(fen);
  let won = 0;
  try {
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    won = (m.captured ? VAL[m.captured] : 0) + (m.promotion ? VAL[m.promotion] - VAL.p : 0);
  } catch { return 0; }
  return won - bestCapture(c);
}

export interface PosEval { cp?: number; mate?: number; best?: string; bestSan?: string; pv?: string }
export interface MoveReport {
  cls: MoveClass; loss: number; acc: number;
  // only for mistakes/blunders – the basis of the training cards:
  fen?: string; prev?: string; san?: string;
}
export interface Report {
  depth: number;
  sans: string[]; // main line the report belongs to
  evals: PosEval[]; // n+1 positions
  moves: MoveReport[]; // n moves
  accW: number;
  accB: number;
  created: number;
}

function terminalEval(c: Chess): PosEval | null {
  if (c.isCheckmate()) return { mate: c.turn() === 'w' ? -0.5 : 0.5 };
  if (c.isGameOver()) return { cp: 0 };
  return null;
}

function pvToSan(fen: string, pv: string[], max = 6): string[] {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const u of pv.slice(0, max)) {
    try { out.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch { break; }
  }
  return out;
}

function accuracyOf(list: number[]): number {
  if (!list.length) return 0;
  const mean = list.reduce((a, b) => a + b, 0) / list.length;
  const harm = list.length / list.reduce((a, b) => a + 1 / Math.max(b, 1), 0);
  return Math.round(((mean + harm) / 2) * 10) / 10;
}

/**
 * The longest a report searches one position, in ms. Normally the depth is reached well before; but in
 * some endgames the multi-threaded engine never completes it, and the report would wait there forever.
 */
export const reportMovetime = (depth: number) => (depth <= 14 ? 5000 : depth <= 18 ? 15000 : 30000);

/**
 * A report searches to a fixed depth, and more threads do not get there sooner: they search many times
 * the nodes for the same depth (at depth 14, seven threads took twice as long as one). They pay off
 * where the time is open, in the analysis at the board.
 */
const REPORT_THREADS = 1;

/** Analyses the main line move by move and builds the game report. */
export async function analyzeGame(
  rootFen: string,
  line: Node[],
  depth: number,
  onProgress: (done: number, total: number) => void,
  ctl: { cancelled: boolean; job?: Job },
): Promise<Report | null> {
  const fens = [rootFen, ...line.map(n => n.fen)];
  const evals: PosEval[] = [];
  const seconds: (PV | undefined)[] = [];
  const legal: number[] = [];
  for (let i = 0; i < fens.length; i++) {
    if (ctl.cancelled) return null;
    const c = new Chess(fens[i]);
    legal.push(c.moves().length);
    const term = terminalEval(c);
    if (term) { evals.push(term); seconds.push(undefined); }
    else {
      const { job, done } = engine.analyze(fens[i], { depth, movetime: reportMovetime(depth), multipv: 2, threads: REPORT_THREADS });
      ctl.job = job;
      const pvs = await done;
      if (ctl.cancelled) return null;
      const p = pvs[0];
      const sans = p ? pvToSan(fens[i], p.pv) : [];
      evals.push({ cp: p?.cp, mate: p?.mate, best: p?.pv[0], bestSan: sans[0], pv: sans.join(' ') });
      seconds.push(pvs[1]);
    }
    onProgress(i + 1, fens.length);
  }

  const sans = line.map(n => stripSan(n.san));
  const standard = rootFen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w');
  // fens[0] is the starting position; the opening table is walked over the positions after each move.
  const bookPly = standard ? findOpening(fens.slice(1))?.ply ?? 0 : 0;
  const moves: MoveReport[] = [];
  const accs: { w: number[]; b: number[] } = { w: [], b: [] };
  for (let i = 0; i < line.length; i++) {
    const white = fens[i].split(' ')[1] === 'w';
    const pov = (e: { cp?: number; mate?: number } | undefined) => (white ? winPct(e) : 100 - winPct(e));
    const before = pov(evals[i]);
    const after = pov(evals[i + 1]);
    const loss = Math.max(0, before - after);
    const second = seconds[i];
    const gap = second ? before - pov(second) : 0; // how far the second best move falls short
    // Equally good alternatives count as the best move too – the engine names only one of them.
    const isBest = line[i].uci === evals[i].best || (!!second && second.pv[0] === line[i].uci && gap <= EQUAL_BEST);
    const recapture = i > 0 && line[i].san.includes('x') && line[i].uci.slice(2, 4) === line[i - 1].uci.slice(2, 4);
    const inCheck = i > 0 && /[+#]/.test(line[i - 1].san);

    let cls: MoveClass;
    if (i < bookPly && loss < 10) cls = 'book';
    // Without a choice there is nothing to judge.
    else if (legal[i] === 1) cls = 'forced';
    // "Brilliant": a sound sacrifice – material given up for good while the engine still approves.
    else if (loss < BRILLIANT_LOSS && after >= BRILLIANT_AFTER && before <= BRILLIANT_BEFORE
      && !recapture && netMaterial(fens[i], line[i].uci) <= -SAC_MIN) cls = 'brilliant';
    else if (isBest || loss < 0.5) {
      // "Great move": the only move that holds the position – but not a plain
      // recapture and not the forced-looking reply to a check.
      cls = isBest && !!second && gap >= ONLY_MOVE_GAP && before <= 95 && !recapture && !inCheck ? 'great' : 'best';
    }
    else if (loss < 2) cls = 'excellent';
    else if (loss < 5) cls = 'good';
    else if (loss < 10) cls = 'inaccuracy';
    else if (loss < 20) cls = 'mistake';
    else cls = 'blunder';

    // A move without an alternative cannot be an error – whatever went wrong happened earlier.
    const acc = cls === 'forced' ? 100 : Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
    const mr: MoveReport = { cls, loss: Math.round(loss * 10) / 10, acc: Math.round(acc * 10) / 10 };
    if (cls === 'mistake' || cls === 'blunder') { mr.fen = fens[i]; mr.prev = i > 0 ? line[i - 1].uci : undefined; mr.san = line[i].san; }
    moves.push(mr);
    (white ? accs.w : accs.b).push(acc);
  }
  return { depth, sans, evals, moves, accW: accuracyOf(accs.w), accB: accuracyOf(accs.b), created: Date.now() };
}

export function countClasses(r: Report, startsWhite: boolean): Record<MoveClass, [number, number]> {
  const out = Object.fromEntries(CLASS_ORDER.map(c => [c, [0, 0]])) as Record<MoveClass, [number, number]>;
  r.moves.forEach((m, i) => { out[m.cls][(i % 2 === 0) === startsWhite ? 0 : 1]++; });
  return out;
}

/** Inaccuracies / mistakes / blunders per side – for statistics without loading the reports. */
export function errorCounts(r: Report, startsWhite: boolean): { w: [number, number, number]; b: [number, number, number] } {
  const c = countClasses(r, startsWhite);
  return { w: [c.inaccuracy[0], c.mistake[0], c.blunder[0]], b: [c.inaccuracy[1], c.mistake[1], c.blunder[1]] };
}

// ---- Game phases ----

export type Phase = 'opening' | 'middlegame' | 'endgame';
export const PHASES: Phase[] = ['opening', 'middlegame', 'endgame'];
export const PHASE_LABEL: Record<Phase, string> = { opening: 'Eröffnung', middlegame: 'Mittelspiel', endgame: 'Endspiel' };

/** Pieces other than kings and pawns, and how many of its own pieces each side still has on its back rank. */
function material(fen: string): { pieces: number; backW: number; backB: number } {
  const rows = fen.split(' ')[0].split('/');
  const count = (row: string, re: RegExp) => (row.match(re) ?? []).length;
  return {
    pieces: (rows.join('').match(/[nbrqNBRQ]/g) ?? []).length,
    backW: count(rows[7] ?? '', /[NBRQK]/g),
    backB: count(rows[0] ?? '', /[nbrqk]/g),
  };
}

/**
 * The phase of every position, after the rules of Lichess' divider: the middlegame starts once at most
 * ten pieces (kings and pawns aside) are left or a side has cleared its back rank down to three or
 * fewer, the endgame once at most six are left. A phase never goes back.
 */
export function gamePhases(fens: string[]): Phase[] {
  let phase: Phase = 'opening';
  return fens.map(fen => {
    const m = material(fen);
    if (m.pieces <= 6) phase = 'endgame';
    else if (phase === 'opening' && (m.pieces <= 10 || m.backW < 4 || m.backB < 4)) phase = 'middlegame';
    return phase;
  });
}

/**
 * Accuracy per side in each phase of the game, by the phase of the position each move was played in.
 * `fens` are the positions before every move of the report – the starting position and then the
 * position after each move but the last. A phase without a move of that side is left out.
 */
export function phaseAccuracy(r: Report, fens: string[]): Partial<Record<Phase, { w?: number; b?: number }>> {
  const phases = gamePhases(fens);
  const acc: Record<Phase, { w: number[]; b: number[] }> = { opening: { w: [], b: [] }, middlegame: { w: [], b: [] }, endgame: { w: [], b: [] } };
  r.moves.forEach((m, i) => {
    if (!fens[i]) return;
    const white = fens[i].split(' ')[1] === 'w';
    acc[phases[i]][white ? 'w' : 'b'].push(m.acc);
  });
  const out: Partial<Record<Phase, { w?: number; b?: number }>> = {};
  for (const p of PHASES) {
    const { w, b } = acc[p];
    if (!w.length && !b.length) continue;
    out[p] = { ...(w.length ? { w: accuracyOf(w) } : {}), ...(b.length ? { b: accuracyOf(b) } : {}) };
  }
  return out;
}
