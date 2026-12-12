// Player titles as PGN carries them in the `WhiteTitle` / `BlackTitle` headers (Lichess and Chess.com
// write them on export). Shown as a badge in front of the name; the game-data dialog offers the list.

/** FIDE titles first, then the national and online ones; the labels are the UI's (German). */
export const TITLES: { code: string; label: string }[] = [
  { code: 'GM', label: 'Großmeister' },
  { code: 'IM', label: 'Internationaler Meister' },
  { code: 'FM', label: 'FIDE-Meister' },
  { code: 'CM', label: 'Candidate Master' },
  { code: 'WGM', label: 'Großmeisterin' },
  { code: 'WIM', label: 'Internationale Meisterin' },
  { code: 'WFM', label: 'FIDE-Meisterin' },
  { code: 'WCM', label: 'Woman Candidate Master' },
  { code: 'NM', label: 'Nationaler Meister' },
  { code: 'WNM', label: 'Nationale Meisterin' },
  { code: 'LM', label: 'Lichess Master' },
  { code: 'BOT', label: 'Bot' },
];

const KNOWN = new Map(TITLES.map(t => [t.code, t.label]));

/**
 * The title in its canonical spelling ("gm", " GM " → "GM"), or '' for none. A header of "?" or "-"
 * means no title; an unknown code is kept as written (upper case), since it is what the file says.
 */
export function normTitle(raw: string | undefined): string {
  const t = (raw ?? '').trim().replace(/\.$/, '').toUpperCase();
  if (!t || t === '?' || t === '-') return '';
  return /^[A-Z]{1,4}$/.test(t) ? t : '';
}

/** The tooltip of a badge: the title spelt out where it is known, otherwise the code itself. */
export const titleLabel = (code: string) => KNOWN.get(code) ?? code;
