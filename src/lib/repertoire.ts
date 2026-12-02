// Opening repertoire. A repertoire is one PGN tree in the games table (the flag `rep` holds its
// colour), so it is edited on the normal analysis board and travels through sync and backups like any
// game. A colour can have several of them – one per opening, e.g. "London" and "Damengambit". The one
// every older version wrote keeps its fixed uid `repertoire-w` / `repertoire-b` and is listed first;
// further ones get a uid of their own and carry their name in the PGN's `Event` header.
// Statistics from the games and the repertoire itself are keyed by position (see `posStats` and
// `repIndex`), so a line reached by another move order counts as the same line.
import { Chess } from 'chess.js';
import { addGames, db, deleteGames, GameMeta, shardOf, updateGame } from './db';
import { metaFromPgn } from './meta';
import { parseGame, serializeGame } from './pgn';
import { addMove, deleteNode, Game, newGame, Node, START_FEN, stripSan } from './tree';
import { findOpening } from './openings';
import { fenHash, keysOf, posKey } from './posindex';
import { newState, ReviewState } from './training';
import { closeSession, loadGames, mySide, state } from './store';

export type Side = 'w' | 'b';
export const sideName = (s: Side) => (s === 'w' ? 'Weiß' : 'Schwarz');

/** What the repertoire a colour starts out with is called – it carries no name of its own. */
export const DEFAULT_REP = 'Standard';

/** The name of a repertoire record, as the user sees it. */
export const repName = (m: GameMeta): string => {
  const e = (m.event || '').trim();
  return !e || e === 'Repertoire' ? DEFAULT_REP : e;
};

/** The record with the fixed uid: the repertoire of that colour that has always been there. */
export const isDefaultRep = (m: GameMeta) => m.uid === `repertoire-${m.rep}`;

/** Every repertoire of one colour: the long-standing one first, the rest by name. */
export const repsOf = (side: Side, reps: GameMeta[] = state.reps): GameMeta[] =>
  reps.filter(r => r.rep === side).sort((a, b) =>
    (isDefaultRep(b) ? 1 : 0) - (isDefaultRep(a) ? 1 : 0) || repName(a).localeCompare(repName(b), 'de'));

function emptyRepPgn(side: Side, name = ''): string {
  const g = newGame();
  g.headers = {
    Event: name || 'Repertoire', Site: '?', Date: '????.??.??', Round: '?',
    White: `Repertoire ${sideName(side)}${name ? ` – ${name}` : ''}`, Black: '?', Result: '*',
  };
  return serializeGame(g);
}

/** Returns the colour's long-standing repertoire record, creating it on first use. */
export async function ensureRep(side: Side): Promise<number> {
  const have = state.reps.find(r => r.rep === side && isDefaultRep(r)) ?? state.reps.find(r => r.rep === side);
  if (have) return have.id!;
  const pgn = emptyRepPgn(side);
  const uid = `repertoire-${side}`; // fixed, so two devices end up with the same record
  const meta: GameMeta = { ...metaFromPgn(pgn, 'Repertoire'), uid, hash: uid, shard: shardOf(uid), rep: side };
  await addGames([{ meta, pgn }]);
  await loadGames();
  return state.reps.find(r => r.uid === uid)!.id!;
}

