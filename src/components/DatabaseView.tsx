import React, { useEffect, useMemo, useRef, useState } from 'react';
import { db, deleteGames, GameMeta, patchGames } from '../lib/db';
import { emptyFilter, loadGames, myNames, mySide, openGame, openNewGame, Pool, setFilter, startBackground, toast, useStore } from '../lib/store';
import { POOL_LABEL, PoolSwitch } from './PoolSwitch';
import { buildPredicate, countActive, download, nGames, resultLabel } from '../lib/filter';
import { Field, Icon, Modal, TitleBadge, useMedia } from './ui';
import { useBackClose } from '../lib/route';
import { findPosition, indexState } from '../lib/posindex';
import { ImportDialog } from './ImportDialog';
import { TITLES } from '../lib/titles';

/** Result coloured from the owner's point of view: win green, loss red, draw grey; other people's games neutral. */
function outcome(g: GameMeta, names: string[]): 'win' | 'loss' | 'draw' | null {
  const side = mySide(g, names);
  if (!side || g.result === '*') return null;
  if (g.result === '1/2-1/2') return 'draw';
  return (g.result === '1-0') === (side === 'w') ? 'win' : 'loss';
}
const resClass = (g: GameMeta, names: string[]) => { const o = outcome(g, names); return o ? `res mine ${o}` : 'res' + (g.result === '1/2-1/2' ? ' rd' : ''); };
const resTitle = (g: GameMeta, names: string[]) => ({ win: 'Sieg', loss: 'Niederlage', draw: 'Remis' } as any)[outcome(g, names) ?? ''] ?? '';

const EMPTY: Record<Pool, string> = {
  otb: 'Noch keine OTB-Partien – importiere eine PGN-Datei oder lege eine neue Partie an.',
  online: 'Noch keine Online-Partien – lade sie über „Importieren“ von Lichess oder Chess.com.',
  engine: 'Noch keine Partien gegen Stockfish – starte eine am Analysebrett mit „♟ Spielen“.',
};

/**
 * Shown while the list is narrowed to the engine games played out from one game: which game that is,
 * a way back to it, and a way out of the filter.
 */
function OriginBar() {
  const { filter, allGames } = useStore();
  if (!filter.origin) return null;
  const src = allGames.find(g => g.uid === filter.origin);
  return (
    <div className="origin-bar">
      <span>♟ Gegen Stockfish ausgespielt aus{' '}
        {src ? <b>{src.white} – {src.black}{src.date && !src.date.startsWith('?') ? ` (${src.date.slice(0, 4)})` : ''}</b> : <i>einer gelöschten Partie</i>}
      </span>
      {src && <span className="link" onClick={() => openGame(src.id!)}>Ursprungspartie öffnen</span>}
      <span className="grow" />
      <span className="link" onClick={() => setFilter({ origin: '' })}>✕ Filter aufheben</span>
    </div>
  );
}

type SortKey = 'white' | 'whiteElo' | 'black' | 'blackElo' | 'result' | 'plies' | 'eco' | 'date' | 'event' | 'tc' | 'acc' | 'added';

const COLS: { key: SortKey | null; label: string; cls?: string }[] = [
  { key: null, label: '' }, { key: null, label: '' },
  { key: 'white', label: 'Weiß' }, { key: 'whiteElo', label: 'Elo', cls: 'num' },
  { key: 'black', label: 'Schwarz' }, { key: 'blackElo', label: 'Elo', cls: 'num' },
  { key: 'result', label: 'Erg.' }, { key: 'plies', label: 'Züge', cls: 'num' },
  { key: 'eco', label: 'Eröffnung' }, { key: 'date', label: 'Datum' },
  { key: 'event', label: 'Turnier' }, { key: 'tc', label: 'Tempo' }, { key: 'acc', label: 'Genauigk.', cls: 'num' },
];

