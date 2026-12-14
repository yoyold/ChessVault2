import { useSyncExternalStore } from 'react';
import { db, GameMeta, onLocalChange, updateGame, addGames, kvGet, kvSet, patchGames } from './db';
import { Game, Node, newGame, mainline, stripSan } from './tree';
import { parseGame, parseHeaders, serializeGame } from './pgn';
import { isEngineGame, isOnline, metaFromPgn, normalizeDate } from './meta';
import { openingOfMoves } from './openings';
import { normTitle } from './titles';
import { analyzeGame, errorCounts, Report } from './report';
import { engine, type Job } from './engine';
import { getSyncConfig, syncNow } from './sync';
import { DEFAULT_BOTS } from './annotator';
import { onIndexChange, syncIndex } from './posindex';
import { onRoute, parseRoute, routeHash, writeRoute, type Route } from './route';

export type View = 'home' | 'db' | 'analysis' | 'repertoire' | 'training' | 'notes' | 'tournaments' | 'players' | 'stats' | 'settings';

export interface Settings {
  theme: 'dark' | 'light';
  /** Dark theme only: how far the board is dimmed, 0 (off) to 0.4 – takes the glare off the squares. */
  boardDim: number;
  reportDepth: number;
  multipv: number;
  me: string;
  engineOn: boolean;
  /** Focus mode of the analysis board: the board alone, without the side panel and the eval bar. */
  focus: boolean;
  scale: number;
  bots: string; // annotator names counted as engine/bot (see annotator.ts)
  /** Engine threads, 0 = automatic (all cores but one). Only the multi-threaded build uses it. */
  threads: number;
  /** Which online database the "Lichess" tab shows. */
  explorerSrc: 'masters' | 'lichess';
  /** The speeds and rating groups asked of the Lichess database; empty = all. */
  lxSpeeds: string[];
  lxRatings: number[];
  /** Strength of Stockfish as an opponent (UCI_Elo); 0 = full strength. */
  playElo: number;
}

export interface Filter {
  q: string; white: string; black: string; ignoreColors: boolean;
  res: { w: boolean; d: boolean; b: boolean }; // by colour: white wins, draw, black wins
  own: { w: boolean; d: boolean; l: boolean }; // from the owner's side: win, draw, loss
  yearFrom: string; yearTo: string; eloMin: string; eloMax: string;
  ecoFrom: string; ecoTo: string; opening: string; moves: string;
  movesMin: string; movesMax: string; tc: string; tag: string;
  title: string; // '' all games, 'any' a titled player (bots aside) on either side, else that title (GM, IM, …, BOT)
  fen: string; // games that reach this position
  origin: string; // engine games played out from the game with this uid
  favOnly: boolean; analyzedOnly: boolean;
}

export const emptyFilter = (): Filter => ({
  q: '', white: '', black: '', ignoreColors: true, res: { w: true, d: true, b: true }, own: { w: true, d: true, l: true },
  yearFrom: '', yearTo: '', eloMin: '', eloMax: '', ecoFrom: '', ecoTo: '', opening: '', moves: '',
  movesMin: '', movesMax: '', tc: '', tag: '', title: '', fen: '', origin: '', favOnly: false, analyzedOnly: false,
});

export interface Session {
  gameId: number | null;
  game: Game;
  cur: Node;
  report: Report | null;
  dirty: boolean;
  orientation: 'white' | 'black';
  rep?: 'w' | 'b'; // editing the repertoire of that colour
}

export interface SyncStatus { state: 'off' | 'idle' | 'busy' | 'error'; msg: string; last: number }

/**
 * A report being computed for the game on the board. It lives in the store rather than in the
 * analysis view, so that leaving the view does not throw the run away; `session` is the session it
 * belongs to, which is how the view tells a run of its own game from one of another.
 */
export interface ReportRun { done: number; total: number; session: Session }

/** The databases the views switch between: over-the-board games, online games, and games played against Stockfish. */
export type Pool = 'otb' | 'online' | 'engine';

