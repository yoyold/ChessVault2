// Smoke tests for the UI: the app boots on a seeded database, every view renders, and the main flows
// (opening a game, filtering, the phone layout) work without errors. They catch a view that throws on
// render – the failure a type check cannot see.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';
import { initApp, openGame, setView, state, type View } from './lib/store';
import { importPgnText } from './lib/importers';
import { db } from './lib/db';
import { saveNote } from './lib/notes';
import { addLines, createRep } from './lib/repertoire';
import { START_FEN } from './lib/tree';
import { ANNOTATED, SCHOLARS_MATE } from './test/fixtures';

const VIEWS: [View, string][] = [
  ['home', 'Übersicht'], ['db', 'Datenbank'], ['tournaments', 'Turniere'], ['players', 'Gegner'], ['analysis', 'Analyse'],
  ['repertoire', 'Repertoire'], ['training', 'Training'], ['notes', 'Notizen'], ['stats', 'Statistik'], ['settings', 'Einstellungen'],
];

const errors: unknown[] = [];

beforeAll(async () => {
  localStorage.setItem('caissa.settings', JSON.stringify({ me: 'Dony, Lukas', engineOn: false }));
  state.settings.me = 'Dony, Lukas';
  state.settings.engineOn = false;
  await importPgnText(SCHOLARS_MATE + '\n' + ANNOTATED, 'PGN', undefined, ['Verein']);
  await initApp();
  const rep = await createRep('b', 'Caro');
  await addLines(rep, [['e4', 'c6', 'd4', 'd5']]);
  await saveNote(START_FEN, 'Grundstellung', ['plan']);
  vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a); });
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('resize'));
});

describe('App', () => {
  it.each(VIEWS)('renders the %s view', async (view, label) => {
    errors.length = 0;
    render(<App />);
    fireEvent.click(screen.getAllByText(label, { selector: '.nav-label' })[0]);
    await waitFor(() => expect(state.view).toBe(view));
    await act(() => new Promise(r => setTimeout(r, 20)));
    expect(document.querySelector('main.main')!.children.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it('lists the imported games in the database view', async () => {
    act(() => setView('db'));
    render(<App />);
    expect(await screen.findAllByText(/Muster, Max/)).not.toHaveLength(0);
    expect(screen.getAllByText('2', { selector: '.nav-count' })).not.toHaveLength(0);
  });

  it('opens a game on the analysis board and shows its moves', async () => {
    const id = (await db.games.toArray()).find(g => g.white === 'Dony, Lukas')!.id!;
    render(<App />);
    await act(() => openGame(id));
    expect(state.view).toBe('analysis');
    expect(location.hash).toBe(`#/game/${id}`);
    expect(await screen.findAllByText('Qxf7#')).not.toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it('imports pasted PGN through the import dialog and filters the list', async () => {
    act(() => setView('db'));
    render(<App />);
    fireEvent.click(screen.getByText('Importieren', { selector: 'button' }));
    fireEvent.click(screen.getByText('Einfügen'));
    const pgn = SCHOLARS_MATE.replace('Muster, Max', 'Neu, Gegner').replace('2024.03.01', '2025.02.02');
    fireEvent.change(document.querySelector('textarea.paste')!, { target: { value: pgn } });
    fireEvent.click(screen.getByText('Importieren', { selector: '.modal-foot button' }));
    await waitFor(() => expect(state.allGames).toHaveLength(3));
    expect(await screen.findAllByText(/Neu, Gegner/)).not.toHaveLength(0);

    fireEvent.change(screen.getByPlaceholderText('Spieler, Turnier, Eröffnung, ECO, Jahr'), { target: { value: 'Neu' } });
    await waitFor(() => expect(screen.queryAllByText(/Muster, Max/)).toHaveLength(0));
    expect(screen.getAllByText(/Neu, Gegner/)).not.toHaveLength(0);
    act(() => { state.filter.q = ''; });
    expect(errors).toEqual([]);
  });

  it('names the running build at the bottom of the sidebar', () => {
    render(<App />);
    // The test run defines no build constants, so the tag says the build is an unbuilt one.
    expect(document.querySelector('.sidebar .build-tag')!.textContent).toBe('Build Entwicklung');
  });

  it('uses the phone layout with the "Mehr" sheet on narrow screens', async () => {
    (window as any).__narrow = true;
    window.dispatchEvent(new Event('resize'));
    render(<App />);
    fireEvent.click(screen.getByText('Mehr'));
    expect(screen.getByRole('dialog', { name: 'Weitere Bereiche' })).toBeTruthy();
    expect(screen.getByRole('dialog').querySelector('.build-tag')).toBeTruthy();
    fireEvent.click(screen.getAllByText('Statistik')[0]);
    await waitFor(() => expect(state.view).toBe('stats'));
    expect(screen.queryByRole('dialog')).toBeNull();
    (window as any).__narrow = false;
  });

  it('merges two spellings of a player from the suggestions', async () => {
    errors.length = 0;
    await importPgnText(SCHOLARS_MATE.replace('Muster, Max', 'Max Muster').replace('2024.03.01', '2025.06.06'), 'PGN');
    await act(() => initApp());
    act(() => setView('players'));
    render(<App />);
    fireEvent.click(screen.getByText('Namen zusammenführen'));
    const dialog = screen.getByRole('dialog', { name: 'Spielernamen zusammenführen' });
    expect(dialog.textContent).toContain('Max Muster');
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByText('Zusammenführen', { selector: '.merge-to button' }));
    await waitFor(() => expect(state.allGames.filter(g => g.black === 'Muster, Max')).toHaveLength(state.allGames.filter(g => /Muster/.test(g.black)).length));
    expect(ask).toHaveBeenCalledOnce();
    expect(await screen.findByText(/Keine Namen gefunden/)).toBeTruthy();
    ask.mockRestore();
    expect(errors).toEqual([]);
  });
});
