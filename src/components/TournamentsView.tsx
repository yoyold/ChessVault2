import { useMemo, useState } from 'react';
import type { GameMeta } from '../lib/db';
import { mySide, openGame, setPlayer, setView, useStore } from '../lib/store';
import { eventKey } from '../lib/meta';
import { resultLabel } from '../lib/filter';
import { PoolSwitch } from './PoolSwitch';

interface Row { g: GameMeta; white: boolean; opp: string; oppElo: number; myElo: number; pts: number | null }
interface Tournament {
  key: string; name: string; site: string; first: string; last: string;
  rows: Row[]; played: number; points: number; w: number; d: number; l: number;
  avgOpp: number | null; myElo: number | null; perf: number | null; rated: number;
  delta: number | null; deltaN: number;
}

const GAP_DAYS = 240; // a pause this long always starts a new edition
const YEAR_GAP_DAYS = 100; // … a shorter one only if the calendar year changed in between
const dateKey = (d: string) => d.replace(/\?/g, '0');
const fmtDate = (d: string) => {
  const [y, m, day] = d.split('.');
  if (!y || y.includes('?')) return '';
  if (!m || m.includes('?')) return y;
  return day && !day.includes('?') ? `${day}.${m}.${y}` : `${m}.${y}`;
};
const fmtPts = (p: number) => (p % 1 ? (Math.floor(p) ? Math.floor(p) : '') + '½' : String(p));

/** Tournament performance: average opponent rating + difference derived from the score (capped at ±800, as FIDE does). */
function performance(points: number, games: number, avgOpp: number): number {
  const p = Math.min(0.99, Math.max(0.01, points / games));
  return Math.round(avgOpp + Math.max(-800, Math.min(800, -400 * Math.log10(1 / p - 1))));
}

/** Development coefficient for the rating change. Clubs mostly play under K = 20. */
const K = 20;
/** Expected score of a player rated `my` against `opp`, with FIDE's 400-point rule. */
const expected = (my: number, opp: number) => 1 / (1 + 10 ** (Math.max(-400, Math.min(400, opp - my)) / 400));
const plausible = (e: number) => e > 0 && e < 4000;

