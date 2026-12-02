import React, { useState } from 'react';
import { Chess, validateFen } from 'chess.js';
import type { Square } from 'chess.js';
import { Modal } from './ui';
import { openNewGame } from '../lib/store';
import { START_FEN } from '../lib/tree';

/**
 * Setting up a position by hand: pick a piece, click the squares. The FEN is built as you go and can
 * also be typed, so a position from somewhere else lands here too. "Übernehmen" opens it as a new game.
 */
const FILES = 'abcdefgh';
const RANKS = '87654321';
/** The pieces are drawn as the filled glyphs and coloured by CSS, as in the promotion box. */
const GLYPH: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const WHITE_MEN = ['K', 'Q', 'R', 'B', 'N', 'P'];
const BLACK_MEN = ['k', 'q', 'r', 'b', 'n', 'p'];

type Pieces = Record<string, string>;
type Flag = 'K' | 'Q' | 'k' | 'q';

const placementOf = (p: Pieces): string =>
  [...RANKS].map(r => {
    let row = '', empty = 0;
    for (const f of FILES) {
      const pc = p[f + r];
      if (pc) { if (empty) { row += empty; empty = 0; } row += pc; } else empty++;
    }
    return row + (empty || '');
  }).join('/');

/** Reads a placement field back into squares; null when it is malformed. */
function parsePlacement(placement: string): Pieces | null {
  const rows = placement.split('/');
  if (rows.length !== 8) return null;
  const out: Pieces = {};
  for (let i = 0; i < 8; i++) {
    let f = 0;
    for (const ch of rows[i]) {
      if (ch >= '1' && ch <= '8') f += +ch;
      else if ('kqrbnpKQRBNP'.includes(ch)) { if (f > 7) return null; out[FILES[f] + RANKS[i]] = ch; f++; }
      else return null;
    }
    if (f !== 8) return null;
  }
  return out;
}

/** Which castling rights the placement still allows – king and rook have to be on their squares. */
const allowedCastling = (p: Pieces): Record<Flag, boolean> => ({
  K: p.e1 === 'K' && p.h1 === 'R', Q: p.e1 === 'K' && p.a1 === 'R',
  k: p.e8 === 'k' && p.h8 === 'r', q: p.e8 === 'k' && p.a8 === 'r',
});

/** What is wrong with the position, in German, or '' when it can be played. */
function problemOf(fen: string, pieces: Pieces, turn: 'w' | 'b'): string {
  const board = fen.split(' ')[0];
  const kings = (s: string) => [...board].filter(c => c === s).length;
  if (kings('K') !== 1 || kings('k') !== 1) return 'Jede Seite braucht genau einen König.';
  const rows = board.split('/');
  if (/[pP]/.test(rows[0]) || /[pP]/.test(rows[7])) return 'Bauern dürfen nicht auf der 1. oder 8. Reihe stehen.';
  if (!validateFen(fen).ok) return 'Diese Stellung ist nicht gültig.';
  try {
    const c = new Chess(fen);
    // The side that is not to move must not stand in check – such a position cannot have arisen.
    const theirKing = Object.keys(pieces).find(sq => pieces[sq] === (turn === 'w' ? 'k' : 'K'));
    if (theirKing && c.isAttacked(theirKing as Square, turn)) {
      return `${turn === 'w' ? 'Schwarz' : 'Weiß'} steht im Schach, ist aber nicht am Zug.`;
    }
  } catch { return 'Diese Stellung ist nicht gültig.'; }
  return '';
}

