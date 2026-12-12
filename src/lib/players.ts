// Player dossier: what the database knows about one player – the record by colour, the openings they
// play, their rating curve, the tournaments they turned up in and the owner's record against them.
//
// Spellings of one name are grouped by `nameKey` ("Carlsen, Magnus" and "Carlsen,Magnus" are the same
// person) and the most frequent spelling is the one shown. Everything is derived from the game list the
// caller passes in – usually the active pool, so the OTB/online switch applies here as well.
import type { GameMeta } from './db';
import { eventKey, nameKey } from './meta';

/** Games counted from one side's point of view; unfinished games are not counted. */
export interface Tally { n: number; w: number; d: number; l: number }
export const tally = (): Tally => ({ n: 0, w: 0, d: 0, l: 0 });
/** Score in percent, rounded. */
export const scoreOf = (t: Tally) => (t.n ? Math.round((100 * (t.w + t.d / 2)) / t.n) : 0);

const addPoints = (t: Tally, p: number) => { t.n++; if (p === 1) t.w++; else if (p === 0) t.l++; else t.d++; };

/** The game's result from the given side, or null while the game is unfinished. */
const pointsFor = (result: string, white: boolean): number | null =>
  result === '*' ? null : result === '1/2-1/2' ? 0.5 : (result === '1-0') === white ? 1 : 0;

/** Event names the servers generate ("Rated Blitz game"); those are no tournaments. */
const GENERATED_EVENT = /^(rated|casual|live|let'?s)/i;

const dateKey = (d: string) => d.replace(/\?/g, '0');
const newestFirst = (a: GameMeta, b: GameMeta) => dateKey(b.date).localeCompare(dateKey(a.date)) || b.added - a.added;
/** The opening without its variation ("Sizilianisch: Najdorf" → "Sizilianisch"), as the statistics group it. */
const openingFamily = (g: GameMeta) => (g.opening || g.eco || 'Unbekannt').split(':')[0].trim();

/**
 * The title the player carried in their most recent game that names one ('' when none does). Titles
 * are earned, not lost, so a later game without the header does not take it away.
 */
function latestTitle(games: GameMeta[], key: string): string {
  let title = '', at = '';
  for (const g of games) {
    const white = nameKey(g.white) === key;
    const t = white ? g.whiteTitle : nameKey(g.black) === key ? g.blackTitle : '';
    if (t && dateKey(g.date) >= at) { title = t; at = dateKey(g.date); }
  }
  return title;
}

const bump = <K>(m: Map<K, Tally>, k: K, p: number) => { let t = m.get(k); if (!t) m.set(k, (t = tally())); addPoints(t, p); };

export interface PlayerRow {
  key: string; // nameKey – the identity a dossier is looked up by
  name: string; // the most frequent spelling
  title: string; // see latestTitle
  games: number; // including unfinished ones
  t: Tally;
  elo: number; // highest rating found, 0 when none is known
  from: number; // first year, 0 when no game of theirs carries a date
  to: number;
  last: string; // date of the most recent game, for sorting
  own: boolean; // one of the owner's own names
  vs: Tally; // the owner's record against them, from the owner's side – all zero when they never met
}

/** Every player that appears in the given games, most games first. */
export function playerIndex(games: GameMeta[], ownKeys: string[] = []): PlayerRow[] {
  const own = new Set(ownKeys);
  const rows = new Map<string, PlayerRow>();
  const spellings = new Map<string, Map<string, number>>();
  const titleAt = new Map<string, string>(); // date of the game the row's title comes from
  for (const g of games) {
    for (const white of [true, false]) {
      const name = (white ? g.white : g.black).trim();
      const key = nameKey(name);
      if (!key || key === '?') continue;
      let r = rows.get(key);
      if (!r) {
        rows.set(key, (r = { key, name, title: '', games: 0, t: tally(), elo: 0, from: 0, to: 0, last: '', own: own.has(key), vs: tally() }));
        spellings.set(key, new Map());
      }
      const seen = spellings.get(key)!;
      seen.set(name, (seen.get(name) ?? 0) + 1);
      r.games++;
      const p = pointsFor(g.result, white);
      if (p !== null) addPoints(r.t, p);
      // Met the owner? Then the encounter is counted a second time, from the owner's side.
      if (p !== null && !r.own && own.has(nameKey(white ? g.black : g.white))) addPoints(r.vs, 1 - p);
      const elo = white ? g.whiteElo : g.blackElo;
      if (elo > r.elo) r.elo = elo;
      if (g.year) { if (!r.from || g.year < r.from) r.from = g.year; if (g.year > r.to) r.to = g.year; }
      const d = dateKey(g.date);
      if (d > r.last) r.last = d;
      const title = white ? g.whiteTitle : g.blackTitle;
      if (title && d >= (titleAt.get(key) ?? '')) { r.title = title; titleAt.set(key, d); }
    }
  }
  for (const r of rows.values()) r.name = topSpelling(spellings.get(r.key)!);
  return [...rows.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name, 'de'));
}

