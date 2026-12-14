// Merging player names: one person written several ways ("Carlsen, Magnus", "Magnus Carlsen",
// "Carlsen, M.") becomes one name in every game, so the dossier, the filter and the statistics see one
// player.
//
// `nameKey` already treats spelling noise (spaces, case, a leading title) as one name without touching the
// data; what it cannot tell is a different order, missing accents or an initial in place of the first
// name. Those are only suggested here – the owner confirms each group, and the merge then writes the
// chosen name into the record and into the PGN of every game concerned.
import type { GameMeta } from './db';
import { nameKey } from './meta';
import { setHeaders } from './pgn';

/** One name as the database has it: every spelling with the same `nameKey` counts as one. */
export interface NameVariant { key: string; name: string; games: number }

export interface NameGroup {
  /** `order`: the same words in another order or with other accents; `initial`: an initial for the first name. */
  reason: 'order' | 'initial';
  variants: NameVariant[]; // most games first
  target: string; // the suggested name: the spelling with the most games, a full first name before an initial
  games: number;
}

/** The words of a name, lower case and without accents: "Ding, Lirén" → ["ding", "liren"]. */
export const nameWords = (name: string) =>
  nameKey(name).normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Variants with more games first; ties go to "Last, First", then to the longer name, then alphabetically. */
const byWeight = (a: NameVariant, b: NameVariant) =>
  b.games - a.games
  || Number(b.name.includes(',')) - Number(a.name.includes(','))
  || b.name.length - a.name.length
  || a.name.localeCompare(b.name, 'de');

/**
 * Surname and first initial of a two-word name, and whether the first name is only an initial.
 * "Carlsen, Magnus" and "Magnus Carlsen" give carlsen|m, full; "Carlsen, M." and "M. Carlsen" give
 * carlsen|m, initial. Names of another length give null – there the order cannot be told.
 */
function surnameInitial(v: NameVariant): { k: string; initial: boolean } | null {
  const w = nameWords(v.name);
  if (w.length !== 2) return null;
  const [a, b] = w;
  if (a.length === 1 && b.length >= 3) return { k: `${b}|${a}`, initial: true };
  if (b.length === 1 && a.length >= 3) return { k: `${a}|${b}`, initial: true };
  if (a.length < 2 || b.length < 2) return null;
  // "Last, First" with a comma, "First Last" without one.
  return v.name.includes(',') ? { k: `${a}|${b[0]}`, initial: false } : { k: `${b}|${a[0]}`, initial: false };
}

/** Every name in the given games with its number of games, most games first. `skip`: keys left out. */
export function nameVariants(games: GameMeta[], skip: Iterable<string> = []): NameVariant[] {
  const left = new Set(skip);
  const by = new Map<string, { games: number; spell: Map<string, number> }>();
  for (const g of games) {
    for (const raw of g.white === g.black ? [g.white] : [g.white, g.black]) {
      const name = raw.trim(), key = nameKey(name);
      if (!key || key === '?' || left.has(key)) continue;
      let e = by.get(key);
      if (!e) by.set(key, (e = { games: 0, spell: new Map() }));
      e.games++;
      e.spell.set(name, (e.spell.get(name) ?? 0) + 1);
    }
  }
  return [...by.entries()].map(([key, e]) => ({
    key, games: e.games,
    name: [...e.spell.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de'))[0][0],
  })).sort(byWeight);
}

/**
 * Names that are probably one person. Two kinds are found: the same words in another order or with other
 * accents ("Carlsen, Magnus" – "Magnus Carlsen"), and a first name cut to its initial ("Carlsen, M.")
 * where exactly one full name fits – with two candidates ("Carlsen, Magnus" and "Carlsen, Mia") the initial
 * is left alone. Largest groups first.
 */
export function suggestMerges(variants: NameVariant[]): NameGroup[] {
  // First the groups of the same words, then those joined by an initial.
  const byWords = new Map<string, NameVariant[]>();
  for (const v of variants) {
    const w = nameWords(v.name);
    if (!w.length) continue;
    const k = [...w].sort().join('|');
    byWords.set(k, [...(byWords.get(k) ?? []), v]);
  }
  const units = [...byWords.values()].map(vs => ({ vs, merged: false, reason: (vs.length > 1 ? 'order' : null) as NameGroup['reason'] | null }));
  const full = new Map<string, typeof units>(), initials = new Map<string, typeof units>();
  for (const u of units) {
    const s = surnameInitial(u.vs[0]);
    if (!s) continue;
    const m = s.initial ? initials : full;
    m.set(s.k, [...(m.get(s.k) ?? []), u]);
  }
  for (const [k, abbrev] of initials) {
    const fits = full.get(k);
    if (fits?.length !== 1) continue;
    for (const a of abbrev) { fits[0].vs.push(...a.vs); a.merged = true; }
    fits[0].reason = 'initial';
  }
  return units
    .filter(u => !u.merged && u.reason && u.vs.length > 1)
    .map(u => {
      const vs = [...u.vs].sort(byWeight);
      // An initial is never the suggestion while the full name is there.
      const target = (vs.find(x => !surnameInitial(x)?.initial) ?? vs[0]).name;
      return { reason: u.reason!, variants: vs, target, games: vs.reduce((n, v) => n + v.games, 0) };
    })
    .sort((a, b) => b.games - a.games || a.target.localeCompare(b.target, 'de'));
}

/**
 * What renaming the given names to `to` changes in one game: the patch for its record and the new PGN,
 * or null when neither of its players is one of them. `keys` are the `nameKey`s of the old names.
 */
export function renameInGame(g: GameMeta, pgn: string, keys: Set<string>, to: string): { patch: Partial<GameMeta>; pgn: string } | null {
  const patch: Partial<GameMeta> = {}, headers: Record<string, string> = {};
  if (keys.has(nameKey(g.white)) && g.white !== to) patch.white = headers.White = to;
  if (keys.has(nameKey(g.black)) && g.black !== to) patch.black = headers.Black = to;
  if (!Object.keys(patch).length) return null;
  return { patch, pgn: pgn ? setHeaders(pgn, headers) : pgn };
}
