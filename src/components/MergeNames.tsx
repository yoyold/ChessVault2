import { useMemo, useState } from 'react';
import { nameKey } from '../lib/meta';
import { nameVariants, suggestMerges, type NameGroup, type NameVariant } from '../lib/playernames';
import { nGames } from '../lib/filter';
import { mergePlayers, myNames, toast, useStore } from '../lib/store';
import { Modal } from './ui';

/** Rows in a list before the search has to narrow it down. */
const LIMIT = 60;

const REASON: Record<NameGroup['reason'], string> = {
  order: 'Andere Reihenfolge oder Schreibweise',
  initial: 'Vorname abgekürzt',
};

/**
 * Merging player names. "Vorschläge" lists the names that are probably one person; "Von Hand" picks
 * any names. Either way the chosen name is written into every game of the others, in both pools.
 * `start`: a name to begin with by hand (from a dossier).
 */
export function MergeNames({ start, onClose }: { start?: string; onClose: () => void }) {
  const { allGames, settings } = useStore();
  // The owner's own names stay out: they are set in the settings and may well be several on purpose.
  const variants = useMemo(() => nameVariants(allGames, myNames().map(nameKey)), [allGames, settings.me]);
  const groups = useMemo(() => suggestMerges(variants), [variants]);
  const [tab, setTab] = useState<'auto' | 'hand'>(start ? 'hand' : 'auto');
  const [busy, setBusy] = useState(false);

  const merge = async (names: string[], to: string) => {
    // The games of the name chosen already carry it.
    const games = variants.filter(v => names.includes(v.name) && v.name !== to).reduce((n, v) => n + v.games, 0);
    if (!confirm(`${names.filter(n => n !== to).join(', ')} → „${to}“\n\n${nGames(games)} bekommen diesen Namen – in der Partie und im PGN. Fortfahren?`)) return false;
    setBusy(true);
    try {
      const n = await mergePlayers(names, to);
      toast(`${nGames(n)} umbenannt in „${to}“`);
      return true;
    } catch (e) {
      toast('Zusammenführen fehlgeschlagen: ' + (e as Error).message, 'err');
      return false;
    } finally { setBusy(false); }
  };

  return (
    <Modal title="Spielernamen zusammenführen" onClose={onClose} wide>
      <div className="seg merge-tabs">
        <button className={tab === 'auto' ? 'on' : ''} onClick={() => setTab('auto')}>Vorschläge{groups.length ? ` (${groups.length})` : ''}</button>
        <button className={tab === 'hand' ? 'on' : ''} onClick={() => setTab('hand')}>Von Hand</button>
      </div>
      {tab === 'auto'
        ? <Suggestions groups={groups} busy={busy} merge={merge} />
        : <ByHand variants={variants} start={start} busy={busy} merge={merge} />}
    </Modal>
  );
}

type Merge = (names: string[], to: string) => Promise<boolean>;

function Suggestions({ groups, busy, merge }: { groups: NameGroup[]; busy: boolean; merge: Merge }) {
  const [q, setQ] = useState('');
  const needle = nameKey(q.trim());
  const hits = needle ? groups.filter(g => g.variants.some(v => v.key.includes(needle))) : groups;
  if (!groups.length) return <p className="muted">Keine Namen gefunden, die nach derselben Person aussehen. Unter „Von Hand“ lassen sich beliebige Namen zusammenführen.</p>;
  return (
    <>
      <p className="muted small">
        Namen, die vermutlich dieselbe Person sind: dieselben Wörter in anderer Reihenfolge oder ohne Akzente, oder ein
        abgekürzter Vorname, zu dem genau ein voller Name passt. Nichts geschieht ohne deine Bestätigung.
      </p>
      <input className="merge-search" value={q} placeholder="Name suchen …" onChange={e => setQ(e.target.value)} />
      <div className="merge-list">
        {/* `key`: after a merge the groups shift, and a row must not keep the choices of the one before it. */}
        {hits.slice(0, LIMIT).map(g => <GroupRow key={g.variants.map(v => v.key).join('|')} g={g} busy={busy} merge={merge} />)}
      </div>
      {!hits.length && <p className="muted">Kein Vorschlag passt zur Suche.</p>}
      {hits.length > LIMIT && <p className="muted small">Die ersten {LIMIT} von {hits.length} – Suche einschränken.</p>}
    </>
  );
}

