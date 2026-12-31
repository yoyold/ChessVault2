import { useState } from 'react';
import { db } from '../lib/db';
import { download, nGames } from '../lib/filter';
import { exportBackup, getSyncConfig, importBackup, listSnapshots, restoreSnapshot, setSyncConfig, Snapshot, testSync } from '../lib/sync';
import { bump, loadGames, runSync, setSettings, state, toast, useStore } from '../lib/store';
import { Field } from './ui';
import { buildDetails } from '../lib/build';
import { engine, engineCapabilities, engineSetup, maxThreads } from '../lib/engine';
import { getLichessToken, setLichessToken } from '../lib/masters';

/** The Lichess access token for the Lichess database; kept in this browser only, never synced. */
function LichessCard() {
  const [tok, setTok] = useState(getLichessToken());
  const saved = getLichessToken();
  return (
    <div className="card pad">
      <h3>Lichess <span className={'pill ' + (saved ? 'idle' : 'off')}>{saved ? 'Token hinterlegt' : 'kein Token'}</span></h3>
      <p className="muted">
        Den Reiter „Lichess-Partien“ im Analysebrett beantwortet Lichess nur mit einem Zugriffstoken. Die Meisterdatenbank geht auch ohne.
      </p>
      <ol className="steps">
        <li>Bei Lichess angemeldet <a href="https://lichess.org/account/oauth/token/create?description=ChessVault2" target="_blank" rel="noreferrer">ein persönliches Token erzeugen</a> –
          es braucht <b>keine</b> Berechtigung, alle Häkchen bleiben leer.</li>
        <li>Das Token hier eintragen und speichern.</li>
      </ol>
      <div className="form-grid">
        <Field label="Lichess-Zugriffstoken"><input type="password" value={tok} onChange={e => setTok(e.target.value)} placeholder="lip_…" autoComplete="off" /></Field>
      </div>
      <div className="row">
        <button className="btn primary" disabled={tok.trim() === saved} onClick={() => { setLichessToken(tok); bump(); toast(tok.trim() ? 'Lichess-Token gespeichert.' : 'Lichess-Token entfernt.'); }}>Speichern</button>
        {saved && <button className="btn" onClick={() => { setLichessToken(''); setTok(''); bump(); toast('Lichess-Token entfernt.'); }}>Entfernen</button>}
      </div>
      <p className="muted small">Das Token wird nur in diesem Browser gespeichert, nicht synchronisiert und ausschließlich an explorer.lichess.ovh gesendet.</p>
    </div>
  );
}

