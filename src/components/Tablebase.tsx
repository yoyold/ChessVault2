import { useEffect, useState } from 'react';
import { MAX_MEN, TbResult, cachedTablebase, categoryLabel, fetchTablebase, menOf, moveOutcome } from '../lib/tablebase';

/** Distance to mate comes in plies and is counted from the side that answers. */
const mateIn = (dtm: number) => Math.ceil(Math.abs(dtm) / 2);

const OUTCOME: Record<string, string> = { win: 'Gewinn', draw: 'Remis', loss: 'Verlust', unknown: '?' };

/**
 * Perfect play in the endgame: the Syzygy verdict for the position on the board and for every legal
 * move out of it. The tab only appears with at most seven men, which is as far as the tablebase goes.
 */
export function Tablebase({ fen, onPlay }: { fen: string; onPlay: (san: string) => void }) {
  const [data, setData] = useState<TbResult | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const men = menOf(fen);
  const off = men > MAX_MEN;

  useEffect(() => {
    if (off) { setData(null); setErr(''); setBusy(false); return; }
    const hit = cachedTablebase(fen);
    if (hit) { setData(hit); setErr(''); setBusy(false); return; }
    const ctl = new AbortController();
    setData(null);
    setErr('');
    setBusy(true);
    // debounced like the opening tree: stepping quickly through a line must not spend a request per move
    const timer = setTimeout(() => {
      fetchTablebase(fen, ctl.signal)
        .then(d => { setData(d); setBusy(false); })
        .catch(e => {
          if (ctl.signal.aborted) return;
          setErr(e instanceof Error ? e.message : 'Tablebase nicht erreichbar.');
          setBusy(false);
        });
    }, 250);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [fen, off, retry]);

  const white = fen.split(' ')[1] !== 'b';
  const turnName = white ? 'Weiß' : 'Schwarz';
  const known = data && (data.category !== 'unknown' || data.moves.length > 0);
  const over = data && (data.checkmate || data.stalemate);

  return (
    <div className="explorer tb">
      <div className="exp-head">
        <strong>
          {off ? `${men} Steine auf dem Brett` : busy ? 'Frage die Tablebase …'
            : data ? (data.checkmate ? `Matt – ${turnName} hat verloren`
              : data.stalemate ? 'Patt – Remis'
              : data.insufficient ? 'Unzureichendes Material – Remis'
              : known ? `${turnName} am Zug: ${categoryLabel(data.category)}`
              : 'Diese Stellung steht nicht in der Tablebase')
            : 'Endspiel'}
        </strong>
        <span className="muted">
          {off ? `Die Tablebase kennt Stellungen mit höchstens ${MAX_MEN} Steinen.`
            : data && known && !over ? [
              data.dtm != null && data.dtm !== 0 ? `Matt in ${mateIn(data.dtm)} Zügen` : '',
              data.dtz != null && data.dtz !== 0 ? `${Math.abs(data.dtz)} Halbzüge bis zum Schlag- oder Bauernzug` : '',
            ].filter(Boolean).join(' · ') : ''}
        </span>
        {err && (
          <span className="exp-err">
            {err} <span className="link" onClick={() => setRetry(retry + 1)}>Nochmal versuchen</span>
          </span>
        )}
        <span className="muted small">Quelle: Lichess – Syzygy-Tablebase, fehlerfreies Endspiel bis {MAX_MEN} Steine</span>
      </div>
      {data && !!data.moves.length && (
        <table className="exp-table">
          <thead>
            <tr>
              <th>Zug</th><th>Ergebnis</th>
              <th className="num">Matt in</th>
              <th className="num" title="Halbzüge bis zum nächsten Schlag- oder Bauernzug – der Zähler der 50-Züge-Regel">DTZ</th>
            </tr>
          </thead>
          <tbody>
            {data.moves.map(m => {
              const o = moveOutcome(m.category);
              return (
                <tr key={m.uci} onClick={() => onPlay(m.san)} title="Klicken, um den Zug auszuführen">
                  <td className="san">{m.san}</td>
                  <td><span className={'tb-chip ' + o}>{m.checkmate ? 'Matt' : m.stalemate ? 'Patt' : OUTCOME[o]}</span></td>
                  <td className="num">{m.checkmate ? '0' : m.dtm != null && m.dtm !== 0 ? mateIn(m.dtm) : '–'}</td>
                  <td className="num">{m.dtz != null ? Math.abs(m.dtz) : '–'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {data && !data.moves.length && !over && (
        <div className="muted pad">{known ? 'Keine Züge.' : 'Mit Rochaderechten kennt die Tablebase die Stellung nicht – im Endspiel sind sie meist ohnehin verfallen.'}</div>
      )}
    </div>
  );
}