interface State {
  view: View;
  player: string | null; // the player the dossier shows; null = the player index
  pool: Pool; // which part of the database the views show: over-the-board, online or engine games
  allGames: GameMeta[]; // games of both pools
  games: GameMeta[]; // games of the active pool
  reps: GameMeta[]; // repertoire records (kept out of the game list)
  notes: GameMeta[]; // position notes (records with `note`)
  loaded: boolean;
  settings: Settings;
  filter: Filter;
  session: Session;
  sync: SyncStatus;
  toast: { msg: string; kind: 'ok' | 'err' } | null;
  // `done` counts the games that are finished, `frac` (0–1) the whole run including the game in progress.
  bg: { done: number; total: number; label: string; frac: number } | null;
  reportRun: ReportRun | null;
}

const defaultSettings: Settings = { theme: 'dark', boardDim: 0, reportDepth: 14, multipv: 3, me: '', engineOn: true, focus: false, scale: 1.3, bots: DEFAULT_BOTS, threads: 0,
  explorerSrc: 'masters', lxSpeeds: ['blitz', 'rapid', 'classical'], lxRatings: [1600, 1800, 2000, 2200, 2500], playElo: 1500 };

function loadSettings(): Settings {
  try { return { ...defaultSettings, ...JSON.parse(localStorage.getItem('caissa.settings') || '{}') }; }
  catch { return defaultSettings; }
}

function freshSession(): Session {
  const game = newGame();
  return { gameId: null, game, cur: game.root, report: null, dirty: false, orientation: 'white' };
}

export const state: State = {
  view: 'home', player: null, pool: 'otb', allGames: [], games: [], reps: [], notes: [], loaded: false, settings: loadSettings(), filter: emptyFilter(),
  session: freshSession(), sync: { state: getSyncConfig() ? 'idle' : 'off', msg: '', last: 0 }, toast: null, bg: null, reportRun: null,
};

let version = 0;
const subs = new Set<() => void>();
export function bump() {
  version++; subs.forEach(f => f());
  // Autosave: every change to a game that already lives in the database is written shortly afterwards.
  if (state.session.dirty && state.session.gameId != null) {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => { flushSession(); }, 2500);
  }
}
let autoTimer: any;

/** Writes pending changes of a stored game now (used by the autosave timer and when leaving the game). */
export async function flushSession() {
  clearTimeout(autoTimer);
  const s = state.session;
  if (s.dirty && s.gameId != null && s.game.root.children.length) await saveSession(true);
}
export function useStore(): State {
  useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, () => version);
  return state;
}

let toastTimer: any;
export function toast(msg: string, kind: 'ok' | 'err' = 'ok') {
  state.toast = { msg, kind };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { state.toast = null; bump(); }, kind === 'err' ? 7000 : 3500);
  bump();
}

export function setView(v: View) { if (state.view === 'analysis' && v !== 'analysis') flushSession(); state.view = v; bump(); syncRoute(); }

/** Opens a player's dossier, or the player index when no name is given. */
export function setPlayer(name: string | null) { state.player = name?.trim() || null; setView('players'); }

// ---------- Address bar ----------
/** The address the state stands at. */
const routeNow = (): Route => ({
  view: state.view,
  gameId: state.view === 'analysis' && state.session.gameId != null ? state.session.gameId : undefined,
  player: state.view === 'players' && state.player ? state.player : undefined,
});
let applying = false;
/** Keeps the address bar in step with the state; `replace` overwrites the entry instead of adding one. */
export function syncRoute(replace = false) { if (!applying) writeRoute(routeNow(), replace); }

/** The other direction: the user went back or forward, so the state follows the address. */
async function applyRoute(r: Route | null) {
  // Overlay entries and the forward end of the history carry the address the state already has.
  if (!r) { syncRoute(true); return; }
  if (routeHash(r) === routeHash(routeNow())) return;
  applying = true;
  try {
    if (r.gameId != null && state.session.gameId !== r.gameId) await openGame(r.gameId);
    else if (r.view === 'players') setPlayer(r.player ?? null);
    else setView(r.view);
  } finally { applying = false; }
  // The state can end up elsewhere: an unsaved game was kept, a linked game is gone. Then the
  // address follows the state rather than the other way round.
  syncRoute(true);
}
export function setSettings(p: Partial<Settings>) {
  state.settings = { ...state.settings, ...p };
  localStorage.setItem('caissa.settings', JSON.stringify(state.settings));
  engine.setThreads(state.settings.threads);
  applyLook();
  bump();
}
export function setFilter(p: Partial<Filter>) { state.filter = { ...state.filter, ...p }; bump(); }

