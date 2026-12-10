// Cross-device sync through a private GitHub repository.
// The database lives there as 64 JSON shards (shards/00.json … 3f.json) on a branch of its own.
// Every sync writes a commit WITHOUT a parent and force-moves the branch, so the branch never builds up a history.
// Instead the state of each day is kept as a tag (`caissa-snapshot-YYYY-MM-DD`, moved along with every push of that
// day), and only the newest SNAPSHOT_KEEP of them survive – so the repository grows by at most the shards changed
// per day, and any of those days can be restored (`restoreSnapshot`).
// Conflicts: per game the most recent change wins; deletions travel as tombstones.
import { db, GameMeta, kvGet, kvSet, SHARDS } from './db';
import type { Report } from './report';
import { importPgnText } from './importers';

export interface SyncConfig { repo: string; token: string; branch: string }
export interface SyncRecord { uid: string; updated: number; deleted?: boolean; meta?: Omit<GameMeta, 'id' | 'dirty'>; pgn?: string; report?: Report }
export interface SyncResult { pulled: number; pushed: number; inbox: number; inboxMerged: number }

const CFG_KEY = 'caissa.sync';
const API = 'https://api.github.com';

export function getSyncConfig(): SyncConfig | null {
  try {
    const c = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
    return c && c.repo && c.token ? { branch: 'caissa-data', ...c } : null;
  } catch { return null; }
}
export function setSyncConfig(c: SyncConfig | null) {
  if (c) localStorage.setItem(CFG_KEY, JSON.stringify(c)); else localStorage.removeItem(CFG_KEY);
}

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function gh(cfg: SyncConfig, path: string, init: RequestInit & { raw?: boolean } = {}): Promise<any> {
  const res = await fetch(`${API}/repos/${cfg.repo}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: init.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).message || msg; } catch { /* ignore */ }
    throw new HttpError(res.status, msg);
  }
  if (res.status === 204) return null;
  return init.raw ? res.text() : res.json();
}

function explain(e: any): Error {
  if (e instanceof HttpError) {
    if (e.status === 401) return new Error('Token ungültig oder abgelaufen (401).');
    if (e.status === 403) return new Error('Zugriff verweigert (403) – hat das Token Schreibrechte auf „Contents“?');
    if (e.status === 404) return new Error('Repository nicht gefunden (404) – Name und Token-Berechtigung prüfen.');
    if (e.status === 409) return new Error('Das Repository ist leer – bitte einmalig mit einer README anlegen.');
    return new Error(`GitHub-Fehler ${e.status}: ${e.message}`);
  }
  return e instanceof Error ? e : new Error(String(e));
}

export async function testSync(cfg: SyncConfig): Promise<string> {
  try {
    const r = await gh(cfg, '');
    if (!r.permissions?.push) throw new Error('Das Token hat keine Schreibrechte auf dieses Repository.');
    return r.private ? 'Verbindung ok (privates Repository).' : 'Verbindung ok – Achtung: Das Repository ist öffentlich!';
  } catch (e) { throw explain(e); }
}

const shardPath = (s: number) => `shards/${s.toString(16).padStart(2, '0')}.json`;

async function mergeRemote(records: SyncRecord[], dirty: 0 | 1 = 0): Promise<number> {
  let applied = 0;
  await db.transaction('rw', db.games, db.pgns, db.reports, async () => {
    const local = await db.games.where('uid').anyOf(records.map(r => r.uid)).toArray();
    const byUid = new Map(local.map(g => [g.uid, g]));
    for (const r of records) {
      const l = byUid.get(r.uid);
      if (l && l.updated >= r.updated) continue;
      if (!r.meta) continue;
      const row: GameMeta = { ...(r.meta as GameMeta), uid: r.uid, updated: r.updated, deleted: !!r.deleted, dirty };
      delete row.id;
      let id: number;
      if (l) { id = l.id!; await db.games.put({ ...row, id }); }
      else id = (await db.games.add(row)) as number;
      if (r.deleted) { await db.pgns.delete(id); await db.reports.delete(id); }
      else {
        await db.pgns.put({ id, pgn: r.pgn || '' });
        if (r.report) await db.reports.put({ ...r.report, id }); else await db.reports.delete(id);
      }
      if (!(r.deleted && !l)) applied++;
    }
  });
  return applied;
}

async function buildShard(s: number): Promise<SyncRecord[]> {
  const rows = await db.games.where('shard').equals(s).toArray();
  const ids = rows.map(r => r.id!);
  const pgns = await db.pgns.bulkGet(ids);
  const reps = await db.reports.bulkGet(ids);
  return rows.map((g, i) => {
    const { id: _id, dirty: _d, ...meta } = g;
    const rec: SyncRecord = { uid: g.uid, updated: g.updated, meta };
    if (g.deleted) rec.deleted = true;
    else {
      rec.pgn = pgns[i]?.pgn || '';
      if (reps[i]) { const { id: _rid, ...rep } = reps[i] as any; rec.report = rep; }
    }
    return rec;
  }).sort((a, b) => (a.uid < b.uid ? -1 : 1));
}

let running: Promise<SyncResult> | null = null;

export function syncNow(onStatus: (s: string) => void = () => {}): Promise<SyncResult> {
  if (running) return running;
  running = doSync(onStatus).catch(e => { throw explain(e); }).finally(() => { running = null; });
  return running;
}

// ---------- Inbox ----------
// Other tools (e.g. an AI agent such as Hermes) save games by committing plain PGN files to `inbox/` on the
// data repository's default branch – an ordinary commit, no knowledge of the sync format needed. Each sync
// imports those files (duplicates are skipped by hash) and then deletes them in one commit.
export const INBOX_DIR = 'inbox/';
export const INBOX_TAG = 'Eingang';

async function importInbox(cfg: SyncConfig, onStatus: (s: string) => void): Promise<{ added: number; merged: number }> {
  // The repository itself has to exist: a 404 here is a wrong name or a token without access, and has to
  // fail the sync even when there is nothing to upload. Only a missing branch means an empty repository.
  const branch: string = (await gh(cfg, '')).default_branch || 'main';
  let head: string;
  try {
    head = (await gh(cfg, `/git/ref/heads/${branch}`)).object.sha;
  } catch (e) {
    if (e instanceof HttpError && (e.status === 404 || e.status === 409)) return { added: 0, merged: 0 }; // empty repository
    throw e;
  }
  const commit = await gh(cfg, `/git/commits/${head}`);
  const tree = await gh(cfg, `/git/trees/${commit.tree.sha}?recursive=1`);
  const files: { path: string; sha: string }[] = tree.tree.filter((t: any) =>
    t.type === 'blob' && t.path.startsWith(INBOX_DIR) && /\.(pgn|txt)$/i.test(t.path));
  if (!files.length) return { added: 0, merged: 0 };
  let added = 0, merged = 0;
  for (let i = 0; i < files.length; i++) {
    onStatus(`Importiere Eingang ${i + 1}/${files.length} …`);
    const text = await gh(cfg, `/git/blobs/${files[i].sha}`, { raw: true });
    // a game that is already stored gets the incoming comments and variations added to it
    const r = await importPgnText(text, 'Eingang', undefined, [INBOX_TAG], true);
    added += r.added; merged += r.merged;
  }
  // Remove the imported files. If the branch moved meanwhile (the agent committed again), the update is
  // refused; the files are then simply looked at again next time – already imported games count as duplicates.
  try {
    const t = await gh(cfg, '/git/trees', { method: 'POST', body: JSON.stringify({
      base_tree: commit.tree.sha, tree: files.map(f => ({ path: f.path, mode: '100644', type: 'blob', sha: null })),
    }) });
    const c = await gh(cfg, '/git/commits', { method: 'POST', body: JSON.stringify({
      message: `Import ${files.length} inbox file(s) into ChessVault2`, tree: t.sha, parents: [head],
    }) });
    await gh(cfg, `/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: c.sha, force: false }) });
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 422)) throw e;
  }
  return { added, merged };
}

