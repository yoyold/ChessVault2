// Opening report: everything the owner's own database knows about the position on the board, the way
// ChessBase's report reads it – how the position fares, how it continues, who plays it, and how it has
// been doing over the years.
//
// The games are found through the position index, so transpositions count as well; the continuations
// are read from each game's move list from the ply where it reached the position.
import type { GameMeta } from './db';
import { findPosition } from './posindex';
import { playerIndex, PlayerRow } from './players';
import { nameKey } from './meta';

/** How many games a continuation needs before the main line follows it. */
const MIN_SHARE = 0.08;
const MIN_GAMES = 3;
const MAX_PLIES = 14;

export interface Tally { n: number; w: number; d: number; b: number }
const tally = (): Tally => ({ n: 0, w: 0, d: 0, b: 0 });
/** Points of the given side in percent – the usual chess score, draws counting half. */
export const scoreOf = (t: Tally, side: 'w' | 'b'): number => {
  const decided = t.w + t.d + t.b;
  return decided ? (100 * ((side === 'w' ? t.w : t.b) + t.d / 2)) / decided : 50;
};
function add(t: Tally, result: string) {
  t.n++;
  if (result === '1-0') t.w++; else if (result === '0-1') t.b++; else if (result === '1/2-1/2') t.d++;
}
/** The owner's own record is counted from their side: `w` are their wins, `b` their losses. */
function addFor(t: Tally, result: string, side: 'w' | 'b') {
  t.n++;
  if (result === '1/2-1/2') t.d++;
  else if (result === '1-0' || result === '0-1') { if ((result === '1-0') === (side === 'w')) t.w++; else t.b++; }
}

export interface MoveRow extends Tally { san: string; elo: number }
export interface Step extends Tally { san: string }
export interface YearRow extends Tally { year: number }
export interface ModelGame { g: GameMeta; ply: number }

export interface OpeningReport {
  turn: 'w' | 'b';
  total: number; // games that reach the position
  t: Tally; // their results
  from: number; // first and last year a game of them was played
  to: number;
  elo: number; // average rating of both sides, 0 when unknown
  plies: number; // average length of these games in plies
  moves: MoveRow[]; // the continuations, most played first
  main: Step[]; // the line the database plays most often
  best: MoveRow | null; // the move that scores best for the side to move
  players: PlayerRow[]; // who plays this position, most games first
  years: YearRow[]; // oldest year first
  models: ModelGame[]; // decisive games of strong players, as examples
  own: { t: Tally; side: 'w' | 'b' | null; games: ModelGame[] } | null; // the owner's own games here
}

interface Hit { g: GameMeta; ply: number; sans: string[] }

const avgElo = (g: GameMeta) => (g.whiteElo && g.blackElo ? (g.whiteElo + g.blackElo) / 2 : 0);

