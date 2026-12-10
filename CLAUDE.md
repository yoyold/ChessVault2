# ChessVault2 – project conventions

## Language

- **Repository language is English**: commit messages, README and other docs, code comments, identifiers, workflow names.
- **The app's user interface stays German.** All user-visible strings (labels, toasts, dialogs, tooltips) are German;
  do not translate them. Some stored values are German too (e.g. the time-control classes `Klassisch`, `Fernschach`).

## Commits

- Commit as the repository owner: `Lukas D <70686089+yoyold@users.noreply.github.com>`.
  No co-author or tool attribution lines in commit messages.
- Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`.

## Compatibility – do not rename

Existing users have data under these names; changing them would orphan it:

- IndexedDB database `caissa`, localStorage keys `caissa.settings` / `caissa.sync` / `caissa.lastUser`
- sync branch `caissa-data`, backup file marker `app: 'caissa'`

## Data model notes

- An opening repertoire is one record in the games table with the flag `rep: 'w' | 'b'`. A colour can have several of them;
  the long-standing one keeps the fixed uid `repertoire-w` / `repertoire-b`, further ones get a uid of their own and carry
  their name in the PGN's `Event` header (see `repName`). They are kept out of `state.games` (see `state.reps`) but sync
  like a game.
- The repertoire suggestions (`suggestionGroups`) follow the owner's most frequent move in every position of theirs plus, up to ply 8,
  every alternative with a real share of the games, which is what makes a second opening of the same colour show up. The lines are grouped
  by opening family (`findOpening`, the part before the colon).
- Position notes are records in the games table too (flag `note`, uid `note-<hash>`), kept in `state.notes`.
- The position index (`src/lib/posindex.ts`, table `posidx`) is derived data: device-local, rebuilt from the
  moves, never synced or backed up. Repertoire gaps, suggestions and the opponent preparation read through it
  (`posStats`, `repIndex`), so they stay empty until it has caught up – the views say so while it builds.
- Comments have two authors: `Node.comment` (owner) and `Node.botComment` (engine/agent); `Node.vBot` marks a
  variation as machine-made. In PGN both are the command `[%bot]` (see `src/lib/annotator.ts`). A game whose
  `Annotator` header names a bot and carries no marker yet has its comments read as the bot's; `vBot` is set
  only by an explicit `[%bot]` marker, never derived from the header.
- The inbox (`inbox/` on the data repo's default branch) merges annotations into an already stored game.
- Changes to a stored game autosave (debounced in `bump()`, flushed when leaving); a new, never-saved game does not.

## Routing

- The open view and the game on the analysis board live in the URL hash (`src/lib/route.ts`, e.g. `#/db`, `#/game/42`).
  The build uses `base: './'` and has to keep working under any sub-path on hosts that serve no rewrites, so there are
  no path-based routes. `src/lib/store.ts` owns both directions (`syncRoute` / `applyRoute`).
- Overlays – dialogs, phone sheets, the selection mode – are closed by the back gesture through `useBackClose`,
  which stands one spare history entry in for them. Add it to a new overlay instead of handling `popstate` by hand.

## Layout and checks

- `src/lib/` – logic (PGN, game tree, engine, report, training, sync, store); `src/components/` – views.
- All sizes in `src/styles.css` go through `calc(N * var(--u))` so the display-size setting scales the whole UI.
- Before pushing: `npm run test:coverage` and `npm run build` (runs the type check). CI and the Pages deployment run both;
  a failing test stops the deployment.

## Tests

- Vitest with jsdom and `fake-indexeddb` (`vitest.config.ts`, setup in `src/test/setup.ts`). Tests sit next to
  the code as `*.test.ts(x)`; shared fixtures in `src/test/fixtures.ts`.
- `src/lib/*.test.ts` cover the logic; `data.test.ts` runs import, backup, store, repertoires and the position
  index against the real Dexie schema; `repertoire.test.ts` pins what the repertoire reads out of the games –
  the statistics, gaps, suggestions and preparation, above all the cases that only hold because both sides are
  read by position; `sync.test.ts` runs the GitHub sync against an in-memory fake of the
  Git Data API; `masters.test.ts` and `tablebase.test.ts` do the same for the two Lichess services with a
  stubbed `fetch` – the rate limit both of them share is pinned in `masters.test.ts` alone; `report.test.ts` scripts the engine instead of loading Stockfish.
- `src/App.test.tsx` boots the app on a seeded database and renders every view; it fails on any `console.error`.
- New logic in `src/lib/` gets a test; a new view gets an entry in the view list of `App.test.tsx`.
- Property tests with `fast-check` sit in the same files under `describe('properties')`: the PGN round trip
  (`pgn.test.ts`), time controls and clocks, the review schedule, the filter (setting one more field only narrows)
  and the position keys (`posindex.test.ts`). Logic with an inverse (write/read) or an invariant gets one; build
  generated data from a list of choices (see `gameArb`) so a failure shrinks to a small case.
- `npm run test:coverage` runs the tests with the coverage floors of `vitest.config.ts` (global and `src/lib/**`);
  CI and the deployment run it instead of `npm test`. Raise the floors when a change lifts the numbers.
