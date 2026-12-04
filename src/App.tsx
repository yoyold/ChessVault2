import { useState } from 'react';
import { DatabaseView } from './components/DatabaseView';
import { AnalysisView } from './components/AnalysisView';
import { StatsView } from './components/StatsView';
import { SettingsView } from './components/SettingsView';
import { HomeView } from './components/HomeView';
import { TrainingView } from './components/TrainingView';
import { RepertoireView } from './components/RepertoireView';
import { NotesView } from './components/NotesView';
import { TournamentsView } from './components/TournamentsView';
import { PlayersView } from './components/PlayersView';
import { Icon, useMedia } from './components/ui';
import { runSync, setPlayer, setView, stopBackground, useStore, View } from './lib/store';
import { buildDetails, buildLabel } from './lib/build';
import { useBackClose } from './lib/route';

type NavEntry = { id: View; icon: string; label: string };

const NAV: NavEntry[] = [
  { id: 'home', icon: 'home', label: 'Übersicht' },
  { id: 'db', icon: 'db', label: 'Datenbank' },
  { id: 'tournaments', icon: 'trophy', label: 'Turniere' },
  { id: 'players', icon: 'user', label: 'Gegner' },
  { id: 'analysis', icon: 'board', label: 'Analyse' },
  { id: 'repertoire', icon: 'tree', label: 'Repertoire' },
  { id: 'training', icon: 'target', label: 'Training' },
  { id: 'notes', icon: 'note', label: 'Notizen' },
  { id: 'stats', icon: 'chart', label: 'Statistik' },
  { id: 'settings', icon: 'settings', label: 'Einstellungen' },
];

/** On a phone only these stay in the bar; the rest live behind "Mehr". */
const PHONE_BAR: View[] = ['home', 'db', 'analysis', 'training'];

export function App() {
  const { view, toast, sync, games, bg, reportRun } = useStore();
  const phone = useMedia('(max-width: 900px)');
  const [sheet, setSheet] = useState(false);
  useBackClose(sheet, () => setSheet(false));

  const count = (id: View) => (id === 'db' && games.length > 0 ? games.length.toLocaleString('de') : null);
  const navButton = (n: NavEntry) => (
    <button key={n.id} className={'nav-item' + (view === n.id ? ' on' : '')} onClick={() => { n.id === 'players' ? setPlayer(null) : setView(n.id); setSheet(false); }}>
      <Icon name={n.icon} /><span className="nav-label">{n.label}</span>
      {count(n.id) && <span className="nav-count">{count(n.id)}</span>}
    </button>
  );

  const bar = phone ? NAV.filter(n => PHONE_BAR.includes(n.id)) : NAV;
  const rest = phone ? NAV.filter(n => !PHONE_BAR.includes(n.id)) : [];
  // The "Mehr" button takes on the current view's identity when that view lives behind it.
  const hidden = rest.find(n => n.id === view);

  const syncChip = (
    <button
      className={'sync-chip ' + sync.state}
      title={sync.state === 'off' ? 'Geräte-Sync einrichten' : sync.state === 'error' ? sync.msg : sync.last ? 'Zuletzt synchronisiert: ' + new Date(sync.last).toLocaleString('de') : 'Jetzt synchronisieren'}
      onClick={() => { setSheet(false); sync.state === 'off' ? setView('settings') : runSync(false); }}
    >
      <span className="sync-dot" />
      <span className="nav-label">{sync.state === 'off' ? 'Sync einrichten' : sync.state === 'busy' ? sync.msg || 'Sync …' : sync.state === 'error' ? 'Sync-Fehler' : 'Synchron'}</span>
    </button>
  );

  // Which build is running: at the bottom of the sidebar, and in the phone sheet, where there is no sidebar.
  const buildTag = <div className="build-tag" title={buildDetails()}>{buildLabel()}</div>;

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">ChessVault<span>2</span></div>
        {bar.map(navButton)}
        {phone && (
          <button className={'nav-item nav-more' + (hidden ? ' on' : '')} onClick={() => setSheet(true)} aria-expanded={sheet}>
            <Icon name={hidden ? hidden.icon : 'more'} /><span className="nav-label">{hidden ? hidden.label : 'Mehr'}</span>
          </button>
        )}
        <span className="grow" />
        {bg && (
          <button
            className="bg-chip"
            title={`Hintergrundanalyse · Partie ${Math.min(bg.done + 1, bg.total)} von ${bg.total}${bg.label ? ` · ${bg.label}` : ''} – klicken zum Anhalten`}
            onClick={() => { if (confirm('Hintergrundanalyse anhalten?')) stopBackground(); }}
          >
            <span className="nav-label">Analyse {Math.round(bg.frac * 100)} %</span>
            <span className="progress"><span style={{ width: `${bg.frac * 100}%` }} /></span>
          </button>
        )}
        {/* The report of the game on the board keeps running in other views – here it stays visible. */}
        {reportRun && (
          <button className="bg-chip" title="Report der Partie am Brett – klicken führt zur Analyse" onClick={() => { setSheet(false); setView('analysis'); }}>
            <span className="nav-label">Report {reportRun.done}/{reportRun.total}</span>
            <span className="progress"><span style={{ width: `${(100 * reportRun.done) / reportRun.total}%` }} /></span>
          </button>
        )}
        {!phone && syncChip}
        {!phone && buildTag}
      </nav>
      {phone && sheet && (
        <div className="sheet-back" onMouseDown={e => { if (e.target === e.currentTarget) setSheet(false); }}>
          <div className="sheet" role="dialog" aria-label="Weitere Bereiche">
            <div className="sheet-grip" />
            <div className="sheet-items">{rest.map(navButton)}</div>
            {syncChip}
            {buildTag}
          </div>
        </div>
      )}
      <main className="main">
        {view === 'home' && <HomeView />}
        {view === 'db' && <DatabaseView />}
        {view === 'repertoire' && <RepertoireView />}
        {view === 'training' && <TrainingView />}
        {view === 'notes' && <NotesView />}
        {view === 'analysis' && <AnalysisView />}
        {view === 'tournaments' && <TournamentsView />}
        {view === 'players' && <PlayersView />}
        {view === 'stats' && <StatsView />}
        {view === 'settings' && <SettingsView />}
      </main>
      {toast && <div className={'toast ' + toast.kind}>{toast.msg}</div>}
    </div>
  );
}
