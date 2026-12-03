import { describe, expect, it } from 'vitest';
import { authorBadge, botNames, isBotAnnotator } from './annotator';

describe('annotator', () => {
  it('knows the default bots', () => {
    expect(botNames()).toContain('stockfish');
    expect(isBotAnnotator('Stockfish 17.1')).toBe(true);
    expect(isBotAnnotator('lichess.org')).toBe(true);
    expect(isBotAnnotator('Lukas')).toBe(false);
    expect(isBotAnnotator('?')).toBe(false);
    expect(isBotAnnotator(undefined)).toBe(false);
  });

  it('reads the bot list from the settings', () => {
    localStorage.setItem('caissa.settings', JSON.stringify({ bots: 'Coach; Robo' }));
    expect(botNames()).toEqual(['coach', 'robo']);
    expect(isBotAnnotator('Stockfish')).toBe(false);
    expect(isBotAnnotator('RoboCoach')).toBe(true);
  });

  it('falls back to the defaults on broken settings', () => {
    localStorage.setItem('caissa.settings', '{broken');
    expect(botNames()).toContain('hermes');
  });

  it('splits a leading author off machine comments', () => {
    expect(authorBadge('Stockfish: +0.4')).toEqual({ badge: '🐟', author: 'Stockfish', rest: '+0.4' });
    expect(authorBadge('Hermes: White is better.')).toMatchObject({ badge: '🤖', author: 'Hermes' });
    expect(authorBadge('Note: my own idea')).toBeNull();
    expect(authorBadge('no author here')).toBeNull();
  });
});