/** A further repertoire for a colour, under a name of its own. Returns its record id. */
export async function createRep(side: Side, name: string): Promise<number> {
  const label = name.trim() || 'Neues Repertoire';
  // The colour's first one keeps the fixed uid, so it stays the record older versions know.
  if (!repsOf(side).length) {
    const id = await ensureRep(side);
    await renameRep(id, label);
    return id;
  }
  const uid = `repertoire-${side}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const pgn = emptyRepPgn(side, label);
  const meta: GameMeta = { ...metaFromPgn(pgn, 'Repertoire'), uid, hash: uid, shard: shardOf(uid), rep: side };
  await addGames([{ meta, pgn }]);
  await loadGames();
  return state.reps.find(r => r.uid === uid)!.id!;
}

/** Renames a repertoire. The name sits in the PGN, so it travels with the record. */
export async function renameRep(id: number, name: string): Promise<void> {
  const rep = await loadRepById(id);
  const side = state.reps.find(r => r.id === id)?.rep as Side | undefined;
  if (!rep || !side) return;
  const label = name.trim();
  rep.game.headers.Event = label || 'Repertoire';
  rep.game.headers.White = `Repertoire ${sideName(side)}${label ? ` – ${label}` : ''}`;
  await saveRep(id, rep.game);
}

/** Deletes a repertoire with everything in it (a tombstone, like any deleted game). */
export async function deleteRep(id: number): Promise<void> {
  closeSession(id);
  await deleteGames([id]);
  await loadGames();
}

export async function loadRepById(id: number): Promise<{ id: number; game: Game } | null> {
  const meta = state.reps.find(r => r.id === id);
  if (!meta) return null;
  const row = await db.pgns.get(id);
  return { id, game: parseGame(row?.pgn ?? emptyRepPgn(meta.rep as Side)) };
}

/** The colour's first repertoire – what is meant where no particular one was chosen. */
export async function loadRep(side: Side): Promise<{ id: number; game: Game } | null> {
  const meta = repsOf(side)[0];
  return meta ? loadRepById(meta.id!) : null;
}

/** Every repertoire of one colour, with its record. */
export async function loadReps(side: Side): Promise<{ meta: GameMeta; game: Game }[]> {
  const out: { meta: GameMeta; game: Game }[] = [];
  for (const meta of repsOf(side)) {
    const r = await loadRepById(meta.id!);
    if (r) out.push({ meta, game: r.game });
  }
  return out;
}

/**
 * Where a one-click "take it over" goes: the colour's only repertoire, newly created when it has none
 * at all – and `null` when there are several, so the user has to pick one.
 */
export async function targetRep(side: Side): Promise<number | null> {
  const list = repsOf(side);
  if (!list.length) return ensureRep(side);
  return list.length === 1 ? list[0].id! : null;
}

async function saveRep(id: number, game: Game): Promise<void> {
  const pgn = serializeGame(game);
  const { white, black, event, moves, plies, eco, opening } = metaFromPgn(pgn, 'Repertoire');
  await updateGame(id, { white, black, event, moves, plies, eco, opening }, pgn);
  // an open board session of this repertoire must not overwrite the change with its older tree
  if (state.session.gameId === id) { state.session.game = game; state.session.cur = game.root; state.session.dirty = false; }
  await loadGames();
}

/** Merges move sequences into one repertoire tree and saves it. Returns the number of moves that were new. */
export async function addLines(id: number, lines: string[][]): Promise<number> {
  const rep = await loadRepById(id);
  if (!rep) return 0;
  let added = 0;
  for (const sans of lines) {
    let n = rep.game.root;
    for (const san of sans) {
      const before = n.children.length;
      const next = addMove(n, san);
      if (!next) break;
      if (n.children.length !== before) added++;
      n = next;
    }
  }
  if (added) await saveRep(id, rep.game);
  return added;
}

/** Removes the move at the end of `path` together with everything after it. */
export async function removeLine(id: number, path: string[]): Promise<boolean> {
  const rep = await loadRepById(id);
  if (!rep || !path.length) return false;
  let n = rep.game.root;
  for (const san of path) { const c = n.children.find(ch => stripSan(ch.san) === san); if (!c) return false; n = c; }
  deleteNode(n);
  await saveRep(id, rep.game);
  return true;
}

const mine = (ply: number, side: Side) => (ply % 2 === 0) === (side === 'w'); // ply = number of moves already played

/** The position after a move, or null when the move is not legal there. */
export function fenAfter(fen: string, san: string): string | null {
  try {
    const c = new Chess(fen);
    c.move(san, { strict: false });
    return c.fen();
  } catch { return null; }
}

// ---------- statistics from the owner's games, by position ----------

/**
 * What a set of games plays in a position. The lookup goes through the position index, so a position
 * is the same entry whichever move order reached it – move-order changes count as one line.
 */
export interface PosStats {
  /** Moves played in this position: SAN → number of games. */
  at(fen: string): Map<string, number>;
  /** The move played most often here, if any. */
  top(fen: string): string | undefined;
  games: number; // games the statistics are built from
  /** Games of the set the position index has not reached yet – the numbers are still growing. */
  missing: number;
}

const NO_MOVES = new Map<string, number>();

const topOf = (m: Map<string, number>): string | undefined =>
  m.size ? [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0] : undefined;

/**
 * Builds the statistics from the position hashes the index already holds: for every position of a
 * game up to `maxPly`, the move that followed it. A game the index has not reached yet is counted in
 * `missing` and left out until it has.
 */
export function posStats(games: GameMeta[], maxPly = 30): PosStats {
  const byPos = new Map<number, Map<string, number>>();
  let counted = 0, missing = 0;
  for (const g of games) {
    if (!g.moves) continue; // a game set up from a FEN has no move list to read continuations from
    const keys = keysOf(g.id!);
    if (!keys) { missing++; continue; }
    counted++;
    const toks = g.moves.split(' ');
    const n = Math.min(toks.length, maxPly, keys.length - 1);
    for (let i = 0; i < n; i++) {
      let m = byPos.get(keys[i]);
      if (!m) byPos.set(keys[i], (m = new Map()));
      m.set(toks[i], (m.get(toks[i]) ?? 0) + 1);
    }
  }
  const at = (fen: string) => byPos.get(fenHash(fen)) ?? NO_MOVES;
  return { at, top: fen => topOf(at(fen)), games: counted, missing };
}

/** The owner's games with one colour. */
export const ownStats = (games: GameMeta[], side: Side, maxPly = 30): PosStats =>
  posStats(games.filter(g => mySide(g) === side), maxPly);

// ---------- the repertoire as positions ----------

/** One position of a repertoire: how it is reached and what is answered there. */
export interface RepPos {
  fen: string;
  ply: number; // shortest path to it
  sans: string[]; // that path
  answers: { san: string; fen: string }[]; // the moves the repertoire holds here
}

/**
 * Every position one or more repertoire trees reach, by position key. Two move orders that lead to
 * the same position share an entry, and the answers of both are kept – which is what makes
 * transpositions count as covered.
 */
export type RepIndex = Map<string, RepPos>;

export function repIndex(roots: Node[]): RepIndex {
  const idx: RepIndex = new Map();
  const walk = (n: Node, sans: string[]) => {
    const key = posKey(n.fen);
    let at = idx.get(key);
    if (!at) idx.set(key, (at = { fen: n.fen, ply: sans.length, sans, answers: [] }));
    else if (sans.length < at.ply) { at.ply = sans.length; at.sans = sans; }
    for (const c of n.children) {
      const san = stripSan(c.san);
      if (!at.answers.some(x => x.san === san)) at.answers.push({ san, fen: c.fen });
    }
    for (const c of n.children) walk(c, [...sans, stripSan(c.san)]);
  };
  for (const r of roots) if (r.fen) walk(r, []);
  return idx;
}

/** The moves the repertoire answers with in this position – from any line that reaches it. */
export const answersAt = (idx: RepIndex | null | undefined, fen: string) => idx?.get(posKey(fen))?.answers ?? [];
/** Whether any line of the repertoire reaches this position at all. */
export const reaches = (idx: RepIndex | null | undefined, fen: string) => !!idx?.has(posKey(fen));
/** Whether the repertoire holds any move at all. */
export const repEmpty = (idx: RepIndex | null | undefined) => !idx || ![...idx.values()].some(a => a.answers.length);

/** A line the owner plays, as the suggestion list offers it. */
export interface Suggestion {
  sans: string[];
  games: number;
  /** The repertoire that already holds this line, if one does. */
  inRep?: string;
}

/** The suggestions of one opening – what the list shows as a block. */
export interface SuggestionGroup {
  name: string; // the opening family, e.g. "Queen's Pawn Game"
  eco: string;
  open: Suggestion[]; // lines no repertoire of that colour holds yet
  covered: Suggestion[]; // lines that are already in one
  where: string[]; // the repertoires holding the covered ones
  games: number; // the most played line of the group, for the order
}

/** An own move needs this share of the games in a position to count as a real alternative. */
const ALT_SHARE = 0.2;
/** Alternatives of the owner's are only followed this early – deeper it is no choice of opening any more. */
const ALT_PLY = 8;
/** A safety net: however odd the games, the walk stops after this many positions. */
const MAX_WALK = 6000;
/** Lines per opening, and in the whole list. */
const PER_GROUP = 12;
const MAX_LINES = 80;

/**
 * Lines the owner actually plays, grouped by opening. In every position of theirs the walk follows
 * their most frequent move and, early on, every real alternative to it – that is what brings a second
 * opening of the same colour into the list. Replies of the opponent are followed when at least `min`
 * of their games have them.
 *
 * Both sides are read by position, so a line one of the repertoires (`reps`) already holds under
 * another move order is listed as covered instead of being offered again.
 */
export function suggestionGroups(
  stats: PosStats,
  side: Side,
  min: number,
  reps: { name: string; idx: RepIndex }[],
  maxPly = 20,
): SuggestionGroup[] {
  type Step = { san: string; fen: string };
  type Line = Suggestion & { key: string; fens: string[] };
  const out: Line[] = [];
  let seen = 0;

  const emit = (line: Step[], games: number) => {
    let end = line.length;
    if (end && !mine(end - 1, side)) end--; // a line ends with the owner's move
    if (!end) return;
    const fens = line.slice(0, end).map(s => s.fen);
    const last = fens[end - 1];
    out.push({
      sans: line.slice(0, end).map(s => s.san),
      games,
      inRep: reps.find(r => reaches(r.idx, last))?.name,
      key: posKey(last),
      fens,
    });
  };

  const walk = (fen: string, line: Step[], games: number) => {
    if (++seen > MAX_WALK) return;
    const next = stats.at(fen);
    if (!next.size || line.length >= maxPly) { emit(line, games); return; }
    const step = (san: string, n: number) => {
      const after = fenAfter(fen, san);
      if (!after) { emit(line, games); return; }
      walk(after, [...line, { san, fen: after }], n);
    };
    const sorted = [...next.entries()].sort((a, b) => b[1] - a[1]);
    if (mine(line.length, side)) {
      if (sorted[0][1] < min) { emit(line, games); return; }
      const total = sorted.reduce((sum, [, n]) => sum + n, 0);
      // The most frequent move always, plus every alternative that carries its share of the games.
      const alts = line.length < ALT_PLY
        ? sorted.filter(([, n], i) => i === 0 || (n >= min && n >= ALT_SHARE * total))
        : [sorted[0]];
      for (const [san, n] of alts) step(san, n);
    } else {
      const replies = sorted.filter(([, n]) => n >= min);
      if (!replies.length) { emit(line, games); return; }
      for (const [san, n] of replies) step(san, n);
    }
  };
  walk(START_FEN, [], stats.games);

  // Two move orders that end in the same position are one line; the shorter one is kept.
  const byPos = new Set<string>();
  const lines = out
    .sort((a, b) => b.games - a.games || a.sans.length - b.sans.length)
    .filter(l => { if (byPos.has(l.key)) return false; byPos.add(l.key); return true; })
    .slice(0, MAX_LINES);

  const groups = new Map<string, SuggestionGroup>();
  for (const l of lines) {
    const hit = findOpening(l.fens);
    const name = hit ? hit.name.split(':')[0].trim() : 'Ohne Eröffnungsnamen';
    let g = groups.get(name);
    if (!g) groups.set(name, (g = { name, eco: hit?.eco ?? '', open: [], covered: [], where: [], games: 0 }));
    if (hit && !g.eco) g.eco = hit.eco;
    if (l.games > g.games) g.games = l.games;
    const row: Suggestion = { sans: l.sans, games: l.games, inRep: l.inRep };
    if (l.inRep) {
      g.covered.push(row);
      if (!g.where.includes(l.inRep)) g.where.push(l.inRep);
    } else if (g.open.length < PER_GROUP) g.open.push(row);
  }
  return [...groups.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name, 'de'));
}

export interface Gap { sans: string[]; reply: string; games: number; answer?: string }

/**
 * Opponent moves from the owner's games that the repertoire has no answer to. Both sides are read by
 * position, so a gap is listed once however the move order got there, and a reply the repertoire
 * answers in another line does not count as one.
 */
export function gaps(idx: RepIndex, stats: PosStats, side: Side, min: number, maxPly = 16): Gap[] {
  if (repEmpty(idx)) return []; // an empty repertoire has nothing to have gaps in
  const out: Gap[] = [];
  for (const at of idx.values()) {
    if (at.ply >= maxPly) continue; // deeper than this it is no longer opening preparation
    if (at.fen.split(' ')[1] === side) continue; // a gap is a position where the opponent is to move
    for (const [reply, games] of stats.at(at.fen)) {
      if (games < min) continue;
      const after = at.answers.find(a => a.san === reply)?.fen ?? fenAfter(at.fen, reply);
      if (!after || answersAt(idx, after).length) continue;
      out.push({ sans: at.sans, reply, games, answer: stats.top(after) });
    }
  }
  return out.sort((a, b) => b.games - a.games || a.sans.length - b.sans.length).slice(0, 40);
}

// ---------- opening trainer ----------
export interface OpeningCard {
  id: string; // position key – transpositions share one card
  side: Side;
  fen: string;
  prev?: string; // the opponent's move into the position
  answers: { uci: string; san: string }[];
  sans: string[]; // path, to open the position on the board
  ply: number;
  state: ReviewState;
}

export function openingCards(root: Node, side: Side, train: Record<string, ReviewState> | undefined): OpeningCard[] {
  const byKey = new Map<string, OpeningCard>();
  const walk = (n: Node, sans: string[]) => {
    if (mine(sans.length, side) && n.children.length) {
      const id = posKey(n.fen);
      let c = byKey.get(id);
      if (!c) byKey.set(id, (c = { id, side, fen: n.fen, prev: n.uci || undefined, answers: [], sans, ply: sans.length, state: train?.[id] ?? newState() }));
      for (const ch of n.children) if (!c.answers.some(a => a.uci === ch.uci)) c.answers.push({ uci: ch.uci, san: ch.san });
    }
    for (const c of n.children) walk(c, [...sans, stripSan(c.san)]);
  };
  walk(root, []);
  return [...byKey.values()].filter(c => !c.state.removed);
}

export function countMoves(root: Node, side: Side): { own: number; lines: number } {
  let own = 0, lines = 0;
  const walk = (n: Node, ply: number) => {
    if (!n.children.length && ply > 0) lines++;
    for (const c of n.children) { if (mine(ply, side)) own++; walk(c, ply + 1); }
  };
  walk(root, 0);
  return { own, lines };
}

export const isStandard = (g: Game) => g.root.fen === START_FEN;
