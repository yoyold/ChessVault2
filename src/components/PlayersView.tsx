import { useMemo, useState } from 'react';
import type { GameMeta } from '../lib/db';
import { nameKey } from '../lib/meta';
import { dossier, playerIndex, scoreOf, type Dossier, type Tally } from '../lib/players';
import { prepare, type PrepLine, type PrepSide } from '../lib/prep';
import { addLines, ownStats, repIndex, sideName, targetRep, type Side } from '../lib/repertoire';
import { indexState } from '../lib/posindex';
import type { Node } from '../lib/tree';
import { nGames, resultLabel } from '../lib/filter';
import { emptyFilter, myNames, openGame, setFilter, setPlayer, setView, toast, useStore, type Filter } from '../lib/store';
import { lineText, useRepertoires } from './RepertoireView';
import { RepPick } from './RepPick';
import { PoolSwitch } from './PoolSwitch';
import { MergeNames } from './MergeNames';
import { RatingChart, TitleBadge, WdlBar } from './ui';

/** How many rows the index shows at once; a bigger database is narrowed down by the search instead. */
const INDEX_LIMIT = 300;
/** Openings per colour in the dossier. */
const OPENINGS = 10;
/** Games in a list before "mehr anzeigen". */
const PAGE = 40;

const span = (from: number, to: number) => (!from ? '' : from === to ? String(from) : `${from}–${to}`);
const shortDate = (d: string) => d.replace(/\.\?\?/g, '').replace('????', '?');

const drill = (p: Partial<Filter>) => { setFilter({ ...emptyFilter(), ...p }); setView('db'); };

export function PlayersView() {
  const { player } = useStore();
  // `key`: switching to another player starts the dossier over instead of keeping the tab and the
  // number of games the one before it was showing.
  return player ? <PlayerDossier key={player} name={player} /> : <PlayerIndex />;
}

// ---------- The index: every name in the database ----------