export function DatabaseView() {
  const { games, allGames, pool, filter, loaded, settings } = useStore();
  // On a phone every game is a three-line card instead of a table row. The list only draws the rows in
  // view and places them by index, so a card has a fixed height too.
  const phone = useMedia('(max-width: 900px)');
  const ROW = Math.round((phone ? 72 : 36) * (phone ? Math.min(settings.scale, 1.1) : settings.scale));
  const names = useMemo(() => myNames(), [settings.me]);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'date', dir: -1 });
  const [showFilter, setShowFilter] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(600);
  const [tagOpen, setTagOpen] = useState(false);
  const [sheet, setSheet] = useState<null | 'sort' | 'menu' | 'add'>(null);
  const box = useRef<HTMLDivElement>(null);
  // On a phone the filter panel covers the list, so the back gesture should fold it away again.
  useBackClose(phone && showFilter, () => setShowFilter(false));

  const rows = useMemo(() => {
    const pred = buildPredicate(filter, filter.fen.trim() ? new Set(findPosition(filter.fen.trim()).map(h => h.id)) : undefined, names);
    const out = games.filter(pred);
    const { key, dir } = sort;
    const val = (g: GameMeta): string | number =>
      key === 'acc' ? (g.accW ?? -1) : key === 'date' ? g.date.replace(/\?/g, '0') : key === 'added' ? (g.id ?? 0) : (g[key] as any);
    out.sort((a, b) => {
      const x = val(a), y = val(b);
      const c = (typeof x === 'number' ? x - (y as number) : String(x).localeCompare(String(y), 'de')) * dir;
      return c || (b.id ?? 0) - (a.id ?? 0); // ties: most recently added first
    });
    return out;
  }, [games, filter, sort, names, filter.fen.trim() ? indexState.version : 0]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [loaded, games.length === 0, phone]);
  useEffect(() => { if (box.current) box.current.scrollTop = 0; setScroll(0); }, [filter, sort, pool]);
  useEffect(() => setSel(new Set()), [pool]);

  const tags = useMemo(() => [...new Set(games.flatMap(g => g.tags))].sort(), [games]);
  const active = countActive(filter);
  const first = Math.max(0, Math.floor(scroll / ROW) - 8);
  const last = Math.min(rows.length, Math.ceil((scroll + height) / ROW) + 8);
  // A selection outlives a change of filter, so an action only ever touches the games the filter still shows.
  // The labels count those, not the raw selection, and say plainly that an unfiltered action means the filter hits.
  const filtering = active > 0 || !!filter.q.trim();
  const picked = useMemo(() => rows.filter(g => sel.has(g.id!)), [rows, sel]);
  const targets = () => (sel.size ? picked : rows);
  const fmtN = (x: number) => x.toLocaleString('de');
  const targetLabel = sel.size ? `${fmtN(picked.length)} ausgewählte`
    : filtering ? `alle ${fmtN(rows.length)} Treffer` : `alle ${fmtN(rows.length)} Partien`;
  /** Destructive actions without a selection run on the filter hits – the confirmation has to say so. */
  const scopeNote = () => (sel.size || !filtering ? ''
    : `

Das sind die Treffer der aktiven Filter, nicht alle ${nGames(games.length)} dieser Datenbank.`);

  const toggle = (id: number) => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); setSel(n); };
  const clickSort = (key: SortKey | null) => { if (key) setSort(s => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : key === 'white' || key === 'black' || key === 'eco' || key === 'event' ? 1 : -1 })); };

  const exportPgn = async () => {
    const t = targets();
    const pgns = await db.pgns.bulkGet(t.map(g => g.id!));
    download(`chessvault2-${new Date().toISOString().slice(0, 10)}.pgn`, pgns.filter(Boolean).map(p => p!.pgn.trim()).join('\n\n') + '\n');
    toast(`${nGames(t.length)} exportiert.`);
  };
  const remove = async () => {
    const t = targets();
    if (!t.length || !confirm(`${nGames(t.length)} wirklich löschen?${scopeNote()}`)) return;
    await deleteGames(t.map(g => g.id!));
    setSel(new Set());
    await loadGames();
    toast(`${nGames(t.length)} gelöscht.`);
  };
  const fav = async (g: GameMeta) => { await patchGames([g.id!], x => ({ fav: !x.fav })); g.fav = !g.fav; setSel(new Set(sel)); };
  const analyzeBatch = () => {
    const t = targets().filter(g => g.accW == null);
    if (t.length > 20 && !confirm(`${t.length} Partien im Hintergrund analysieren? Das dauert etwa 20–60 Sekunden pro Partie; du kannst währenddessen weiterarbeiten.`)) return;
    startBackground(t.map(g => g.id!));
  };
  // Engine games belong where they are; only OTB and online games move between those two.
  const other: Pool | null = pool === 'engine' ? null : pool === 'otb' ? 'online' : 'otb';
  const move = async () => {
    const t = targets();
    if (!other || !t.length || !confirm(`${nGames(t.length)} in die ${POOL_LABEL[other]}-Datenbank verschieben?${scopeNote()}`)) return;
    await patchGames(t.map(g => g.id!), () => ({ online: other === 'online' }));
    setSel(new Set());
    await loadGames();
    toast(`${nGames(t.length)} verschoben.`);
  };

  const F = (k: keyof typeof filter, ph = '', w?: number, title?: string) => (
    <input value={filter[k] as string} placeholder={ph} title={title} style={w ? { width: w } : undefined} onChange={e => setFilter({ [k]: e.target.value } as any)} />
  );

  if (loaded && !allGames.length) return (
    <div className="view">
      <div className="welcome">
        <h1>Noch keine Partien</h1>
        <p>Importiere eine PGN-Datei oder lade deine Partien von Lichess oder Chess.com. Danach kannst du sie hier durchsuchen, filtern und analysieren.</p>
        <div className="row">
          <button className="btn primary big" onClick={() => setImportOpen(true)}>Partien importieren</button>
          <button className="btn big" onClick={() => openNewGame()}>Analysebrett öffnen</button>
        </div>
        <p className="muted small">Mehrere Geräte? Den Sync richtest du unter „Einstellungen“ ein.</p>
      </div>
      {importOpen && <ImportDialog onClose={() => setImportOpen(false)} />}
    </div>
  );

  const filterPanel = (
    <div className="filter-panel card">
      <Field label="Weiß">{F('white', 'Name', undefined, 'Mehrere Namen mit Semikolon trennen – die Partie passt, wenn einer davon vorkommt.')}</Field>
      <Field label="Schwarz">{F('black', 'Name', undefined, 'Mehrere Namen mit Semikolon trennen – die Partie passt, wenn einer davon vorkommt.')}</Field>
      <label className="check"><input type="checkbox" checked={filter.ignoreColors} onChange={e => setFilter({ ignoreColors: e.target.checked })} /> Farben ignorieren</label>
      <Field label="Ergebnis">
        <div className="seg">
          {([['w', 'Weiß siegt'], ['d', 'Remis'], ['b', 'Schwarz siegt']] as const).map(([k, l]) => (
            <button key={k} className={filter.res[k] ? 'on' : ''} onClick={() => setFilter({ res: { ...filter.res, [k]: !filter.res[k] } })}>{l}</button>
          ))}
        </div>
      </Field>
      <Field label="Mein Ergebnis">
        <div className="seg" title={names.length ? 'Nur deine eigenen Partien, aus deiner Sicht' : 'Trage unter „Einstellungen“ deinen Namen ein, damit deine Partien erkannt werden.'}>
          {([['w', 'Siege'], ['d', 'Remis'], ['l', 'Niederlagen']] as const).map(([k, l]) => (
            <button key={k} className={filter.own[k] ? 'on' : ''} onClick={() => setFilter({ own: { ...filter.own, [k]: !filter.own[k] } })}>{l}</button>
          ))}
        </div>
      </Field>
      <Field label="Jahr"><div className="range">{F('yearFrom', 'von')}–{F('yearTo', 'bis')}</div></Field>
      <Field label="Elo"><div className="range">{F('eloMin', 'min')}–{F('eloMax', 'max')}</div></Field>
      <Field label="ECO"><div className="range">{F('ecoFrom', 'B20')}–{F('ecoTo', 'B99')}</div></Field>
      <Field label="Zugzahl"><div className="range">{F('movesMin', 'min')}–{F('movesMax', 'max')}</div></Field>
      <Field label="Eröffnungsname">{F('opening', 'z. B. Sizilianisch / Sicilian')}</Field>
      <Field label="Zugfolge (Anfang)">{F('moves', '1. e4 c5 2. Nf3')}</Field>
      <Field label="Stellung (FEN, auch mit Zugumstellung)">{F('fen', 'FEN einfügen')}</Field>
      <Field label="Bedenkzeit">
        <select value={filter.tc} onChange={e => setFilter({ tc: e.target.value })}>
          <option value="">alle</option>{['Bullet', 'Blitz', 'Rapid', 'Klassisch', 'Fernschach'].map(t => <option key={t}>{t}</option>)}
        </select>
      </Field>
      <Field label="Titelträger">
        <select value={filter.title} title="Partien, in denen eine Seite diesen Titel trägt" onChange={e => setFilter({ title: e.target.value })}>
          <option value="">alle</option><option value="any">mit Titel (beliebig)</option>
          {TITLES.map(t => <option key={t.code} value={t.code}>{t.code} · {t.label}</option>)}
        </select>
      </Field>
      <Field label="Schlagwort">
        <select value={filter.tag} onChange={e => setFilter({ tag: e.target.value })}>
          <option value="">alle</option>{tags.map(t => <option key={t}>{t}</option>)}
        </select>
      </Field>
      <label className="check"><input type="checkbox" checked={filter.favOnly} onChange={e => setFilter({ favOnly: e.target.checked })} /> nur Favoriten ★</label>
      <label className="check"><input type="checkbox" checked={filter.analyzedOnly} onChange={e => setFilter({ analyzedOnly: e.target.checked })} /> nur mit Report</label>
    </div>
  );

  if (phone) return (
    <PhoneList
      rows={rows} first={first} last={last} ROW={ROW} names={names} sel={sel} setSel={setSel} toggle={toggle} fav={fav}
      box={box} onScroll={setScroll} sort={sort} setSort={setSort} filterPanel={showFilter ? filterPanel : null}
      showFilter={showFilter} setShowFilter={setShowFilter} active={active} sheet={sheet} setSheet={setSheet}
      actions={{ analyzeBatch, tag: () => setTagOpen(true), exportPgn, move, remove, importOpen: () => setImportOpen(true) }}
      other={other} total={games.length} pool={pool} loaded={loaded} picked={picked} filtering={filtering}
      dialogs={<>
        {importOpen && <ImportDialog onClose={() => setImportOpen(false)} />}
        {tagOpen && <TagDialog ids={targets().map(g => g.id!)} onClose={() => setTagOpen(false)} />}
      </>}
    />
  );

  return (
    <div className="view db-view">
      <div className="toolbar">
        <PoolSwitch />
        <div className="search">
          <Icon name="search" />
          <input value={filter.q} placeholder="Spieler, Turnier, Eröffnung, ECO, Jahr" onChange={e => setFilter({ q: e.target.value })} />
          {filter.q && <button className="icon-btn" onClick={() => setFilter({ q: '' })}>✕</button>}
        </div>
        <button className={'btn' + (showFilter || active ? ' on' : '')} onClick={() => setShowFilter(!showFilter)}>
          Filter{active ? ` (${active})` : ''}
        </button>
        {(active > 0 || filter.q) && <button className="btn" onClick={() => setFilter(emptyFilter())}>Zurücksetzen</button>}
        <span className="grow" />
        <button className="btn" onClick={() => openNewGame()}>+ Neue Partie</button>
        <button className="btn primary" onClick={() => setImportOpen(true)}>Importieren</button>
      </div>

      <OriginBar />
      {showFilter && filterPanel}

      <div className="table card">
        <div className="trow thead">
          {COLS.map((c, i) => i === 0 ? (
            <div key={i}><input type="checkbox" title={filtering ? 'Alle Treffer auswählen' : 'Alle Partien auswählen'}
              ref={el => { if (el) el.indeterminate = picked.length > 0 && picked.length < rows.length; }}
              checked={rows.length > 0 && picked.length >= rows.length}
              onChange={e => setSel(e.target.checked ? new Set(rows.map(g => g.id!)) : new Set())} /></div>
          ) : (
            <div key={i} className={(c.cls ?? '') + (c.key ? ' sortable' : '')} onClick={() => clickSort(c.key)}>
              {c.label}{c.key && sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
            </div>
          ))}
        </div>
        <div className="tbody" ref={box} onScroll={e => setScroll(e.currentTarget.scrollTop)}>
          <div style={{ height: rows.length * ROW, position: 'relative' }}>
            {rows.slice(first, last).map((g, i) => (
              <div key={g.id} className={'trow' + (sel.has(g.id!) ? ' selected' : '')} style={{ top: (first + i) * ROW, height: ROW }} onClick={() => openGame(g.id!)}>
                <div onClick={e => e.stopPropagation()}><input type="checkbox" checked={sel.has(g.id!)} onChange={() => toggle(g.id!)} /></div>
                <div className={'star' + (g.fav ? ' on' : '')} onClick={e => { e.stopPropagation(); fav(g); }}>{g.fav ? '★' : '☆'}</div>
                <div className="ellip strong"><TitleBadge t={g.whiteTitle} />{g.white}</div>
                <div className="num muted">{g.whiteElo || ''}</div>
                <div className="ellip strong"><TitleBadge t={g.blackTitle} />{g.black}</div>
                <div className="num muted">{g.blackElo || ''}</div>
                <div><span className={resClass(g, names)} title={resTitle(g, names)}>{resultLabel(g.result)}</span></div>
                <div className="num">{Math.ceil(g.plies / 2)}</div>
                <div className="ellip" title={g.opening}><span className="eco">{g.eco}</span> {g.opening}</div>
                <div className="muted">{g.date.replace(/\.\?\?/g, '').replace('????', '')}</div>
                <div className="ellip muted" title={g.event}>{g.event}{g.tags.map(t => <span key={t} className="tag">{t}</span>)}</div>
                <div className="muted">{g.tc}</div>
                <div className="num">{g.accW != null ? `${g.accW.toFixed(0)} / ${g.accB?.toFixed(0)}` : ''}</div>
              </div>
            ))}
          </div>
          {loaded && !rows.length && <div className="muted pad center-text">{games.length ? 'Keine Partien passen zu diesen Filtern.' : EMPTY[pool]}</div>}
        </div>
      </div>

      <div className="statusbar">
        <span>
          <b>{fmtN(rows.length)}</b> von {fmtN(games.length)} {POOL_LABEL[pool]}-Partien
          {filtering && rows.length < games.length ? <span className="muted"> (gefiltert)</span> : null}
          {sel.size ? ` · ${fmtN(picked.length)} ausgewählt` : ''}
          {sel.size > picked.length ? <span className="muted"> (+{fmtN(sel.size - picked.length)} außerhalb der Filter)</span> : null}
        </span>
        <span className="grow" />
        <span className="muted small">Aktion für {targetLabel}:</span>
        <button className="btn small" onClick={analyzeBatch}>Reports erstellen</button>
        <button className="btn small" onClick={() => setTagOpen(true)}>Schlagwort</button>
        <button className="btn small" onClick={exportPgn}>PGN-Export</button>
        {other && <button className="btn small" onClick={move}>Nach {POOL_LABEL[other]} verschieben</button>}
        <button className="btn small danger" onClick={remove}>Löschen</button>
      </div>

      {importOpen && <ImportDialog onClose={() => setImportOpen(false)} />}
      {tagOpen && <TagDialog ids={targets().map(g => g.id!)} onClose={() => setTagOpen(false)} />}
    </div>
  );
}