export async function loadGames() {
  const all = await db.games.toArray();
  // Repair dates stored before non-standard formats (e.g. DD.MM.YYYY) were normalised.
  const fix = all.filter(g => !g.deleted && g.date !== normalizeDate(g.date));
  if (fix.length) {
    for (const g of fix) { g.date = normalizeDate(g.date); g.year = parseInt(g.date.slice(0, 4), 10) || 0; }
    await patchGames(fix.map(g => g.id!), g => { const date = normalizeDate(g.date); return { date, year: parseInt(date.slice(0, 4), 10) || 0 }; });
  }
  state.allGames = all.filter(g => !g.deleted && !g.rep && !g.note);
  state.games = poolOf(state.allGames, state.pool);
  state.reps = all.filter(g => !g.deleted && g.rep);
  state.notes = all.filter(g => !g.deleted && g.note);
  syncIndex(state.allGames); // background; views re-render through onIndexChange
  state.loaded = true;
  bump();
  reclassifyOpenings(state.allGames) // background; the lists refresh when it is through
    .then(() => readTitles(state.allGames));
}

/**
 * Revision of the opening table the stored games were classified with. Up to revision 1 the table was
 * keyed by move order, so a game that reached a known opening by a different order of moves was named
 * after the moves it had opened with – the Closed Catalan by way of 2.Nf3 came out as an Indian
 * Defense. Raising this re-classifies the stored games once.
 */
const OPENINGS_REV = 2;

/**
 * Brings the opening stored with each game in line with the current table. Runs in slices so that a
 * large database does not lock up the page, and leaves a game alone where the table cannot name it:
 * its code and name may be the ones the file it came from carried.
 */
async function reclassifyOpenings(games: GameMeta[]) {
  if (await kvGet('openingsRev', 1) >= OPENINGS_REV) return;
  const patch = new Map<number, { eco: string; opening: string }>();
  let slice = performance.now();
  for (const g of games) {
    const op = g.moves ? openingOfMoves(g.moves.split(' ')) : null;
    if (op && (op.eco !== g.eco || op.name !== g.opening)) patch.set(g.id!, { eco: op.eco, opening: op.name });
    if (performance.now() - slice > 14) { // keep the page responsive
      await new Promise(r => setTimeout(r));
      slice = performance.now();
    }
  }
  if (patch.size) {
    await patchGames([...patch.keys()], g => patch.get(g.id!)!);
    for (const g of games) Object.assign(g, patch.get(g.id!));
    bump();
  }
  await kvSet('openingsRev', OPENINGS_REV);
}

/**
 * Games stored before player titles were read carry none in their record, though their PGN may have
 * `WhiteTitle` / `BlackTitle` headers. Reads them out once; only games that do have a title are
 * written, so the others are not all marked for upload.
 */
export async function readTitles(games: GameMeta[]) {
  if (await kvGet('titlesRead', false)) return;
  const todo = games.filter(g => g.whiteTitle === undefined && g.blackTitle === undefined);
  const patch = new Map<number, { whiteTitle: string; blackTitle: string }>();
  for (let i = 0; i < todo.length; i += 500) {
    const rows = await db.pgns.bulkGet(todo.slice(i, i + 500).map(g => g.id!));
    for (const r of rows) {
      if (!r) continue;
      const h = parseHeaders(r.pgn);
      const whiteTitle = normTitle(h.WhiteTitle), blackTitle = normTitle(h.BlackTitle);
      if (whiteTitle || blackTitle) patch.set(r.id, { whiteTitle, blackTitle });
    }
    await new Promise(r => setTimeout(r)); // keep the page responsive
  }
  if (patch.size) {
    await patchGames([...patch.keys()], g => patch.get(g.id!)!);
    for (const g of games) Object.assign(g, patch.get(g.id!));
    bump();
  }
  await kvSet('titlesRead', true);
}