async function doSync(onStatus: (s: string) => void): Promise<SyncResult> {
  const cfg = getSyncConfig();
  if (!cfg) throw new Error('Sync ist nicht eingerichtet.');
  const refPath = `/git/ref/heads/${cfg.branch}`;
  let pulled = 0, pushed = 0;
  const { added: inbox, merged: inboxMerged } = await importInbox(cfg, onStatus);

  for (let attempt = 0; attempt < 4; attempt++) {
    // 1. Read the state in the repository
    onStatus('Prüfe Cloud-Stand …');
    let headSha: string | null = null;
    try { headSha = (await gh(cfg, refPath)).object.sha; }
    catch (e) { if (!(e instanceof HttpError && (e.status === 404 || e.status === 409))) throw e; }
    const remote: Record<string, string> = {};
    let baseTree: string | null = null;
    if (headSha) {
      const commit = await gh(cfg, `/git/commits/${headSha}`);
      baseTree = commit.tree.sha;
      const tree = await gh(cfg, `/git/trees/${baseTree}?recursive=1`);
      for (const t of tree.tree) if (t.type === 'blob' && t.path.startsWith('shards/')) remote[t.path] = t.sha;
    }

    // 2. Download changed shards and merge them
    const state = await kvGet<{ repo: string; tree: Record<string, string> }>('syncState', { repo: '', tree: {} });
    const last = state.repo === `${cfg.repo}#${cfg.branch}` ? state.tree : {};
    const toPull = Object.keys(remote).filter(p => last[p] !== remote[p]);
    for (let i = 0; i < toPull.length; i++) {
      onStatus(`Lade Paket ${i + 1}/${toPull.length} …`);
      const txt = await gh(cfg, `/git/blobs/${remote[toPull[i]]}`, { raw: true });
      pulled += await mergeRemote(JSON.parse(txt));
      last[toPull[i]] = remote[toPull[i]];
      await kvSet('syncState', { repo: `${cfg.repo}#${cfg.branch}`, tree: last });
    }
    // New repository/branch: everything local counts as not yet uploaded
    if (state.repo !== `${cfg.repo}#${cfg.branch}` && !toPull.length) {
      await db.games.toCollection().modify({ dirty: 1 });
      await kvSet('syncState', { repo: `${cfg.repo}#${cfg.branch}`, tree: last });
    }

    // 3. Upload local changes
    const dirty = await db.games.where('dirty').equals(1).toArray();
    if (!dirty.length) break;
    const shards = [...new Set(dirty.map(g => g.shard))].filter(s => s >= 0 && s < SHARDS);
    const snapshot = Date.now();
    const entries: { path: string; mode: string; type: string; sha: string }[] = [];
    for (let i = 0; i < shards.length; i++) {
      onStatus(`Lade hoch ${i + 1}/${shards.length} …`);
      const recs = await buildShard(shards[i]);
      const blob = await gh(cfg, '/git/blobs', { method: 'POST', body: JSON.stringify({ content: JSON.stringify(recs), encoding: 'utf-8' }) });
      entries.push({ path: shardPath(shards[i]), mode: '100644', type: 'blob', sha: blob.sha });
    }
    const tree = await gh(cfg, '/git/trees', { method: 'POST', body: JSON.stringify({ ...(baseTree ? { base_tree: baseTree } : {}), tree: entries }) });
    const commit = await gh(cfg, '/git/commits', {
      method: 'POST',
      body: JSON.stringify({ message: `ChessVault2 Sync ${new Date().toISOString()}`, tree: tree.sha, parents: [] }),
    });
    // Did another device write in the meantime? Then start over.
    let nowSha: string | null = null;
    try { nowSha = (await gh(cfg, refPath)).object.sha; }
    catch (e) { if (!(e instanceof HttpError && (e.status === 404 || e.status === 409))) throw e; }
    if (nowSha !== headSha) continue;
    if (headSha) await gh(cfg, `/git/refs/heads/${cfg.branch}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: true }) });
    else await gh(cfg, '/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${cfg.branch}`, sha: commit.sha }) });

    for (const e of entries) last[e.path] = e.sha;
    await kvSet('syncState', { repo: `${cfg.repo}#${cfg.branch}`, tree: last });
    await db.games.where('dirty').equals(1).and(g => g.updated <= snapshot).modify({ dirty: 0 });
    pushed += dirty.length;
    onStatus('Sichere Tagesstand …');
    await keepSnapshot(cfg, commit.sha);
    break;
  }
  await kvSet('lastSync', Date.now());
  onStatus('');
  return { pulled, pushed, inbox, inboxMerged };
}