const snapLabel = (s: Snapshot) => {
  const date = new Date(`${s.day}T00:00`).toLocaleDateString('de', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  return s.time ? `${date}, ${s.time} (vor Wiederherstellung)` : date;
};

export function SettingsView() {
  const { settings, allGames: games, sync } = useStore();
  const cfg = getSyncConfig();
  const [repo, setRepo] = useState(cfg?.repo ?? '');
  const [token, setToken] = useState(cfg?.token ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [snaps, setSnaps] = useState<Snapshot[] | null>(null);
  const [snap, setSnap] = useState('');

  const connect = async () => {
    const c = { repo: repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, ''), token: token.trim(), branch: 'caissa-data' };
    if (!/^[^/\s]+\/[^/\s]+$/.test(c.repo)) { setMsg({ ok: false, text: 'Bitte das Repository als „benutzer/name“ angeben.' }); return; }
    setBusy(true); setMsg(null);
    try {
      const text = await testSync(c);
      setSyncConfig(c);
      setMsg({ ok: true, text });
      state.sync = { state: 'idle', msg: '', last: 0 };
      await runSync(false);
    } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  const disconnect = () => {
    if (!confirm('Sync auf diesem Gerät trennen? Die lokalen Partien bleiben erhalten.')) return;
    setSyncConfig(null); setToken('');
    state.sync = { state: 'off', msg: '', last: 0 };
    bump();
  };
  const loadSnapshots = async () => {
    try {
      const list = await listSnapshots();
      setSnaps(list); setSnap(list[0]?.name ?? '');
    } catch (e: any) { toast('Gesicherte Stände konnten nicht geladen werden: ' + e.message, 'err'); }
  };
  const restoreSnap = async () => {
    const s = snaps?.find(x => x.name === snap);
    if (!s || !confirm(`Datenbank auf den Stand „${snapLabel(s)}“ zurücksetzen? Das gilt für alle Geräte: Partien, die seitdem dazugekommen sind, werden gelöscht. ` +
      'Der jetzige Stand wird vorher als eigener Stand gesichert.')) return;
    state.sync = { ...state.sync, state: 'busy', msg: 'Stelle wieder her …' };
    bump();
    try {
      const r = await restoreSnapshot(s.name, m => { if (m) { state.sync = { ...state.sync, msg: m }; bump(); } });
      state.sync = { state: 'idle', msg: '', last: Date.now() };
      await loadGames();
      toast(`Stand „${snapLabel(s)}“ wiederhergestellt: ${nGames(r.restored)} zurückgeholt, ${nGames(r.removed)} entfernt.`);
      await loadSnapshots();
    } catch (e: any) {
      state.sync = { ...state.sync, state: 'error', msg: e.message };
      toast('Wiederherstellen fehlgeschlagen: ' + e.message, 'err');
    }
    bump();
  };
  const exportAll = async () => {
    const pgns = await db.pgns.toArray();
    download(`chessvault2-partien-${new Date().toISOString().slice(0, 10)}.pgn`, pgns.map(p => p.pgn.trim()).filter(Boolean).join('\n\n') + '\n');
  };
  const backup = async () => download(`chessvault2-sicherung-${new Date().toISOString().slice(0, 10)}.json`, await exportBackup(), 'application/json');
  const restore = async (file?: File) => {
    if (!file) return;
    try {
      const n = await importBackup(await file.text());
      await loadGames();
      toast(`Sicherung eingespielt: ${nGames(n)} übernommen.`);
      runSync(true);
    } catch (e: any) { toast('Wiederherstellen fehlgeschlagen: ' + e.message, 'err'); }
  };
  const wipeLocal = async () => {
    if (!confirm('Alle Daten NUR auf diesem Gerät entfernen? (Die Cloud-Kopie bleibt bestehen und wird beim nächsten Sync wieder geladen.)')) return;
    await Promise.all([db.games.clear(), db.pgns.clear(), db.reports.clear(), db.kv.clear()]);
    await loadGames();
    toast('Lokale Daten entfernt.');
  };

  return (
    <div className="view settings">
      <div className="toolbar"><h1>Einstellungen</h1></div>

      <div className="card pad">
        <h3>Allgemein</h3>
        <div className="form-grid">
          <Field label="Design">
            <div className="seg">
              <button className={settings.theme === 'dark' ? 'on' : ''} onClick={() => setSettings({ theme: 'dark' })}>Dunkel</button>
              <button className={settings.theme === 'light' ? 'on' : ''} onClick={() => setSettings({ theme: 'light' })}>Hell</button>
            </div>
          </Field>
          {settings.theme === 'dark' && (
            <Field label="Brett abdunkeln (Augenschonung)">
              <div className="slider-row">
                <input
                  type="range" className="slider" min={0} max={0.4} step={0.02}
                  value={settings.boardDim} onChange={e => setSettings({ boardDim: +e.target.value })}
                />
                <span className="num">{settings.boardDim ? Math.round(settings.boardDim * 100) + ' %' : 'Aus'}</span>
              </div>
            </Field>
          )}
          <Field label="Darstellungsgröße">
            <select value={settings.scale} onChange={e => setSettings({ scale: +e.target.value })}>
              <option value={1}>Klein (100 %)</option><option value={1.15}>Mittel (115 %)</option><option value={1.3}>Groß (130 %)</option>
              <option value={1.45}>Sehr groß (145 %)</option><option value={1.6}>Riesig (160 %)</option>
            </select>
          </Field>
          <Field label="Meine Spielernamen (mehrere mit Semikolon trennen)">
            <input value={settings.me} onChange={e => setSettings({ me: e.target.value })} placeholder="lichessname; Nachname, Vorname" />
          </Field>
          <Field label="Kommentatoren, die als Engine/Bot gelten (Feld „Annotator“, mit Komma getrennt)">
            <input value={settings.bots} onChange={e => setSettings({ bots: e.target.value })} placeholder="Hermes, Stockfish, lichess.org" />
          </Field>
          <Field label="Analysetiefe für Partie-Reports">
            <select value={settings.reportDepth} onChange={e => setSettings({ reportDepth: +e.target.value })}>
              <option value={10}>Schnell (Tiefe 10)</option><option value={14}>Standard (Tiefe 14)</option>
              <option value={18}>Gründlich (Tiefe 18)</option><option value={22}>Sehr tief (Tiefe 22)</option>
            </select>
          </Field>
          <ThreadsField threads={settings.threads} />
        </div>
      </div>

      <LichessCard />

      <div className="card pad">
        <h3>Geräte-Sync <span className={'pill ' + sync.state}>{sync.state === 'off' ? 'nicht eingerichtet' : sync.state === 'busy' ? 'läuft …' : sync.state === 'error' ? 'Fehler' : 'aktiv'}</span></h3>
        <p className="muted">
          Damit du von jedem Gerät und Browser auf dieselbe Datenbank zugreifst, synchronisiert ChessVault2 alle Partien, Reports, Favoriten und
          Schlagwörter über ein <b>privates GitHub-Repository</b>, das nur dir gehört. Kostenlos, ohne eigenen Server.
        </p>
        <ol className="steps">
          <li>Auf GitHub ein <b>privates</b> Repository anlegen (z. B. <code>caissa-data</code>) und dabei „Add a README file“ anhaken.</li>
          <li>Unter <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Settings → Developer settings → Fine-grained tokens</a> ein
            Token erzeugen: „Only select repositories“ → dein Daten-Repo, Berechtigung <b>Contents: Read and write</b>.</li>
          <li>Repository und Token hier eintragen – auf jedem Gerät einmal. Danach läuft der Sync automatisch.</li>
        </ol>
        <div className="form-grid">
          <Field label="Repository (benutzer/name)"><input value={repo} onChange={e => setRepo(e.target.value)} placeholder="meinname/caissa-data" /></Field>
          <Field label="Zugriffstoken"><input type="password" value={token} onChange={e => setToken(e.target.value)} placeholder="github_pat_…" autoComplete="off" /></Field>
        </div>
        <div className="row">
          <button className="btn primary" disabled={busy || !repo.trim() || !token.trim()} onClick={connect}>{cfg ? 'Speichern & synchronisieren' : 'Verbinden'}</button>
          {cfg && <button className="btn" disabled={sync.state === 'busy'} onClick={() => runSync(false)}>Jetzt synchronisieren</button>}
          {cfg && <button className="btn" onClick={disconnect}>Trennen</button>}
          {sync.last > 0 && <span className="muted small">Zuletzt: {new Date(sync.last).toLocaleString('de')}</span>}
        </div>
        {msg && <div className={msg.ok ? 'okmsg' : 'error'}>{msg.text}</div>}
        {sync.state === 'error' && <div className="error">{sync.msg}</div>}
        {cfg && <>
          <p className="muted small"><b>Früheren Stand wiederherstellen.</b> Pro Tag wird der letzte synchronisierte Stand aufbewahrt (die letzten 30). Beim Wiederherstellen wird er auf allen Geräten übernommen.</p>
          <div className="row">
            {!snaps && <button className="btn" onClick={loadSnapshots}>Gesicherte Stände anzeigen</button>}
            {snaps && !snaps.length && <span className="muted small">Noch keine gesicherten Stände – sie entstehen beim nächsten Sync mit Änderungen.</span>}
            {snaps && snaps.length > 0 && <>
              <select value={snap} onChange={e => setSnap(e.target.value)}>
                {snaps.map(s => <option key={s.name} value={s.name}>{snapLabel(s)}</option>)}
              </select>
              <button className="btn" disabled={sync.state === 'busy' || !snap} onClick={restoreSnap}>Wiederherstellen</button>
            </>}
          </div>
        </>}
        <p className="muted small">Das Token wird nur in diesem Browser gespeichert und ausschließlich an api.github.com gesendet. Bei gleichzeitigen Änderungen gewinnt pro Partie die jüngste.</p>
      </div>

      <div className="card pad">
        <h3>Daten</h3>
        <p className="muted">{games.length.toLocaleString('de')} Partien in der Datenbank. Die vollständige Sicherung enthält auch Reports, Lernstand, Favoriten und Schlagwörter; beim Einspielen wird nichts gelöscht.</p>
        <div className="row">
          <button className="btn" onClick={backup}>Vollständige Sicherung herunterladen</button>
          <label className="btn">Sicherung einspielen<input type="file" accept=".json" hidden onChange={e => { restore(e.target.files?.[0]); e.target.value = ''; }} /></label>
          <button className="btn" onClick={exportAll}>Nur Partien als PGN</button>
          <button className="btn danger" onClick={wipeLocal}>Lokale Daten auf diesem Gerät entfernen</button>
        </div>
      </div>

      <div className="card pad">
        <h3>Über ChessVault2</h3>
        <p className="muted small mono-line">{buildDetails()}</p>
        <p className="muted small">
          Freie Software (GPL-3.0). Gebaut mit Stockfish (GPL-3.0), Chessground (GPL-3.0), chess.js (BSD-2), Dexie (Apache-2.0), React (MIT), Vite (MIT).
          Eröffnungsnamen: lichess-org/chess-openings (CC0). Alle Analysen laufen lokal in deinem Browser.
        </p>
        <p className="muted small">
          <a href="THIRD-PARTY-NOTICES.txt" target="_blank" rel="noopener">Lizenzhinweise</a>
          {' · '}
          <a href="https://github.com/yoyold/ChessVault2" target="_blank" rel="noopener noreferrer">Quellcode</a>
          {' · '}
          <a href="https://yoyold.github.io/yoyoldhp/datenschutz.html" target="_blank" rel="noopener">Datenschutz</a>
        </p>
      </div>
    </div>
  );
}

/** The engine's thread count: what this device has, what the engine uses, and a choice of it. */
function ThreadsField({ threads }: { threads: number }) {
  const { isolated, cores } = engineCapabilities();
  const s = engine.plan();
  const multi = isolated && s.file !== 'stockfish-19-lite-single.js';
  const auto = engineSetup({ isolated: true, cores }).threads;
  const max = maxThreads(cores);
  return (<div>
    <Field label="Engine-Threads">
      <select value={multi ? Math.min(threads, max) : 0} disabled={!multi} onChange={e => setSettings({ threads: +e.target.value })}>
        <option value={0}>Automatisch ({multi ? auto : 1})</option>
        {multi && Array.from({ length: max }, (_, i) => i + 1).map(n =>
          <option key={n} value={n}>{n > cores ? `${n} (mehr als gemeldet)` : n}</option>)}
      </select>
    </Field>
    <p className="muted small">
      {`Stockfish 19 lite · ${s.threads === 1 ? '1 Thread' : `${s.threads} Threads`} · ${s.hash} MB Hash`}
      {!multi && cores > 1 ? ' – Mehrkern-Analyse ist in diesem Browser nicht verfügbar.' : ''}
      {multi && threads === cores ? ' – alle gemeldeten Prozessoren belegt, die Oberfläche kann dabei stocken.' : ''}
      {multi && threads > cores ? ' – mehr Threads, als der Browser meldet: nur sinnvoll, wenn der Rechner wirklich so viele logische Prozessoren hat.' : ''}
      <br />
      Partie-Reports rechnen immer mit einem Thread: Bis zu einer festen Tiefe sind mehr Threads nicht schneller.
      <br />
      Der Browser meldet {cores === 1 ? '1 logischen Prozessor' : `${cores} logische Prozessoren`} – im Task-Manager
      „Logische Prozessoren“, nicht „Kerne“. Manche Browser melden weniger, als der Rechner hat (Brave würfelt den Wert,
      Schutz gegen Fingerprinting senkt ihn); dann lässt sich die Zahl trotzdem höher stellen.
    </p>
  </div>);
}
