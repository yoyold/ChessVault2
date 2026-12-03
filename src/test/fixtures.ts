// Shared test data and helpers.
import { db, GameMeta } from '../lib/db';

export const SCHOLARS_MATE = `[Event "Club Championship"]
[Site "Ostertal"]
[Date "2024.03.01"]
[Round "1"]
[White "Dony, Lukas"]
[Black "Muster, Max"]
[Result "1-0"]
[TimeControl "5400+30"]

1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6?? 4. Qxf7# 1-0
`;

export const ANNOTATED = `[Event "Training"]
[Site "?"]
[Date "2024.05.10"]
[Round "?"]
[White "A"]
[Black "B"]
[Result "*"]

{Start} 1. e4 {[%clk 0:05:00] [%eval 0.30] King's pawn} e5 $1 (1... c5 {Sicilian} 2. Nf3 (2. c3 $5) 2... d6)
2. Nf3 {[%cal Gg1f3,Re7e5] [%csl Ye4]} Nc6 *
`;

/** A minimal game record as `metaFromPgn` would produce it, for tests that need rows without PGN parsing. */
export function meta(p: Partial<GameMeta> = {}): GameMeta {
  const uid = p.uid ?? p.hash ?? Math.random().toString(36).slice(2);
  return {
    white: 'White', black: 'Black', whiteElo: 0, blackElo: 0, result: '*', date: '2024.01.01', year: 2024,
    event: '', site: '', round: '', eco: '', opening: '', moves: '', plies: 0, tc: '', source: 'Test', fav: false,
    tags: [], hash: uid, added: 0, uid, shard: 0, updated: 0, dirty: 0, ...p,
  };
}

export async function resetDb() {
  await Promise.all([db.games.clear(), db.pgns.clear(), db.reports.clear(), db.kv.clear(), db.posidx.clear()]);
}
