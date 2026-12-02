import { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import { Board } from './Board';
import { MoveList } from './MoveList';
import { patchGames, type GameMeta } from '../lib/db';
import { loadGames, openGame, setView, toast, useStore } from '../lib/store';
import { useBackClose } from '../lib/route';
import { Modal } from './ui';
import {
  addLines, countMoves, createRep, DEFAULT_REP, deleteRep, ensureRep, gaps, loadRepById, OpeningCard, openingCards, ownStats,
  removeLine, renameRep, repIndex, repName, repsOf, Side, sideName, suggestionGroups, type SuggestionGroup,
} from '../lib/repertoire';
import { indexState } from '../lib/posindex';
import { NEW_PER_DAY, queueOf, review } from '../lib/training';
import { Game, Node, stripSan } from '../lib/tree';

// position of the last click, so the menu for a clicked move opens next to it
const lastClick = { x: 0, y: 0 };
if (typeof window !== 'undefined') window.addEventListener('mousedown', e => { lastClick.x = e.clientX; lastClick.y = e.clientY; }, true);

/** "1. e4 c5 2. Nf3" from a list of SAN moves. */
export function lineText(sans: string[], from = 0): string {
  return sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${s}` : i === from ? `${(i + 1) / 2}… ${s}` : s)).slice(from).join(' ');
}

/** The end of a long line: "… 7. Bg5 h6 8. Bh4". */
function tailText(sans: string[], keep = 7): string {
  if (sans.length <= keep) return lineText(sans);
  const from = sans.length - keep;
  return '… ' + lineText(sans, from);
}

/**
 * Loads the repertoire trees – of one colour, or all of them – and derives their training cards.
 * The record's version is part of the cache key, so a merged line shows up instead of the old tree.
 */
export function useRepertoires(side?: Side) {
  const { reps } = useStore();
  const metas = useMemo(() => (side ? repsOf(side, reps) : [...repsOf('w', reps), ...repsOf('b', reps)]), [reps, side]);
  const keyOf = (m: GameMeta) => `${m.id}:${m.updated}`;
  const sig = metas.map(keyOf).join(',');
  const [trees, setTrees] = useState<Map<string, Game>>(new Map());
  useEffect(() => {
    let alive = true;
    (async () => {
      const next = new Map<string, Game>();
      for (const m of metas) {
        const r = await loadRepById(m.id!);
        if (r) next.set(keyOf(m), r.game);
      }
      if (alive) setTrees(next);
    })();
    return () => { alive = false; };
  }, [sig]);
  const list = useMemo(() => metas.map(m => {
    const s = m.rep as Side;
    const game = trees.get(keyOf(m)) ?? null;
    const cards = game ? openingCards(game.root, s, m.train) : [];
    return { id: m.id!, meta: m, side: s, name: repName(m), game, cards, queue: queueOf(cards, Date.now(), (a, b) => a.ply - b.ply) };
  }), [metas, trees]);
  return { list, loading: metas.some(m => !trees.has(keyOf(m))) };
}

export type RepDeck = ReturnType<typeof useRepertoires>['list'][number];

export function RepertoireView() {
  const { games, settings } = useStore();
  const [side, setSide] = useState<Side>('w');
  // which of the colour's repertoires is open; null falls back to the first one
  const [repId, setRepId] = useState<number | null>(null);
  const [min, setMin] = useState(2);
  const [session, setSession] = useState<OpeningCard[] | null>(null);
  const [menu, setMenu] = useState<{ path: string[]; x: number; y: number } | null>(null);
  // the name dialog, for a new repertoire ('new') or the open one ('rename')
  const [naming, setNaming] = useState<{ mode: 'new' | 'rename'; value: string } | null>(null);
  // which suggestion blocks the user has opened or closed by hand; the rest follow their coverage
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const pathOf = (n: Node) => { const p: string[] = []; let x: Node | null = n; while (x && x.parent) { p.unshift(stripSan(x.san)); x = x.parent; } return p; };
  const { list, loading } = useRepertoires(side);
  const sel = list.find(e => e.id === repId) ?? list[0] ?? null;
  const game = sel?.game ?? null;
  const q = sel?.queue;

  // Everything below reads positions, not move sequences, so a transposition counts as the same line.
  const stats = useMemo(() => ownStats(games, side), [games, side, settings.me, indexState.version]);
  // Every repertoire of the colour as its own index: a suggestion that any of them holds is covered,
  // and the one that holds it is named.
  const idxs = useMemo(() => list.map(e => ({ id: e.id, name: e.name, idx: repIndex(e.game ? [e.game.root] : []) })), [list]);
  // The gaps, in contrast, belong to the repertoire that is open.
  const selIdx = useMemo(() => idxs.find(e => e.id === sel?.id)?.idx ?? repIndex([]), [idxs, sel]);
  const groups = useMemo(() => suggestionGroups(stats, side, min, idxs), [stats, side, min, idxs]);
  const gapList = useMemo(() => gaps(selIdx, stats, side, min), [selIdx, stats, side, min]);
  const count = useMemo(() => (game ? countMoves(game.root, side) : { own: 0, lines: 0 }), [game, side]);

  // The trainer takes over the whole view, so going back ends it instead of leaving the repertoire.
  useBackClose(!!session, () => setSession(null));
  useBackClose(!!menu, () => setMenu(null));
  if (session && sel) return <OpeningSession repId={sel.id} label={sel.name} cards={session} onDone={async () => { await loadGames(); setSession(null); }} />;

  /** The repertoire an action writes to – the open one, or a newly created one for an empty colour. */
  const target = async () => (sel ? sel.id : await ensureRep(side));
  const add = async (lines: string[][]) => {
    const n = await addLines(await target(), lines);
    toast(n ? `${n} ${n === 1 ? 'Zug' : 'Züge'} ins Repertoire übernommen.` : 'Diese Züge sind schon im Repertoire.');
  };
  const edit = async (path?: string[]) => openGame(await target(), undefined, path);
  /** A whole opening block as a repertoire of its own – that is what the extra trees are for. */
  const asNewRep = async (g: SuggestionGroup) => {
    const id = await createRep(side, g.name);
    const n = await addLines(id, g.open.map(l => l.sans));
    setRepId(id);
    toast(`Repertoire „${g.name}“ mit ${n} ${n === 1 ? 'Zug' : 'Zügen'} angelegt.`);
  };
  const saveName = async (name: string) => {
    if (!naming) return;
    setNaming(null);
    if (naming.mode === 'new') setRepId(await createRep(side, name));
    else if (sel) await renameRep(sel.id, name);
  };
  const remove = async () => {
    if (!sel) return;
    if (!confirm(`Repertoire „${sel.name}“ (${sideName(side)}) mit allen Zügen löschen?`)) return;
    await deleteRep(sel.id);
    setRepId(null);
    toast('Repertoire gelöscht.');
  };
  const hasNames = settings.me.trim().length > 0;

  return (
    <div className="view repertoire">
      <div className="toolbar">
        <h1>Repertoire</h1>
        <div className="seg">
          <button className={side === 'w' ? 'on' : ''} onClick={() => { setSide('w'); setRepId(null); }}>Weiß</button>
          <button className={side === 'b' ? 'on' : ''} onClick={() => { setSide('b'); setRepId(null); }}>Schwarz</button>
        </div>
        <span className="grow" />
        <button className="btn" onClick={() => edit()}>Am Brett bearbeiten</button>
        <button className="btn primary" disabled={!q?.queue.length} onClick={() => q && setSession(q.queue)}>
          {q?.queue.length ? `Trainieren (${q.queue.length})` : 'Training erledigt'}
        </button>
      </div>

      <div className="row rep-tabs">
        {list.map(e => (
          <button key={e.id} className={'btn small' + (e.id === sel?.id ? ' on' : '')} onClick={() => setRepId(e.id)}
            title={`${e.cards.length} ${e.cards.length === 1 ? 'Stellung' : 'Stellungen'}${e.meta.opening ? ` · ${e.meta.opening}` : ''}`}>
            {e.name}
          </button>
        ))}
        <button className="btn small" onClick={() => setNaming({ mode: 'new', value: '' })}
          title={`Ein weiteres ${sideName(side)}-Repertoire anlegen, z. B. für eine zweite Eröffnung`}>
          + Neues Repertoire
        </button>
        {sel && (
          <>
            <span className="grow" />
            <button className="btn small" onClick={() => setNaming({ mode: 'rename', value: sel.name === DEFAULT_REP ? '' : sel.name })}>Umbenennen</button>
            <button className="btn small" onClick={remove}>Löschen</button>
          </>
        )}
      </div>

      {loading ? <div className="muted">Lade …</div> : (
        <>
          {count.own > 0 && q ? (
            <div className="kpis">
              <div className="kpi"><small>Eigene Züge</small><b>{count.own}</b><span className="muted small">in {count.lines} {count.lines === 1 ? 'Variante' : 'Varianten'}</span></div>
              <div className="kpi"><small>Heute fällig</small><b>{q.due.length}</b><span className="muted small">Wiederholungen</span></div>
              <div className="kpi"><small>Neu</small><b>{q.fresh.length}</b><span className="muted small">höchstens {NEW_PER_DAY} pro Tag</span></div>
              <div className="kpi"><small>Gelernt</small><b>{q.learned}</b><span className="muted small">von {q.total} Stellungen</span></div>
            </div>
          ) : (
            <p className="muted" style={{ maxWidth: 'calc(680 * var(--u))' }}>
              {sel ? <>Dein Repertoire „{sel.name}“ mit {sideName(side)} ist noch leer.</> : <>Du hast noch kein {sideName(side)}-Repertoire.</>}{' '}
              Übernimm unten Vorschläge aus deinen eigenen Partien, baue es am Brett auf oder füge im Analysebrett über das Menü „⋯“
              die aktuelle Variante hinzu. Der Trainer fragt danach deine Züge ab. Spielst du mit {sideName(side)} mehrere Eröffnungen,
              lege dafür je ein eigenes Repertoire an.
            </p>
          )}

          <div className="grid2">
            <div className="card rep-tree">
              <div className="exp-sub" style={{ borderTop: 0 }}>
                {sel ? <>{sel.name} · mit {sideName(side)}</> : <>Repertoire mit {sideName(side)}</>}
                <span className="muted"> · Zug anklicken zum Öffnen oder Löschen</span>
              </div>
              {game && game.root.children.length
                ? <MoveList root={game.root} cur={game.root} classes={new Map()} onSelect={n => setMenu({ path: pathOf(n), x: lastClick.x, y: lastClick.y })} onContext={(n, x, y) => setMenu({ path: pathOf(n), x, y })} />
                : <div className="muted pad">Noch keine Züge.</div>}
            </div>

            <div className="col">
              {gapList.length > 0 && (
                <div className="card">
                  <div className="exp-sub" style={{ borderTop: 0 }}>Lücken – das wurde gegen dich gespielt, ohne Antwort in „{sel?.name}“</div>
                  {gapList.map((g, i) => (
                    <div key={i} className="rep-line">
                      <span className="ellip" title={lineText([...g.sans, g.reply])}><span className="muted">{tailText(g.sans, 6)}</span> <b>{lineText([...g.sans, g.reply], g.sans.length)}</b></span>
                      <span className="num muted">{g.games}×</span>
                      {g.answer
                        ? <button className="btn small" title={`Deinen häufigsten Zug ${g.answer} übernehmen`} onClick={() => add([[...g.sans, g.reply, g.answer!]])}>+ {g.answer}</button>
                        : <button className="btn small" onClick={async () => { await addLines(await target(), [[...g.sans, g.reply]]); edit([...g.sans, g.reply]); }}>Am Brett</button>}
                    </div>
                  ))}
                </div>
              )}

              <div className="card">
                <div className="exp-sub rep-head" style={{ borderTop: 0 }}>
                  <span>Vorschläge aus deinen Partien mit {sideName(side)}</span>
                  <select value={min} onChange={e => setMin(+e.target.value)} title="Mindestens so oft gespielt">
                    {[1, 2, 3, 5, 10].map(n => <option key={n} value={n}>ab {n} {n === 1 ? 'Partie' : 'Partien'}</option>)}
                  </select>
                </div>
                {indexState.building && (
                  <div className="muted small pad">Stellungsindex wird noch aufgebaut ({indexState.done}/{indexState.total}) – Lücken und Vorschläge sind noch unvollständig.</div>
                )}
                {groups.map(g => {
                  // A block with open lines stands open, a fully covered one stays folded away.
                  const open = folds[g.name] ?? g.open.length > 0;
                  return (
                    <div key={g.name} className="sugg-group">
                      <button className="sugg-head" aria-expanded={open} title={open ? 'Zuklappen' : 'Aufklappen'}
                        onClick={() => setFolds({ ...folds, [g.name]: !open })}>
                        <span className="fold">{open ? '▾' : '▸'}</span>
                        <span className="ellip"><b>{g.name}</b>{g.eco && <span className="muted"> {g.eco}</span>}</span>
                        <span className="muted small">
                          {g.open.length
                            ? `${g.open.length} ${g.open.length === 1 ? 'Variante' : 'Varianten'} offen`
                            : `abgedeckt · ${g.where.join(', ')}`}
                        </span>
                      </button>
                      {open && (
                        <>
                          {g.open.map((l, i) => (
                            <div key={i} className="rep-line">
                              <span className="ellip" title={lineText(l.sans)}>{lineText(l.sans)}</span>
                              <span className="num muted">{l.games}×</span>
                              <button className="btn small" title={sel ? `In „${sel.name}“ übernehmen` : undefined} onClick={() => add([l.sans])}>Übernehmen</button>
                            </div>
                          ))}
                          {g.covered.map((l, i) => (
                            <div key={'c' + i} className="rep-line done">
                              <span className="ellip muted" title={lineText(l.sans)}>{lineText(l.sans)}</span>
                              <span className="num muted">{l.games}×</span>
                              <span className="muted small ellip" title={`Schon in „${l.inRep}“`}>✓ {l.inRep}</span>
                            </div>
                          ))}
                          {g.open.length > 0 && (
                            <div className="sugg-acts">
                              <span className="grow" />
                              {g.open.length > 1 && (
                                <button className="btn small" title={sel ? `Alle ${g.open.length} Varianten in „${sel.name}“ übernehmen` : undefined}
                                  onClick={() => add(g.open.map(l => l.sans))}>
                                  Alle übernehmen
                                </button>
                              )}
                              <button className="btn small" title={`Ein eigenes ${sideName(side)}-Repertoire „${g.name}“ daraus anlegen`}
                                onClick={() => asNewRep(g)}>
                                Als neues Repertoire
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
                {!groups.length && (
                  <div className="muted pad">
                    {!hasNames ? <>Trage zuerst deine <span className="link" onClick={() => setView('settings')}>Spielernamen</span> ein, damit deine Partien erkannt werden.</>
                      : stats.games ? 'Keine Vorschläge – in deinen Partien mit dieser Farbe kommt keine Variante oft genug vor.'
                        : `Keine eigenen Partien mit ${sideName(side)} gefunden.`}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
      {naming && (
        <RepName
          title={naming.mode === 'new' ? `Neues ${sideName(side)}-Repertoire` : 'Repertoire umbenennen'}
          value={naming.value} onSave={saveName} onClose={() => setNaming(null)}
        />
      )}
      {menu && (
        <div className="ctx-back" onClick={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null); }}>
          <div className="menu-pop fixed" style={{ left: Math.min(menu.x, window.innerWidth - 300), top: Math.min(menu.y, window.innerHeight - 140) }}>
            <button onClick={() => edit(menu.path)}>Am Brett öffnen</button>
            <button onClick={async () => {
              const last = menu.path[menu.path.length - 1];
              if (!sel || !confirm(`${last} und alle folgenden Züge dieser Variante aus dem Repertoire löschen?`)) return;
              if (await removeLine(sel.id, menu.path)) toast('Variante gelöscht.');
            }}>Ab {menu.path[menu.path.length - 1]} löschen</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Asks for the name of a repertoire – a new one, or the one being renamed. */
function RepName({ title, value, onSave, onClose }: { title: string; value: string; onSave: (name: string) => void; onClose: () => void }) {
  const [v, setV] = useState(value);
  const save = () => { if (v.trim()) onSave(v.trim()); };
  return (
    <Modal title={title} onClose={onClose}>
      <div className="pad rep-pick">
        <p className="muted small">Der Name steht in der Liste und im Training – etwa die Eröffnung, die dieses Repertoire abdeckt.</p>
        <input autoFocus value={v} placeholder="z. B. London" onChange={e => setV(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); }} />
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" disabled={!v.trim()} onClick={save}>Speichern</button>
      </div>
    </Modal>
  );
}

type Phase = { step: 'ask'; tries: number; hint?: string } | { step: 'done'; correct: boolean };

/** Opening trainer: the position after the opponent's move is shown, the owner plays their repertoire move. */
export function OpeningSession({ repId, label, cards, onDone }: { repId: number; label?: string; cards: OpeningCard[]; onDone: () => void }) {
  const [i, setI] = useState(0);
  const [phase, setPhase] = useState<Phase>({ step: 'ask', tries: 0 });
  const [fen, setFen] = useState(cards[0].fen);
  const [last, setLast] = useState<[Key, Key] | undefined>();
  const [score, setScore] = useState({ right: 0, wrong: 0 });
  const card = cards[i];
  const white = card.side === 'w';

  useEffect(() => {
    setFen(card.fen);
    setLast(card.prev ? [card.prev.slice(0, 2) as Key, card.prev.slice(2, 4) as Key] : undefined);
    setPhase({ step: 'ask', tries: 0 });
  }, [card]);

  const chess = useMemo(() => new Chess(fen), [fen]);
  const dests = useMemo(() => {
    const m = new Map<Key, Key[]>();
    if (phase.step !== 'ask') return m;
    for (const mv of chess.moves({ verbose: true })) {
      const l = m.get(mv.from as Key);
      if (l) l.push(mv.to as Key); else m.set(mv.from as Key, [mv.to as Key]);
    }
    return m;
  }, [chess, phase.step]);

  const finish = async (correct: boolean) => {
    setPhase({ step: 'done', correct });
    setScore(s => (correct ? { ...s, right: s.right + 1 } : { ...s, wrong: s.wrong + 1 }));
    const next = review(card.state, correct ? 'good' : 'again', Date.now());
    card.state = next;
    await patchGames([repId], g => ({ train: { ...(g.train ?? {}), [card.id]: next } }));
  };

  const onMove = (from: string, to: string) => {
    if (phase.step !== 'ask') return;
    const hit = card.answers.find(a => a.uci.slice(0, 4) === from + to);
    const c = new Chess(card.fen);
    let mv;
    try { mv = c.move({ from, to, promotion: hit?.uci[4] || 'q' }); } catch { return; }
    if (hit) { setFen(c.fen()); setLast([from as Key, to as Key]); finish(phase.tries === 0); return; }
    if (phase.tries >= 1) { setFen(card.fen); finish(false); return; }
    setFen(card.fen);
    setPhase({ step: 'ask', tries: 1, hint: `${mv.san} steht nicht in deinem Repertoire. Ein Versuch noch.` });
  };

  const next = () => { if (i + 1 < cards.length) setI(i + 1); else onDone(); };
  const shapes: DrawShape[] = phase.step === 'done'
    ? card.answers.map((a, k) => ({ orig: a.uci.slice(0, 2) as Key, dest: a.uci.slice(2, 4) as Key, brush: k === 0 ? 'better' : 'engine' })) : [];

  return (
    <div className="analysis">
      <div className="board-col">
        <div className="player-bar"><strong>{white ? 'Weiß' : 'Schwarz'} am Zug</strong><span className="muted">Zug {card.fen.split(' ')[5]}</span></div>
        <div className="board-row">
          <div className="board-wrap">
            <Board fen={fen} orientation={white ? 'white' : 'black'} turn={chess.turn() === 'w' ? 'white' : 'black'} dests={dests}
              lastMove={last} check={chess.isCheck()} shapes={shapes} onMove={onMove} />
          </div>
        </div>
      </div>
      <div className="side-col train-side">
        <div className="card game-head">
          <div className="gh-main">
            <div className="gh-title">Stellung {i + 1} von {cards.length}</div>
            <div className="muted ellip">Repertoire {sideName(card.side)}{label && label !== DEFAULT_REP ? ` · ${label}` : ''}</div>
          </div>
          <button className="btn" onClick={onDone}>Beenden</button>
        </div>
        <div className="pad train-body">
          <p className="muted small">{card.sans.length ? lineText(card.sans) : 'Grundstellung'}</p>
          {phase.step === 'ask' && (
            <>
              <p>Was spielst du hier laut deinem Repertoire?</p>
              {phase.hint && <div className="error">{phase.hint}</div>}
              <div className="row" style={{ marginTop: 'calc(14 * var(--u))' }}>
                <button className="btn" onClick={() => finish(false)}>Lösung zeigen</button>
              </div>
            </>
          )}
          {phase.step === 'done' && (
            <>
              <div className={phase.correct ? 'okmsg' : 'error'} style={{ marginTop: 0 }}>
                {phase.correct ? 'Richtig.' : 'Die Stellung kommt in zehn Minuten wieder.'}
              </div>
              <p style={{ marginTop: 'calc(12 * var(--u))' }}>
                Dein Repertoire: <b>{card.answers[0].san}</b>
                {card.answers.length > 1 && <span className="muted"> (auch {card.answers.slice(1).map(a => a.san).join(', ')})</span>}
              </p>
              <div className="row" style={{ marginTop: 'calc(14 * var(--u))' }}>
                <button className="btn primary" autoFocus onClick={next}>{i + 1 < cards.length ? 'Weiter' : 'Fertig'}</button>
                <button className="btn" onClick={() => openGame(repId, undefined, card.sans)}>Im Repertoire öffnen</button>
              </div>
            </>
          )}
        </div>
        <div className="pad muted small train-foot">{score.right} richtig · {score.wrong} falsch</div>
      </div>
    </div>
  );
}
