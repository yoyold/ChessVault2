# ChessVault2 – a chess database in the browser

A free, web-based game database: import your games, search and filter them, analyse with Stockfish, generate game
reports and train on your own mistakes. It is a purely static web app – no server of your own is needed.

The user interface is in German.

## Features

- **Overview**: recent games, current form, rating, today's training.
- **Database**: import from PGN files (large collections too), by pasting, or straight from **Lichess** and **Chess.com**. Duplicates are detected.
- **Search and filters**: full-text search, White/Black (optionally ignoring colours), result, year, rating, ECO range, opening name, move sequence, number of moves, time control, tags, favourites, "with report only". Results are coloured from your own point of view.
- **Analysis board**: live Stockfish analysis (1–5 lines), evaluation bar, entering/promoting/deleting variations, editing game details, pasting and copying PGN/FEN, and **Neu** for entering a game from scratch. Changes to a stored game are saved automatically. Autoplay (space bar) replays the game move by move, **Drohung** (D) shows what the opponent is preparing, **Fokus** (Z, Esc to leave) leaves the board on its own without the side panel, the engine and the evaluation bar, and **Stellung aufbauen** sets up a position by hand.
- **Play against Stockfish**: **Spielen** starts a game from the position on the board at a chosen strength (1350 Elo up to full strength, via `UCI_Elo`). The evaluation and the engine lines stay hidden while it runs; the moves go into the notation, and stepping back and playing another move takes one back.
- **Opening report**: everything your own database knows about the position on the board – how it fares, the line it plays most often, the most successful move, who plays it, the trend over the years, model games and your own record against the database average, with your repertoire marked. Found through the position index, so transpositions count.
- **Lichess explorer**: the **Lichess** tab shows the masters database or the games played on lichess.org, filtered by speed and rating. The Lichess games need a Lichess access token without any scope (settings → Lichess); it stays in the browser and is sent to the explorer only.
- **Endgame tablebase**: with at most seven men on the board an "Endspiel" tab appears with the Syzygy verdict from Lichess – win, draw or loss, distance to mate and the DTZ counter for every legal move.
- **Annotating**: move, position and motif symbols, text before and after a move, coloured arrows and squares (stored as `%cal`/`%csl`).
- **Engine and bot annotations**: comments and variations from an engine or an agent (Stockfish lines, the game report, Hermes, Lichess analysis) are shown in red, apart from your own; they can be marked or unmarked by hand. Stored in PGN as `[%bot]`; a game whose `Annotator` names a bot counts as machine-annotated. A comment starting with `Stockfish:` is shown with 🐟, one starting with `Hermes:` (or another configured bot name) with 🤖.
- **Game report**: every move is classified (great move … blunder), accuracy per side and per game phase (opening, middlegame, endgame), evaluation graph with hover and click-to-jump, key moments with the better move.
- **Background analysis**: reports for many games while you keep working.
- **Repertoire**: opening repertoires per colour – several of them where a colour plays several openings, each under a name of its own
  („London“, „Damengambit“). They are built from suggestions out of your own games, on the board, or by adding the current line, and each
  shows its gaps (opponent moves it has no answer to). The suggestions come grouped by opening – every opening you play often enough with
  that colour, not just your most frequent one – and a group can be taken over as a repertoire of its own; groups your repertoires already
  cover stay folded away. Gaps, suggestions and the preparation read positions rather than move sequences, so a
  line the repertoire answers under another move order counts as covered and is not offered twice. Taking a line over from the board or from the preparation asks which repertoire it
  goes into.
- **Opening trainer**: quizzes your repertoire moves on the same spaced-repetition schedule.
- **Training**: your own mistakes and blunders as exercises, on a spaced-repetition schedule (SM-2: 1, 3, then growing days; failed ones after ten minutes).
- **Tournaments**: your tournaments taken from the database with score, average opponent rating and performance; expandable down to the single game.
- **Opponents**: every name in the database apart from your own, with its record and your score against it. The dossier of a player you
  have faced reads from your side – your score against them, by colour, your openings in those games, the shared
  tournaments, the years and the games themselves; for a player you have never met it shows that player's own
  numbers instead. Its **preparation** panel lays the lines they play over your own repertoire and marks the gaps –
  every gap with the move you usually play in that position, ready to be taken into one of your repertoires with one click. A line
  answered by any repertoire of that colour counts as covered, move order aside – a transposition into one of your lines is followed
  instead of being reported as a gap.