// ---------- Daily snapshots ----------
export const SNAPSHOT_PREFIX = 'caissa-snapshot-';
/** How many snapshot tags are kept; older ones are deleted, which lets GitHub drop their data. */
export const SNAPSHOT_KEEP = 30;

export interface Snapshot { name: string; day: string; time?: string; sha: string }

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

async function setTag(cfg: SyncConfig, name: string, sha: string) {
  try {
    await gh(cfg, `/git/refs/tags/${name}`, { method: 'PATCH', body: JSON.stringify({ sha, force: true }) });
  } catch (e) {
    if (!(e instanceof HttpError && (e.status === 422 || e.status === 404))) throw e; // the tag does not exist yet
    await gh(cfg, '/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/tags/${name}`, sha }) });
  }
}

async function snapshots(cfg: SyncConfig): Promise<Snapshot[]> {
  const refs: { ref: string; object: { sha: string } }[] = await gh(cfg, `/git/matching-refs/tags/${SNAPSHOT_PREFIX}?per_page=100`);
  const out: Snapshot[] = [];
  for (const r of refs) {
    const name = r.ref.replace(/^refs\/tags\//, '');
    const m = name.slice(SNAPSHOT_PREFIX.length).match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2})(\d{2}))?$/);
    if (m) out.push({ name, day: m[1], time: m[2] ? `${m[2]}:${m[3]}` : undefined, sha: r.object.sha });
  }
  return out.sort((a, b) => (a.name < b.name ? 1 : -1)); // newest first
}