export const poolOfGame = (g: GameMeta): Pool => (isEngineGame(g) ? 'engine' : isOnline(g) ? 'online' : 'otb');
const poolOf = (games: GameMeta[], pool: Pool) => games.filter(g => poolOfGame(g) === pool);

/** Switches between the over-the-board, the online and the engine database; all views follow. */
export function setPool(pool: Pool) {
  if (state.pool === pool) return;
  state.pool = pool;
  state.games = poolOf(state.allGames, pool);
  bump();
}

export function reportMatches(report: Report | null | undefined, game: Game): Report | null {
  if (!report) return null;
  // The report stays valid as long as the analysed moves are still the start of the main line
  // (moves appended at the end do not invalidate it).
  const line = mainline(game.root);
  if (line.length < report.sans.length) return null;
  for (let i = 0; i < report.sans.length; i++) if (stripSan(line[i].san) !== report.sans[i]) return null;
  return report;
}

/**
 * Before the session is replaced: a running report is lost with the game it belongs to, so it asks
 * first; stored games are saved automatically, a new unsaved game asks as well.
 */
async function leaveOk(): Promise<boolean> {
  const s = state.session;
  if (state.reportRun && !confirm('Für diese Partie läuft noch ein Report. Beim Wechsel wird er abgebrochen. Trotzdem fortfahren?')) return false;
  if (s.gameId == null && s.dirty && s.game.root.children.length && !confirm('Die neue Partie ist noch nicht gespeichert. Änderungen verwerfen?')) return false;
  stopReport();
  if (s.gameId != null) await flushSession();
  return true;
}

export async function openGame(id: number, ply?: number, path?: string[]) {
  if (state.session.gameId !== id && !(await leaveOk())) return;
  if (state.session.gameId === id) await flushSession();
  const row = await db.pgns.get(id);
  if (!row) { toast('Partie nicht gefunden.', 'err'); return; }
  const game = parseGame(row.pgn);
  const rep = (await db.reports.get(id)) ?? null;
  const meta = state.allGames.find(g => g.id === id) ?? state.reps.find(g => g.id === id);
  let cur = game.root;
  if (ply) { const line = mainline(game.root); cur = line[Math.min(ply, line.length) - 1] ?? game.root; }
  if (path) for (const san of path) { const n = cur.children.find(c => stripSan(c.san) === san); if (!n) break; cur = n; }
  state.session = {
    gameId: id, game, cur, report: reportMatches(rep, game), dirty: false, rep: meta?.rep,
    orientation: meta?.rep ? (meta.rep === 'b' ? 'black' : 'white') : meta && mySide(meta) === 'b' ? 'black' : 'white',
  };
  // Opening the same game again (a jump to one of its plies) rebuilds the session; a report running
  // for it follows along instead of looking as though it had been thrown away.
  if (state.reportRun && state.reportRun.session.gameId === id) state.reportRun = { ...state.reportRun, session: state.session };
  state.view = 'analysis';
  bump();
  syncRoute();
}

export async function openNewGame(fen?: string) {
  if (!(await leaveOk())) return;
  const s = freshSession();
  if (fen) { s.game = newGame(fen); s.cur = s.game.root; }
  state.session = s;
  state.view = 'analysis';
  bump();
  syncRoute();
}

/** Drops the board session when its record is gone, so nothing is written back to it. */
export function closeSession(id: number) {
  if (state.session.gameId !== id) return;
  stopReport();
  clearTimeout(autoTimer);
  state.session = freshSession();
  syncRoute();
  bump();
}

/** Who plays a game against Stockfish, and from where. */
export interface VsSetup {
  fen: string;
  color: 'white' | 'black';
  elo: number; // 0 = full strength
  origin?: { uid: string; path: string[] }; // the stored game the position comes from
}

/**
 * Opens a new game against Stockfish from a position. It is a game of the engine database, never part of
 * the game it was played out from; `Origin` and `OriginPath` lead back to that game and position. It is
 * stored with its first move (see `saveSession`) and autosaves from then on.
 */
