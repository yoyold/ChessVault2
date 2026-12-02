// Opening repertoire. A repertoire is one PGN tree in the games table (the flag `rep` holds its
// colour), so it is edited on the normal analysis board and travels through sync and backups like any
// game. A colour can have several of them – one per opening, e.g. "London" and "Damengambit". The one
// every older version wrote keeps its fixed uid `repertoire-w` / `repertoire-b` and is listed first;
// further ones get a uid of their own and carry their name in the PGN's `Event` header.
// Statistics from the owner's games are keyed by move sequence (no transposition detection).
import { addGames, db, deleteGames, GameMeta, shardOf, updateGame } from './db';
import { metaFromPgn } from './meta';
import { parseGame, serializeGame } from './pgn';
import { addMove, deleteNode, Game, newGame, Node, START_FEN, stripSan } from './tree';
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

/**
 * Several repertoire trees of one colour as a single tree, for everything that asks "does my
 * repertoire answer this?" – the preparation and the suggestions. The trees are copied into a fresh
 * one, so the records stay untouched.
 */
export function mergeRoots(roots: Node[]): Node | null {
  const filled = roots.filter(r => r.children.length);
  if (filled.length < 2) return filled[0] ?? null;
  const g = newGame();
  const copy = (src: Node, dst: Node) => {
    for (const c of src.children) {
      const n = addMove(dst, stripSan(c.san));
      if (n) copy(c, n);
    }
  };
  for (const r of filled) copy(r, g.root);
  return g.root;
}

const mine = (ply: number, side: Side) => (ply % 2 === 0) === (side === 'w'); // ply = number of moves already played

// ---------- statistics from the owner's games ----------
export type Stats = Map<string, Map<string, number>>; // move sequence -> next move -> games

export const prefixStats = (games: GameMeta[], side: Side, maxPly = 30): Stats =>
  statsOf(games.filter(g => mySide(g) === side), maxPly);

/** The same over any set of games – used for an opponent's games in the preparation (see `prep.ts`). */
export function statsOf(games: GameMeta[], maxPly = 30): Stats {
  const stats: Stats = new Map();
  for (const g of games) {
    if (!g.moves) continue;
    const toks = g.moves.split(' ');
    let prefix = '';
    for (let i = 0; i < toks.length && i < maxPly; i++) {
      let m = stats.get(prefix);
      if (!m) stats.set(prefix, (m = new Map()));
      m.set(toks[i], (m.get(toks[i]) ?? 0) + 1);
      prefix = prefix ? prefix + ' ' + toks[i] : toks[i];
    }
  }
  return stats;
}

function has(root: Node, sans: string[]): boolean {
  let n = root;
  for (const san of sans) { const c = n.children.find(ch => stripSan(ch.san) === san); if (!c) return false; n = c; }
  return true;
}

export interface Suggestion { sans: string[]; games: number }

/**
 * Lines the owner actually plays: their most frequent move in each position, against every reply seen
 * often enough. A line one of the colour's repertoires (`roots`) already holds is left out.
 */
export function suggestions(stats: Stats, side: Side, min: number, roots: Node[], maxPly = 20): Suggestion[] {
  const out: Suggestion[] = [];
  const emit = (sans: string[], games: number) => {
    let end = sans.length;
    if (end && !mine(end - 1, side)) end--; // a line ends with the owner's move
    const line = sans.slice(0, end);
    if (line.length && !roots.some(r => has(r, line))) out.push({ sans: line, games });
  };
  const walk = (sans: string[], games: number) => {
    const next = stats.get(sans.join(' '));
    if (!next || sans.length >= maxPly) { emit(sans, games); return; }
    if (mine(sans.length, side)) {
      const [san, n] = [...next.entries()].sort((a, b) => b[1] - a[1])[0];
      if (n < min) { emit(sans, games); return; }
      walk([...sans, san], n);
    } else {
      const replies = [...next.entries()].filter(([, n]) => n >= min);
      if (!replies.length) { emit(sans, games); return; }
      for (const [san, n] of replies) walk([...sans, san], n);
    }
  };
  walk([], 0);
  const seen = new Set<string>();
  return out.filter(s => { const k = s.sans.join(' '); if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => b.games - a.games).slice(0, 60);
}

export interface Gap { sans: string[]; reply: string; games: number; answer?: string }

/** Opponent moves from the owner's games that the repertoire has no answer to. */
export function gaps(root: Node, stats: Stats, side: Side, min: number, maxPly = 16): Gap[] {
  const out: Gap[] = [];
  const walk = (n: Node, sans: string[]) => {
    if (sans.length >= maxPly) return; // deeper than this it is no longer opening preparation
    if (!mine(sans.length, side)) {
      const seen = stats.get(sans.join(' '));
      if (seen) for (const [reply, games] of seen) {
        if (games < min) continue;
        const child = n.children.find(c => stripSan(c.san) === reply);
        if (child && child.children.length) continue;
        const mineNext = stats.get([...sans, reply].join(' '));
        const answer = mineNext ? [...mineNext.entries()].sort((a, b) => b[1] - a[1])[0][0] : undefined;
        out.push({ sans, reply, games, answer });
      }
    }
    for (const c of n.children) walk(c, [...sans, stripSan(c.san)]);
  };
  if (root.children.length) walk(root, []);
  return out.sort((a, b) => b.games - a.games).slice(0, 40);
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

export const posKey = (fen: string) => fen.split(' ').slice(0, 4).join(' ');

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
