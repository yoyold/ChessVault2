import { addGames, db, GameMeta, updateGame } from './db';
import { dupKeys, metaFromPgn } from './meta';
import { parseGame, serializeGame, splitPgn } from './pgn';
import { addMove, Node } from './tree';

export interface ImportResult { added: number; duplicates: number; failed: number; online: number; merged: number }

export async function importPgnText(text: string, source: string, onProgress?: (done: number, total: number) => void, tags: string[] = [], merge = false): Promise<ImportResult> {
  const parts = splitPgn(text);
  const known = new Set<string>();
  const idOf = new Map<string, number>();
  await db.games.each(g => {
    if (g.deleted || g.rep || g.note) return; // tombstones may be imported again; reps and notes are not games
    for (const key of dupKeys(g)) { known.add(key); idOf.set(key, g.id!); }
  });
  const res: ImportResult = { added: 0, duplicates: 0, failed: 0, online: 0, merged: 0 };
  let batch: { meta: GameMeta; pgn: string }[] = [];
  for (let i = 0; i < parts.length; i++) {
    try {
      const meta = metaFromPgn(parts[i], source);
      if (tags.length) meta.tags = [...tags];
      const keys = dupKeys(meta);
      const hit = keys.find(key => known.has(key)); // the stored game this one repeats, if any
      if (!meta.plies && meta.white === '?' && meta.black === '?') res.failed++;
      else if (hit) {
        const id = idOf.get(hit); // missing while the match is still in `batch` – nothing to merge into yet
        if (merge && id !== undefined && await mergeInto(id, parts[i])) res.merged++;
        else res.duplicates++;
      }
      else { for (const key of keys) known.add(key); batch.push({ meta, pgn: parts[i] }); res.added++; if (meta.online) res.online++; }
    } catch { res.failed++; }
    if (batch.length >= 500 || i === parts.length - 1) {
      await addGames(batch);
      batch = [];
      onProgress?.(i + 1, parts.length);
      await new Promise(r => setTimeout(r));
    }
  }
  return res;
}

export async function fetchLichess(user: string, max: number, perf: string, onStatus: (s: string) => void): Promise<string> {
  // clocks=true puts [%clk …] on every move, which is what the time usage reads
  const p = new URLSearchParams({ max: String(max), opening: 'true', clocks: 'true', evals: 'false' });
  if (perf) p.set('perfType', perf);
  onStatus('Lade Partien von Lichess …');
  const res = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user.trim())}?${p}`, { headers: { Accept: 'application/x-chess-pgn' } });
  if (res.status === 404) throw new Error(`Lichess-Benutzer „${user}“ nicht gefunden.`);
  if (res.status === 429) throw new Error('Lichess meldet zu viele Anfragen – bitte eine Minute warten.');
  if (!res.ok) throw new Error(`Lichess-Fehler ${res.status}`);
  // read the stream so progress can be shown
  const reader = res.body?.getReader();
  if (!reader) return res.text();
  const dec = new TextDecoder();
  let text = '';
  let count = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = dec.decode(value, { stream: true });
    count += (chunk.match(/\[Event "/g) || []).length;
    text += chunk;
    onStatus(`Lade Partien von Lichess … ${count}`);
  }
  return text;
}

export async function fetchChessCom(user: string, months: number, onStatus: (s: string) => void): Promise<string> {
  const u = encodeURIComponent(user.trim().toLowerCase());
  onStatus('Lade Archivliste von Chess.com …');
  const res = await fetch(`https://api.chess.com/pub/player/${u}/games/archives`);
  if (res.status === 404) throw new Error(`Chess.com-Benutzer „${user}“ nicht gefunden.`);
  if (!res.ok) throw new Error(`Chess.com-Fehler ${res.status}`);
  const archives: string[] = (await res.json()).archives || [];
  const take = archives.slice(-months).reverse();
  const out: string[] = [];
  for (let i = 0; i < take.length; i++) {
    onStatus(`Lade Monat ${i + 1}/${take.length} von Chess.com …`);
    const r = await fetch(take[i]);
    if (!r.ok) continue;
    const j = await r.json();
    for (const g of j.games || []) if (g.pgn && (!g.rules || g.rules === 'chess')) out.push(g.pgn);
  }
  if (!out.length) return '';
  onStatus('Lade Titel von Chess.com …');
  const titles = await chessComTitles();
  return out.map(pgn => addTitles(pgn, titles)).join('\n\n');
}

