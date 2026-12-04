import { describe, expect, it } from 'vitest';
import { build, buildDetails, buildLabel, buildNumber, type Build } from './build';

const built: Build = { version: '1.2.3', time: '2026-12-04T15:27:09.000Z', commit: 'a1b2c3d' };
const unbuilt: Build = { version: '', time: '', commit: '' };

describe('build identity', () => {
  it('turns the build time into a build number that rises with every build', () => {
    expect(buildNumber(built)).toBe('20261204.1527');
    expect(buildNumber({ ...built, time: '2026-12-04T15:28:00.000Z' }) > buildNumber(built)).toBe(true);
    expect(buildNumber({ ...built, time: '2027-01-01T00:00:00.000Z' }) > buildNumber(built)).toBe(true);
  });

  it('reads the number in UTC, so every device shows the same one', () => {
    expect(buildNumber({ ...built, time: '2026-12-04T23:30:00.000Z' })).toBe('20261204.2330');
  });

  it('says so instead of inventing a number when the app was not built', () => {
    expect(buildNumber(unbuilt)).toBe('');
    expect(buildNumber({ ...built, time: 'not a date' })).toBe('');
    expect(buildLabel(unbuilt)).toBe('Build Entwicklung');
    expect(buildDetails(unbuilt)).toBe('Version unbekannt · Build Entwicklung (nicht gebaut)');
  });

  it('labels a build with its number, version and commit', () => {
    expect(buildLabel(built)).toBe('Build 20261204.1527');
    const details = buildDetails(built);
    expect(details).toContain('Version 1.2.3');
    expect(details).toContain('Build 20261204.1527 (UTC)');
    expect(details).toContain('Commit a1b2c3d');
  });

  // The dev server and the test run leave the constants undefined; `vite build` fills them in.
  it('falls back to empty strings when nothing was defined at build time', () => {
    expect(build).toEqual({ version: '', time: '', commit: '' });
  });
});