function TagDialog({ ids, onClose }: { ids: number[]; onClose: () => void }) {
  const [tag, setTag] = useState('');
  const apply = async (add: boolean) => {
    const t = tag.trim();
    if (!t) return;
    await patchGames(ids, g => ({ tags: add ? [...new Set([...g.tags, t])] : g.tags.filter(x => x !== t) }));
    await loadGames();
    toast(`Schlagwort „${t}“ ${add ? 'gesetzt' : 'entfernt'} (${nGames(ids.length)}).`);
    onClose();
  };
  return (
    <Modal title={`Schlagwort für ${nGames(ids.length)}`} onClose={onClose}>
      <Field label="Schlagwort"><input autoFocus value={tag} onChange={e => setTag(e.target.value)} placeholder="z. B. Repertoire, Turnier 2026 …" /></Field>
      <div className="modal-foot">
        <button className="btn" onClick={() => apply(false)}>Entfernen</button>
        <button className="btn primary" onClick={() => apply(true)}>Hinzufügen</button>
      </div>
    </Modal>
  );
}

const SORTS: { key: SortKey; label: string; dir: 1 | -1 }[] = [
  { key: 'date', label: 'Datum', dir: -1 }, { key: 'added', label: 'Zuletzt hinzugefügt', dir: -1 },
  { key: 'eco', label: 'Eröffnung (ECO)', dir: 1 }, { key: 'event', label: 'Turnier', dir: 1 },
  { key: 'result', label: 'Ergebnis', dir: -1 }, { key: 'plies', label: 'Zugzahl', dir: -1 }, { key: 'acc', label: 'Genauigkeit', dir: -1 },
];