/** Points today's snapshot tag at the commit just pushed and deletes the tags beyond SNAPSHOT_KEEP. */
async function keepSnapshot(cfg: SyncConfig, sha: string) {
  await setTag(cfg, SNAPSHOT_PREFIX + localDay(new Date()), sha);
  for (const old of (await snapshots(cfg)).slice(SNAPSHOT_KEEP))
    await gh(cfg, `/git/refs/tags/${old.name}`, { method: 'DELETE' });
}

/** The snapshots kept in the data repository, newest first. */
export async function listSnapshots(): Promise<Snapshot[]> {
  const cfg = getSyncConfig();
  if (!cfg) throw new Error('Sync ist nicht eingerichtet.');
  try { return await snapshots(cfg); } catch (e) { throw explain(e); }
}

/**
 * Makes a snapshot the current state on every device: its games come back as they were, games added since are
 * deleted. Unlike a backup this does not merge – the restored versions get a fresh time stamp so they win
 * everywhere. The state being replaced is synced first and kept as a snapshot of its own ("…THHMM").
 */
export async function restoreSnapshot(name: string, onStatus: (s: string) => void = () => {}): Promise<{ restored: number; removed: number }> {
  const cfg = getSyncConfig();
  if (!cfg) throw new Error('Sync ist nicht eingerichtet.');
  const syncFresh = async () => { while (running) await running.catch(() => {}); return syncNow(onStatus); };
  try {
    await syncFresh();
    let head: string | null = null;
    try { head = (await gh(cfg, `/git/ref/heads/${cfg.branch}`)).object.sha; }
    catch (e) { if (!(e instanceof HttpError && (e.status === 404 || e.status === 409))) throw e; }
    const now = new Date();
    if (head) await setTag(cfg, `${SNAPSHOT_PREFIX}${localDay(now)}T${pad(now.getHours())}${pad(now.getMinutes())}`, head);

    onStatus('Lade Stand …');
    const commit = await gh(cfg, `/git/commits/${(await gh(cfg, `/git/ref/tags/${name}`)).object.sha}`);
    const tree = await gh(cfg, `/git/trees/${commit.tree.sha}?recursive=1`);
    const files = tree.tree.filter((t: any) => t.type === 'blob' && t.path.startsWith('shards/'));
    const records: SyncRecord[] = [];
    for (let i = 0; i < files.length; i++) {
      onStatus(`Lade Paket ${i + 1}/${files.length} …`);
      records.push(...JSON.parse(await gh(cfg, `/git/blobs/${files[i].sha}`, { raw: true })));
    }
    const r = await applySnapshot(records);
    await syncFresh();
    return r;
  } catch (e) { throw explain(e); }
}

async function applySnapshot(records: SyncRecord[]): Promise<{ restored: number; removed: number }> {
  return db.transaction('rw', db.games, db.pgns, db.reports, async () => {
    const local = await db.games.toArray();
    let now = Date.now();
    for (const g of local) if (g.updated >= now) now = g.updated + 1;
    const byUid = new Map(local.map(g => [g.uid, g]));
    // games that did not exist yet (or only as a tombstone) in the snapshot are deleted
    const inSnap = new Set(records.filter(r => !r.deleted).map(r => r.uid));
    const gone = local.filter(g => !g.deleted && !inSnap.has(g.uid));
    await db.games.bulkPut(gone.map(g => ({ ...g, deleted: true, moves: '', opening: '', tags: [], updated: now, dirty: 1 as const })));
    await db.pgns.bulkDelete(gone.map(g => g.id!));
    await db.reports.bulkDelete(gone.map(g => g.id!));
    // every game the snapshot holds in another version than this device comes back with a time stamp that wins
    const changed = records.filter(r => {
      if (r.deleted) return false;
      const l = byUid.get(r.uid);
      return !l || l.deleted || l.updated !== r.updated;
    });
    const restored = await mergeRemote(changed.map(r => ({ ...r, updated: now })), 1);
    return { restored, removed: gone.length };
  });
}

/** Full backup (games, variations, reports, training state, tags) as a single JSON file. */
export async function exportBackup(): Promise<string> {
  const records: SyncRecord[] = [];
  for (let s = 0; s < SHARDS; s++) records.push(...(await buildShard(s)));
  return JSON.stringify({ app: 'caissa', format: 1, created: new Date().toISOString(), records });
}

/** Restores a backup. Per game the newer version wins; nothing is deleted. */
export async function importBackup(text: string): Promise<number> {
  const data = JSON.parse(text);
  if (data?.app !== 'caissa' || !Array.isArray(data.records)) throw new Error('Das ist keine ChessVault2-Sicherungsdatei.');
  let n = 0;
  for (let i = 0; i < data.records.length; i += 500) n += await mergeRemote(data.records.slice(i, i + 500), 1);
  return n;
}