export async function openVsGame(v: VsSetup): Promise<boolean> {
  if (!(await leaveOk())) return false;
  const game = newGame(v.fen);
  const me = state.settings.me.split(';')[0].trim() || 'Ich';
  const sf = v.elo ? `Stockfish (${v.elo})` : 'Stockfish';
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  Object.assign(game.headers, {
    Event: 'Gegen Stockfish', Site: 'ChessVault2', Date: `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())}`, Round: '-',
    White: v.color === 'white' ? me : sf, Black: v.color === 'white' ? sf : me,
    ...(v.elo ? { [v.color === 'white' ? 'BlackElo' : 'WhiteElo']: String(v.elo) } : {}),
    UTCDate: `${d.getUTCFullYear()}.${p2(d.getUTCMonth() + 1)}.${p2(d.getUTCDate())}`,
    UTCTime: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`,
    VsEngine: String(v.elo),
    ...(v.origin ? { Origin: v.origin.uid, OriginPath: v.origin.path.join(' ') } : {}),
  });
  state.session = { gameId: null, game, cur: game.root, report: null, dirty: false, orientation: v.color };
  state.view = 'analysis';
  bump();
  syncRoute();
  return true;
}

/** The engine games played out from a stored game, optionally only those from one position of it. */
export const playedOutFrom = (uid: string, ply?: number) =>
  state.allGames.filter(g => g.origin === uid && (ply == null || g.originPly === ply));

/** Shows the engine games played out from a stored game in the database view. */
export function showPlayedOut(uid: string) {
  setPool('engine');
  setFilter({ ...emptyFilter(), origin: uid });
  setView('db');
}

export async function openPgn(pgn: string) {
  if (!(await leaveOk())) return;
  const game = parseGame(pgn);
  state.session = { gameId: null, game, cur: game.root, report: null, dirty: true, orientation: 'white' };
  state.view = 'analysis';
  bump();
  syncRoute();
}

/** Saves the current game (new or as an update) including variations, comments and report. */
export async function saveSession(silent = false) {
  const s = state.session;
  clearTimeout(autoTimer);
  if (!s.game.root.children.length && !s.rep) { if (!silent) toast('Die Partie enthält noch keine Züge.', 'err'); return; }
  const pgn = serializeGame(s.game);
  s.dirty = false; // edits made while the write is in flight set it again and trigger the next autosave
  try {
  const meta = metaFromPgn(pgn, 'Eingabe');
  if (state.pool === 'online' && !isEngineGame(meta)) meta.online = true; // a game entered while the online database is shown belongs there
  const rep = reportMatches(s.report, s.game);
  if (s.gameId == null) {
    await addGames([{ meta, pgn }]);
    const row = await db.games.where('uid').equals(meta.uid).first();
    s.gameId = row!.id!;
    if (rep) await updateGame(s.gameId, reportPatch(rep, s.game.root.fen.split(' ')[1] === 'w'), undefined, rep);
  } else {
    const { hash: _h, uid: _u, shard: _s, added: _a, fav: _f, tags: _t, source: _src, updated: _up, dirty: _d, online: _o, ...rest } = meta;
    await updateGame(s.gameId, { ...rest, ...(rep ? reportPatch(rep, s.game.root.fen.split(' ')[1] === 'w') : { accW: undefined, accB: undefined, errW: undefined, errB: undefined }) }, pgn, rep ?? null);
  }
  } catch (e: any) { s.dirty = true; toast('Speichern fehlgeschlagen: ' + e.message, 'err'); return; }
  await loadGames();
  // A new game has an id now: `#/analysis` becomes `#/game/<id>` in place, so going back does not
  // land on the empty board it was entered on.
  syncRoute(true);
  if (!silent) toast(s.rep ? 'Repertoire gespeichert.' : 'Partie gespeichert.');
}

function reportPatch(report: Report, startsWhite = true) {
  const e = errorCounts(report, startsWhite);
  return { accW: report.accW, accB: report.accB, errW: e.w, errB: e.b };
}

export async function saveReport(id: number, report: Report, startsWhite = true) {
  const patch = reportPatch(report, startsWhite);
  await updateGame(id, patch, undefined, report);
  const g = state.allGames.find(x => x.id === id);
  if (g) Object.assign(g, patch);
  bump();
}

// ---------- The owner's player names ----------
/** Several names (e.g. Lichess, Chess.com and over-the-board name) are separated by semicolons. */
export function myNames(): string[] {
  return state.settings.me.split(';').map(s => s.trim().toLowerCase()).filter(Boolean);
}
export function mySide(g: { white: string; black: string }, names = myNames()): 'w' | 'b' | null {
  const w = names.includes(g.white.toLowerCase()), b = names.includes(g.black.toLowerCase());
  return w === b ? null : w ? 'w' : 'b';
}

// ---------- Background analysis ----------
// Creates reports for many games while the user keeps working. The engine processes jobs
// one after another; interactive analysis gets its turn between two positions.
const bgCtl: { cancelled: boolean; job?: Job } = { cancelled: false };
export async function startBackground(ids: number[]) {
  if (state.bg) { toast('Es läuft bereits eine Hintergrundanalyse.', 'err'); return; }
  if (state.reportRun) { toast('Für die Partie am Brett läuft gerade ein Report.', 'err'); return; }
  if (!ids.length) { toast('Alle diese Partien haben bereits einen Report.'); return; }
  bgCtl.cancelled = false;
  // The share of the run that is behind us. Kept here so it never runs backwards, whatever the
  // engine reports for the game at hand.
  let frac = 0;
  const show = (done: number, label: string, within: number) => {
    frac = Math.max(frac, Math.min(1, (done + within) / ids.length));
    state.bg = { done, total: ids.length, label, frac };
    bump();
  };
  show(0, '', 0);
  try {
    for (let i = 0; i < ids.length && !bgCtl.cancelled; i++) {
      const meta = state.allGames.find(g => g.id === ids[i]);
      const label = meta ? `${meta.white} – ${meta.black}` : '';
      show(i, label, 0);
      const row = await db.pgns.get(ids[i]);
      if (!row) continue;
      const game = parseGame(row.pgn);
      const line = mainline(game.root);
      if (!line.length) continue;
      // The report moves through the game position by position; show that progress too, otherwise a
      // single game would sit at the same reading for a minute.
      let shown = 0;
      const onProgress = (done: number, total: number) => {
        const p = total ? done / total : 0;
        if (p - shown < 0.02) return; // a redraw every two per cent is plenty
        shown = p;
        show(i, label, p);
      };
      const rep = await analyzeGame(game.root.fen, line, state.settings.reportDepth, onProgress, bgCtl);
      if (rep) await saveReport(ids[i], rep, game.root.fen.split(' ')[1] === 'w');
      show(i + 1, label, 0);
    }
    toast(bgCtl.cancelled ? 'Hintergrundanalyse angehalten.' : 'Hintergrundanalyse abgeschlossen.');
  } catch (e: any) { toast('Hintergrundanalyse fehlgeschlagen: ' + e.message, 'err'); }
  state.bg = null;
  bump();
}
export function stopBackground() { bgCtl.cancelled = true; bgCtl.job?.cancel(); }

// ---------- Report of the game on the board ----------
// Runs here and not in the analysis view: the user can look at other views while Stockfish works
// and comes back to a report that has kept running. Only one engine run at a time – the background
// analysis uses the same worker.
// Every run carries its own controller, so a cancelled one cannot touch the run started after it.
let repCtl: { cancelled: boolean; job?: Job } | null = null;
export async function startReport() {
  const s = state.session;
  const line = mainline(s.game.root);
  if (!line.length) { toast('Die Partie enthält noch keine Züge.', 'err'); return; }
  if (state.reportRun) { toast('Es läuft bereits ein Report.', 'err'); return; }
  if (state.bg) { toast('Es läuft gerade eine Hintergrundanalyse.', 'err'); return; }
  const c = { cancelled: false } as { cancelled: boolean; job?: Job };
  repCtl = c;
  state.reportRun = { done: 0, total: line.length + 1, session: s };
  bump();
  try {
    const rep = await analyzeGame(s.game.root.fen, line, state.settings.reportDepth, (done, total) => {
      if (repCtl === c && state.reportRun) { state.reportRun = { ...state.reportRun, done, total }; bump(); }
    }, c);
    if (rep) {
      // The session may have been rebuilt for the same game while the engine worked (see openGame).
      const board = state.session === s || (s.gameId != null && state.session.gameId === s.gameId) ? state.session : s;
      board.report = rep;
      if (s.gameId != null) await saveReport(s.gameId, rep, s.game.root.fen.split(' ')[1] === 'w');
      // The analysis view shows the finished report itself; anywhere else it would arrive unannounced.
      if (state.view !== 'analysis' || board !== state.session) toast('Report fertig.');
    }
  } catch (e: any) { toast('Analyse fehlgeschlagen: ' + e.message, 'err'); }
  if (repCtl === c) { repCtl = null; state.reportRun = null; }
  bump();
}
/** Stops a running report; the engine job it waits on is cancelled with it. */
export function stopReport() {
  if (!repCtl) return;
  repCtl.cancelled = true;
  repCtl.job?.cancel();
  repCtl = null;
  state.reportRun = null;
  bump();
}

// ---------- Sync ----------
let syncTimer: any;
export async function runSync(silent = true) {
  if (!getSyncConfig()) { state.sync = { state: 'off', msg: '', last: 0 }; bump(); return; }
  state.sync = { ...state.sync, state: 'busy', msg: 'Synchronisiere …' };
  bump();
  try {
    const r = await syncNow(msg => { if (msg) { state.sync = { ...state.sync, msg }; bump(); } });
    state.sync = { state: 'idle', msg: '', last: Date.now() };
    if (r.pulled || r.inbox || r.inboxMerged) await loadGames();
    if (r.inbox || r.inboxMerged) toast([
      r.inbox ? `${r.inbox} ${r.inbox === 1 ? 'Partie' : 'Partien'} aus dem Eingang übernommen (Schlagwort „Eingang“)` : '',
      r.inboxMerged ? `${r.inboxMerged} vorhandene ${r.inboxMerged === 1 ? 'Partie' : 'Partien'} um Kommentare ergänzt` : '',
    ].filter(Boolean).join(', ') + '.');
    else if (!silent || r.pulled) toast(r.pulled || r.pushed ? `Sync: ${r.pulled} empfangen, ${r.pushed} gesendet.` : 'Alles synchron.');
  } catch (e: any) {
    state.sync = { ...state.sync, state: 'error', msg: e.message };
    if (!silent) toast('Sync fehlgeschlagen: ' + e.message, 'err');
  }
  bump();
}

export function scheduleSync(delay = 4000) {
  if (!getSyncConfig()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(true), delay);
}

function applyLook() {
  const root = document.documentElement;
  root.dataset.theme = state.settings.theme;
  root.style.setProperty('--scale', String(state.settings.scale));
  // The light theme is bright everywhere, so dimming only the board there would just look broken.
  const dim = state.settings.theme === 'dark' ? Math.min(0.4, Math.max(0, state.settings.boardDim || 0)) : 0;
  if (dim > 0) {
    root.dataset.boardDim = '';
    root.style.setProperty('--board-dim', String(1 - dim));
  } else {
    delete root.dataset.boardDim;
    root.style.removeProperty('--board-dim');
  }
}

export async function initApp() {
  applyLook();
  engine.setThreads(state.settings.threads);
  // Closing or reloading the tab takes a running report with it – the only thing worth holding the
  // page open for, so nothing else asks here.
  window.addEventListener('beforeunload', e => { if (state.reportRun) { e.preventDefault(); e.returnValue = ''; } });
  onIndexChange(() => bump());
  const initial = parseRoute(location.hash);
  await loadGames();
  if (initial?.gameId != null) await openGame(initial.gameId);
  else if (initial) state.view = initial.view;
  else if (!state.allGames.length) state.view = 'db';
  writeRoute(routeNow(), true); // every entry carries an address, so going back always has one to read
  bump();
  onRoute(applyRoute);
  onLocalChange(() => scheduleSync());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSession(); });
  if (getSyncConfig()) {
    state.sync.last = await kvGet('lastSync', 0);
    runSync(true);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - state.sync.last > 60_000) runSync(true);
    });
    // while the app is open, look for new data (e.g. games an agent put into the inbox) every few minutes
    setInterval(() => {
      if (document.visibilityState === 'visible' && state.sync.state !== 'busy' && Date.now() - state.sync.last > 3 * 60_000) runSync(true);
    }, 30_000);
  }
}
