import { GameMeta, shardOf } from './db';
import { parseHeaders, movetextOf, quickMainline } from './pgn';
import { openingOfMoves } from './openings';
import { normTitle } from './titles';

function hashStr(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

// A server game URL (not a study, analysis board or broadcast) – a bare Site "Chess.com" is not enough, since
// over-the-board games are often entered on an online analysis board and exported from there.
const ONLINE_URL = /lichess\.org\/(?!study|analysis|broadcast|editor)[A-Za-z0-9]{8}\b|chess\.com\/(?:[a-z]{2}\/)?game\/(?:live|daily)|chess\.com\/(?:live|daily)\b/i;
// event names that Lichess and Chess.com generate ("Rated Blitz game", "Hourly SuperBlitz Arena", "Live Chess", …)
const ONLINE_EVENT = /^(rated|casual|live|let'?s|hourly|daily|weekly|monthly|yearly|.*\b(arena|bullet|blitz|rapid|classical|correspondence) game\b)|lichess|chess\.com|\bonline\b|titled (tuesday|arena)/i;
const ONLINE_SOURCES = ['Lichess', 'Chess.com'];

/** Heuristic: was the game played online (Lichess/Chess.com import, server game URL, typical server event name)? */
export function detectOnline(site: string, event: string, source: string): boolean {
  return ONLINE_SOURCES.includes(source) || ONLINE_URL.test(site) || ONLINE_EVENT.test(event.trim());
}

/**
 * Grouping key for an event name: tournaments are the same one when their names differ only in
 * spelling noise (surrounding or repeated whitespace, a non-breaking space, upper/lower case).
 * Views group on this key and display the name of the first game they saw.
 */
export const eventKey = (event: string) => event.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

const GAP_DAYS = 240; // a pause this long always starts a new edition
const YEAR_GAP_DAYS = 100; // … a shorter one only if the calendar year changed in between
// "SMM 2011/12", "Open 2024", "VM 23/24": the name already tells the editions apart
const NAMED_EDITION = /(?:^|\D)(?:19|20)\d\d(?!\d)|(?:^|\D)\d\d\/\d\d(?!\d)/;
// an unknown month or day counts as the first; an unknown year makes the game undated (NaN)
const dayTime = (date: string) => date.startsWith('?') ? NaN : Date.parse(date.replace(/\?\?/g, '01').replace(/\./g, '-'));

/**
 * Splits the games of one event name into editions. A name that carries a year or season ("SMM 2011/12")
 * is one edition however its games are spread. Otherwise ("Vereinsmeisterschaft") editions are told apart
 * by time: a long pause between consecutive games starts a new one (see GAP_DAYS / YEAR_GAP_DAYS), which
 * keeps a season running across New Year together but separates a yearly event played February to
 * September. Games without a date join the most recent edition.
 */
export function editions<T>(name: string, items: T[], date: (item: T) => string): T[][] {
  if (!items.length) return [];
  if (NAMED_EDITION.test(name)) return [items];
  const time = (t: T) => dayTime(date(t));
  const dated = items.filter(t => !isNaN(time(t))).sort((a, b) => time(a) - time(b));
  const undated = items.filter(t => isNaN(time(t)));
  const out: T[][] = [];
  let prev = NaN;
  for (const t of dated) {
    const gap = (time(t) - prev) / 86400000;
    const newYear = !isNaN(prev) && new Date(prev).getFullYear() !== new Date(time(t)).getFullYear();
    if (!out.length || gap > GAP_DAYS || (newYear && gap > YEAR_GAP_DAYS)) out.push([]);
    out[out.length - 1].push(t);
    prev = time(t);
  }
  if (undated.length) {
    if (out.length) out[out.length - 1].push(...undated); else out.push(undated);
  }
  return out;
}

const TITLE = /^(?:gm|im|fm|cm|wgm|wim|wfm|wcm|nm)\.?\s+/;
/**
 * Player name reduced to what the spelling cannot change: NFKC, single spaces, no space around the comma
 * of "Last, First", no leading title, lower case. For comparing names only – never shown.
 */
export const nameKey = (name: string) =>
  name.normalize('NFKC').replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').trim().toLowerCase().replace(TITLE, '');

/**
 * The keys an import recognises an already stored game by: its exact `hash` and a normalised key that
 * additionally ignores spelling noise in the player names and the round (the main line already tells two
 * games of a round apart). Games that share any key are taken to be the same game.
 *
 * `hash` stays the record's identity (`uid`) and must not change – existing data and the sync are keyed on
 * it; the normalised key only widens what counts as a duplicate while importing.
 *
 * A game whose `moves` are empty – one starting from a FEN, or one without a single move – has no normalised
 * key: there is nothing left that would tell two of them apart. Those are matched by `hash` alone, as before.
 */
export function dupKeys(g: Pick<GameMeta, 'hash' | 'white' | 'black' | 'date' | 'result' | 'moves'>): string[] {
  if (!g.moves) return [g.hash];
  return [g.hash, 'd' + hashStr([nameKey(g.white), nameKey(g.black), g.date, g.result, g.moves].join('|'))];
}

/** Online or over the board; an explicit choice on the record wins over the heuristic. */
export const isOnline = (g: Pick<GameMeta, 'online' | 'site' | 'event' | 'source'>) => g.online ?? detectOnline(g.site, g.event, g.source);
/** A game played against Stockfish on the analysis board – it belongs to the engine database. */
export const isEngineGame = (g: Pick<GameMeta, 'vsEngine'>) => g.vsEngine != null;

/** The game an engine game was played out from: its uid and the moves (SAN) from its start to the position. */
export function originOf(headers: Record<string, string>): { uid: string; path: string[] } | null {
  const uid = headers.Origin?.trim();
  if (!uid) return null;
  return { uid, path: (headers.OriginPath ?? '').split(/\s+/).filter(Boolean) };
}

export function timeClass(tc: string | undefined, event = ''): string {
  if (!tc || tc === '?') {
    const m = event.match(/bullet|blitz|rapid|classical|correspondence/i);
    if (!m) return '';
    return ({ bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', classical: 'Klassisch', correspondence: 'Fernschach' } as any)[m[0].toLowerCase()];
  }
  if (tc === '-' || tc.includes('/')) {
    const m = tc.match(/^(\d+)\/(\d+)/);
    if (!m || parseInt(m[2], 10) >= 86400 || tc === '-') return 'Fernschach';
    return 'Klassisch';
  }
  const m = tc.match(/^(\d+)(?:\+(\d+))?/);
  if (!m) return '';
  const est = parseInt(m[1], 10) + 40 * parseInt(m[2] || '0', 10);
  if (est < 180) return 'Bullet';
  if (est < 480) return 'Blitz';
  if (est < 1500) return 'Rapid';
  return 'Klassisch';
}

/**
 * Brings a PGN date into the standard form YYYY.MM.DD. Files written by hand or by other tools often use
 * DD.MM.YYYY (or dashes/slashes); unparsed, those sort wrongly and yield a bogus year.
 */
export function normalizeDate(raw: string | undefined): string {
  const s = (raw ?? '').trim();
  const pad = (x: string) => (x.includes('?') ? '??' : x.padStart(2, '0'));
  let m = s.match(/^(\d{4})[.\-/](\d{1,2}|\?{1,2})[.\-/](\d{1,2}|\?{1,2})$/);
  if (m) return `${m[1]}.${pad(m[2])}.${pad(m[3])}`;
  m = s.match(/^(\d{1,2}|\?{1,2})[.\-/](\d{1,2}|\?{1,2})[.\-/](\d{4})$/); // day first
  if (m) return `${m[3]}.${pad(m[2])}.${pad(m[1])}`;
  m = s.match(/^(\d{1,2})[.\-/](\d{4})$/); // MM.YYYY
  if (m) return `${m[2]}.${pad(m[1])}.??`;
  m = s.match(/^(\d{4})(?:[.\-/](\d{1,2}))?$/);
  if (m) return `${m[1]}.${m[2] ? pad(m[2]) : '??'}.??`;
  return /^\d{4}\./.test(s) ? s : '????.??.??';
}

export function metaFromPgn(pgn: string, source: string): GameMeta {
  const h = parseHeaders(pgn);
  const sans = h.FEN ? [] : quickMainline(movetextOf(pgn));
  const sansAll = h.FEN ? quickMainline(movetextOf(pgn)) : sans;
  const op = sans.length ? openingOfMoves(sans) : null;
  const date = normalizeDate(h.Date || h.UTCDate);
  const year = parseInt(date.slice(0, 4), 10) || 0;
  const moves = sans.join(' ');
  const white = (h.White || '?').trim();
  const black = (h.Black || '?').trim();
  const result = h.Result === '1-0' || h.Result === '0-1' || h.Result === '1/2-1/2' ? h.Result : '*';
  // A game against Stockfish is stored with its first move, so two of them from one position on one day
  // could share that hash; the moment it was started tells them apart. Other games keep the plain hash,
  // which is what finds a duplicate on import.
  const started = h.VsEngine != null ? [h.UTCDate || '', h.UTCTime || ''] : [];
  const hash = hashStr([white, black, date, result, h.Round || '', h.FEN || '', sansAll.join(' '), ...started].join('|'));
  const lichessOpening = h.Opening && h.Opening !== '?' ? h.Opening : '';
  return {
    white, black,
    whiteElo: parseInt(h.WhiteElo, 10) || 0,
    blackElo: parseInt(h.BlackElo, 10) || 0,
    whiteTitle: normTitle(h.WhiteTitle),
    blackTitle: normTitle(h.BlackTitle),
    result, date, year,
    event: h.Event && h.Event.trim() !== '?' ? h.Event.trim() : '',
    site: h.Site && h.Site !== '?' ? h.Site : '',
    round: h.Round && h.Round !== '?' ? h.Round : '',
    // Code and name are one statement about the opening: taking the code from the file and the name
    // from our own table produced pairs that contradicted each other ("E08 · Indian Defense"). The
    // file's headers stand in only where we cannot name the opening ourselves.
    eco: op?.eco || (h.ECO && h.ECO !== '?' ? h.ECO : ''),
    opening: op?.name || lichessOpening,
    moves,
    plies: sansAll.length,
    tc: timeClass(h.TimeControl, h.Event),
    source,
    online: detectOnline([h.Site, h.Link].filter(Boolean).join(' '), h.Event || '', source),
    ...(h.VsEngine != null && h.VsEngine !== '' ? { vsEngine: parseInt(h.VsEngine, 10) || 0 } : {}),
    ...(originOf(h) ? { origin: originOf(h)!.uid, originPly: originOf(h)!.path.length } : {}),
    fav: false,
    tags: [],
    hash, uid: hash, shard: shardOf(hash),
    added: Date.now(), updated: Date.now(), dirty: 1,
  };
}