/** "2025.10.12" → "12.10.2025", "2025.10.??" → "10.2025", "2025.??.??" → "2025". */
function fmtDate(d: string) {
  const [y, m, day] = d.split('.');
  if (!y || y.includes('?')) return '';
  if (!m || m.includes('?')) return y;
  if (!day || day.includes('?')) return `${m}.${y}`;
  return `${day}.${m}.${y}`;
}

interface PhoneProps {
  rows: GameMeta[]; first: number; last: number; ROW: number; names: string[];
  sel: Set<number>; setSel: (s: Set<number>) => void; toggle: (id: number) => void; fav: (g: GameMeta) => void;
  box: React.RefObject<HTMLDivElement | null>; onScroll: (y: number) => void;
  sort: { key: SortKey; dir: 1 | -1 }; setSort: (s: { key: SortKey; dir: 1 | -1 }) => void;
  filterPanel: React.ReactNode; showFilter: boolean; setShowFilter: (b: boolean) => void; active: number;
  sheet: null | 'sort' | 'menu' | 'add'; setSheet: (s: null | 'sort' | 'menu' | 'add') => void;
  actions: { analyzeBatch: () => void; tag: () => void; exportPgn: () => void; move: () => void; remove: () => void; importOpen: () => void };
  other: Pool | null; total: number; pool: Pool; loaded: boolean; dialogs: React.ReactNode;
  picked: GameMeta[]; filtering: boolean;
}

