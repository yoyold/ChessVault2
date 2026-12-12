import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { normTitle, titleLabel, TITLES } from './titles';

describe('normTitle', () => {
  it('brings a title into its canonical spelling', () => {
    expect(normTitle('GM')).toBe('GM');
    expect(normTitle(' wgm ')).toBe('WGM');
    expect(normTitle('IM.')).toBe('IM');
  });

  it('reads no title from an empty, unknown or malformed header', () => {
    for (const raw of [undefined, '', ' ', '?', '-', 'Großmeister', 'G M', 'GMXYZ']) expect(normTitle(raw)).toBe('');
  });

  it('keeps a code it does not know as the file writes it', () => {
    expect(normTitle('afm')).toBe('AFM');
    expect(titleLabel('AFM')).toBe('AFM');
    expect(titleLabel('GM')).toBe('Großmeister');
  });

  describe('properties', () => {
    it('is idempotent and returns every listed title unchanged', () => {
      fc.assert(fc.property(fc.string(), s => normTitle(normTitle(s)) === normTitle(s)));
      for (const t of TITLES) expect(normTitle(t.code.toLowerCase())).toBe(t.code);
    });
  });
});
