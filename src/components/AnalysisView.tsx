import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import { Board } from './Board';
import { MoveList } from './MoveList';
import { EvalGraph } from './EvalGraph';
import { Explorer } from './Explorer';
import { MasterExplorer } from './MasterExplorer';
import { Tablebase } from './Tablebase';
import { BoardEditor } from './BoardEditor';
import { OpeningReport } from './OpeningReport';
import { DateInput, Field, Modal, TitleBadge, useMedia, useWheelNav } from './ui';
import { normTitle, TITLES } from '../lib/titles';
import { overlaysClosed, useBackClose } from '../lib/route';
import { bump, saveSession, setSettings, startReport, state, stopReport, toast, useStore, openNewGame, openPgn, openGame, openVsGame, playedOutFrom, showPlayedOut } from '../lib/store';
import { isEngineGame, originOf } from '../lib/meta';
import { fenHash, keysOf } from '../lib/posindex';
import { Node, START_FEN, addMove, deleteNode, isMainline, lastOfLine, mainline, pathTo, promote, stripSan } from '../lib/tree';
import { engine, formatScore, PV, winPct } from '../lib/engine';
import { findOpening } from '../lib/openings';
import { CLASS_INFO, CLASS_ORDER, countClasses, isError, isHighlight, MoveClass, nagColor, PHASES, PHASE_LABEL, phaseAccuracy } from '../lib/report';
import { moveNag, NAG_GROUPS, NAG_SYMBOL, serializeGame } from '../lib/pgn';
import { resultLabel } from '../lib/filter';
import { addLines, DEFAULT_REP, repName, repsOf, sideName, targetRep, type Side } from '../lib/repertoire';
import { RepPick } from './RepPick';
import { noteFor } from '../lib/notes';
import { normalizeDate } from '../lib/meta';
import { MiniBoard, PositionNote } from './NotesView';
import { TimeUsage } from './TimeUsage';
import { TIME_NOTE_HEADER, fmtClock, hasTimes, moveTimes, parseTimeControl } from '../lib/clock';
import { emptyFilter, setFilter, setView } from '../lib/store';
import { validateFen } from 'chess.js';
import { MAX_MEN, menOf } from '../lib/tablebase';

type Tab = 'moves' | 'report' | 'explorer' | 'masters' | 'tb' | 'time' | 'note';

/** One move per second and a bit – fast enough to follow a game, slow enough to read the moves. */
const AUTOPLAY_MS = 1200;

/**
 * The same position with the other side to move – what the opponent would play if they were allowed to
 * move twice. That is what "Drohung" shows. An en-passant right does not survive a passed move.
 */
function nullMoveFen(fen: string): string {
  const p = fen.split(' ');
  p[1] = p[1] === 'w' ? 'b' : 'w';
  p[3] = '-';
  return p.join(' ');
}

/** One move of an engine line: its label in the line and the position it leads to. */
interface PvMove { label: string; fen: string; from: Key; to: Key }

function pvSan(fen: string, pv: string[], max = 12): { text: string; first?: string; moves: PvMove[] } {
  const c = new Chess(fen);
  const moves: PvMove[] = [];
  let first: string | undefined;
  let ply = (parseInt(fen.split(' ')[5] || '1', 10) - 1) * 2 + (c.turn() === 'b' ? 1 : 0);
  for (const u of pv.slice(0, max)) {
    let m;
    try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    first ??= m.san;
    const no = Math.floor(ply / 2) + 1;
    const label = (ply % 2 === 0 ? `${no}. ` : moves.length === 0 ? `${no}… ` : '') + m.san;
    moves.push({ label, fen: c.fen(), from: m.from as Key, to: m.to as Key });
    ply++;
  }
  return { text: moves.map(m => m.label).join(' '), first, moves };
}

/** Strengths offered for a game against Stockfish; 0 is full strength. */
const PLAY_ELOS = [1350, 1500, 1700, 1900, 2100, 2300, 2500, 2800, 0];
const eloLabel = (e: number) => (e ? `${e} Elo` : 'Volle Stärke');

/**
 * A game against Stockfish: the side the user plays, the engine's strength, and the game it runs in –
 * the mode belongs to that game alone and is over as soon as another one is on the board.
 */
interface VsEngine { color: 'white' | 'black'; elo: number; root: number }

/** The verdict at the end of a game on the board, with its result, or null while it goes on. */
function gameEnd(c: Chess): { text: string; result: string } | null {
  if (c.isCheckmate()) return c.turn() === 'w' ? { text: 'Schwarz gewinnt – Matt.', result: '0-1' } : { text: 'Weiß gewinnt – Matt.', result: '1-0' };
  const draw = (text: string) => ({ text, result: '1/2-1/2' });
  if (c.isStalemate()) return draw('Remis – Patt.');
  if (c.isInsufficientMaterial()) return draw('Remis – zu wenig Material.');
  if (c.isThreefoldRepetition()) return draw('Remis – dreifache Stellungswiederholung.');
  if (c.isDraw()) return draw('Remis – 50-Züge-Regel.');
  return null;
}

/** Where a hovered engine move sits: which line and move, and the room around its row. */
interface PeekAt { line: number; move: number; x: number; below: number; above: number }

/** One UI unit in pixels (`--u`), read off the body text, whose size is `calc(15 * var(--u))`. */
function u(): number {
  return parseFloat(getComputedStyle(document.body).fontSize) / 15 || 1;
}

