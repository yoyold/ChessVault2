// Builds src/lib/openings.json from the CC0 dataset lichess-org/chess-openings (a.tsv … e.tsv).
// Usage: node scripts/build-openings.mjs <folder-with-tsv>
//
// The table is keyed by position, not by the move order that led there, so that a line which reaches a
// known opening through a different order of moves is still recognised. The key is the same identity the
// position index uses (posKey in src/lib/posindex.ts): placement, side to move, castling, en passant.
import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chess.js';

const posKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

const dir = process.argv[2];
const out = {};
const clash = [];
let maxPly = 0;
for (const f of ['a', 'b', 'c', 'd', 'e']) {
  const lines = fs.readFileSync(path.join(dir, f + '.tsv'), 'utf8').split('\n').slice(1);
  for (const l of lines) {
    const [eco, name, pgn] = l.split('\t');
    if (!pgn) continue;
    const sans = pgn.replace(/\d+\.+\s*/g, '').replace(/[+#]/g, '').trim().split(/\s+/);
    const c = new Chess();
    for (const san of sans) c.move(san);
    const key = posKey(c.fen());
    // The dataset is free of transpositions between its own lines; a clash would mean two names for one
    // position, and the build should say so rather than let one of them win silently.
    if (out[key]) clash.push(`${out[key][1]} / ${name}`);
    out[key] = [eco, name];
    maxPly = Math.max(maxPly, sans.length);
  }
}
fs.writeFileSync('src/lib/openings.json', JSON.stringify(out));
console.log(Object.keys(out).length, 'openings, longest line', maxPly, 'plies');
if (clash.length) console.warn(clash.length, 'positions with more than one name:', clash.slice(0, 10));
