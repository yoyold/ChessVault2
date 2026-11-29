import { useEffect, useState } from 'react';
import { openPgn, toast } from '../lib/store';
import { findOpening } from '../lib/openings';
import { cachedMasters, fetchMasterPgn, fetchMasters, MasterData, MasterGame, MAX_PLIES } from '../lib/masters';
import { WdlBar } from './ui';
import { nGames, resultLabel } from '../lib/filter';

/**
 * Opening tree from the Lichess masters database. It lives in its own tab so that these games stay
 * apart from the user's own ones in the Eröffnungsbaum – neither side is ever counted into the other.
 */
export function MasterExplorer({ fen, sans, standard, onPlay }: { fen: string; sans: string[]; standard: boolean; onPlay: (san: string) => void }) {
  const [data, setData] = useState<MasterData | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(''); // id of the master game being fetched
  const [retry, setRetry] = useState(0);
  const deep = sans.length >= MAX_PLIES;
  const off = !standard || deep;

  useEffect(() => {
    if (off) { setData(null); setErr(''); setBusy(false); return; }
    const hit = cachedMasters(fen);
    if (hit) { setData(hit); setErr(''); setBusy(false); return; }
    const ctl = new AbortController();
    setData(null);
    setErr('');
    setBusy(true);
    // debounced, so clicking quickly through a line does not spend a request per position
    const timer = setTimeout(() => {
      fetchMasters(fen, ctl.signal)
        .then(d => { setData(d); setBusy(false); })
        .catch(e => {
          if (ctl.signal.aborted) return;
          setErr(e instanceof Error ? e.message : 'Meisterdatenbank nicht erreichbar.');
          setBusy(false);
        });
    }, 250);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [fen, off, retry]);

  const open = async (g: MasterGame) => {
    if (opening) return;
    setOpening(g.id);
    try { await openPgn(await fetchMasterPgn(g.id)); }
    catch (e) { toast(e instanceof Error ? e.message : 'Meisterpartie nicht erreichbar.', 'err'); }
    finally { setOpening(''); }
  };

  const op = standard ? findOpening(sans) : null;
  return (
    <div className="explorer">
      <div className="exp-head">
        <strong>{op ? `${op.eco} · ${op.name}` : standard && !sans.length ? 'Grundstellung' : 'Stellung'}</strong>
        <span className="muted">
          {!standard ? 'Die Meisterdatenbank enthält nur Standardschach.'
            : deep ? `Die Meisterdatenbank reicht ${MAX_PLIES} Halbzüge tief.`
            : busy ? 'Lade Meisterpartien …'
            : data ? `${nGames(data.total)} in der Meisterdatenbank` : ''}
        </span>
        {err && (
          <span className="exp-err">
            {err} <span className="link" onClick={() => setRetry(retry + 1)}>Nochmal versuchen</span>
          </span>
        )}
        <span className="muted small">Quelle: Lichess – Turnierpartien von Spielern ab 2200 Elo</span>
      </div>
      {data && (data.moves.length ? (
        <table className="exp-table">
          <thead><tr><th>Zug</th><th className="num">Partien</th><th>Weiß / Remis / Schwarz</th><th className="num">⌀ Elo</th></tr></thead>
          <tbody>
            {data.moves.map(m => (
              <tr key={m.uci} onClick={() => onPlay(m.san)} title={m.opening ? `${m.eco} · ${m.opening}` : undefined}>
                <td className="san">{m.san}</td>
                <td className="num">{m.n.toLocaleString('de')}</td>
                <td><WdlBar w={m.w} d={m.d} b={m.b} /></td>
                <td className="num">{m.elo || '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <div className="muted pad">Keine Meisterpartien mit dieser Stellung.</div>)}
      {!!data?.games.length && <div className="exp-sub">Meisterpartien mit dieser Stellung</div>}
      <div className="exp-games">
        {data?.games.map(g => (
          <div key={g.id} className="exp-game" onClick={() => open(g)} title="Partie auf dem Brett ansehen">
            <span className="ellip">{g.white} {g.whiteElo ? `(${g.whiteElo})` : ''} – {g.black} {g.blackElo ? `(${g.blackElo})` : ''}</span>
            <span className="muted">{opening === g.id ? 'Lade …' : `${resultLabel(g.result)} · ${g.year || '?'}`}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