export function AnalysisView() {
  const { session: s, settings, reps, reportRun, allGames } = useStore();
  const [tab, setTab] = useState<Tab>('moves');
  const phone = useMedia('(max-width: 900px)');
  // Focus mode: the board alone – the panel beside it (notation, engine, tabs) and the eval bar are
  // gone, and so is everything the engine draws on the board. It is a setting, so it survives a reload.
  const focus = settings.focus;
  const setFocus = (on: boolean) => setSettings({ focus: on });
  // On a phone the engine lines sit between the board and the notation, so they start out folded
  // away: the head line alone keeps the moves on screen, and one tap brings the variations back.
  const [pvOpen, setPvOpen] = useState(false);
  // phone only: the actions sheet behind ☰ and the folded annotation tools
  const [sheet, setSheet] = useState(false);
  const [annotOpen, setAnnotOpen] = useState(false);
  useBackClose(sheet, () => setSheet(false));
  // The board column sticks to the top on a phone; its height tells the notation how far to keep the
  // current move clear of it when scrolling it into view.
  const boardCol = useRef<HTMLDivElement>(null);
  const boardRow = useRef<HTMLDivElement>(null);
  const [boardH, setBoardH] = useState(0);
  useEffect(() => {
    const el = boardCol.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoardH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [lines, setLines] = useState<PV[]>([]);
  // Preview of the position an engine move leads to, shown while the pointer rests on that move.
  const [peek, setPeek] = useState<PeekAt | null>(null);
  const peekEl = useRef<HTMLDivElement>(null);
  // The preview hangs below the engine card; where that would leave the window, it moves above it.
  useLayoutEffect(() => {
    const el = peekEl.current;
    if (!el || !peek) return;
    const h = el.offsetHeight;
    el.style.top = (peek.below + h + 8 * u() > window.innerHeight ? Math.max(8 * u(), peek.above - h - 6 * u()) : peek.below) + 'px';
  });
  // A preview is pinned to window coordinates, so scrolling anywhere would leave it behind.
  useEffect(() => {
    if (!peek) return;
    const close = () => setPeek(null);
    window.addEventListener('scroll', close, true);
    return () => window.removeEventListener('scroll', close, true);
  }, [!!peek]);
  const [promo, setPromo] = useState<{ from: string; to: string } | null>(null);
  const [menu, setMenu] = useState<{ node: Node; x: number; y: number } | null>(null);
  useBackClose(!!promo, () => setPromo(null));
  useBackClose(!!menu, () => setMenu(null));
  const [editHeaders, setEditHeaders] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [editor, setEditor] = useState(false);
  const [orep, setOrep] = useState(false);
  const [repPick, setRepPick] = useState<{ side: Side; sans: string[] } | null>(null);
  // "Drohung": the engine analyses the position with the other side to move instead of the real one.
  const [threat, setThreat] = useState(false);
  // Autoplay steps down the main line of the current position on its own.
  const [playing, setPlaying] = useState(false);
  // The report runs in the store (see `startReport`), so that leaving this view does not stop it.
  const progress = reportRun?.session === s ? reportRun : null;
  const [engineError, setEngineError] = useState(false);
  // A game against Stockfish: while it runs, the engine's evaluation, lines and arrows stay hidden.
  const [vsGame, setVs] = useState<VsEngine | null>(null);
  const [vsDlg, setVsDlg] = useState(false);
  const [vsThinking, setVsThinking] = useState(false);
  // Counts up whenever the engine is to answer: at the start and after each move made on the board.
  // Stepping through the game does not count, so going back to look at a move never sets it moving.
  const [vsAsk, setVsAsk] = useState(0);
  const [shapeTick, setShapeTick] = useState(0);
  /** Sets or clears one symbol on `n`; at most one symbol of the same group survives. */
  const toggleNag = (n: Node, nag: number, group: number[]) => {
    const had = n.nags?.includes(nag);
    const rest = (n.nags ?? []).filter(x => !group.includes(x));
    n.nags = had ? rest : [...rest, nag].sort((a, b) => a - b);
    if (!n.nags.length) n.nags = undefined;
    state.session.dirty = true; bump();
  };
  /** Inserts an engine line from the current position as a variation marked as engine-made. */
  const insertEngineLine = (l: PV) => {
    const sess = state.session;
    let n = sess.cur;
    let first: Node | null = null;
    for (const u of l.pv.slice(0, 12)) {
      const before = n.children.length;
      const next = addMove(n, { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      if (!next) break;
      if (!first && n.children.length !== before) first = next;
      n = next;
    }
    if (!first) { toast('Diese Variante steht schon in der Partie.'); return; }
    if (first.parent && first.parent.children[0] !== first) first.vBot = true;
    first.botComment = `Stockfish: ${formatScore(l)} (Tiefe ${l.depth})`;
    sess.dirty = true; bump();
    toast('Engine-Variante übernommen.');
  };
  /** Writes the report's verdicts – errors as well as standout moves – into the game as engine comments. */
  const writeReport = () => {
    const sess = state.session;
    const rep = sess.report;
    if (!rep) return;
    const mainl = mainline(sess.game.root);
    let n = 0;
    rep.moves.forEach((m, i) => {
      const node = mainl[i];
      const ev = rep.evals[i];
      if (!node) return;
      if (isHighlight(m.cls)) {
        // A brilliancy or an only-move needs no "better was ..." – the move itself is the point.
        const mark = m.cls === 'brilliant' ? 3 : 1;
        if (!(node.nags ?? []).some(g => g <= 6)) node.nags = [...(node.nags ?? []), mark];
        node.botComment = `Stockfish: ${CLASS_INFO[m.cls].label} (${formatScore(rep.evals[i + 1])}).`;
        n++;
        return;
      }
      if (!isError(m.cls) || !ev?.bestSan) return;
      const nag = m.cls === 'inaccuracy' ? 6 : m.cls === 'mistake' ? 2 : 4;
      if (!(node.nags ?? []).some(g => g <= 6)) node.nags = [...(node.nags ?? []), nag];
      node.botComment = `Stockfish: ${CLASS_INFO[m.cls].label} (${formatScore(rep.evals[i + 1])}). Besser war ${ev.bestSan} (${formatScore(ev)}).`;
      // the better continuation as an engine variation from the position before the move
      let at = node.parent!;
      let first: Node | null = null;
      for (const san of (ev.pv ?? ev.bestSan).split(' ').filter(Boolean)) {
        const before = at.children.length;
        const next = addMove(at, san);
        if (!next) break;
        if (!first && at.children.length !== before) first = next;
        at = next;
      }
      if (first && first.parent!.children[0] !== first) first.vBot = true;
      n++;
    });
    sess.dirty = true; bump();
    toast(n ? `${n} Engine-Kommentare in die Partie geschrieben.` : 'Keine auffälligen Züge zum Kommentieren.');
  };
  /** The node where the variation containing `n` branches off the line above it. */
  const variationStart = (n: Node): Node => {
    let x = n;
    while (x.parent && x.parent.children[0] === x) x = x.parent;
    return x;
  };
  /** Takes the line up to the current move into one of the colour's repertoires. */
  const putRep = async (id: number, sans: string[]) => {
    const n = await addLines(id, [sans]);
    const m = reps.find(r => r.id === id);
    const where = m && repName(m) !== DEFAULT_REP ? `Repertoire „${repName(m)}“` : `${sideName(m?.rep ?? 'w')}-Repertoire`;
    toast(n ? `${n} ${n === 1 ? 'Zug' : 'Züge'} ins ${where} übernommen.` : 'Diese Variante steht schon im Repertoire.');
  };
  const toRep = async (side: Side) => {
    const sans = pathTo(state.session.cur).map(n => stripSan(n.san));
    const id = await targetRep(side);
    // Several repertoires for that colour – the line waits until the user has chosen one.
    if (id == null) setRepPick({ side, sans });
    else await putRep(id, sans);
  };
  const walk = (n: Node, f: (x: Node) => void) => { f(n); n.children.forEach(ch => walk(ch, f)); };
  /** Takes the engine/bot mark off every variation of the game – they count as the owner's again. */
  const ownAllVariations = () => {
    const sess = state.session;
    let n = 0;
    walk(sess.game.root, x => { if (x.vBot) { x.vBot = undefined; n++; } });
    if (!n) { toast('Diese Partie hat keine Engine-Varianten.'); return; }
    sess.dirty = true; bump();
    toast(`${n} ${n === 1 ? 'Variante gilt' : 'Varianten gelten'} jetzt als eigene.`);
  };
  const stripAll = (what: 'comments' | 'variations') => {
    if (!confirm(what === 'comments' ? 'Alle Kommentare, Symbole und Markierungen dieser Partie entfernen?' : 'Alle Varianten dieser Partie entfernen?')) return;
    const sess = state.session;
    if (what === 'comments') walk(sess.game.root, x => { x.comment = undefined; x.pre = undefined; x.nags = undefined; x.shapes = undefined; });
    else { walk(sess.game.root, x => { if (x.children.length > 1) x.children = [x.children[0]]; }); if (!isMainline(sess.cur)) sess.cur = sess.game.root; }
    sess.dirty = true; setShapeTick(t => t + 1); bump();
  };

  const cur = s.cur;
  const root = s.game.root;
  const vs = vsGame && vsGame.root === root.id ? vsGame : null;
  // The game against Stockfish is a game of its own in the engine database: it is stored with its first
  // move and autosaves from then on. One write at a time; moves made meanwhile follow with the autosave.
  const savingVs = useRef(false);
  const persistVs = () => {
    const sess = state.session;
    if (sess.gameId != null || !sess.game.root.children.length || savingVs.current) return;
    savingVs.current = true;
    saveSession(true).finally(() => { savingVs.current = false; if (state.session === sess && sess.dirty) bump(); });
  };
  const chess = useMemo(() => new Chess(cur.fen), [cur.fen]);
  const turn = chess.turn() === 'w' ? 'white' : 'black';
  const dests = useMemo(() => {
    const m = new Map<Key, Key[]>();
    for (const mv of chess.moves({ verbose: true })) {
      const l = m.get(mv.from as Key);
      if (l) l.push(mv.to as Key); else m.set(mv.from as Key, [mv.to as Key]);
    }
    return m;
  }, [chess]);

  const line = mainline(root);
  const mainIdx = useMemo(() => new Map(line.map((n, i) => [n.id, i])), [line.length, root, s.report]);
  const report = s.report;
  const classes = useMemo(() => {
    const m = new Map<number, MoveClass>();
    if (report) line.forEach((n, i) => { if (report.moves[i]) m.set(n.id, report.moves[i].cls); });
    return m;
  }, [report, line.length, root]);
  // Index of the current position in the main line (0 = starting position, -1 = side line)
  const posIdx = cur === root ? 0 : mainIdx.has(cur.id) ? mainIdx.get(cur.id)! + 1 : -1;
  const curMove = report && posIdx > 0 ? report.moves[posIdx - 1] : null;

  // ----- Navigation -----
  // always act on the live session: the keyboard handler below is bound once and outlives a session change
  const go = (n: Node | null | undefined) => { if (n) { state.session.cur = n; setMenu(null); bump(); } };
  // Holding ◀ / ▶ keeps stepping, as on lichess: one step at once, then repeated after a short pause.
  const hold = useRef<{ t?: any; i?: any }>({});
  const stopHold = () => { clearTimeout(hold.current.t); clearInterval(hold.current.i); hold.current = {}; };
  useEffect(() => stopHold, []);
  const repeatProps = (step: () => void) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      stopHold(); step();
      hold.current.t = setTimeout(() => { hold.current.i = setInterval(step, 90); }, 380);
      // the button may turn disabled under the finger at the end of the line and then miss the release
      window.addEventListener('pointerup', stopHold, { once: true });
      window.addEventListener('pointercancel', stopHold, { once: true });
    },
    onPointerLeave: stopHold,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    // keyboard activation (Enter / Space) arrives as a click without a pointer press
    onClick: (e: React.MouseEvent) => { if (e.detail === 0) step(); },
  });
  const play = (mv: string | { from: string; to: string; promotion?: string }) => {
    const before = cur.children.length;
    const n = addMove(cur, mv);
    if (!n) return;
    if (cur.children.length !== before) s.dirty = true;
    go(n);
  };
  /** Plays a sequence of moves from the current position – a line picked out of the opening report. */
  const playLine = (sans: string[]) => {
    let n = state.session.cur;
    for (const san of sans) {
      const before = n.children.length;
      const next = addMove(n, san);
      if (!next) break;
      if (n.children.length !== before) state.session.dirty = true;
      n = next;
    }
    go(n);
  };
  const onBoardMove = (from: string, to: string) => {
    const piece = chess.get(from as any);
    if (piece?.type === 'p' && (to[1] === '8' || to[1] === '1')) setPromo({ from, to });
    else { play({ from, to }); if (vs) { persistVs(); setVsAsk(n => n + 1); } }
  };

  // The keyboard handler is bound once; the shortcuts that act on React state reach it through this ref.
  const keys = useRef<{ auto: () => void; threat: () => void; esc: () => void }>({ auto: () => {}, threat: () => {}, esc: () => {} });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // A focused button answers the space bar itself – otherwise it would be pressed and the playback
      // toggled at once, which cancels out on the autoplay button.
      if (e.key === ' ' && (t.tagName === 'BUTTON' || t.tagName === 'SUMMARY' || t.tagName === 'A')) return;
      const c = state.session.cur;
      if (e.key === 'ArrowLeft') go(c.parent);
      else if (e.key === 'ArrowRight') go(c.children[0]);
      else if (e.key === 'ArrowUp' || e.key === 'Home') go(state.session.game.root);
      else if (e.key === 'ArrowDown' || e.key === 'End') go(lastOfLine(c));
      else if (e.key === 'f') { state.session.orientation = state.session.orientation === 'white' ? 'black' : 'white'; bump(); }
      else if (e.key === ' ') keys.current.auto();
      else if (e.key === 'd') keys.current.threat();
      else if (e.key === 'e') setSettings({ engineOn: !state.settings.engineOn });
      else if (e.key === 'z') setSettings({ focus: !state.settings.focus });
      // Escape is answered without claiming it: a dialog on top of the board has it first.
      else if (e.key === 'Escape') { keys.current.esc(); return; }
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // The wheel over the board steps through the game. Only on a desktop: in the phone layout the board
  // sits in a scrolling column, where swallowing the wheel would trap the page.
  useWheelNav(boardRow, dir => {
    const c = state.session.cur;
    go(dir > 0 ? c.children[0] : c.parent);
  }, !phone);

  // ----- Live-Engine -----
  const gameOver = chess.isGameOver();
  // A passed move is only conceivable when the side to move is not in check.
  const canThreat = !focus && !gameOver && !chess.isCheck() && settings.engineOn && !progress && !vs;
  const threatOn = threat && canThreat;
  const anaFen = threatOn ? nullMoveFen(cur.fen) : cur.fen;
  useEffect(() => {
    setLines([]);
    setPeek(null);
    // In focus mode nothing of the engine is shown – not even its arrow – so it does not run either.
    if (!settings.engineOn || focus || progress || gameOver || vs) return;
    let last = 0;
    let timer: any;
    const { job, done } = engine.analyze(anaFen, { depth: 26, multipv: settings.multipv }, ls => {
      const apply = () => { last = Date.now(); setLines(ls.slice()); };
      clearTimeout(timer);
      if (Date.now() - last > 150) apply(); else timer = setTimeout(apply, 150);
    });
    done.catch(() => setEngineError(true));
    return () => { clearTimeout(timer); job.cancel(); };
  }, [anaFen, settings.engineOn, settings.multipv, focus, !!progress, gameOver, !!vs]);

  // ----- Game against Stockfish -----
  useEffect(() => {
    if (!vs || !vsAsk) return;
    const at = state.session.cur;
    const c = new Chess(at.fen);
    if (c.isGameOver() || (c.turn() === 'w') === (vs.color === 'white')) return;
    setVsThinking(true);
    const t0 = Date.now();
    let alive = true;
    let timer: any;
    // A limited engine plays fast; a short pause keeps its reply from landing on the user's own move.
    const { job, done } = engine.bestMove(at.fen, vs.elo ? { movetime: 700, elo: vs.elo } : { movetime: 1500 });
    done.then(uci => {
      if (!alive || !uci) return;
      timer = setTimeout(() => {
        if (!alive || state.session.cur !== at) return;
        setVsThinking(false);
        const before = at.children.length;
        const n = addMove(at, { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        if (!n) return;
        if (at.children.length !== before) state.session.dirty = true;
        go(n);
        persistVs();
      }, Math.max(0, 450 - (Date.now() - t0)));
    }).catch(() => { setEngineError(true); setVsThinking(false); });
    return () => { alive = false; clearTimeout(timer); job.cancel(); setVsThinking(false); };
  }, [vs, vsAsk]);
  /**
   * Starts a game against Stockfish from the position on the board. It is a new game of the engine
   * database; a stored game it starts from is left as it is and only referred to (`Origin`). Played on
   * from a game against Stockfish, the new one refers to that game's own origin, one position further.
   */
  const startVs = async (color: 'white' | 'black') => {
    const sess = state.session;
    const elo = state.settings.playElo;
    setVsDlg(false);
    setThreat(false);
    setPlaying(false);
    await overlaysClosed(); // the dialog's history entry first, or going back from it reopens this game
    const meta = sess.gameId != null && !sess.rep ? state.allGames.find(g => g.id === sess.gameId) : undefined;
    const path = pathTo(sess.cur).map(n => stripSan(n.san));
    const own = originOf(sess.game.headers);
    const origin = meta && isEngineGame(meta) ? (own ? { uid: own.uid, path: [...own.path, ...path] } : undefined)
      : meta ? { uid: meta.uid, path } : undefined;
    if (!(await openVsGame({ fen: sess.cur.fen, color, elo, origin }))) return;
    setVs({ color, elo, root: state.session.game.root.id });
    setVsAsk(n => n + 1); // the engine opens when it is its move
  };
  // The end of the game goes into its result.
  const vsEnd = vs ? gameEnd(chess) : null;
  useEffect(() => {
    if (!vs || !vsEnd || cur.children.length || s.game.headers.Result === vsEnd.result) return;
    s.game.headers.Result = vsEnd.result;
    s.dirty = true;
    bump();
  }, [vs, vsEnd?.result, cur]);
  const resign = () => {
    if (!vs || !confirm('Aufgeben? Die Partie wird als Niederlage gespeichert.')) return;
    s.game.headers.Result = vs.color === 'white' ? '0-1' : '1-0';
    s.dirty = true;
    setVs(null);
    bump();
  };

  // ----- Autoplay -----
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      const n = state.session.cur.children[0];
      if (n) go(n); else setPlaying(false); // the end of the line stops the playback
    }, AUTOPLAY_MS);
    return () => clearInterval(id);
  }, [playing]);
  // another game on the board – or a report being computed – stops the playback and the threat mode
  useEffect(() => { setPlaying(false); setThreat(false); }, [root.id, !!progress]);
  const toggleAuto = () => {
    if (playing) { setPlaying(false); return; }
    const sess = state.session;
    if (!sess.game.root.children.length) { toast('Die Partie enthält noch keine Züge.'); return; }
    if (!sess.cur.children.length) go(sess.game.root); // at the end it starts over from the beginning
    setPlaying(true);
  };
  // A dialog, a sheet or the context menu answers Escape itself, so it may not close the mode as well.
  const overlay = !!promo || !!menu || sheet || editHeaders || pasteOpen || editor || orep || !!repPick || vsDlg;
  keys.current = {
    auto: toggleAuto,
    threat: () => { if (canThreat) setThreat(t => !t); },
    esc: () => { if (focus && !overlay) setFocus(false); },
  };

  // ----- Report -----
  const runReport = () => { setTab('report'); startReport(); };
  const cancelReport = () => stopReport();

  // ----- Evaluation, arrows, badge -----
  // In threat mode the engine lines belong to a position that is not on the board, so the bar keeps to
  // the report's verdict for the real one.
  const fromReport = report && posIdx >= 0 ? report.evals[posIdx] : undefined;
  const evalNow = threatOn ? fromReport : lines[0] ?? fromReport;
  const terminal = chess.isCheckmate() ? { mate: turn === 'white' ? -0.5 : 0.5 } : gameOver ? { cp: 0 } : undefined;
  const shown = terminal ?? evalNow;
  const whitePct = winPct(shown);
  const shapes: DrawShape[] = [];
  if (!vs && lines[0]?.pv[0]) shapes.push({ orig: lines[0].pv[0].slice(0, 2) as Key, dest: lines[0].pv[0].slice(2, 4) as Key, brush: threatOn ? 'threat' : 'engine' });
  const better = report && posIdx > 0 && curMove && isError(curMove.cls) ? report.evals[posIdx - 1] : null;
  if (!vs && better?.best) shapes.push({ orig: better.best.slice(0, 2) as Key, dest: better.best.slice(2, 4) as Key, brush: 'better' });
  // The symbol on the board: the one the owner set themselves comes first – it is their own verdict and
  // the only one a move in a variation can have, because the report only covers the main line.
  const ownNag = moveNag(cur.nags);
  const badge = !cur.uci ? null
    : ownNag ? { square: cur.uci.slice(2, 4), color: nagColor(ownNag) ?? 'var(--accent)', symbol: NAG_SYMBOL[ownNag] }
    : curMove ? { square: cur.uci.slice(2, 4), color: CLASS_INFO[curMove.cls].color, symbol: CLASS_INFO[curMove.cls].symbol }
    : null;

  const h = s.game.headers;
  // Links between a game and the games played out from it against Stockfish.
  const originRef = originOf(h);
  const originMeta = originRef ? allGames.find(g => g.uid === originRef.uid) : undefined;
  const curMeta = s.gameId != null && !s.rep ? allGames.find(g => g.id === s.gameId) : undefined;
  const playedOut = useMemo(() => (curMeta && !isEngineGame(curMeta) ? playedOutFrom(curMeta.uid) : []), [curMeta, allGames]);
  // those that start from the position on the board: an engine game's first position is where it began
  const playedHere = playedOut.filter(g => keysOf(g.id!)?.[0] === fenHash(cur.fen));
  const toOrigin = () => { if (originMeta && originRef) openGame(originMeta.id!, undefined, originRef.path); };
  const showHere = () => { if (curMeta) { showPlayedOut(curMeta.uid); setFilter({ fen: cur.fen }); } };
  const originLinks = (originRef || playedOut.length > 0) && (
    <div className="gh-links">
      {originRef && (originMeta
        ? <span className="link" onClick={toOrigin}
            title={`Ausgespielt aus ${originMeta.white} – ${originMeta.black}${originRef.path.length ? `, nach ${originRef.path.length} Halbzügen` : ''} – Partie und Stellung öffnen`}>
            ↩ Ursprungspartie{originRef.path.length ? ` (nach ${originRef.path.length} Halbzügen)` : ''}</span>
        : <span className="muted">Ursprungspartie nicht mehr in der Datenbank</span>)}
      {playedOut.length > 0 && (
        <span className="link" onClick={() => showPlayedOut(curMeta!.uid)} title="Alle Partien gegen Stockfish, die aus dieser Partie ausgespielt wurden">
          ♟ {playedOut.length} gegen Stockfish ausgespielt</span>
      )}
      {playedHere.length > 0 && (
        <span className="link" onClick={showHere} title="Nur die Partien, die von der Stellung auf dem Brett aus gespielt wurden">
          davon {playedHere.length} ab dieser Stellung</span>
      )}
    </div>
  );
  const name = (side: 'White' | 'Black') => (h[side] && h[side] !== '?' ? h[side] : side === 'White' ? 'Weiß' : 'Schwarz');
  const elo = (side: 'White' | 'Black') => (parseInt(h[side + 'Elo'], 10) ? ` (${h[side + 'Elo']})` : '');
  const top = s.orientation === 'white' ? 'Black' : 'White';
  const bottom = s.orientation === 'white' ? 'White' : 'Black';
  const standard = root.fen === START_FEN;
  const fens = pathTo(cur).map(n => n.fen);
  // The endgame tab only exists while the tablebase can answer; stepping back out of it closes the tab.
  const tbOn = menOf(cur.fen) <= MAX_MEN;
  useEffect(() => { if (!tbOn) setTab(t => (t === 'tb' ? 'moves' : t)); }, [tbOn]);
  // The code beside the game's name is our own classification of its main line, so that it cannot
  // contradict the opening named in the Eröffnungsbaum. The file's header stands in where we have none.
  const eco = (standard ? findOpening(line.slice(0, 36).map(n => n.fen))?.eco : '') || h.ECO;
  const counts = report ? countClasses(report, root.fen.split(' ')[1] === 'w') : null;
  // The positions before each move of the report: the start and the position after every move but the last.
  const phaseAcc = useMemo(
    () => (report ? phaseAccuracy(report, [root.fen, ...line.slice(0, report.moves.length - 1).map(n => n.fen)]) : null),
    [report, line.length, root],
  );

  const jumpToClass = (cls: MoveClass, side: 0 | 1) => {
    if (!report) return;
    const startsWhite = root.fen.split(' ')[1] === 'w';
    const idxs = report.moves.map((m, i) => ({ m, i })).filter(({ m, i }) => m.cls === cls && ((i % 2 === 0) === startsWhite ? 0 : 1) === side).map(x => x.i);
    if (!idxs.length) return;
    const next = idxs.find(i => i + 1 > posIdx) ?? idxs[0];
    go(line[next]);
  };

  // remaining clock of each side at the current main-line position
  const times = hasTimes(line) ? moveTimes(line, parseTimeControl(h.TimeControl)) : [];
  const clockAt = (side: 'White' | 'Black') => {
    if (!times.length || posIdx < 0) return undefined;
    for (let i = posIdx - 1; i >= 0; i--) if (times[i].white === (side === 'White')) return times[i].clock;
    return parseTimeControl(h.TimeControl)[0]?.base;
  };
  const playerBar = (side: 'White' | 'Black') => (
    <div className="player-bar">
      <span className={'dot ' + (side === 'White' ? 'w' : 'b')} />
      <strong className="ellip"><TitleBadge t={h[side + 'Title']} />{name(side)}</strong><span className="muted">{elo(side)}</span>
      {report && <span className="acc-chip" title="Genauigkeit">{(side === 'White' ? report.accW : report.accB).toFixed(1)} %</span>}
      {clockAt(side) != null && <span className="clock-chip" title="Restzeit">{fmtClock(clockAt(side)!)}</span>}
    </div>
  );

  const pvLines = useMemo(() => lines.map(l => pvSan(anaFen, l.pv)), [lines, anaFen]);
  const pv0 = pvLines[0] ?? null;
  // A threat is not a legal move for the side on the board, so it cannot be played or stored.
  const playFirst = (l: PV) => { if (!threatOn && l.pv[0]) play({ from: l.pv[0].slice(0, 2), to: l.pv[0].slice(2, 4), promotion: l.pv[0][4] }); };
  // The move the pointer rests on is held as a position in the lines, not as a copied position: the
  // engine keeps rewriting its lines, and the preview is meant to follow the move that is on screen.
  const peekMove = peek && pvLines[peek.line]?.moves[peek.move];
  const openPeek = (e: React.MouseEvent<HTMLElement>, line: number, move: number) => {
    const r = e.currentTarget.getBoundingClientRect();
    // Anchored to the whole card, not to the hovered line, so it never covers the other lines.
    const card = (e.currentTarget.closest('.engine') as HTMLElement | null)?.getBoundingClientRect() ?? r;
    setPeek({ line, move, x: r.left + r.width / 2, below: card.bottom + 6 * u(), above: card.top });
  };
  const engineOn = settings.engineOn && !progress;
  const engineCard = (
    <div className={'card engine' + (phone ? ' engine-strip' : '')}>
      <div className="engine-head">
        <label className="switch" title="Stockfish ein/aus">
          <input type="checkbox" checked={settings.engineOn} onChange={e => setSettings({ engineOn: e.target.checked })} />
          {!phone && <span>Stockfish</span>}
        </label>
        <span className="engine-score">{progress ? '…' : formatScore(threatOn ? lines[0] : shown)}</span>
        <span className="muted engine-depth">{progress ? 'Report läuft' : engineError ? 'Engine konnte nicht geladen werden' : threatOn ? (phone ? 'Drohung' : `Drohung für ${turn === 'white' ? 'Schwarz' : 'Weiß'}`) : lines[0] ? (phone ? `T${lines[0].depth}` : `Tiefe ${lines[0].depth}`) : settings.engineOn && !gameOver ? 'rechnet …' : ''}</span>
        {phone && !pvOpen && engineOn && pv0 ? (
          <span className="pv-moves pv-inline" onClick={() => playFirst(lines[0])} title={threatOn ? 'Drohung – dieser Zug ist jetzt nicht möglich' : 'Antippen, um den ersten Zug auszuführen'}>{pv0.text}</span>
        ) : <span className="grow" />}
        {(!phone || pvOpen) && (
          <select value={settings.multipv} onChange={e => setSettings({ multipv: +e.target.value })} title="Anzahl Varianten">
            {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} {n === 1 ? 'Variante' : 'Varianten'}</option>)}
          </select>
        )}
        {(!phone || pvOpen) && (
          <button
            className={'btn small thr' + (threatOn ? ' on' : '')}
            disabled={!canThreat}
            title={!settings.engineOn ? 'Dafür muss Stockfish eingeschaltet sein'
              : gameOver ? 'Die Partie ist zu Ende'
              : chess.isCheck() ? 'Im Schach gibt es keine Drohung – der König muss zuerst aus dem Schach'
              : 'Zeigt, was der Gegner vorhat, wenn er am Zug wäre (D)'}
            onClick={() => setThreat(!threat)}
          >⚡ Drohung</button>
        )}
        {phone && (
          <button
            className="pv-toggle"
            aria-expanded={pvOpen}
            title={pvOpen ? 'Varianten ausblenden' : 'Varianten einblenden'}
            onClick={() => setPvOpen(!pvOpen)}
          >{pvOpen ? '▴' : '▾'}</button>
        )}
      </div>
      {threatOn && (!phone || pvOpen) && (
        <div className="threat-note">
          ⚡ Drohung: {turn === 'white' ? 'Schwarz' : 'Weiß'} ist nicht am Zug – die Züge unten zeigen nur, was dort vorbereitet wird.
        </div>
      )}
      {engineOn && (!phone || pvOpen) && lines.map((l, i) => (
        <div
          key={i}
          className={'pv' + (threatOn ? ' pv-threat' : '')}
          onClick={() => playFirst(l)}
          title={threatOn ? 'Drohung – diese Züge sind jetzt nicht möglich' : 'Klicken, um den ersten Zug auszuführen'}
          onMouseLeave={phone ? undefined : () => setPeek(null)}
        >
          <span className="pv-score">{formatScore(l)}</span>
          <span className="pv-moves">
            {(pvLines[i]?.moves ?? []).map((m, j) => (
              <React.Fragment key={j}>
                {j ? ' ' : ''}
                <span
                  className={'pv-move' + (peek?.line === i && peek.move === j ? ' on' : '')}
                  onMouseEnter={phone ? undefined : e => openPeek(e, i, j)}
                >{m.label}</span>
              </React.Fragment>
            ))}
          </span>
          {!threatOn && <button className="pv-add" title="Als Engine-Variante in die Partie übernehmen" onClick={e => { e.stopPropagation(); insertEngineLine(l); }}>+ Variante</button>}
        </div>
      ))}
      {peekMove && (
        <div
          ref={peekEl}
          className="pv-peek"
          style={{ top: peek!.below, left: `clamp(calc(100 * var(--u)), ${peek!.x}px, calc(100vw - 100 * var(--u)))` }}
        >
          <MiniBoard fen={peekMove.fen} orientation={s.orientation} lastMove={[peekMove.from, peekMove.to]} />
          <div className="pv-peek-cap"><b>{peekMove.label}</b><span>{formatScore(lines[peek!.line])}</span></div>
        </div>
      )}
    </div>
  );
  const vsCard = vs && (
    <div className={'card engine vs-card' + (phone ? ' engine-strip' : '')}>
      <div className="engine-head">
        <span className="vs-title">♟ Gegen Stockfish · {eloLabel(vs.elo)}</span>
        <span className="muted engine-depth">
          {vsEnd?.text ?? (vsThinking ? 'Stockfish überlegt …' : (turn === vs.color ? 'Du bist am Zug' : 'Stockfish ist am Zug'))}
        </span>
        <span className="grow" />
        {!vsEnd && turn !== vs.color && !vsThinking && (
          <button className="btn small" onClick={() => setVsAsk(n => n + 1)} title="Stockfish in dieser Stellung ziehen lassen">Stockfish ziehen lassen</button>
        )}
        {!vsEnd && root.children.length > 0 && <button className="btn small" onClick={resign}>Aufgeben</button>}
        <button className="btn small" onClick={() => setVs(null)} title="Spielmodus beenden – die Partie bleibt gespeichert, Bewertung und Engine kommen zurück">Beenden</button>
      </div>
      {!phone && <div className="vs-note">Du spielst {vs.color === 'white' ? 'Weiß' : 'Schwarz'}. Bewertung und Engine-Varianten sind bis zum Ende ausgeblendet. Die Partie wird in der Engine-Datenbank gespeichert{originRef ? ' und verweist auf die Ursprungspartie' : ''}.</div>}
    </div>
  );
  const menuItems = (
    <>
      <button onClick={() => (vs ? setVs(null) : setVsDlg(true))}>{vs ? 'Partie gegen Stockfish beenden' : 'Gegen Stockfish spielen …'}</button>
      {originRef && originMeta && <button onClick={toOrigin}>Ursprungspartie öffnen</button>}
      {playedOut.length > 0 && <button onClick={() => showPlayedOut(curMeta!.uid)}>Gegen Stockfish ausgespielte Partien ({playedOut.length})</button>}
      {playedHere.length > 0 && <button onClick={showHere}>… davon ab dieser Stellung ({playedHere.length})</button>}
      <button onClick={() => setEditHeaders(true)}>Partiedaten bearbeiten</button>
      {!s.rep && standard && cur !== root && <button onClick={() => toRep('w')}>Variante ins Weiß-Repertoire{repsOf('w', reps).length > 1 ? ' …' : ''}</button>}
      {!s.rep && standard && cur !== root && <button onClick={() => toRep('b')}>Variante ins Schwarz-Repertoire{repsOf('b', reps).length > 1 ? ' …' : ''}</button>}
      <button onClick={() => setOrep(true)}>Eröffnungsreport zur Stellung …</button>
      <button onClick={() => { setFilter({ ...emptyFilter(), fen: cur.fen }); setView('db'); }}>Partien mit dieser Stellung suchen</button>
      <button onClick={() => ownAllVariations()}>Alle Varianten als eigene markieren</button>
      <button onClick={() => stripAll('comments')}>Alle Kommentare entfernen</button>
      <button onClick={() => stripAll('variations')}>Alle Varianten entfernen</button>
      {phone && <button onClick={toggleAuto}>{playing ? 'Wiedergabe anhalten' : 'Partie abspielen'}</button>}
      {phone && <button onClick={() => setFocus(!focus)}>{focus ? 'Fokus-Modus beenden' : 'Fokus-Modus – nur das Brett'}</button>}
      <button onClick={() => setEditor(true)}>Stellung aufbauen …</button>
      <button onClick={() => openNewGame()}>Neue Partie / leeres Brett</button>
      <button onClick={() => setPasteOpen(true)}>PGN oder FEN einfügen …</button>
      <button onClick={() => { navigator.clipboard.writeText(serializeGame(s.game)); toast('PGN kopiert.'); }}>PGN kopieren</button>
      <button onClick={() => { navigator.clipboard.writeText(cur.fen); toast('FEN kopiert.'); }}>FEN kopieren</button>
    </>
  );
  const unsaved = s.dirty && s.gameId == null && !s.rep;
  // Something is on the board – then "Neu" clears it for a game to be entered from scratch.
  const canNew = s.gameId != null || !!s.rep || root.children.length > 0;
  // Which repertoire is on the board, so its name is in the title with several of them.
  const repHead = (() => {
    if (!s.rep) return '';
    const m = reps.find(r => r.id === s.gameId);
    return `Repertoire ${sideName(s.rep)}${m && repName(m) !== DEFAULT_REP ? ` · ${repName(m)}` : ''}`;
  })();
  const hasAnnot = !!(cur.comment || cur.pre || cur.botComment !== undefined || cur.nags?.length || cur.shapes?.length);
  const showAnnot = !phone || annotOpen || hasAnnot;

  return (
    <div className={'analysis' + (focus ? ' focus' : '')} style={{ ['--board-h' as any]: boardH + 'px' }}>
      <div className="board-col" ref={boardCol}>
        {phone && !focus && (vsCard || engineCard)}
        {playerBar(top)}
        <div className="board-row" ref={boardRow}>
          {!focus && !vs && (
            <div className={'evalbar ' + s.orientation} title={formatScore(shown)}>
              <div className="evalbar-white" style={{ height: `${whitePct}%` }} />
              <span className={'evalbar-num ' + (whitePct >= 50 ? 'onwhite' : 'onblack')}>{formatScore(shown)}</span>
            </div>
          )}
          <div className="board-wrap">
            <Board
              fen={cur.fen} orientation={s.orientation} turn={turn} dests={dests}
              lastMove={cur.uci ? [cur.uci.slice(0, 2) as Key, cur.uci.slice(2, 4) as Key] : undefined}
              check={chess.isCheck()} shapes={shapes} badge={badge} onMove={onBoardMove}
              userShapes={(cur.shapes ?? []) as DrawShape[]} shapesKey={cur.id + ':' + shapeTick}
              onShapes={sh => {
                const next = sh.filter(x => ['green', 'red', 'blue', 'yellow'].includes(x.brush ?? '')).map(x => ({ orig: x.orig as string, ...(x.dest ? { dest: x.dest as string } : {}), brush: x.brush! }));
                if (JSON.stringify(next) === JSON.stringify(cur.shapes ?? [])) return;
                cur.shapes = next.length ? next : undefined; s.dirty = true; bump();
              }}
            />
            {promo && (
              <div className="promo" onClick={() => setPromo(null)}>
                <div className="promo-box">
                  {(['q', 'r', 'b', 'n'] as const).map(p => (
                    <button key={p} onClick={e => { e.stopPropagation(); play({ ...promo, promotion: p }); setPromo(null); if (vs) { persistVs(); setVsAsk(n => n + 1); } }}>
                      {{ q: turn === 'white' ? '♕' : '♛', r: turn === 'white' ? '♖' : '♜', b: turn === 'white' ? '♗' : '♝', n: turn === 'white' ? '♘' : '♞' }[p]}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        {playerBar(bottom)}
        {!phone && <div className="nav-row">
          <button className="btn" onClick={() => go(root)} title="Anfang (↑)">⏮</button>
          <button className="btn" onClick={() => go(cur.parent)} title="Zurück (← oder Mausrad)">◀</button>
          <button className="btn" onClick={() => go(cur.children[0])} title="Vor (→ oder Mausrad)">▶</button>
          <button className="btn" onClick={() => go(lastOfLine(cur))} title="Ende (↓)">⏭</button>
          <button
            className={'btn' + (playing ? ' on' : '')}
            onClick={toggleAuto}
            disabled={!root.children.length}
            title={playing ? 'Wiedergabe anhalten (Leertaste)' : 'Partie abspielen (Leertaste)'}
          >{playing ? '⏸ Pause' : '▶ Abspielen'}</button>
          <button
            className={'btn' + (vs ? ' on' : '')}
            onClick={() => (vs ? setVs(null) : setVsDlg(true))}
            title={vs ? 'Partie gegen Stockfish beenden' : 'Aus dieser Stellung gegen Stockfish spielen'}
          >♟ Spielen</button>
          <span className="grow" />
          <button className="btn" onClick={() => { s.orientation = s.orientation === 'white' ? 'black' : 'white'; bump(); }} title="Brett drehen (F)">⇅ Drehen</button>
          <button
            className={'btn' + (focus ? ' on' : '')}
            onClick={() => setFocus(!focus)}
            title={focus ? 'Fokus-Modus beenden – Notation und Engine wieder einblenden (Z oder Esc)' : 'Fokus-Modus: nur das Brett, ohne Notation, Engine und Bewertungsbalken (Z)'}
          >⛶ Fokus</button>
        </div>}
      </div>

      {/* Focus mode drops the panel rather than hiding it: its tabs would go on fetching the opening
          tree, the master games and the tablebase for every position with nobody looking. */}
      {!focus && <div className="side-col">
        {!phone && <div className="card game-head">
          <div className="gh-main">
            <div className="gh-title ellip">{s.rep ? repHead : <><TitleBadge t={h.WhiteTitle} />{name('White')} – <TitleBadge t={h.BlackTitle} />{name('Black')} <span className="muted">{resultLabel(h.Result || '*')}</span></>}</div>
            <div className="muted ellip">
              {s.rep ? (s.dirty ? 'wird gespeichert …' : 'Züge am Brett eingeben – wird automatisch gespeichert')
                : [h.Event !== '?' && h.Event, h.Date && !h.Date.startsWith('?') && h.Date, eco, s.dirty && (s.gameId != null ? 'wird gespeichert …' : 'ungespeichert')].filter(Boolean).join(' · ') || 'Neue Partie'}
            </div>
            {originLinks}
          </div>
          {canNew && <button className="btn" onClick={() => openNewGame()} title="Neue Partie eingeben – leeres Brett">Neu</button>}
          <button className="btn primary" onClick={() => saveSession()} disabled={!s.dirty && s.gameId != null}>Speichern</button>
          <details className="menu">
            <summary className="btn">⋯</summary>
            <div className="menu-pop" onClick={e => (e.currentTarget.parentElement as HTMLDetailsElement).removeAttribute('open')}>
              {menuItems}
            </div>
          </details>
        </div>}

        {!phone && (vsCard || engineCard)}

        <div className="card tabs-card">
          <div className="tabs">
            <button className={tab === 'moves' ? 'on' : ''} onClick={() => setTab('moves')}>Notation</button>
            <button className={tab === 'report' ? 'on' : ''} onClick={() => setTab('report')}>Report</button>
            <button className={tab === 'explorer' ? 'on' : ''} onClick={() => setTab('explorer')}>Eröffnungsbaum</button>
            <button className={tab === 'masters' ? 'on' : ''} onClick={() => setTab('masters')} title="Meisterdatenbank und Lichess-Partien">Lichess</button>
            {tbOn && <button className={tab === 'tb' ? 'on' : ''} onClick={() => setTab('tb')} title={`Fehlerfreies Endspiel aus der Tablebase (bis ${MAX_MEN} Steine)`}>Endspiel</button>}
            <button className={tab === 'time' ? 'on' : ''} onClick={() => setTab('time')}>Zeit{hasTimes(line) || h[TIME_NOTE_HEADER] ? ' •' : ''}</button>
            <button className={tab === 'note' ? 'on' : ''} onClick={() => setTab('note')}>Notiz{noteFor(cur.fen) ? ' •' : ''}</button>
          </div>

          {tab === 'moves' && (
            <>
              <MoveList root={root} cur={cur} classes={classes} onSelect={go} onContext={(node, x, y) => setMenu({ node, x, y })} />
              {curMove && (
                <div className="move-verdict" style={{ borderColor: CLASS_INFO[curMove.cls].color }}>
                  <strong style={{ color: CLASS_INFO[curMove.cls].color }}>{cur.san}: {CLASS_INFO[curMove.cls].label}</strong>
                  {better?.bestSan && <span> · besser war <b>{better.bestSan}</b></span>}
                </div>
              )}
              {!showAnnot ? (
                <div className="annot-fold"><button className="btn small" onClick={() => setAnnotOpen(true)}>✎ Kommentieren</button></div>
              ) : <div className="annot">
                {phone && !hasAnnot && <div className="annot-close"><span className="link" onClick={() => setAnnotOpen(false)}>Kommentarfelder ausblenden ▴</span></div>}
                {cur !== root && NAG_GROUPS.map(g => (
                  <div className="annot-row" key={g.title}>
                    <small>{g.title}</small>
                    {g.items.map(([nag, label]) => (
                      <button key={nag} title={label} className={cur.nags?.includes(nag) ? 'on' : ''} onClick={() => toggleNag(cur, nag, g.items.map(i => i[0]))}>{NAG_SYMBOL[nag]}</button>
                    ))}
                  </div>
                ))}
                {cur.parent && cur.parent.children[0] !== cur && (
                  <textarea className="pre" placeholder={`Text vor ${cur.san} …`} value={cur.pre ?? ''} onChange={e => { cur.pre = e.target.value || undefined; s.dirty = true; bump(); }} />
                )}
                <textarea
                  placeholder={cur === root ? 'Kommentar zur Partie …' : `Kommentar nach ${cur.san} …`}
                  value={cur.comment ?? ''} onChange={e => { cur.comment = e.target.value || undefined; s.dirty = true; bump(); }}
                />
                {cur.botComment !== undefined ? (
                  <>
                    <div className="bot-label">
                      Kommentar von Engine / Bot
                      <span className="link" onClick={() => { cur.comment = [cur.comment, cur.botComment].filter(Boolean).join(' ') || undefined; cur.botComment = undefined; s.dirty = true; bump(); }}>als eigenen übernehmen</span>
                      <span className="link" onClick={() => { cur.botComment = undefined; s.dirty = true; bump(); }}>löschen</span>
                    </div>
                    <textarea className="bot" value={cur.botComment} onChange={e => { cur.botComment = e.target.value; s.dirty = true; bump(); }} />
                  </>
                ) : (
                  <div className="bot-label"><span className="link" onClick={() => { cur.botComment = cur.comment ?? ''; cur.comment = undefined; s.dirty = true; bump(); }}>
                    {cur.comment ? 'Kommentar als Engine/Bot markieren' : '+ Engine-/Bot-Kommentar'}</span></div>
                )}
                {(!phone || cur.shapes?.length) && <div className="hint">
                  {!phone && 'Pfeile und Felder: Rechtsklick (ziehen) auf dem Brett – grün, mit Umschalt rot, mit Alt blau, mit beiden gelb.'}
                  {cur.shapes?.length ? <>{!phone && ' · '}<span className="link" onClick={() => { cur.shapes = undefined; s.dirty = true; setShapeTick(t => t + 1); bump(); }}>Markierungen löschen</span></> : null}
                </div>}
              </div>}
            </>
          )}

          {tab === 'report' && (
            <div className="report">
              {progress ? (
                <div className="pad">
                  <div>Stockfish analysiert jeden Zug … {progress.done}/{progress.total}</div>
                  <div className="progress"><div style={{ width: `${(100 * progress.done) / progress.total}%` }} /></div>
                  <button className="btn" onClick={cancelReport}>Abbrechen</button>
                </div>
              ) : !report ? (
                <div className="pad empty">
                  <p>Der Report bewertet jeden Zug, berechnet die Genauigkeit beider Seiten und zeigt die entscheidenden Momente.</p>
                  <div className="row">
                    <select value={settings.reportDepth} onChange={e => setSettings({ reportDepth: +e.target.value })}>
                      <option value={10}>Schnell (Tiefe 10)</option>
                      <option value={14}>Standard (Tiefe 14)</option>
                      <option value={18}>Gründlich (Tiefe 18)</option>
                      <option value={22}>Sehr tief (Tiefe 22)</option>
                    </select>
                    <button className="btn primary" onClick={runReport}>Report erstellen</button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="acc-row">
                    <div className="acc-card w"><span>{name('White')}</span><b>{report.accW.toFixed(1)}</b><small>Genauigkeit</small></div>
                    <div className="acc-card b"><span>{name('Black')}</span><b>{report.accB.toFixed(1)}</b><small>Genauigkeit</small></div>
                  </div>
                  {phaseAcc && Object.keys(phaseAcc).length > 0 && (
                    <table className="class-table phase-table" title="Genauigkeit nach Partiephase">
                      <tbody>
                        {PHASES.filter(p => phaseAcc[p]).map(p => (
                          <tr key={p}>
                            <td className="num">{phaseAcc[p]!.w?.toFixed(1) ?? '–'}</td>
                            <td>{PHASE_LABEL[p]}</td>
                            <td className="num">{phaseAcc[p]!.b?.toFixed(1) ?? '–'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <EvalGraph report={report} line={line} current={posIdx} onPick={i => go(i === 0 ? root : line[i - 1])} />
                  <table className="class-table">
                    <tbody>
                      {CLASS_ORDER.map(c => (
                        <tr key={c}>
                          <td className="num link" onClick={() => jumpToClass(c, 0)}>{counts![c][0]}</td>
                          <td><span className="cls-dot" style={{ background: CLASS_INFO[c].color }}>{CLASS_INFO[c].symbol}</span>{CLASS_INFO[c].label}</td>
                          <td className="num link" onClick={() => jumpToClass(c, 1)}>{counts![c][1]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="exp-sub">Schlüsselmomente</div>
                  <div className="moments">
                    {!report.moves.some(m => isError(m.cls) || isHighlight(m.cls)) && <div className="muted pad small">Keine auffälligen Züge gefunden.</div>}
                    {report.moves.map((m, i) => ({ m, i })).filter(x => isError(x.m.cls) || isHighlight(x.m.cls)).map(({ m, i }) => (
                      <div key={i} className={'moment' + (posIdx === i + 1 ? ' on' : '')} onClick={() => go(line[i])}>
                        <span className="cls-dot" style={{ background: CLASS_INFO[m.cls].color }}>{CLASS_INFO[m.cls].symbol}</span>
                        <span><b>{Math.floor(line[i].ply / 2) + (line[i].ply % 2)}{line[i].ply % 2 ? '.' : '…'} {line[i].san}</b> – {CLASS_INFO[m.cls].label}
                          {!isHighlight(m.cls) && report.evals[i].bestSan ? <span className="muted"> · besser: {report.evals[i].bestSan}</span> : null}
                        </span>
                        <span className="muted">{formatScore(report.evals[i + 1])}</span>
                      </div>
                    ))}
                  </div>
                  <div className="row pad muted small">
                    <span>Tiefe {report.depth} · Stockfish</span><span className="grow" />
                    <button className="btn small" title="Bewertung und bessere Fortsetzung als Engine-Kommentare in die Partie schreiben" onClick={writeReport}>In Partie übernehmen</button>
                    <button className="btn small" onClick={runReport}>Neu berechnen</button>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'explorer' && <Explorer fen={cur.fen} fens={fens} standard={standard} onPlay={san => play(san)} onReport={() => setOrep(true)} />}
          {tab === 'masters' && <MasterExplorer fen={cur.fen} fens={fens} standard={standard} onPlay={san => play(san)} />}
          {tab === 'tb' && <Tablebase fen={cur.fen} onPlay={san => play(san)} />}
          {tab === 'time' && <TimeUsage key={root.id} line={line} cur={cur} onSelect={go} />}
          {tab === 'note' && <PositionNote fen={cur.fen} />}
        </div>
      </div>}

      {phone && (
        <div className="ana-bar">
          <button onClick={() => setSheet(true)} title="Aktionen" aria-label="Aktionen" className={unsaved ? 'dot-mark' : ''}>☰</button>
          <button onClick={() => { s.orientation = s.orientation === 'white' ? 'black' : 'white'; bump(); }} title="Brett drehen" aria-label="Brett drehen">⇅</button>
          <button onClick={() => go(root)} disabled={cur === root} aria-label="Anfang">⏮</button>
          <button {...repeatProps(() => { const n = state.session.cur.parent; if (n) go(n); else stopHold(); })} disabled={!cur.parent} aria-label="Zurück" className="step">◀</button>
          <button {...repeatProps(() => { const n = state.session.cur.children[0]; if (n) go(n); else stopHold(); })} disabled={!cur.children.length} aria-label="Vor" className="step">▶</button>
          <button onClick={() => go(lastOfLine(cur))} disabled={!cur.children.length} aria-label="Ende">⏭</button>
        </div>
      )}
      {phone && sheet && (
        <div className="sheet-back" onMouseDown={e => { if (e.target === e.currentTarget) setSheet(false); }}>
          <div className="sheet ana-sheet" role="dialog" aria-label="Aktionen" onClick={e => { if ((e.target as HTMLElement).tagName === 'BUTTON') setSheet(false); }}>
            <div className="sheet-grip" />
            <div className="ana-sheet-head">
              <div className="gh-main">
                <div className="gh-title ellip">{s.rep ? repHead : <><TitleBadge t={h.WhiteTitle} />{name('White')} – <TitleBadge t={h.BlackTitle} />{name('Black')} <span className="muted">{resultLabel(h.Result || '*')}</span></>}</div>
                <div className="muted ellip">
                  {s.rep ? (s.dirty ? 'wird gespeichert …' : 'wird automatisch gespeichert')
                    : [h.Event !== '?' && h.Event, h.Date && !h.Date.startsWith('?') && h.Date, eco, s.dirty && (s.gameId != null ? 'wird gespeichert …' : 'ungespeichert')].filter(Boolean).join(' · ') || 'Neue Partie'}
                </div>
              </div>
              {canNew && <button className="btn" onClick={() => openNewGame()}>Neu</button>}
              {(s.gameId == null || s.dirty) && !s.rep && <button className="btn primary" onClick={() => saveSession()} disabled={!s.dirty && s.gameId != null}>Speichern</button>}
            </div>
            <div className="ana-sheet-list">{menuItems}</div>
          </div>
        </div>
      )}
      {menu && (
        <div className="ctx-back" onClick={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null); }}>
          <MenuPop x={menu.x} y={menu.y}>
            {NAG_GROUPS.map((g, i) => {
              const items = g.items.map(([nag, label]) => (
                <button key={nag} title={label} className={'nag' + (menu.node.nags?.includes(nag) ? ' on' : '')}
                  style={nagColor(nag) ? { color: nagColor(nag) } : undefined}
                  onClick={e => { e.stopPropagation(); toggleNag(menu.node, nag, g.items.map(x => x[0])); }}>{NAG_SYMBOL[nag]}</button>
              ));
              // The move symbols are what the right-click is for, so they stay open; the other groups
              // would make a wall of symbols and fold away instead.
              return i === 0 ? (
                <React.Fragment key={g.title}>
                  <small className="nag-head">{g.title}</small>
                  <div className="nag-row" style={{ '--cols': 4 } as React.CSSProperties}>{items}</div>
                </React.Fragment>
              ) : (
                <NagFold key={g.title} title={g.title} set={g.items.some(([nag]) => menu.node.nags?.includes(nag))}>{items}</NagFold>
              );
            })}
            <hr />
            {!isMainline(menu.node) && <button onClick={() => { promote(menu.node); s.dirty = true; s.report = null; go(menu.node); }}>Variante hochstufen</button>}
            {!isMainline(menu.node) && (() => {
              const start = variationStart(menu.node);
              return <button onClick={() => { start.vBot = !start.vBot || undefined; s.dirty = true; setMenu(null); bump(); }}>
                {start.vBot ? 'Als eigene Variante markieren' : 'Als Engine-/Bot-Variante markieren'}</button>;
            })()}
            <button onClick={() => { const p = deleteNode(menu.node); s.dirty = true; go(p); }}>Ab hier löschen</button>
          </MenuPop>
        </div>
      )}
      {vsDlg && (
        <Modal title="Gegen Stockfish spielen" onClose={() => setVsDlg(false)}>
          <p className="muted">Gespielt wird ab der Stellung auf dem Brett, als neue Partie in der Engine-Datenbank. {s.gameId != null && !s.rep
            ? 'Diese Partie bleibt unverändert; die neue verweist auf sie und ist von hier aus wieder zu finden.'
            : 'Diese Partie ist nicht gespeichert, die neue verweist deshalb auf keine Ursprungspartie.'} Zum Zurücknehmen einen Zug zurückgehen und anders ziehen.</p>
          <div className="form-grid">
            <Field label="Spielstärke von Stockfish">
              <select value={settings.playElo} onChange={e => setSettings({ playElo: +e.target.value })}>
                {PLAY_ELOS.map(e => <option key={e} value={e}>{eloLabel(e)}</option>)}
              </select>
            </Field>
          </div>
          <div className="row">
            <button className="btn primary" onClick={() => startVs('white')}>Ich spiele Weiß</button>
            <button className="btn primary" onClick={() => startVs('black')}>Ich spiele Schwarz</button>
            <button className="btn" onClick={() => startVs(turn)}>Seite am Zug ({turn === 'white' ? 'Weiß' : 'Schwarz'})</button>
          </div>
        </Modal>
      )}
      {editHeaders && <HeaderDialog onClose={() => setEditHeaders(false)} />}
      {pasteOpen && <PasteDialog onClose={() => setPasteOpen(false)} />}
      {editor && <BoardEditor fen={cur.fen} onClose={() => setEditor(false)} />}
      {orep && <OpeningReport fen={cur.fen} fens={fens} standard={standard} onClose={() => setOrep(false)} onLine={playLine} />}
      {repPick && (
        <RepPick side={repPick.side} lead="Die Variante vom Brett kommt in das Repertoire, das du hier wählst."
          onPick={id => { const x = repPick; setRepPick(null); putRep(id, x.sans); }} onClose={() => setRepPick(null)} />
      )}
    </div>
  );
}

/**
 * One foldable group of the symbol palette. It starts open when the move already carries one of its
 * symbols, so nothing that is set stays hidden; after that the reader's own clicks decide, because
 * `open` is handed over once and never changes again.
 */
function NagFold({ title, set, children }: { title: string; set: boolean; children: React.ReactNode }) {
  const [open] = useState(set);
  return (
    <details className="nag-fold" open={open || undefined}>
      <summary onClick={e => e.stopPropagation()}>{title}</summary>
      <div className="nag-row" style={{ '--cols': 3 } as React.CSSProperties}>{children}</div>
    </details>
  );
}

/**
 * The context menu of a move. It is placed at the pointer and pulled back inside the window once its
 * own size is known – the palette makes it too tall for a fixed guess.
 */
function MenuPop({ x, y, children }: { x: number; y: number; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const r = el.current!.getBoundingClientRect();
    const pad = 8;
    setPos({
      left: Math.max(pad, Math.min(x, window.innerWidth - r.width - pad)),
      top: Math.max(pad, Math.min(y, window.innerHeight - r.height - pad)),
    });
  }, [x, y]);
  return <div ref={el} className="menu-pop fixed ctx-menu" style={{ left: pos.left, top: pos.top }}>{children}</div>;
}

function HeaderDialog({ onClose }: { onClose: () => void }) {
  const s = state.session;
  const [h, setH] = useState({ ...s.game.headers });
  const inp = (k: string) => (
    <input value={h[k] && h[k] !== '?' ? h[k] : ''} onChange={e => setH({ ...h, [k]: e.target.value })} />
  );
  // The common titles to pick from; a code the file carries that is not among them stays selectable.
  const titleSel = (k: 'WhiteTitle' | 'BlackTitle') => {
    const cur = normTitle(h[k]);
    return (
      <select value={cur} onChange={e => setH({ ...h, [k]: e.target.value })}>
        <option value="">– kein Titel –</option>
        {cur && !TITLES.some(t => t.code === cur) && <option value={cur}>{cur}</option>}
        {TITLES.map(t => <option key={t.code} value={t.code}>{t.code} · {t.label}</option>)}
      </select>
    );
  };
  return (
    <Modal title="Partiedaten" onClose={onClose}>
      <div className="form-grid">
        <Field label="Weiß">{inp('White')}</Field><Field label="Schwarz">{inp('Black')}</Field>
        <Field label="Titel Weiß">{titleSel('WhiteTitle')}</Field><Field label="Titel Schwarz">{titleSel('BlackTitle')}</Field>
        <Field label="Elo Weiß">{inp('WhiteElo')}</Field><Field label="Elo Schwarz">{inp('BlackElo')}</Field>
        <Field label="Turnier / Event">{inp('Event')}</Field><Field label="Ort">{inp('Site')}</Field>
        <Field label="Datum"><DateInput value={h.Date || ''} onChange={v => setH({ ...h, Date: v })} /></Field><Field label="Runde">{inp('Round')}</Field>
        <Field label="Kommentator (Annotator)">{inp('Annotator')}</Field>
        <Field label="Ergebnis">
          <select value={h.Result || '*'} onChange={e => setH({ ...h, Result: e.target.value })}>
            <option value="1-0">1–0</option><option value="1/2-1/2">½–½</option><option value="0-1">0–1</option><option value="*">* (offen)</option>
          </select>
        </Field>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={() => {
          // no title is no header at all – PGN has no "unknown title"
          for (const k of ['WhiteTitle', 'BlackTitle']) if (!normTitle(h[k])) delete h[k];
          for (const k of Object.keys(h)) if (!h[k]) h[k] = '?';
          h.Date = normalizeDate(h.Date);
          s.game.headers = h; s.dirty = true; bump(); onClose();
        }}>Übernehmen</button>
      </div>
    </Modal>
  );
}

function PasteDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const load = () => {
    const t = text.trim();
    if (!t) return;
    if (validateFen(t).ok) openNewGame(t);
    else openPgn(t);
    onClose();
  };
  return (
    <Modal title="PGN oder FEN einfügen" onClose={onClose}>
      <textarea className="paste" autoFocus value={text} onChange={e => setText(e.target.value)} placeholder="1. e4 e5 2. Nf3 …  oder eine FEN-Stellung" />
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={load}>Laden</button>
      </div>
    </Modal>
  );
}