function PlayerIndex() {
  const { games, settings } = useStore();
  const [q, setQ] = useState('');
  const [merging, setMerging] = useState(false);
  // The list is the opponents' – the owner's own names are left out of it.
  const rows = useMemo(() => playerIndex(games, myNames().map(nameKey)).filter(r => !r.own), [games, settings.me]);
  const needle = nameKey(q.trim());
  const hits = needle ? rows.filter(r => r.key.includes(needle)) : rows;

  if (!games.length) return (
    <div className="view"><div className="welcome">
      <h1>Gegner</h1>
      <p className="muted">Sobald Partien in der Datenbank sind, steht hier jeder Gegner daraus – mit deiner Bilanz gegen ihn, seinen Eröffnungen und seinem Elo-Verlauf.</p>
      <div className="row"><button className="btn primary big" onClick={() => setView('db')}>Zur Datenbank</button></div>
    </div></div>
  );

  return (
    <div className="view stats players">
      <div className="toolbar">
        <h1>Gegner</h1>
        <span className="grow" />
        <PoolSwitch />
        <button className="btn" onClick={() => setMerging(true)} title="Verschiedene Schreibweisen eines Spielers zu einem Namen vereinen">Namen zusammenführen</button>
        <input className="player-search" value={q} placeholder="Name suchen …" onChange={e => setQ(e.target.value)} />
      </div>
      {merging && <MergeNames onClose={() => setMerging(false)} />}
      <div className="card">
        <div className="exp-sub" style={{ borderTop: 0 }}>
          {hits.length.toLocaleString('de')} von {rows.length.toLocaleString('de')} Gegnern
          {hits.length > INDEX_LIMIT ? ` · die ersten ${INDEX_LIMIT} – Suche einschränken` : ''}
        </div>
        <table className="exp-table">
          <thead><tr>
            <th>Name</th><th className="num">Partien</th><th>Sieg / Remis / Niederlage</th>
            <th className="num hide-phone" title="Score dieses Gegners in allen seinen Partien">Score</th><th className="num" title="Dein Score gegen diesen Gegner">Gegen mich</th>
            <th className="num hide-phone" title="Höchste Elo in der Datenbank">Elo</th><th className="num hide-phone">Zeitraum</th>
          </tr></thead>
          <tbody>
            {hits.slice(0, INDEX_LIMIT).map(r => (
              <tr key={r.key} onClick={() => setPlayer(r.name)} title="Dossier öffnen">
                <td className="ellip"><TitleBadge t={r.title} />{r.name}</td>
                <td className="num">{r.games.toLocaleString('de')}</td>
                <td><WdlBar w={r.t.w} d={r.t.d} b={r.t.l} /></td>
                <td className="num hide-phone">{r.t.n ? scoreOf(r.t) + ' %' : '–'}</td>
                <td className="num" title={r.vs.n ? `+${r.vs.w} =${r.vs.d} −${r.vs.l} aus deiner Sicht` : 'Noch nie gegeneinander gespielt'}>
                  {r.vs.n ? <b>{scoreOf(r.vs)} %</b> : <span className="muted">–</span>}
                </td>
                <td className="num hide-phone">{r.elo || '–'}</td>
                <td className="num hide-phone">{span(r.from, r.to)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!hits.length && <div className="muted pad">Kein Gegner passt zur Suche.</div>}
      </div>
    </div>
  );
}

// ---------- The dossier of one player ----------

function PlayerDossier({ name }: { name: string }) {
  const { games, settings } = useStore();
  const d = useMemo(() => dossier(games, name, myNames().map(nameKey)), [games, name, settings.me]);
  const [panel, setPanel] = useState<'info' | 'prep'>('info');
  const [merging, setMerging] = useState(false);
  // The name filter of the database takes alternatives separated by semicolons, so a drill-down keeps
  // every spelling of the name – otherwise the games written differently drop out.
  const filterName = d.spellings.join('; ') || d.name;
  // Once the two have met, the dossier reads everything from the owner's side.
  const vs = d.vs;

  const head = (
    <div className="toolbar">
      <button className="btn small" onClick={() => setPlayer(null)}>‹ Alle Gegner</button>
      <h1 className="ellip"><TitleBadge t={d.title} />{d.name}</h1>
      <span className="grow" />
      <PoolSwitch />
      {d.games.length > 0 && !d.own && (
        <button className="btn" onClick={() => setMerging(true)} title="Andere Schreibweisen dieses Spielers mit diesem Namen vereinen">Zusammenführen …</button>
      )}
      {merging && <MergeNames start={d.name} onClose={() => setMerging(false)} />}
      {d.games.length > 0 && (
        <button className="btn" onClick={() => drill({ white: filterName, ignoreColors: true, ...(d.vs ? { black: settings.me } : {}) })}>
          {d.vs ? 'Unsere Partien in der Datenbank' : 'In der Datenbank zeigen'}
        </button>
      )}
    </div>
  );

  if (!d.games.length) return (
    <div className="view">
      {head}
      <p className="muted pad">Keine Partien von {d.name} in dieser Datenbank – vielleicht liegen sie in der anderen Hälfte (OTB / Online).</p>
    </div>
  );

  const sub = d.spellings.slice(1);

  return (
    <div className="view stats players">
      {head}
      <div className="player-meta muted small">
        {vs ? `${nGames(vs.games.length)} gegen dich` : nGames(d.games.length)}
        {vs ? ` · ${d.games.length} in der Datenbank` : d.open ? ` · ${d.open} laufend` : ''}
        {span(vs ? vs.from : d.from, vs ? vs.to : d.to) ? ` · ${span(vs ? vs.from : d.from, vs ? vs.to : d.to)}` : ''}
        {!vs && d.events.length ? ` · ${d.events.length} ${d.events.length === 1 ? 'Turnier' : 'Turniere'}` : ''}
        {sub.length ? ` · auch geschrieben als ${sub.join(', ')}` : ''}
      </div>

      {/* Everything here is read from the owner's side as soon as the two have met: the opponent's own
          record is only shown for a player the owner has never faced. */}
      <div className="kpis">
        {vs ? (
          <>
            <div className="kpi" title={`Dein Score gegen ${d.name}`}>
              <small>Meine Bilanz</small><b>{vs.t.n ? scoreOf(vs.t) + ' %' : '–'}</b>
              <WdlBar w={vs.t.w} d={vs.t.d} b={vs.t.l} />
            </div>
            <div className="kpi"><small>Ich mit Weiß</small><b>{vs.white.n ? scoreOf(vs.white) + ' %' : '–'}</b>
              <span className="muted small">{vs.white.n ? `+${vs.white.w} =${vs.white.d} −${vs.white.l}` : 'keine Partien'}</span></div>
            <div className="kpi"><small>Ich mit Schwarz</small><b>{vs.black.n ? scoreOf(vs.black) + ' %' : '–'}</b>
              <span className="muted small">{vs.black.n ? `+${vs.black.w} =${vs.black.d} −${vs.black.l}` : 'keine Partien'}</span></div>
          </>
        ) : (
          <>
            <div className="kpi"><small>Bilanz</small><b>{scoreOf(d.total)} %</b><WdlBar w={d.total.w} d={d.total.d} b={d.total.l} /></div>
            <div className="kpi"><small>Mit Weiß</small><b>{d.white.n ? scoreOf(d.white) + ' %' : '–'}</b>
              <span className="muted small">{d.white.n ? `+${d.white.w} =${d.white.d} −${d.white.l}` : 'keine Partien'}</span></div>
            <div className="kpi"><small>Mit Schwarz</small><b>{d.black.n ? scoreOf(d.black) + ' %' : '–'}</b>
              <span className="muted small">{d.black.n ? `+${d.black.w} =${d.black.d} −${d.black.l}` : 'keine Partien'}</span></div>
          </>
        )}
        {d.eloMax > 0 && (
          <div className="kpi"><small>Elo {vs ? 'des Gegners' : 'höchste'}</small><b>{d.eloMax}</b>
            <span className="muted small">{d.eloLast ? `zuletzt ${d.eloLast}` : ''}</span></div>
        )}
        {d.acc != null && (
          <div className="kpi" title={d.own ? '' : `Genauigkeit von ${d.name} in den analysierten Partien`}>
            <small>⌀ Genauigkeit {vs ? 'des Gegners' : ''}</small><b>{d.acc.toFixed(1)} %</b>
            <span className="muted small">aus {d.accN} {d.accN === 1 ? 'Report' : 'Reports'}{d.errPerGame != null ? ` · ${d.errPerGame.toFixed(1)} Fehler/Partie` : ''}</span></div>
        )}
      </div>
      {!vs && !d.own && (
        <div className="muted small player-meta">Gegen dich hat {d.name} noch nicht gespielt – die Zahlen sind seine eigenen.</div>
      )}

      {!d.own && (
        <div className="seg prep-switch">
          <button className={panel === 'info' ? 'on' : ''} onClick={() => setPanel('info')}>Überblick</button>
          <button className={panel === 'prep' ? 'on' : ''} onClick={() => setPanel('prep')}>Vorbereitung</button>
        </div>
      )}

      {panel === 'prep' && !d.own
        ? <Preparation d={d} filterName={filterName} />
        : <Overview d={d} filterName={filterName} me={settings.me} />}
    </div>
  );
}

/**
 * The dossier's first panel. As soon as the owner has faced this player it shows those encounters
 * from the owner's side – score, colours, openings, tournaments, years and the games themselves.
 * For a player the owner has never met it falls back to that player's own numbers.
 */
function Overview({ d, filterName, me }: { d: Dossier; filterName: string; me: string }) {
  const [limit, setLimit] = useState(PAGE);
  const vs = d.vs;
  const list = vs ? vs.games : d.games;
  const events = vs ? vs.events : d.events;
  const byYear = vs ? vs.byYear : d.byYear;
  /** A drill-down that keeps both names, so only the encounters come up. */
  const ours = (p: Partial<Filter>) => drill(vs ? { white: me, black: filterName, ignoreColors: true, ...p } : p);
  return (
    <>
      {d.curve.length > 2 && (
        <div className="card pad"><h3>Elo-Verlauf{d.own ? '' : ` von ${d.name}`}</h3><RatingChart pts={d.curve} /></div>
      )}

      <div className="grid2">
        {vs ? (
          <>
            <OpeningTable title="Meine Eröffnungen mit Weiß" rows={vs.opW}
              onPick={op => drill({ white: me, black: filterName, ignoreColors: false, opening: op })} />
            <OpeningTable title="Meine Eröffnungen mit Schwarz" rows={vs.opB}
              onPick={op => drill({ white: filterName, black: me, ignoreColors: false, opening: op })} />
          </>
        ) : (
          <>
            <OpeningTable title="Eröffnungen mit Weiß" rows={d.opW} onPick={op => drill({ white: filterName, ignoreColors: false, opening: op })} />
            <OpeningTable title="Eröffnungen mit Schwarz" rows={d.opB} onPick={op => drill({ black: filterName, ignoreColors: false, opening: op })} />
          </>
        )}
      </div>

      <div className="grid2">
        {events.length > 0 && (
          <div className="card pad">
            <h3>{vs ? 'Gemeinsame Turniere' : 'Turniere'}</h3>
            <table className="exp-table">
              <tbody>
                {events.map(e => (
                  <tr key={e.key} onClick={() => ours({ q: e.name, white: filterName, ignoreColors: true })}>
                    <td className="ellip">{e.name}</td><td className="num">{e.last.slice(0, 4).replace('????', '')}</td>
                    <td className="num">{e.t.n}</td><td><WdlBar w={e.t.w} d={e.t.d} b={e.t.l} /></td>
                    <td className="num">{scoreOf(e.t)} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {byYear.length > 1 && (
          <div className="card pad">
            <h3>Nach Jahr</h3>
            <table className="exp-table">
              <tbody>
                {byYear.map(y => (
                  <tr key={y.year} onClick={() => ours({ white: filterName, ignoreColors: true, yearFrom: String(y.year), yearTo: String(y.year) })}>
                    <td>{y.year}</td><td className="num">{y.t.n}</td><td><WdlBar w={y.t.w} d={y.t.d} b={y.t.l} /></td>
                    <td className="num">{scoreOf(y.t)} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <div className="exp-sub player-games-head" style={{ borderTop: 0 }}>
          <span>{vs ? 'Partien gegen mich' : 'Partien'} <span className="muted">{list.length}</span></span>
        </div>
        <div className="exp-games">
          {list.slice(0, limit).map(g => <GameRow key={g.id} g={g} subject={d.key} mine={!!vs} name={d.name} />)}
        </div>
        {list.length > limit && (
          <div className="pad"><button className="btn small" onClick={() => setLimit(limit + 4 * PAGE)}>Weitere {Math.min(4 * PAGE, list.length - limit)} anzeigen</button></div>
        )}
      </div>
    </>
  );
}

/**
 * Preparing against this player: the lines they play with either colour, laid over the owner's
 * repertoire. A line the repertoire has no answer to is a gap – with the move the owner played in
 * that position before, ready to be taken over.
 */
function Preparation({ d, filterName }: { d: Dossier; filterName: string }) {
  const { games, settings } = useStore();
  const [min, setMin] = useState(1);
  const { list, loading } = useRepertoires();
  // Every repertoire of a colour counts as one here, and by position: an answer in any of them, under
  // any move order, is an answer.
  const idx = useMemo(() => {
    const of = (s: Side) => repIndex(list.filter(e => e.side === s).map(e => e.game?.root).filter((r): r is Node => !!r));
    return { w: of('w'), b: of('b') };
  }, [list]);
  const mine = useMemo(() => ({ w: ownStats(games, 'w'), b: ownStats(games, 'b') }), [games, settings.me, indexState.version]);
  const prep = useMemo(() => [
    prepare({ games: d.games, key: d.key, side: 'w', rep: idx.b, mine: mine.b, min }),
    prepare({ games: d.games, key: d.key, side: 'b', rep: idx.w, mine: mine.w, min }),
  ], [d, idx, mine, min, indexState.version]);

  if (loading) return <div className="muted pad">Lade Repertoire …</div>;
  return (
    <>
      <div className="row prep-bar">
        <span className="muted small">
          Was {d.name} spielt, gegen dein Repertoire gehalten – Zugumstellungen eingerechnet.
          {indexState.building && <> Stellungsindex wird noch aufgebaut ({indexState.done}/{indexState.total}) …</>}
        </span>
        <span className="grow" />
        <select value={min} onChange={e => setMin(+e.target.value)} title="Mindestens so oft gespielt">
          {[1, 2, 3, 5].map(n => <option key={n} value={n}>ab {n} {n === 1 ? 'Partie' : 'Partien'}</option>)}
        </select>
      </div>
      <div className="grid2">
        {prep.filter(p => p.total > 0).map(p => <PrepBlock key={p.side} p={p} d={d} filterName={filterName} />)}
      </div>
    </>
  );
}

function PrepBlock({ p, d, filterName }: { p: PrepSide; d: Dossier; filterName: string }) {
  const repSide: Side = p.side === 'w' ? 'b' : 'w';
  const [covered, setCovered] = useState(false);
  // Which repertoire the line goes into, asked for as soon as this colour has more than one.
  const [pick, setPick] = useState<{ lines: string[][]; board?: string[] } | null>(null);

  const run = async (id: number, lines: string[][], board?: string[]) => {
    const n = await addLines(id, lines);
    if (board) { openGame(id, undefined, board); return; }
    toast(n ? `${n} ${n === 1 ? 'Zug' : 'Züge'} ins Repertoire übernommen.` : 'Diese Züge stehen schon im Repertoire.');
  };
  const take = async (lines: string[][], board?: string[]) => {
    const id = await targetRep(repSide);
    if (id == null) setPick({ lines, board });
    else await run(id, lines, board);
  };
  const add = (lines: string[][]) => take(lines);
  const atBoard = (sans: string[]) => take([sans], sans);

  const row = (l: PrepLine, key: string, gap: boolean) => {
    // The line up to its last move stays muted, the move itself carries it; a Black move needs no
    // number of its own here, the move before it already shows one.
    const last = l.sans.length - 1;
    const text = last % 2 === 1 ? l.sans[last] : lineText(l.sans, last);
    return (
      <div key={key} className="rep-line">
        <span className="ellip link" title={`${lineText(l.sans)} – Partien zeigen`}
          onClick={() => drill({ white: filterName, ignoreColors: true, moves: l.sans.join(' ') })}>
          {last > 0 && <span className="muted">{lineText(l.sans.slice(0, last))} </span>}
          {gap ? <b>{text}</b> : <span className="muted">{text}</span>}
          {l.untested && <span className="muted small"> · kam so nicht vor</span>}
        </span>
        <span className="num muted">{l.games}×</span>
        {gap && (l.usual
          ? <button className="btn small" title={`Deinen häufigsten Zug ${l.usual} ins Repertoire übernehmen`} onClick={() => add([[...l.sans, l.usual!]])}>+ {l.usual}</button>
          : <button className="btn small" title="Variante ins Repertoire legen und am Brett öffnen" onClick={() => atBoard(l.sans)}>Am Brett</button>)}
      </div>
    );
  };

  return (
    <div className="card">
      <div className="exp-sub prep-head" style={{ borderTop: 0 }}>
        <span className="ellip"><b>{d.name} mit {sideName(p.side)}</b> <span className="muted">· {nGames(p.total)}</span></span>
        <span className="grow" />
        <span className={p.gaps.length ? 'strong' : 'muted'}>
          {p.noRep ? 'kein Repertoire' : p.unmet ? '' : p.gaps.length ? `${p.gapGames}× ohne Antwort` : 'abgedeckt'}
        </span>
      </div>
      {p.noRep && (
        <div className="muted pad">
          Du hast noch kein {sideName(repSide)}-Repertoire. <span className="link" onClick={() => setView('repertoire')}>Jetzt anlegen</span> – hier steht, worauf es antworten muss.
        </div>
      )}
      {p.unmet && (
        <div className="muted pad">Keine Partie von {d.name} mit {sideName(p.side)} beginnt mit deinem Repertoirezug – nichts zu vergleichen.</div>
      )}
      {pick && (
        <RepPick side={repSide} lead={`${lineText(pick.lines[0])} – in welches deiner ${sideName(repSide)}-Repertoires?`}
          onPick={id => { const x = pick; setPick(null); run(id, x.lines, x.board); }} onClose={() => setPick(null)} />
      )}
      {p.gaps.map((l, i) => row(l, 'g' + i, true))}
      {!p.gaps.length && !p.noRep && !p.unmet && (
        <div className="muted pad">Dein {sideName(repSide)}-Repertoire antwortet auf alles, was {d.name} mit {sideName(p.side)} gespielt hat.</div>
      )}
      {p.covered.length > 0 && (
        <>
          <div className="exp-sub link" onClick={() => setCovered(!covered)}>{covered ? '▾' : '▸'} Abgedeckte Varianten ({p.covered.length})</div>
          {covered && p.covered.map((l, i) => row(l, 'c' + i, false))}
        </>
      )}
    </div>
  );
}

function OpeningTable({ title, rows, onPick }: { title: string; rows: { name: string; t: Tally }[]; onPick: (op: string) => void }) {
  return (
    <div className="card pad">
      <h3>{title}</h3>
      <table className="exp-table">
        <thead><tr><th>Eröffnung</th><th className="num">Partien</th><th>Sieg / Remis / Niederlage</th><th className="num">Score</th></tr></thead>
        <tbody>
          {rows.slice(0, OPENINGS).map(r => (
            <tr key={r.name} onClick={() => onPick(r.name === 'Unbekannt' ? '' : r.name)}>
              <td className="ellip">{r.name}</td><td className="num">{r.t.n}</td>
              <td><WdlBar w={r.t.w} d={r.t.d} b={r.t.l} /></td><td className="num">{scoreOf(r.t)} %</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="muted">Keine Partien.</div>}
    </div>
  );
}

/**
 * One game of the dossier. The result is coloured from the point of view the list is read with:
 * the player's own in their game list, the owner's in the direct record.
 */
function GameRow({ g, subject, mine, name }: { g: GameMeta; subject: string; mine: boolean; name: string }) {
  const white = nameKey(g.white) === subject;
  const forWhite = mine ? !white : white; // whose result the colour stands for
  const res = g.result === '*' ? null : g.result === '1/2-1/2' ? 'draw' : (g.result === '1-0') === forWhite ? 'win' : 'loss';
  const elo = (n: number) => (n ? <span className="muted"> ({n})</span> : null);
  return (
    <div className="exp-game" onClick={() => openGame(g.id!)} title="Partie am Analysebrett öffnen">
      <span className="ellip">
        {<TitleBadge t={g.whiteTitle} />}{white ? <b>{g.white}</b> : g.white}{elo(g.whiteElo)} – {<TitleBadge t={g.blackTitle} />}{white ? g.black : <b>{g.black}</b>}{elo(g.blackElo)}
        <span className="muted"> · <span className="eco">{g.eco}</span>{g.opening}</span>
      </span>
      <span className="muted">
        <span className={res ? `res mine ${res}` : 'res'} title={res ? (mine ? 'Ergebnis aus deiner Sicht' : `Ergebnis aus Sicht von ${name}`) : 'läuft noch'}>{resultLabel(g.result)}</span>
        {' · '}{shortDate(g.date)}
      </span>
    </div>
  );
}