/** The spelling used most often; ties go to the alphabetically first one, so the choice is stable. */
function topSpelling(seen: Map<string, number>): string {
  return [...seen.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de'))[0][0];
}

export interface OpeningRow { name: string; t: Tally }
export interface EventRow { key: string; name: string; last: string; t: Tally }

/**
 * The encounters between the owner and this player, counted from the owner's side: `w` are the
 * owner's wins, "white" are the games the owner had White in, and the openings and tournaments are
 * the ones of these games only. This is what the dossier shows once the two have met.
 */
export interface VsRecord {
  t: Tally;
  white: Tally; // the owner with White
  black: Tally;
  open: number; // encounters that are still running
  from: number;
  to: number;
  games: GameMeta[]; // newest first, unfinished ones included
  opW: OpeningRow[]; // openings of the games the owner had White in
  opB: OpeningRow[];
  events: EventRow[];
  byYear: { year: number; t: Tally }[]; // most recent year first
}

export interface Dossier {
  key: string;
  name: string; // the most frequent spelling, or what was asked for when there are no games
  title: string; // see latestTitle
  spellings: string[]; // every spelling found, most frequent first
  games: GameMeta[]; // all of the player's games, newest first (unfinished ones included)
  total: Tally;
  white: Tally;
  black: Tally;
  open: number; // games without a result
  from: number;
  to: number;
  eloMax: number;
  eloLast: number;
  curve: { t: number; elo: number }[]; // rating over time, oldest first
  acc: number | null; // average accuracy of this player in the games that have a report
  accN: number;
  errPerGame: number | null; // their mistakes and blunders per analysed game
  opW: OpeningRow[]; // the openings they play with White, most games first
  opB: OpeningRow[];
  events: EventRow[]; // tournaments, most recent first
  byYear: { year: number; t: Tally }[]; // most recent year first
  own: boolean; // this is the owner
  vs: VsRecord | null; // the encounters with the owner, from the owner's side
}

/**
 * Everything about one player, looked up by any spelling of the name. `ownKeys` are the owner's own
 * names as `nameKey`s – they decide what the direct record (`vs`) is counted from.
 */
export function dossier(games: GameMeta[], name: string, ownKeys: string[] = []): Dossier {
  const key = nameKey(name.trim());
  const own = new Set(ownKeys);
  const d: Dossier = {
    key, name: name.trim(), title: '', spellings: [], games: [], total: tally(), white: tally(), black: tally(), open: 0,
    from: 0, to: 0, eloMax: 0, eloLast: 0, curve: [], acc: null, accN: 0, errPerGame: null,
    opW: [], opB: [], events: [], byYear: [], own: own.has(key), vs: null,
  };
  if (!key) return d;
  const seen = new Map<string, number>();
  const opW = new Map<string, Tally>(), opB = new Map<string, Tally>();
  const events = new Map<string, EventRow>();
  const years = new Map<number, Tally>();
  const vs: VsRecord = {
    t: tally(), white: tally(), black: tally(), open: 0, from: 0, to: 0,
    games: [], opW: [], opB: [], events: [], byYear: [],
  };
  const vsOpW = new Map<string, Tally>(), vsOpB = new Map<string, Tally>();
  const vsEvents = new Map<string, EventRow>();
  const vsYears = new Map<number, Tally>();
  let accSum = 0, errSum = 0;
  for (const g of games) {
    // A game with the same name on both sides (a training game against oneself) counts as White's.
    const white = nameKey(g.white) === key;
    if (!white && nameKey(g.black) !== key) continue;
    d.games.push(g);
    const spelling = (white ? g.white : g.black).trim();
    seen.set(spelling, (seen.get(spelling) ?? 0) + 1);
    const elo = white ? g.whiteElo : g.blackElo;
    if (elo > d.eloMax) d.eloMax = elo;
    if (g.year) { if (!d.from || g.year < d.from) d.from = g.year; if (g.year > d.to) d.to = g.year; }
    const t = Date.parse(g.date.replace(/\.\?\?/g, '.01').replace(/\./g, '-'));
    if (elo && !isNaN(t)) d.curve.push({ t, elo });
    const acc = white ? g.accW : g.accB;
    if (acc != null) {
      accSum += acc; d.accN++;
      const err = white ? g.errW : g.errB;
      if (err) errSum += err[1] + err[2];
    }
    const p = pointsFor(g.result, white);
    // An encounter with the owner – everything about it is counted from the owner's side, which is
    // the other one here.
    if (!d.own && own.has(nameKey(white ? g.black : g.white))) {
      vs.games.push(g);
      if (g.year) { if (!vs.from || g.year < vs.from) vs.from = g.year; if (g.year > vs.to) vs.to = g.year; }
      const mine = pointsFor(g.result, !white);
      if (mine === null) vs.open++;
      else {
        addPoints(vs.t, mine);
        // "white" here is the owner's colour, so the other one of the two.
        addPoints(white ? vs.black : vs.white, mine);
        bump(white ? vsOpB : vsOpW, openingFamily(g), mine);
        if (g.year) bump(vsYears, g.year, mine);
        const ev = g.event.trim();
        if (ev && !GENERATED_EVENT.test(ev)) {
          const ek = eventKey(ev);
          let e = vsEvents.get(ek);
          if (!e) vsEvents.set(ek, (e = { key: ek, name: ev, last: g.date, t: tally() }));
          addPoints(e.t, mine);
          if (dateKey(g.date) > dateKey(e.last)) e.last = g.date;
        }
      }
    }
    if (p === null) { d.open++; continue; }
    addPoints(d.total, p);
    addPoints(white ? d.white : d.black, p);
    bump(white ? opW : opB, openingFamily(g), p);
    if (g.year) bump(years, g.year, p);
    const event = g.event.trim();
    if (event && !GENERATED_EVENT.test(event)) {
      const ek = eventKey(event);
      let e = events.get(ek);
      if (!e) events.set(ek, (e = { key: ek, name: event, last: g.date, t: tally() }));
      addPoints(e.t, p);
      if (dateKey(g.date) > dateKey(e.last)) e.last = g.date;
    }
  }
  if (!d.games.length) return d;
  d.title = latestTitle(d.games, key);
  d.spellings = [...seen.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de')).map(([s]) => s);
  d.name = d.spellings[0];
  d.games.sort(newestFirst);
  d.curve.sort((a, b) => a.t - b.t);
  d.eloLast = d.curve.length ? d.curve[d.curve.length - 1].elo : 0;
  if (d.accN) { d.acc = accSum / d.accN; d.errPerGame = errSum / d.accN; }
  const top = (m: Map<string, Tally>) => [...m.entries()].sort((a, b) => b[1].n - a[1].n).map(([name, t]) => ({ name, t }));
  d.opW = top(opW);
  d.opB = top(opB);
  d.events = [...events.values()].sort((a, b) => dateKey(b.last).localeCompare(dateKey(a.last)));
  d.byYear = [...years.entries()].sort((a, b) => b[0] - a[0]).map(([year, t]) => ({ year, t }));
  if (vs.games.length) {
    vs.games.sort(newestFirst);
    vs.opW = top(vsOpW);
    vs.opB = top(vsOpB);
    vs.events = [...vsEvents.values()].sort((a, b) => dateKey(b.last).localeCompare(dateKey(a.last)));
    vs.byYear = [...vsYears.entries()].sort((a, b) => b[0] - a[0]).map(([year, t]) => ({ year, t }));
    d.vs = vs;
  }
  return d;
}