/** The titles Chess.com keeps a player list of (`/pub/titled/{title}`); WNM and the other W titles included. */
export const CHESSCOM_TITLES = ['GM', 'WGM', 'IM', 'WIM', 'FM', 'WFM', 'NM', 'WNM', 'CM', 'WCM'];

/**
 * Who holds which title on Chess.com, by lower-case username. Chess.com writes no title into its PGN,
 * so the import looks the players up in these lists – they hold today's title, not the one at the time
 * of the game. A list that fails to load is left out: the games still import, just without that title.
 */
export async function chessComTitles(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const lists = await Promise.all(CHESSCOM_TITLES.map(async t => {
    try {
      const r = await fetch(`https://api.chess.com/pub/titled/${t}`);
      return r.ok ? { t, players: ((await r.json()).players ?? []) as string[] } : null;
    } catch { return null; }
  }));
  for (const l of lists) if (l) for (const p of l.players) map.set(p.toLowerCase(), l.t);
  return map;
}

/** Adds `WhiteTitle` / `BlackTitle` to a PGN from the lookup; a title the PGN already names is kept. */
export function addTitles(pgn: string, titles: Map<string, string>): string {
  const header = (k: string) => pgn.match(new RegExp(`^\\[${k} "([^"]*)"\\]`, 'm'))?.[1];
  const add: string[] = [];
  for (const side of ['White', 'Black']) {
    const name = header(side), title = name && titles.get(name.toLowerCase());
    if (title && header(side + 'Title') === undefined) add.push(`[${side}Title "${title}"]`);
  }
  if (!add.length) return pgn;
  // after the last header line, so the tag section stays one block
  const m = [...pgn.matchAll(/^\[[^\n]*\]\s*$/gm)].pop();
  if (!m) return pgn;
  const at = m.index! + m[0].replace(/\s+$/, '').length;
  return pgn.slice(0, at) + '\n' + add.join('\n') + pgn.slice(at);
}

const hasAnnotations = (n: Node): boolean =>
  !!(n.comment || n.botComment || n.pre || n.nags?.length || n.shapes?.length || n.children.length > 1) || n.children.some(hasAnnotations);

/**
 * Lays the comments, symbols, arrows and variations of `incoming` over the stored version of the same game.
 * Bot comments replace older bot comments (the newest analysis wins); the owner's text is never removed.
 * Returns false when there was nothing to add.
 */
async function mergeInto(id: number, incoming: string): Promise<boolean> {
  const src = parseGame(incoming);
  if (!hasAnnotations(src.root)) return false;
  const row = await db.pgns.get(id);
  if (!row) return false;
  const dst = parseGame(row.pgn);
  let changed = false;
  const copy = (d: Node, s: Node) => {
    if (s.comment && !(d.comment ?? '').includes(s.comment)) { d.comment = [d.comment, s.comment].filter(Boolean).join(' '); changed = true; }
    if (s.botComment && d.botComment !== s.botComment) { d.botComment = s.botComment; changed = true; }
    if (s.pre && !d.pre) { d.pre = s.pre; changed = true; }
    if (s.nags?.length && !d.nags?.length) { d.nags = [...s.nags]; changed = true; }
    for (const sh of s.shapes ?? []) {
      if (!(d.shapes ?? []).some(x => x.orig === sh.orig && x.dest === sh.dest && x.brush === sh.brush)) { (d.shapes ??= []).push(sh); changed = true; }
    }
  };
  const walk = (d: Node, s: Node) => {
    copy(d, s);
    for (const sc of s.children) {
      let dc = d.children.find(c => c.uci === sc.uci);
      if (!dc) {
        dc = addMove(d, sc.san) ?? undefined;
        if (!dc) continue;
        if (sc.vBot && d.children[0] !== dc) dc.vBot = true;
        changed = true;
      }
      walk(dc, sc);
    }
  };
  walk(dst.root, src.root);
  if (src.headers.Annotator && !dst.headers.Annotator) { dst.headers.Annotator = src.headers.Annotator; changed = true; }
  if (!changed) return false;
  await updateGame(id, {}, serializeGame(dst));
  return true;
}
