import { useEffect, useMemo, useState } from 'react';
import { Modal, TitleBadge, WdlBar } from './ui';
import { emptyFilter, myNames, openGame, setFilter, setPlayer, setView, useStore } from '../lib/store';
import { findOpening } from '../lib/openings';
import { indexState, posKey } from '../lib/posindex';
import { nGames, resultLabel } from '../lib/filter';
import { openingReport, scoreOf, Tally } from '../lib/openingreport';
import { loadReps, repName, sideName } from '../lib/repertoire';
import { Node, stripSan } from '../lib/tree';

/** "12. Nf3" / "12… Nf6" for a move played at the given ply (0 = White's first move). */
const moveLabel = (ply: number, san: string, first: boolean) =>
  (ply % 2 === 0 ? `${ply / 2 + 1}. ` : first ? `${(ply - 1) / 2 + 1}… ` : '') + san;

const pct = (t: Tally, side: 'w' | 'b') => Math.round(scoreOf(t, side));

/** The moves the repertoire holds for a position, whatever move order led to it. */
function repMoves(root: Node, fen: string): string[] {
  const key = posKey(fen);
  const stack = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (posKey(n.fen) === key) return n.children.map(c => stripSan(c.san));
    stack.push(...n.children);
  }
  return [];
}

/**
 * Opening report for the position on the board, out of the owner's own database: how it fares, how it
 * continues, who plays it and how it has been doing over the years. The games are found through the
 * position index, so a transposition counts like any other game.
 */