/** The game list on a phone: cards instead of a table, and a selection mode entered by a long press. */
function PhoneList(p: PhoneProps) {
  const { filter } = useStore();
  const { rows, sel, sheet, setSheet, actions: a } = p;
  const selecting = sel.size > 0;
  useBackClose(!!sheet, () => setSheet(null));
  useBackClose(selecting, () => p.setSel(new Set()));
  const press = useRef<{ t?: any; x: number; y: number; fired: boolean }>({ x: 0, y: 0, fired: false });
  const cancelPress = () => clearTimeout(press.current.t);
  const pressProps = (g: GameMeta) => ({
    onPointerDown: (e: React.PointerEvent) => {
      cancelPress();
      press.current = { x: e.clientX, y: e.clientY, fired: false, t: setTimeout(() => {
        press.current.fired = true;
        navigator.vibrate?.(15);
        p.toggle(g.id!);
      }, 450) };
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (Math.abs(e.clientX - press.current.x) + Math.abs(e.clientY - press.current.y) > 10) cancelPress();
    },
    onPointerUp: cancelPress, onPointerCancel: cancelPress, onPointerLeave: cancelPress,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onClick: () => {
      if (press.current.fired) { press.current.fired = false; return; }
      if (selecting) p.toggle(g.id!); else openGame(g.id!);
    },
  });
  const sortLabel = SORTS.find(x => x.key === p.sort.key)?.label ?? 'Datum';
  const pick = (key: SortKey, dir: 1 | -1) => { p.setSort(p.sort.key === key ? { key, dir: -p.sort.dir as 1 | -1 } : { key, dir }); setSheet(null); };
  const closeOnButton = (e: React.MouseEvent) => { if ((e.target as HTMLElement).closest('button')) setSheet(null); };
  const sheetBox = (label: string, body: React.ReactNode) => (
    <div className="sheet-back" onMouseDown={e => { if (e.target === e.currentTarget) setSheet(null); }}>
      <div className="sheet" role="dialog" aria-label={label} onClick={closeOnButton}>
        <div className="sheet-grip" />
        <div className="sheet-title">{label}</div>
        <div className="sheet-list">{body}</div>
      </div>
    </div>
  );

  const card = (g: GameMeta, i: number) => {
    const side = mySide(g, p.names);
    const opp = side === 'w' ? 'b' : side === 'b' ? 'w' : null;
    const nm = (c: 'w' | 'b') => (c === 'w' ? g.white : g.black) || '?';
    const elo = (c: 'w' | 'b') => (c === 'w' ? g.whiteElo : g.blackElo);
    const badge = (c: 'w' | 'b') => <TitleBadge t={c === 'w' ? g.whiteTitle : g.blackTitle} />;
    const acc = g.accW != null ? (side ? (side === 'w' ? g.accW : g.accB)?.toFixed(0) + ' %' : `${g.accW.toFixed(0)} / ${g.accB?.toFixed(0)}`) : '';
    const meta = [fmtDate(g.date), g.event && g.event !== '?' ? g.event : '', g.plies ? `${Math.ceil(g.plies / 2)} Z.` : '', acc].filter(Boolean);
    return (
      <div key={g.id} className={'gcard' + (sel.has(g.id!) ? ' selected' : '') + (selecting ? ' selecting' : '')} style={{ top: (p.first + i) * p.ROW, height: p.ROW }} {...pressProps(g)}>
        {selecting && <span className={'gcard-check' + (sel.has(g.id!) ? ' on' : '')} aria-hidden="true">{sel.has(g.id!) ? '✓' : ''}</span>}
        <div className="gcard-body">
          <div className="gcard-l1">
            {opp ? (
              <><span className={'dot ' + opp} title={opp === 'w' ? 'Gegner hat Weiß' : 'Gegner hat Schwarz'} />
                <strong className="ellip">{badge(opp)}{nm(opp)}</strong>{elo(opp) ? <span className="muted num">{elo(opp)}</span> : null}</>
            ) : (
              <strong className="ellip">{badge('w')}{nm('w')} – {badge('b')}{nm('b')}</strong>
            )}
            <span className="grow" />
            <span className={resClass(g, p.names)} title={resTitle(g, p.names)}>{resultLabel(g.result)}</span>
          </div>
          <div className="gcard-l2 ellip"><span className="eco">{g.eco}</span> {g.opening}</div>
          <div className="gcard-l3">
            <span className="ellip">{meta.join(' · ')}</span>
            {g.tags.map(t => <span key={t} className="tag">{t}</span>)}
            <span className="grow" />
            {!selecting && (
              <button className={'star' + (g.fav ? ' on' : '')} aria-label={g.fav ? 'Favorit entfernen' : 'Als Favorit markieren'}
                onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); p.fav(g); }}>{g.fav ? '★' : '☆'}</button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="view db-view db-phone">
      <div className="dbp-head">
        <PoolSwitch />
        <div className="search">
          <Icon name="search" />
          <input value={filter.q} placeholder="Suchen …" onChange={e => setFilter({ q: e.target.value })} />
          {filter.q && <button className="icon-btn" aria-label="Suche leeren" onClick={() => setFilter({ q: '' })}>✕</button>}
          <button className={'icon-btn filter-btn' + (p.showFilter || p.active ? ' on' : '')} aria-label="Filter" onClick={() => p.setShowFilter(!p.showFilter)}>
            <Icon name="filter" />{p.active ? <span className="badge">{p.active}</span> : null}
          </button>
        </div>
      </div>
      {selecting ? (
        <div className="dbp-sub sel">
          <button className="icon-btn" aria-label="Auswahl beenden" onClick={() => p.setSel(new Set())}>✕</button>
          <b>{p.picked.length.toLocaleString('de')} ausgewählt</b>
          <span className="grow" />
          <button className="btn small" onClick={() => p.setSel(new Set(rows.map(g => g.id!)))}>Alle {rows.length.toLocaleString('de')} {p.filtering ? 'Treffer' : 'Partien'}</button>
        </div>
      ) : (
        <div className="dbp-sub">
          <span><b>{rows.length.toLocaleString('de')}</b>{rows.length !== p.total ? <span className="muted"> von {p.total.toLocaleString('de')}</span> : null} Partien</span>
          <button className="chip" onClick={() => setSheet('sort')}>{sortLabel} {p.sort.dir === 1 ? '▲' : '▼'}</button>
          {(p.active > 0 || filter.q) && <button className="chip" onClick={() => setFilter(emptyFilter())}>✕ Filter</button>}
          <span className="grow" />
          <button className="icon-btn" aria-label="Weitere Aktionen" onClick={() => setSheet('menu')}>⋯</button>
        </div>
      )}
      <OriginBar />
      {p.filterPanel}

      <div className="dbp-list" ref={p.box} onScroll={e => p.onScroll(e.currentTarget.scrollTop)}>
        <div style={{ height: rows.length * p.ROW, position: 'relative' }}>
          {rows.slice(p.first, p.last).map(card)}
        </div>
        {p.loaded && !rows.length && <div className="muted pad center-text">{p.total ? 'Keine Partien passen zu diesen Filtern.' : EMPTY[p.pool]}</div>}
      </div>

      {selecting ? (
        <div className="dbp-actions">
          <button onClick={a.analyzeBatch}>Report</button>
          <button onClick={a.tag}>Schlagwort</button>
          <button onClick={a.exportPgn}>Export</button>
          {p.other && <button onClick={a.move}>Nach {POOL_LABEL[p.other]}</button>}
          <button className="danger" onClick={a.remove}>Löschen</button>
        </div>
      ) : (
        <button className="fab" aria-label="Neue Partie oder importieren" onClick={() => setSheet('add')}>+</button>
      )}

      {sheet === 'sort' && sheetBox('Sortieren', SORTS.map(x => (
        <button key={x.key} className={p.sort.key === x.key ? 'on' : ''} onClick={() => pick(x.key, x.dir)}>
          {x.label}{p.sort.key === x.key ? (p.sort.dir === 1 ? ' ▲' : ' ▼') : ''}
        </button>
      )))}
      {sheet === 'add' && sheetBox('Partie hinzufügen', <>
        <button onClick={() => openNewGame()}>+ Neue Partie am Brett eingeben</button>
        <button onClick={a.importOpen}>Importieren (PGN, Lichess, Chess.com)</button>
      </>)}
      {sheet === 'menu' && sheetBox(`Aktion für alle ${rows.length.toLocaleString('de')} ${p.filtering ? 'Treffer' : 'Partien'}`, <>
        <button onClick={() => p.setSel(new Set(rows.map(g => g.id!)))}>Alle auswählen …</button>
        <button onClick={a.analyzeBatch}>Reports erstellen</button>
        <button onClick={a.exportPgn}>Als PGN exportieren</button>
        <button onClick={a.tag}>Schlagwort setzen / entfernen</button>
        <div className="sheet-hint">Einzelne Partien auswählen: Partie lange gedrückt halten.</div>
      </>)}
      {p.dialogs}
    </div>
  );
}
