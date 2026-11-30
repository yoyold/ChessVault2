import { ReactNode, RefObject, useEffect, useRef, useState } from 'react';
import { normalizeDate } from '../lib/meta';
import { useBackClose } from '../lib/route';

const ICONS: Record<string, string> = {
  db: 'M4 5c0-1.1 2.7-2 6-2s6 .9 6 2v10c0 1.1-2.7 2-6 2s-6-.9-6-2V5zM4 5c0 1.1 2.7 2 6 2s6-.9 6-2M4 10c0 1.1 2.7 2 6 2s6-.9 6-2',
  board: 'M3 3h14v14H3zM10 3v14M3 10h14',
  trophy: 'M6.5 3h7v4a3.5 3.5 0 0 1-7 0zM6.5 4.5H4V6a2.5 2.5 0 0 0 2.6 2.5M13.5 4.5H16V6a2.5 2.5 0 0 1-2.6 2.5M10 10.5V14M7 17h6M8 14h4v3H8z',
  tree: 'M5 3v14M5 7h5a3 3 0 0 1 3 3v0M5 13h9M13 10h3M14 13h2',
  note: 'M5 3h7l3 3v11H5zM12 3v3h3M7.5 10h5M7.5 13h5',
  chart: 'M3 17h14M5 13.5l3.5-4 3 2.5L16 6',
  settings: 'M3 6h7m5 0h2M3 14h2m5 0h7M12.5 4v4M7.5 12v4',
  home: 'M3 9.5L10 4l7 5.5V17h-4.5v-4.5h-5V17H3z',
  target: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zM13 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM10 10h.01',
  search: 'M13 8.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0zM12 12l5 5',
  more: 'M4 6h12M4 10h12M4 14h12',
  filter: 'M3 4.5h14l-5.5 6.2V16l-3-1.6v-3.7z',
};
export function Icon({ name }: { name: string }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useBackClose(true, onClose); // the dialog is only mounted while it is open
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Schließen">✕</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

const UNKNOWN_DATE = '????.??.??';

/** 'YYYY.MM.DD' -> 'YYYY-MM-DD' for the native picker; '' for the partial dates PGN allows. */
const isoOfPgnDate = (v: string) => {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(v);
  if (!m) return '';
  const [, y, mo, d] = m;
  const t = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  const real = t.getUTCFullYear() === +y && t.getUTCMonth() + 1 === +mo && t.getUTCDate() === +d;
  return real ? `${y}-${mo}-${d}` : '';
};

/**
 * PGN date: a calendar picker for complete dates, with a text fallback for the partial ones PGN allows
 * (`2024.??.??` for an old game whose day is unknown). Emits the normalized PGN form.
 */
export function DateInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const iso = isoOfPgnDate(value);
  const [free, setFree] = useState(!iso && !!value && value !== UNKNOWN_DATE);
  return (
    <span className="date-input">
      {free ? (
        <input
          value={value === UNKNOWN_DATE ? '' : value}
          placeholder="JJJJ.MM.TT"
          onChange={e => onChange(e.target.value)}
          onBlur={e => onChange(normalizeDate(e.target.value))}
        />
      ) : (
        <input
          type="date"
          value={iso}
          onChange={e => onChange(e.target.value ? e.target.value.replace(/-/g, '.') : UNKNOWN_DATE)}
        />
      )}
      <button
        type="button"
        className="btn small"
        title={free ? 'Datum im Kalender wählen' : 'Nur Jahr oder Jahr und Monat eingeben'}
        onClick={() => { setFree(!free); onChange(normalizeDate(value)); }}
      >{free ? 'Kalender' : 'Ungenau'}</button>
    </span>
  );
}

export function WdlBar({ w, d, b }: { w: number; d: number; b: number }) {
  const t = w + d + b || 1;
  const pc = (x: number) => `${(100 * x) / t}%`;
  const lab = (x: number) => (x / t >= 0.14 ? Math.round((100 * x) / t) + '%' : '');
  return (
    <div className="wdl" title={`+${w} =${d} −${b}`}>
      <div className="wdl-w" style={{ width: pc(w) }}>{lab(w)}</div>
      <div className="wdl-d" style={{ width: pc(d) }}>{lab(d)}</div>
      <div className="wdl-b" style={{ width: pc(b) }}>{lab(b)}</div>
    </div>
  );
}

/** Re-renders on viewport changes so a component can lay itself out differently on phones. */
export function useMedia(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const h = () => setMatch(mq.matches);
    h();
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [query]);
  return match;
}

/**
 * The wheel over an element steps through the moves instead of scrolling the page: down one move
 * forward, up one move back. Deltas are added up, so one notch of a mouse wheel is exactly one move
 * and a trackpad does not race through the game; a pause or a change of direction starts over.
 */
export function useWheelNav(
  ref: RefObject<HTMLElement | null>,
  step: (dir: 1 | -1) => void,
  enabled = true,
) {
  const fn = useRef(step);
  fn.current = step;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const STEP = 40; // normalized pixels per move – a wheel notch is 100 (Chrome) or 3 lines (Firefox)
    let acc = 0;
    let last = 0;
    const h = (e: WheelEvent) => {
      if (e.ctrlKey) return; // pinch or browser zoom
      e.preventDefault();
      const d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1);
      if (!d) return;
      if (e.timeStamp - last > 250 || Math.sign(d) !== Math.sign(acc)) acc = 0;
      last = e.timeStamp;
      acc += d;
      if (Math.abs(acc) < STEP) return;
      acc = 0;
      fn.current(d > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, [ref, enabled]);
}