- **Merging player names**: one player written several ways („Carlsen, Magnus“, „Magnus Carlsen“, „Carlsen, M.“) becomes one
  name. The opponents page suggests the names that look like one person – the same words in another order or without accents, or
  a first name cut to an initial where exactly one full name fits – and any names can be merged by hand, from the list or a
  dossier. The chosen name is written into the game and its PGN in both pools, and syncs like any other change.
- **Opening tree by position**: statistics from your own database for the current position – transpositions included – with the games that reach it. Any position can also be used as a database filter.
- **Position notes**: text and tags attached to a position rather than a game; the note shows up in every game that reaches the position. A notes page lists and searches them.
- **Statistics**: score by colour, opening (with accuracy), opponent strength, year, tournament, opponent and time control; rating history; errors per game; period filter; several own player names.
- **Device sync** through a private GitHub repository and a **full backup** as a file.
- Dark and light theme, adjustable display size, desktop and mobile.
- **Deep links and the back button**: every view has its own address (`#/db`, `#/game/42`), so a reload keeps the place and a
  game can be bookmarked. Back – the browser's button or a phone's back gesture – steps through the views and first closes an
  open dialog, sheet or selection instead of leaving the app.

## Run locally

```bash
npm install
npm run dev
```

Tests (Vitest; logic, storage, sync and a render of every view):

```bash
npm test                # once
npm run test:watch      # while working
npm run test:coverage   # with a coverage report
```

Pull requests and every deployment run the tests first; a failing test stops the deployment.

## Free hosting (GitHub Pages)

1. Push this project to a GitHub repository (branch `main`).
2. In the repository: **Settings → Pages → Build and deployment → Source: "GitHub Actions"**.
3. The included workflow `.github/workflows/deploy.yml` builds and publishes the app on every push.
   It is then available at `https://<user>.github.io/<repo>/`.

Any static host works as well (Cloudflare Pages, Netlify, Codeberg Pages): build command `npm run build`, output folder `dist`.

## Sync between devices

The browser keeps the database locally (IndexedDB) as a fast working copy. To have the same data on every device,
ChessVault2 syncs it through a **private GitHub repository** that belongs to you alone:

1. Create a private repository (e.g. `chessvault-data`) and tick "Add a README file".
2. Create a *fine-grained personal access token* limited to that repository, with permission **Contents: Read and write**.
3. In the app, under **Einstellungen → Geräte-Sync**, enter the repository (`user/chessvault-data`) and the token – once per device.

After that the sync runs automatically (on start, after changes, when returning to the tab). Per game the most recent change wins;
deletions are synced too. Synced data: games with variations and comments, reports, training state, favourites and tags.
The data is stored unencrypted as JSON shards on the branch `caissa-data`; the branch is rewritten without history on every sync
so the repository does not grow.

## Letting an agent save games (inbox)

Any tool that can make a GitHub commit can add games: it commits plain PGN files to the folder `inbox/` on the
**default branch** of the data repository. On its next sync the app imports them (duplicates skipped), tags them
`Eingang` and deletes the files. While the app is open it checks every few minutes.

For [Hermes Agent](https://github.com/NousResearch/hermes-agent) there is a ready-made skill in
[`agent/chessvault-inbox/`](agent/chessvault-inbox/) – a `SKILL.md` plus `save_pgn.sh`:

1. Create a second fine-grained token for the data repository (Contents: Read and write) for the agent,
   so it can be revoked on its own.
2. Copy the folder `agent/chessvault-inbox/` into the agent's skills directory (usually `~/.hermes/skills/`).
3. Put `CHESSVAULT_REPO=yourname/chessvault-data` and `CHESSVAULT_TOKEN=…` into the agent's environment
   (e.g. `~/.hermes/.env`).

Then ask it e.g. "save this game to ChessVault" or "annotate my last game". The skill tells the agent to add `[Annotator "Hermes"]`, so its comments appear in the bot colour; sending a game that is already stored adds the agent's annotations to it. The script only needs `bash`, `curl` and `base64`.

## Tech and licences

React, Vite, TypeScript (MIT) · chess.js (BSD-2) · Chessground (GPL-3.0) · Stockfish 19 lite WASM via stockfish.js (GPL-3.0) ·
Dexie (Apache-2.0) · fonts Archivo, Source Sans 3, JetBrains Mono (OFL) · opening names from lichess-org/chess-openings (CC0).
ChessVault2 itself is licensed under GPL-3.0-or-later.