function GroupRow({ g, busy, merge }: { g: NameGroup; busy: boolean; merge: Merge }) {
  const [on, setOn] = useState(() => new Set(g.variants.map(v => v.name)));
  const [to, setTo] = useState(g.target);
  const names = g.variants.filter(v => on.has(v.name)).map(v => v.name);
  const toggle = (name: string) => setOn(s => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  return (
    <div className="card pad merge-group">
      <div className="muted small">{REASON[g.reason]} · {nGames(g.games)}</div>
      {g.variants.map(v => (
        <label key={v.key} className="check">
          <input type="checkbox" checked={on.has(v.name)} onChange={() => toggle(v.name)} />
          <span className="grow">{v.name}</span>
          <span className="muted small num">{v.games}</span>
          <button className={'chip' + (to === v.name ? ' on' : '')} onClick={e => { e.preventDefault(); setTo(v.name); }}>als Name</button>
        </label>
      ))}
      <div className="row merge-to">
        <input value={to} onChange={e => setTo(e.target.value)} aria-label="Neuer Name" />
        <button className="btn primary" disabled={busy || !to.trim() || !names.some(n => n !== to.trim())}
          onClick={() => merge(names, to.trim())}>Zusammenführen</button>
      </div>
    </div>
  );
}

function ByHand({ variants, start, busy, merge }: { variants: NameVariant[]; start?: string; busy: boolean; merge: Merge }) {
  const first = start ? variants.find(v => v.key === nameKey(start)) : undefined;
  const [picked, setPicked] = useState<NameVariant[]>(first ? [first] : []);
  const [to, setTo] = useState(first?.name ?? '');
  const [q, setQ] = useState('');
  const needle = nameKey(q.trim());
  const isPicked = (v: NameVariant) => picked.some(p => p.key === v.key);
  const hits = (needle ? variants.filter(v => v.key.includes(needle)) : variants).filter(v => !isPicked(v));
  const pick = (v: NameVariant) => { setPicked(p => [...p, v]); if (!to) setTo(v.name); };
  const drop = (v: NameVariant) => setPicked(p => p.filter(x => x.key !== v.key));
  const games = picked.reduce((n, v) => n + v.games, 0);

  const run = async () => {
    if (await merge(picked.map(v => v.name), to.trim())) { setPicked([]); setTo(''); setQ(''); }
  };

  return (
    <>
      <p className="muted small">Namen auswählen, die dieselbe Person meinen, und den Namen festlegen, den alle ihre Partien bekommen sollen.</p>
      {picked.length > 0 && (
        <div className="card pad merge-group">
          {picked.map(v => (
            <div key={v.key} className="check">
              <span className="grow">{v.name}</span>
              <span className="muted small num">{v.games}</span>
              <button className={'chip' + (to === v.name ? ' on' : '')} onClick={() => setTo(v.name)}>als Name</button>
              <button className="icon-btn" onClick={() => drop(v)} aria-label={`${v.name} entfernen`}>✕</button>
            </div>
          ))}
          <div className="row merge-to">
            <input value={to} onChange={e => setTo(e.target.value)} aria-label="Neuer Name" />
            <button className="btn primary" disabled={busy || !to.trim() || !picked.some(v => v.name !== to.trim())} onClick={run}>
              Zusammenführen ({nGames(games)})
            </button>
          </div>
        </div>
      )}
      <input className="merge-search" value={q} placeholder="Name suchen und hinzufügen …" onChange={e => setQ(e.target.value)} />
      <div className="merge-list">
        {hits.slice(0, LIMIT).map(v => (
          <button key={v.key} className="merge-pick" onClick={() => pick(v)}>
            <span className="grow ellip">{v.name}</span><span className="muted small num">{v.games}</span>
          </button>
        ))}
      </div>
      {!hits.length && <p className="muted">Kein Name passt zur Suche.</p>}
    </>
  );
}
