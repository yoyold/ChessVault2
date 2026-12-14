import { useEffect, useState } from 'react';
import { openPgn, setSettings, setView, toast, useStore } from '../lib/store';
import { findOpening } from '../lib/openings';
import {
  cachedLichess, cachedMasters, fetchLichessDb, fetchMasterPgn, fetchMasters, getLichessToken, MasterData, MasterGame, MAX_PLIES, RATINGS, SPEEDS,
} from '../lib/masters';
import { WdlBar } from './ui';
import { nGames, resultLabel } from '../lib/filter';

const SPEED_LABEL: Record<string, string> = {
  ultraBullet: 'UltraBullet', bullet: 'Bullet', blitz: 'Blitz', rapid: 'Schnellschach', classical: 'Klassisch', correspondence: 'Fernschach',
};

/** A row of toggle chips; an empty choice stands for all of them. */
function Chips<T extends string | number>({ all, on, label, set }: { all: readonly T[]; on: T[]; label: (v: T) => string; set: (v: T[]) => void }) {
  return (
    <div className="chips">
      {all.map(v => (
        <button
          key={v} className={'chip' + (on.includes(v) ? ' on' : '')}
          onClick={() => set(on.includes(v) ? on.filter(x => x !== v) : [...on, v])}
        >{label(v)}</button>
      ))}
    </div>
  );
}

/**
 * Opening tree from Lichess: the masters database or the games played on lichess.org. It lives in its
 * own tab so that these games stay apart from the user's own ones in the Eröffnungsbaum – neither side
 * is ever counted into the other.
 */
export function MasterExplorer({ fen, fens, standard, onPlay }: { fen: string; fens: string[]; standard: boolean; onPlay: (san: string) => void }) {
  const { settings } = useStore();
  const src = settings.explorerSrc;
  const masters = src === 'masters';
  const q = { speeds: settings.lxSpeeds, ratings: settings.lxRatings };
  const qKey = q.speeds.join() + '|' + q.ratings.join();
  const noToken = !masters && !getLichessToken();
  const [data, setData] = useState<MasterData | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(''); // id of the master game being fetched
  const [retry, setRetry] = useState(0);
  // Only the masters database stops at a fixed depth.
  const deep = masters && fens.length >= MAX_PLIES;
  const off = !standard || deep || noToken;

  useEffect(() => {
    if (off) { setData(null); setErr(''); setBusy(false); return; }
    const hit = masters ? cachedMasters(fen) : cachedLichess(fen, q);
    if (hit) { setData(hit); setErr(''); setBusy(false); return; }
    const ctl = new AbortController();
    setData(null);
    setErr('');
    setBusy(true);
    // debounced, so clicking quickly through a line does not spend a request per position
    const timer = setTimeout(() => {
      (masters ? fetchMasters(fen, ctl.signal) : fetchLichessDb(fen, q, ctl.signal))
        .then(d => { setData(d); setBusy(false); })
        .catch(e => {
          if (ctl.signal.aborted) return;
          setErr(e instanceof Error ? e.message : 'Lichess nicht erreichbar.');
          setBusy(false);
        });
    }, 250);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [fen, off, retry, src, qKey]);

  const open = async (g: MasterGame) => {
    if (opening) return;
    setOpening(g.id);
    try { await openPgn(await fetchMasterPgn(g.id)); }
    catch (e) { toast(e instanceof Error ? e.message : 'Partie nicht erreichbar.', 'err'); }
    finally { setOpening(''); }
  };

  const op = standard ? findOpening(fens) : null;
  return (
    <div className="explorer">
      <div className="exp-src">
        <div className="seg">
          <button className={masters ? 'on' : ''} onClick={() => setSettings({ explorerSrc: 'masters' })}>Meister</button>
          <button className={!masters ? 'on' : ''} onClick={() => setSettings({ explorerSrc: 'lichess' })}>Lichess-Partien</button>
        </div>
        {!masters && <>
          <Chips all={SPEEDS} on={settings.lxSpeeds} label={v => SPEED_LABEL[v]} set={v => setSettings({ lxSpeeds: v })} />
          <Chips all={RATINGS} on={settings.lxRatings} label={v => String(v)} set={v => setSettings({ lxRatings: v })} />
        </>}
      </div>
      {noToken && (
        <div className="pad muted">
          Die Lichess-Datenbank beantwortet Anfragen nur mit einem Lichess-Zugriffstoken.{' '}
          <span className="link" onClick={() => setView('settings')}>In den Einstellungen eintragen</span>
        </div>
      )}
      <div className="exp-head">
        <strong>{op ? `${op.eco} · ${op.name}` : standard && !fens.length ? 'Grundstellung' : 'Stellung'}</strong>
        <span className="muted">
          {!standard ? `Die ${masters ? 'Meisterdatenbank' : 'Lichess-Datenbank'} enthält hier nur Standardschach.`
            : deep ? `Die Meisterdatenbank reicht ${MAX_PLIES} Halbzüge tief.`
            : busy ? (masters ? 'Lade Meisterpartien …' : 'Lade Lichess-Partien …')
            : data ? `${nGames(data.total)} in der ${masters ? 'Meisterdatenbank' : 'Lichess-Datenbank'}` : ''}
        </span>
        {err && (
          <span className="exp-err">
            {err} <span className="link" onClick={() => setRetry(retry + 1)}>Nochmal versuchen</span>
          </span>
        )}
        <span className="muted small">{masters ? 'Quelle: Lichess – Turnierpartien von Spielern ab 2200 Elo'
          : 'Quelle: Lichess – auf lichess.org gespielte Partien; ohne Auswahl zählen alle Tempi bzw. Wertungen'}</span>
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
      ) : <div className="muted pad">Keine {masters ? 'Meisterpartien' : 'Lichess-Partien'} mit dieser Stellung.</div>)}
      {!!data?.games.length && <div className="exp-sub">{masters ? 'Meisterpartien' : 'Top-Partien von Lichess'} mit dieser Stellung</div>}
      <div className="exp-games">
        {data?.games.map(g => (
          <div key={g.id} className="exp-game" onClick={() => open(g)} title="Partie auf dem Brett ansehen">
            <span className="ellip">{g.white} {g.whiteElo ? `(${g.whiteElo})` : ''} – {g.black} {g.blackElo ? `(${g.blackElo})` : ''}</span>
            <span className="muted">{opening === g.id ? 'Lade …' : `${resultLabel(g.result)} · ${g.speed ? SPEED_LABEL[g.speed] ?? g.speed : ''}${g.speed ? ' · ' : ''}${g.year || '?'}`}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