export function OpeningReport({ fen, fens, standard, onClose, onLine }: {
  fen: string; fens: string[]; standard: boolean;
  onClose: () => void; onLine: (sans: string[]) => void;
}) {
  // The move numbers come from the position itself, so a game set up from a FEN counts correctly.
  const ply = (parseInt(fen.split(' ')[5] || '1', 10) - 1) * 2 + (fen.split(' ')[1] === 'b' ? 1 : 0);
  const { games } = useStore();
  const rep = useMemo(() => openingReport(games, fen, myNames()), [games, fen, indexState.version]);
  // The repertoires of the side to move are the ones that answer here; they are read from their PGN.
  const [repLine, setRepLine] = useState<{ exists: boolean; several: boolean; hits: { name: string; moves: string[] }[] } | null>(null);
  useEffect(() => {
    let alive = true;
    loadReps(rep.turn).then(list => {
      if (!alive) return;
      const hits = list.map(r => ({ name: repName(r.meta), moves: repMoves(r.game.root, fen) })).filter(h => h.moves.length);
      setRepLine({ exists: list.length > 0, several: list.length > 1, hits });
    });
    return () => { alive = false; };
  }, [fen, rep.turn]);
  const inRep = (san: string) => !!repLine?.hits.some(h => h.moves.includes(san));

  const op = standard ? findOpening(fens) : null;
  const side = rep.turn;
  const turnName = sideName(side);
  const open = (id: number, at: number) => { openGame(id, at); onClose(); };
  const toDb = () => { setFilter({ ...emptyFilter(), fen }); setView('db'); onClose(); };
  const playLine = (upTo: number) => { onLine(rep.main.slice(0, upTo + 1).map(s => s.san)); onClose(); };

  const dbScore = pct(rep.t, side);
  const years = rep.years.slice(-12).reverse();

  return (
    <Modal title="Eröffnungsreport" onClose={onClose} wide>
      <div className="orep">
        <div className="orep-head">
          <h3>{op ? `${op.eco} · ${op.name}` : standard && !fens.length ? 'Grundstellung' : 'Stellung auf dem Brett'}</h3>
          <div className="muted">
            {rep.total
              ? [`${nGames(rep.total)} in deiner Datenbank`, rep.from && (rep.from === rep.to ? `${rep.from}` : `${rep.from}–${rep.to}`),
                 rep.elo && `⌀ Elo ${rep.elo}`, rep.plies && `⌀ ${Math.round(rep.plies / 2)} Züge lang`].filter(Boolean).join(' · ')
              : 'Keine Partie in deiner Datenbank erreicht diese Stellung.'}
          </div>
          {indexState.building && <div className="muted small">Stellungsindex wird noch aufgebaut ({indexState.done}/{indexState.total}) …</div>}
        </div>

        {!rep.total ? (
          <p className="muted">
            Importiere Partien mit dieser Eröffnung, oder sieh im Eröffnungsbaum und in der Meisterdatenbank nach,
            was dort gespielt wird.
          </p>
        ) : (
          <>
            <div className="orep-kpis">
              <div className="orep-kpi">
                <span className="muted small">Ergebnis aller Partien</span>
                <WdlBar w={rep.t.w} d={rep.t.d} b={rep.t.b} />
                <span className="small">{turnName} punktet {dbScore} %</span>
              </div>
              <div className="orep-kpi">
                <span className="muted small">Deine Bilanz hier</span>
                {rep.own ? (
                  <>
                    <WdlBar w={rep.own.t.w} d={rep.own.t.d} b={rep.own.t.b} />
                    <span className="small">
                      {nGames(rep.own.t.n)} · {pct(rep.own.t, 'w')} %
                      {rep.own.side && <> als {sideName(rep.own.side)}</>}
                      {rep.own.side === side && (
                        <span className="muted"> ({pct(rep.own.t, 'w') >= dbScore ? 'über' : 'unter'} dem Schnitt der Datenbank)</span>
                      )}
                    </span>
                  </>
                ) : <span className="small muted">Diese Stellung hattest du noch nie auf dem Brett.</span>}
              </div>
            </div>

            {rep.main.length > 0 && (
              <>
                <div className="exp-sub">Hauptvariante der Datenbank</div>
                <div className="orep-main">
                  {rep.main.map((s, i) => (
                    <span key={i} className="orep-step" title={`${nGames(s.n)} · ${pct(s, 'w')} % für Weiß – bis hierhin aufs Brett`} onClick={() => playLine(i)}>
                      <b>{moveLabel(ply + i, s.san, i === 0)}</b>
                      <small className="muted">{s.n}</small>
                    </span>
                  ))}
                </div>
              </>
            )}

            {rep.moves.length > 0 && (
              <>
                <div className="exp-sub">Züge in dieser Stellung</div>
                <table className="exp-table">
                  <thead>
                    <tr><th>Zug</th><th className="num">Partien</th><th>Weiß / Remis / Schwarz</th><th className="num">{turnName}</th><th className="num hide-phone">⌀ Elo</th></tr>
                  </thead>
                  <tbody>
                    {rep.moves.slice(0, 10).map(m => (
                      <tr key={m.san} onClick={() => { onLine([m.san]); onClose(); }} title="Zug aufs Brett">
                        <td className="san">
                          {m.san}
                          {inRep(m.san) && <span className="orep-tag" title={`Steht in deinem ${turnName}-Repertoire`}>Rep</span>}
                          {rep.best?.san === m.san && <span className="orep-tag good" title={`Bestes Ergebnis für ${turnName}`}>Top</span>}
                        </td>
                        <td className="num">{m.n.toLocaleString('de')}</td>
                        <td><WdlBar w={m.w} d={m.d} b={m.b} /></td>
                        <td className="num">{m.w + m.d + m.b ? `${pct(m, side)} %` : '–'}</td>
                        <td className="num hide-phone">{m.elo || '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            <div className="orep-notes">
              {rep.best && (
                <div>
                  <b>Erfolgreichster Zug:</b> {rep.best.san} – {pct(rep.best, side)} % für {turnName} aus {nGames(rep.best.n)}
                  {rep.moves[0] && rep.moves[0].san !== rep.best.san && <span className="muted"> (am häufigsten ist {rep.moves[0].san})</span>}
                </div>
              )}
              {repLine && (
                <div>
                  <b>Dein {turnName}-Repertoire:</b>{' '}
                  {!repLine.exists ? <span className="muted">noch nicht angelegt.</span>
                    : repLine.hits.length
                      ? <>
                          {repLine.hits.map(h => (repLine.several ? `${h.name}: ` : '') + h.moves.join(', ')).join(' · ')}
                          {rep.moves[0] && !inRep(rep.moves[0].san) && <span className="muted"> – die Datenbank spielt hier meist {rep.moves[0].san}</span>}
                        </>
                      : <span className="muted">deckt diese Stellung nicht ab.</span>}
                </div>
              )}
            </div>

            {rep.players.length > 0 && (
              <>
                <div className="exp-sub">Wer spielt das</div>
                <table className="exp-table">
                  <thead><tr><th>Spieler</th><th className="num">Partien</th><th>Bilanz</th><th className="num">Score</th></tr></thead>
                  <tbody>
                    {rep.players.map(p => (
                      <tr key={p.key} onClick={() => { setPlayer(p.name); onClose(); }} title="Dossier öffnen">
                        <td className="ellip">{p.name}{p.own && <span className="orep-tag">du</span>}</td>
                        <td className="num">{p.games}</td>
                        <td><WdlBar w={p.t.w} d={p.t.d} b={p.t.l} /></td>
                        <td className="num">{p.t.n ? `${Math.round((100 * (p.t.w + p.t.d / 2)) / p.t.n)} %` : '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {years.length > 1 && (
              <>
                <div className="exp-sub">Im Zeitverlauf</div>
                <table className="exp-table static">
                  <thead><tr><th>Jahr</th><th className="num">Partien</th><th>Weiß / Remis / Schwarz</th><th className="num">{turnName}</th></tr></thead>
                  <tbody>
                    {years.map(y => (
                      <tr key={y.year}>
                        <td>{y.year}</td>
                        <td className="num">{y.n}</td>
                        <td><WdlBar w={y.w} d={y.d} b={y.b} /></td>
                        <td className="num">{y.w + y.d + y.b ? `${pct(y, side)} %` : '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {rep.models.length > 0 && (
              <>
                <div className="exp-sub">Modellpartien</div>
                <div className="exp-games">
                  {rep.models.map(({ g, ply: at }) => (
                    <div key={g.id} className="exp-game" onClick={() => open(g.id!, at)} title="Partie ab dieser Stellung ansehen">
                      <span className="ellip"><TitleBadge t={g.whiteTitle} />{g.white} {g.whiteElo ? `(${g.whiteElo})` : ''} – <TitleBadge t={g.blackTitle} />{g.black} {g.blackElo ? `(${g.blackElo})` : ''}</span>
                      <span className="muted">{resultLabel(g.result)} · {g.year || '?'}</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {rep.own && rep.own.games.length > 0 && (
              <>
                <div className="exp-sub">Deine Partien hier</div>
                <div className="exp-games">
                  {rep.own.games.slice(0, 8).map(({ g, ply: at }) => (
                    <div key={g.id} className="exp-game" onClick={() => open(g.id!, at)} title="Partie ab dieser Stellung ansehen">
                      <span className="ellip"><TitleBadge t={g.whiteTitle} />{g.white} – <TitleBadge t={g.blackTitle} />{g.black}</span>
                      <span className="muted">{resultLabel(g.result)} · {g.year || '?'}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
      <div className="modal-foot">
        {rep.total > 0 && <button className="btn" onClick={toDb}>In der Datenbank zeigen</button>}
        <button className="btn primary" onClick={onClose}>Schließen</button>
      </div>
    </Modal>
  );
}