export function BoardEditor({ fen, onClose }: { fen: string; onClose: () => void }) {
  const field = (i: number) => fen.split(' ')[i] ?? '';
  const [pieces, setPieces] = useState<Pieces>(parsePlacement(field(0)) ?? {});
  const [turn, setTurn] = useState<'w' | 'b'>(field(1) === 'b' ? 'b' : 'w');
  const [cast, setCast] = useState(new Set([...field(2)].filter(c => 'KQkq'.includes(c)) as Flag[]));
  // En passant and the counters come from the FEN and are dropped as soon as the board is touched.
  const [ep, setEp] = useState(/^[a-h][36]$/.test(field(3)) ? field(3) : '');
  const [counters, setCounters] = useState(`${field(4) || 0} ${field(5) || 1}`);
  const [sel, setSel] = useState('K'); // the piece on the cursor, '' = eraser
  const [raw, setRaw] = useState<string | null>(null); // a FEN being typed, which the board follows

  const allowed = allowedCastling(pieces);
  const castling = (['K', 'Q', 'k', 'q'] as Flag[]).filter(c => cast.has(c) && allowed[c]).join('');
  const built = `${placementOf(pieces)} ${turn} ${castling || '-'} ${ep || '-'} ${counters}`;
  const problem = problemOf(built, pieces, turn);

  const edit = (f: (p: Pieces) => void) => {
    const next = { ...pieces };
    f(next);
    setPieces(next);
    setEp('');
    setRaw(null);
  };
  const onSquare = (sq: string, e: React.MouseEvent) => {
    e.preventDefault();
    const clear = e.button === 2 || !sel || pieces[sq] === sel;
    edit(p => { if (clear) delete p[sq]; else p[sq] = sel; });
  };
  const load = (text: string) => {
    setRaw(text);
    const parts = text.trim().split(/\s+/);
    const p = parsePlacement(parts[0] ?? '');
    if (!p) return;
    setPieces(p);
    setTurn(parts[1] === 'b' ? 'b' : 'w');
    setCast(new Set([...(parts[2] ?? '')].filter(c => 'KQkq'.includes(c)) as Flag[]));
    setEp(/^[a-h][36]$/.test(parts[3] ?? '') ? parts[3] : '');
    setCounters(`${/^\d+$/.test(parts[4] ?? '') ? parts[4] : 0} ${/^\d+$/.test(parts[5] ?? '') ? parts[5] : 1}`);
  };
  const reset = (f: string) => { load(f); setRaw(null); };

  const palette = (men: string[], colour: 'w' | 'b') => (
    <div className="ed-pal">
      {men.map(m => (
        <button key={m} className={'ed-man' + (sel === m ? ' on' : '')} onClick={() => setSel(m)} title="Figur wählen, dann auf ein Feld klicken">
          <span className={'pc ' + colour}>{GLYPH[m.toLowerCase()]}</span>
        </button>
      ))}
    </div>
  );

  return (
    <Modal title="Stellung aufbauen" onClose={onClose} wide>
      <div className="ed">
        <div className="ed-left">
          {palette(BLACK_MEN, 'b')}
          <div className="ed-board" onContextMenu={e => e.preventDefault()}>
            {[...RANKS].map(r => [...FILES].map(f => {
              const sq = f + r;
              const pc = pieces[sq];
              return (
                <div key={sq} className="ed-sq" title={sq} onMouseDown={e => onSquare(sq, e)}>
                  {pc && <span className={'pc ' + (pc === pc.toUpperCase() ? 'w' : 'b')}>{GLYPH[pc.toLowerCase()]}</span>}
                  {f === 'a' && <span className="ed-rank">{r}</span>}
                  {r === '1' && <span className="ed-file">{f}</span>}
                </div>
              );
            }))}
          </div>
          {palette(WHITE_MEN, 'w')}
        </div>

        <div className="ed-side">
          <button className={'btn small' + (sel === '' ? ' on' : '')} onClick={() => setSel('')} title="Felder leeren">⌫ Radierer</button>
          <div className="muted small">Figur wählen, dann auf die Felder klicken. Rechtsklick – oder ein Klick auf dieselbe Figur – leert ein Feld.</div>

          <label className="ed-label">Am Zug</label>
          <div className="seg">
            <button className={turn === 'w' ? 'on' : ''} onClick={() => { setTurn('w'); setRaw(null); }}>Weiß</button>
            <button className={turn === 'b' ? 'on' : ''} onClick={() => { setTurn('b'); setRaw(null); }}>Schwarz</button>
          </div>

          <label className="ed-label">Rochaderechte</label>
          <div className="ed-cast">
            {([['K', 'Weiß 0-0'], ['Q', 'Weiß 0-0-0'], ['k', 'Schwarz 0-0'], ['q', 'Schwarz 0-0-0']] as [Flag, string][]).map(([c, label]) => (
              <label key={c} title={allowed[c] ? '' : 'König oder Turm steht nicht auf dem Ausgangsfeld'}>
                <input
                  type="checkbox" disabled={!allowed[c]} checked={cast.has(c) && allowed[c]}
                  onChange={e => { const n = new Set(cast); if (e.target.checked) n.add(c); else n.delete(c); setCast(n); setRaw(null); }}
                />
                {label}
              </label>
            ))}
          </div>

          <div className="row">
            <button className="btn small" onClick={() => reset(START_FEN)}>Grundstellung</button>
            <button className="btn small" onClick={() => reset('8/8/8/8/8/8/8/8 w - - 0 1')}>Leeren</button>
            <button className="btn small" onClick={() => reset(fen)}>Brettstellung</button>
          </div>

          <label className="ed-label">FEN</label>
          <input className="ed-fen" value={raw ?? built} spellCheck={false} onChange={e => load(e.target.value)} />
          <div className={problem ? 'ed-problem' : 'muted small'}>{problem || 'Diese Stellung kann gespielt werden.'}</div>
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" disabled={!!problem} onClick={() => { openNewGame(built); onClose(); }}>Übernehmen</button>
      </div>
    </Modal>
  );
}