function build(games: GameMeta[], names: string[]): Tournament[] {
  const byName = new Map<string, Row[]>();
  for (const g of games) {
    const side = mySide(g, names);
    if (!side || !g.event) continue;
    const white = side === 'w';
    const pts = g.result === '*' ? null : g.result === '1/2-1/2' ? 0.5 : (g.result === '1-0') === white ? 1 : 0;
    const key = eventKey(g.event);
    const row: Row = { g, white, opp: white ? g.black : g.white, oppElo: white ? g.blackElo : g.whiteElo, myElo: white ? g.whiteElo : g.blackElo, pts };
    const list = byName.get(key);
    if (list) list.push(row); else byName.set(key, [row]);
  }
  // One name can stand for several editions ("Vereinsmeisterschaft"). Editions are told apart by time:
  // a long pause between consecutive games starts a new one (see GAP_DAYS / YEAR_GAP_DAYS). This keeps a
  // season that runs across New Year together but separates a yearly event played February to September.
  // Games without a date join the most recent edition.
  const map = new Map<string, Row[]>();
  const time = (r: Row) => Date.parse(r.g.date.replace(/\?\?/g, '01').replace(/\./g, '-'));
  for (const [name, rows] of byName) {
    const dated = rows.filter(r => !isNaN(time(r))).sort((a, b) => time(a) - time(b));
    const undated = rows.filter(r => isNaN(time(r)));
    let n = 0, prev = NaN;
    for (const r of dated) {
      const gap = (time(r) - prev) / 86400000;
      const newYear = !isNaN(prev) && new Date(prev).getFullYear() !== new Date(time(r)).getFullYear();
      if (gap > GAP_DAYS || (newYear && gap > YEAR_GAP_DAYS)) n++;
      prev = time(r);
      const k = `${name}|${n}`;
      const l = map.get(k);
      if (l) l.push(r); else map.set(k, [r]);
    }
    if (undated.length) { const k = `${name}|${n}`; map.set(k, [...(map.get(k) ?? []), ...undated]); }
  }
  const out: Tournament[] = [];
  for (const [key, rows] of map) {
    const rnd = (r: Row) => parseFloat(r.g.round) || 999;
    rows.sort((a, b) => rnd(a) - rnd(b) || dateKey(a.g.date).localeCompare(dateKey(b.g.date)) || (a.g.id ?? 0) - (b.g.id ?? 0));
    const done = rows.filter(r => r.pts !== null);
    const rated = done.filter(r => plausible(r.oppElo));
    const avgOpp = rated.length ? rated.reduce((s, r) => s + r.oppElo, 0) / rated.length : null;
    // median, and only plausible values: one mistyped rating must not distort the comparison
    const elos = rows.map(r => r.myElo).filter(plausible).sort((a, b) => a - b);
    const myElo = elos.length ? elos[Math.floor((elos.length - 1) / 2)] : null;
    const dates = rows.map(r => r.g.date).filter(d => !d.startsWith('?')).sort((a, b) => dateKey(a).localeCompare(dateKey(b)));
    // Rating change: K × Σ(result − expected score), game by game. Where a game carries no rating of my own,
    // the tournament's median stands in; games without an opponent rating cannot be counted at all.
    const scored = rated.filter(r => plausible(r.myElo) || myElo != null);
    const delta = scored.length
      ? Math.round(K * scored.reduce((s, r) => s + r.pts! - expected(plausible(r.myElo) ? r.myElo : myElo!, r.oppElo), 0))
      : null;
    out.push({
      key, name: rows[0].g.event.trim(), site: rows.find(r => r.g.site && !/lichess\.org|chess\.com/i.test(r.g.site))?.g.site ?? '',
      first: dates[0] ?? '', last: dates[dates.length - 1] ?? '',
      rows, played: done.length, points: done.reduce((s, r) => s + r.pts!, 0),
      w: done.filter(r => r.pts === 1).length, d: done.filter(r => r.pts === 0.5).length, l: done.filter(r => r.pts === 0).length,
      avgOpp: avgOpp ? Math.round(avgOpp) : null,
      myElo,
      perf: avgOpp && rated.length ? performance(rated.reduce((s, r) => s + r.pts!, 0), rated.length, avgOpp) : null,
      rated: rated.length,
      delta, deltaN: scored.length,
    });
  }
  return out.sort((a, b) => dateKey(b.last || '0').localeCompare(dateKey(a.last || '0')));
}

