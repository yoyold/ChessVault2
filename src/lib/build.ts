/**
 * Build identity, shown at the bottom of the app and in the settings.
 *
 * `vite.config.ts` replaces the three constants below at build time. The dev server and the
 * test run leave them undefined, which the fallbacks turn into an unbuilt ("Entwicklung") run.
 */
declare const __BUILD_VERSION__: string;
declare const __BUILD_TIME__: string;
declare const __BUILD_COMMIT__: string;

export type Build = { version: string; time: string; commit: string };

export const build: Build = {
  version: typeof __BUILD_VERSION__ === 'undefined' ? '' : __BUILD_VERSION__,
  time: typeof __BUILD_TIME__ === 'undefined' ? '' : __BUILD_TIME__,
  commit: typeof __BUILD_COMMIT__ === 'undefined' ? '' : __BUILD_COMMIT__,
};

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The build number: the build's UTC time as `YYYYMMDD.HHmm`, so it rises with every build and
 * reads the same on every device. Empty when the app was not built (dev server, tests).
 */
export function buildNumber(b: Build = build): string {
  const d = new Date(b.time);
  if (!b.time || Number.isNaN(d.getTime())) return '';
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}.${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

/** Short label for the sidebar, e.g. `Build 20261204.1527`. */
export function buildLabel(b: Build = build): string {
  const n = buildNumber(b);
  return n ? `Build ${n}` : 'Build Entwicklung';
}

/** The whole identity for a tooltip or the settings line, e.g. `Version 1.0.0 · Build … · Commit … · 04.12.2026, 16:27`. */
export function buildDetails(b: Build = build): string {
  const n = buildNumber(b);
  return [
    b.version ? `Version ${b.version}` : 'Version unbekannt',
    n ? `Build ${n} (UTC)` : 'Build Entwicklung (nicht gebaut)',
    b.commit ? `Commit ${b.commit}` : null,
    n ? `Gebaut am ${new Date(b.time).toLocaleString('de')}` : null,
  ].filter(Boolean).join(' · ');
}