/** Everything the given games say about the position; `names` are the owner's names, lower case. */
export function openingReport(games: GameMeta[], fen: string, names: string[] = []): OpeningReport {
  const turn: 'w' | 'b' = fen.split(' ')[1] === 'b' ? 'b' : 'w';
  const byId = new Map(games.map(g => [g.id!, g]));
  const hits: Hit[] = [];
  for (const h of findPosition(fen)) {
    const g = byId.get(h.id);
    // Games set up from a position carry no move list in their metadata; they still count, but they
    // cannot contribute a continuation.
    if (g) hits.push({ g, ply: h.ply, sans: g.moves ? g.moves.split(' ').slice(h.ply) : [] });
  }
  const rep: OpeningReport = {
    turn, total: hits.length, t: tally(), from: 0, to: 0, elo: 0, plies: 0,
    moves: [], main: [], best: null, players: [], years: [], models: [], own: null,
  };
  if (!hits.length) return rep;

  let eloSum = 0, eloN = 0, plySum = 0;
  const years = new Map<number, YearRow>();
  const moves = new Map<string, MoveRow>();
  const ownT = tally();
  const ownGames: ModelGame[] = [];
  let ownSide: 'w' | 'b' | null = null;
  let ownBoth = false;
  const own = new Set(names.map(n => nameKey(n)));
  for (const h of hits) {
    const g = h.g;
    add(rep.t, g.result);
    plySum += g.plies;
    const e = avgElo(g);
    if (e) { eloSum += e; eloN++; }
    if (g.year) {
      let y = years.get(g.year);
      if (!y) years.set(g.year, (y = { year: g.year, ...tally() }));
      add(y, g.result);
    }
    const san = h.sans[0];
    if (san) {
      let m = moves.get(san);
      if (!m) moves.set(san, (m = { san, elo: 0, ...tally() }));
      add(m, g.result);
      if (e) m.elo += e;
    }
    const mine = own.has(nameKey(g.white)) ? 'w' : own.has(nameKey(g.black)) ? 'b' : null;
    if (mine) {
      addFor(ownT, g.result, mine);
      ownGames.push({ g, ply: h.ply });
      if (ownSide && ownSide !== mine) ownBoth = true; else ownSide = mine;
    }
  }
  rep.elo = eloN ? Math.round(eloSum / eloN) : 0;
  rep.plies = Math.round(plySum / hits.length);
  const yearList = [...years.values()].sort((a, b) => a.year - b.year);
  rep.years = yearList;
  rep.from = yearList[0]?.year ?? 0;
  rep.to = yearList[yearList.length - 1]?.year ?? 0;
  rep.moves = [...moves.values()]
    .map(m => ({ ...m, elo: m.elo ? Math.round(m.elo / m.n) : 0 }))
    .sort((a, b) => b.n - a.n || a.san.localeCompare(b.san));
  // Only a move that has been tried often enough says anything about its score.
  const enough = Math.max(MIN_GAMES, Math.round(hits.length * MIN_SHARE));
  const tried = rep.moves.filter(m => m.n >= enough && m.w + m.d + m.b > 0);
  rep.best = tried.length > 1
    ? tried.reduce((a, b) => (scoreOf(b, turn) > scoreOf(a, turn) ? b : a))
    : null;

  // The main line: at every step the continuation most of the remaining games choose.
  let pool = hits.filter(h => h.sans.length);
  for (let i = 0; i < MAX_PLIES; i++) {
    const next = new Map<string, Hit[]>();
    for (const h of pool) {
      const san = h.sans[i];
      if (!san) continue;
      const list = next.get(san);
      if (list) list.push(h); else next.set(san, [h]);
    }
    let top: [string, Hit[]] | null = null;
    for (const e of next) if (!top || e[1].length > top[1].length) top = e;
    if (!top || top[1].length < Math.max(MIN_GAMES, Math.round(hits.length * MIN_SHARE))) break;
    const step: Step = { san: top[0], ...tally() };
    for (const h of top[1]) add(step, h.g.result);
    rep.main.push(step);
    pool = top[1];
  }

  rep.players = playerIndex(hits.map(h => h.g), [...own]).slice(0, 8);

  // Model games: decisive games between the strongest players, the newer one first on a tie.
  const decisive = hits.filter(h => h.g.result === '1-0' || h.g.result === '0-1');
  const rank = (a: Hit, b: Hit) => avgElo(b.g) - avgElo(a.g) || b.g.added - a.g.added;
  const byWhite = decisive.filter(h => h.g.result === '1-0').sort(rank).slice(0, 3);
  const byBlack = decisive.filter(h => h.g.result === '0-1').sort(rank).slice(0, 3);
  rep.models = [...byWhite, ...byBlack].sort(rank).map(h => ({ g: h.g, ply: h.ply }));

  if (ownGames.length) {
    const key = (m: ModelGame) => m.g.date.replace(/\?/g, '0');
    ownGames.sort((a, b) => key(b).localeCompare(key(a)) || b.g.added - a.g.added);
    rep.own = { t: ownT, side: ownBoth ? null : ownSide, games: ownGames };
  }
  return rep;
}