export function TournamentsView() {
  const { games, pool, settings } = useStore();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const names = useMemo(() => settings.me.split(';').map(s => s.trim().toLowerCase()).filter(Boolean), [settings.me]);
  const all = useMemo(() => build(games, names), [games, names]);
  const list = useMemo(() => {
    const w = q.trim().toLowerCase();
    return w ? all.filter(t => `${t.name} ${t.site} ${t.last}`.toLowerCase().includes(w)) : all;
  }, [all, q]);
  const toggle = (k: string) => { const n = new Set(open); if (n.has(k)) n.delete(k); else n.add(k); setOpen(n); };

  const tot = list.reduce((s, t) => ({ g: s.g + t.played, p: s.p + t.points }), { g: 0, p: 0 });
  const perfs = list.filter(t => t.perf != null);
  const best = perfs.length ? perfs.reduce((a, b) => (b.perf! > a.perf! ? b : a)) : null;

  return (
    <div className="view tournaments">
      <div className="toolbar">
        <h1>Turniere</h1>
        <span className="grow" />
        <div className="search" style={{ flex: '0 1 calc(260 * var(--u))' }}>
          <input value={q} placeholder="Turnier suchen" onChange={e => setQ(e.target.value)} />
        </div>
        <PoolSwitch />
      </div>

      {!names.length ? (
        <div className="welcome">
          <p>Für die Turnierübersicht muss ChessVault2 wissen, welcher Spieler du bist.</p>
          <div className="row"><button className="btn primary" onClick={() => setView('settings')}>Spielernamen eintragen</button></div>
        </div>
      ) : !all.length ? (
        <div className="welcome">
          <p>Keine Turniere gefunden. Turniere werden aus dem Feld „Event“ deiner eigenen {pool === 'otb' ? 'OTB' : 'Online'}-Partien gebildet.</p>
        </div>
      ) : (
        <>
          <div className="kpis">
            <div className="kpi"><small>Turniere</small><b>{list.length}</b><span className="muted small">{tot.g} Partien</span></div>
            <div className="kpi"><small>Punkte gesamt</small><b>{fmtPts(tot.p)} / {tot.g}</b><span className="muted small">{tot.g ? Math.round((100 * tot.p) / tot.g) : 0} %</span></div>
            {best && <div className="kpi"><small>Beste Leistung</small><b>{best.perf}</b><span className="muted small ellip">{best.name} {best.last.slice(0, 4)}</span></div>}
          </div>

          <div className="card tour-list">
            <div className="tour-row tour-head">
              <span />
              <span>Turnier</span><span>Zeitraum</span><span className="num">Partien</span><span className="num">Punkte</span>
              <span className="num">+ = −</span><span className="num" title="Durchschnittliche Elo der Gegner">⌀ Gegner</span>
              <span className="num" title="Turnierleistung (Performance)">Leistung</span>
              <span className="num" title={`Geschätzte Elo-Veränderung: ${K} × Summe aus (Ergebnis − Erwartungswert). Nur Partien, in denen beide Elo-Zahlen bekannt sind.`}>± Elo</span>
            </div>
            {list.map(t => {
              const isOpen = open.has(t.key);
              const d = t.delta;
              return (
                <div key={t.key} className={'tour' + (isOpen ? ' open' : '')}>
                  <div className="tour-row tour-main" onClick={() => toggle(t.key)}>
                    <span className="chev">{isOpen ? '▾' : '▸'}</span>
                    <span className="ellip"><b>{t.name}</b>{t.site && t.site !== t.name ? <span className="muted"> · {t.site}</span> : null}</span>
                    <span className="muted nowrap">{t.first && t.last && t.first !== t.last ? `${fmtDate(t.first)} – ${fmtDate(t.last)}` : fmtDate(t.last)}</span>
                    <span className="num">{t.played}</span>
                    <span className="num strong">{fmtPts(t.points)} / {t.played}</span>
                    <span className="num muted">{t.w} {t.d} {t.l}</span>
                    <span className="num">{t.avgOpp ?? '–'}</span>
                    <span className="num strong" title={t.perf != null && t.rated < t.played ? `aus ${t.rated} Partien mit Gegner-Elo` : undefined}>{t.perf ?? '–'}</span>
                    <span
                      className={'num ' + (d == null || d === 0 ? 'muted' : d > 0 ? 'pos' : 'neg')}
                      title={d == null ? 'Keine Partie mit Elo auf beiden Seiten' : `Elo-Veränderung (K = ${K}) aus ${t.deltaN} ${t.deltaN === 1 ? 'Partie' : 'Partien'}${t.deltaN < t.played ? ` von ${t.played}` : ''}`}
                    >{d == null ? '–' : (d > 0 ? '+' : d < 0 ? '−' : '±') + Math.abs(d)}</span>
                  </div>
                  {isOpen && (
                    <div className="tour-games">
                      {t.rows.map(r => (
                        <div key={r.g.id} className="tour-game" onClick={() => openGame(r.g.id!)} title="Partie am Analysebrett öffnen">
                          <span className="num muted">{r.g.round || '–'}</span>
                          <span className={'dot ' + (r.white ? 'w' : 'b')} title={r.white ? 'Weiß' : 'Schwarz'} />
                          <span className="ellip"><b className="link" title="Dossier öffnen" onClick={e => { e.stopPropagation(); setPlayer(r.opp); }}>{r.opp}</b></span>
                          <span className="num muted">{r.oppElo || ''}</span>
                          <span><span className={r.pts === null ? 'res' : `res mine ${r.pts === 1 ? 'win' : r.pts === 0 ? 'loss' : 'draw'}`}>{r.pts === null ? '*' : r.pts === 0.5 ? '½' : r.pts}</span></span>
                          <span className="ellip muted"><span className="eco">{r.g.eco}</span> {r.g.opening}</span>
                          <span className="num muted">{resultLabel(r.g.result)} · {Math.ceil(r.g.plies / 2)} Züge</span>
                          <span className="num muted">{r.g.accW != null ? `${(r.white ? r.g.accW : r.g.accB)?.toFixed(0)} %` : ''}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {!list.length && <div className="muted pad">Kein Turnier passt zur Suche.</div>}
          </div>
        </>
      )}
    </div>
  );
}
