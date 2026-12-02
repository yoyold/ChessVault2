// Preparing against an opponent: their opening lines from the database, laid over the owner's
// repertoire. The walk starts at the initial position and follows the opponent's moves as they
// played them (every move seen in at least `min` of their games) and the owner's moves as the
// repertoire answers them. Where the repertoire runs out, the line is a gap – the thing to look at
// before the game.
//
// Like the rest of the repertoire statistics this works on move sequences, so a line reached by a
// different order of moves counts as its own (no transposition detection).
import type { GameMeta } from './db';
import { nameKey } from './meta';
import { statsOf, type Side, type Stats } from './repertoire';
import { stripSan, type Node } from './tree';

/** How deep preparation goes; beyond this it is no longer the opening. */
const MAX_PLY = 16;
const MAX_ROWS = 30;

export interface PrepLine {
  sans: string[]; // the line from the initial position
  games: number; // games of theirs that reached it
  /** For a gap: the move the owner has played in that position before, as a ready-made answer. */
  usual?: string;
  /** The line is covered, but no game of theirs went on from here. */
  untested?: boolean;
}

export interface PrepSide {
  /** The colour the opponent has in these games. */
  side: Side;
  total: number; // their games with this colour
  seen: number; // games the walk reached – the rest is rarer than `min` or never met the repertoire
  gapGames: number;
  gaps: PrepLine[];
  covered: PrepLine[];
  /** The owner has no repertoire for the other colour yet. */
  noRep: boolean;
  /** No game of theirs ever met the repertoire's first move – there is nothing to compare. */
  unmet?: boolean;
}

export interface PrepOpts {
  /** Every game of the opponent (both colours); they are split here. */
  games: GameMeta[];
  /** `nameKey` of the opponent. */
  key: string;
  /** The colour the opponent has. */
  side: Side;
  /** Root of the owner's repertoire for the other colour, null when there is none. */
  rep: Node | null;
  /** Prefix statistics over the owner's own games with the other colour, for the "+ move" hint. */
  mine?: Stats;
  /** A move of theirs is followed when at least this many of their games have it. */
  min?: number;
}

/** What the opponent plays with one colour, and where the owner's repertoire has nothing to say. */
export function prepare({ games, key, side, rep, mine, min = 1 }: PrepOpts): PrepSide {
  const theirs = games.filter(g => (nameKey(g.white) === key) === (side === 'w') && g.moves);
  const stats = statsOf(theirs, MAX_PLY + 1);
  const out: PrepSide = { side, total: theirs.length, seen: 0, gapGames: 0, gaps: [], covered: [], noRep: !rep?.children.length };

  const theirMove = (ply: number) => (ply % 2 === 0) === (side === 'w');
  const usualAt = (sans: string[]) => {
    const next = mine?.get(sans.join(' '));
    return next ? [...next.entries()].sort((a, b) => b[1] - a[1])[0][0] : undefined;
  };
  const addGap = (line: PrepLine) => { out.gaps.push(line); out.gapGames += line.games; out.seen += line.games; };
  const addCovered = (line: PrepLine) => { out.covered.push(line); out.seen += line.games; };

  const walk = (sans: string[], node: Node | null, games: number) => {
    if (sans.length >= MAX_PLY) { addCovered({ sans, games }); return; }
    const next = stats.get(sans.join(' '));
    if (theirMove(sans.length)) {
      const moves = next ? [...next.entries()].filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1]) : [];
      // Nothing of theirs is known from here on – the line is prepared as far as it goes.
      if (!moves.length) { if (sans.length) addCovered({ sans, games }); return; }
      for (const [san, n] of moves) {
        const child = node?.children.find(c => stripSan(c.san) === san) ?? null;
        if (child?.children.length) walk([...sans, san], child, n);
        else addGap({ sans: [...sans, san], games: n, usual: usualAt([...sans, san]) });
      }
    } else {
      // The owner to move: follow the repertoire's answers, as far as the opponent ever faced them.
      // Only the initial position can be without one – deeper, a line with no answer is a gap already.
      const answers = node?.children ?? [];
      if (!answers.length) return;
      let followed = false;
      for (const a of answers) {
        const san = stripSan(a.san);
        const n = next?.get(san) ?? 0;
        if (!n) continue;
        followed = true;
        walk([...sans, san], a, n);
      }
      if (!followed) { if (sans.length) addCovered({ sans, games, untested: true }); else out.unmet = !out.noRep; }
    }
  };

  walk([], rep, theirs.length);
  out.gaps.sort((a, b) => b.games - a.games || a.sans.length - b.sans.length);
  out.covered.sort((a, b) => b.games - a.games || b.sans.length - a.sans.length);
  out.gaps = out.gaps.slice(0, MAX_ROWS);
  out.covered = out.covered.slice(0, MAX_ROWS);
  return out;
}
