// The GitHub sync against an in-memory fake of the Git Data API: upload, download on a fresh device,
// last-write-wins, tombstones, the inbox, the daily snapshots with their restore, and the error messages.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, deleteGames, updateGame } from './db';
import { importPgnText } from './importers';
import { getSyncConfig, INBOX_TAG, listSnapshots, restoreSnapshot, setSyncConfig, SNAPSHOT_KEEP, SNAPSHOT_PREFIX, syncNow, testSync } from './sync';
import { resetDb, SCHOLARS_MATE, ANNOTATED } from '../test/fixtures';

/** A tiny Git object store answering the endpoints sync.ts uses. */
class FakeGitHub {
  blobs = new Map<string, string>();
  trees = new Map<string, Map<string, string>>(); // path -> blob sha
  commits = new Map<string, { tree: string; parents: string[] }>();
  refs = new Map<string, string>(); // branch name, or `tags/<name>` for a tag
  repo = { default_branch: 'main', private: true, permissions: { push: true } };
  status: number | null = null; // force every request to fail with this status
  private n = 0;
  private sha = (p: string) => `${p}${++this.n}`;

  /** Commits files onto a branch as an outside tool (e.g. the agent writing to the inbox) would. */
  commitFiles(branch: string, files: Record<string, string>) {
    const head = this.refs.get(branch);
    const base = head ? new Map(this.trees.get(this.commits.get(head)!.tree)!) : new Map<string, string>();
    for (const [path, content] of Object.entries(files)) { const s = this.sha('b'); this.blobs.set(s, content); base.set(path, s); }
    const t = this.sha('t'); this.trees.set(t, base);
    const c = this.sha('c'); this.commits.set(c, { tree: t, parents: head ? [head] : [] });
    this.refs.set(branch, c);
  }

  files(branch: string): Record<string, string> {
    const head = this.refs.get(branch);
    if (!head) return {};
    const out: Record<string, string> = {};
    for (const [p, s] of this.trees.get(this.commits.get(head)!.tree)!) out[p] = this.blobs.get(s)!;
    return out;
  }

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (this.status) return json({ message: 'forced' }, this.status);
    const path = url.replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, '').replace(/\?.*$/, '');
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    let m: RegExpMatchArray | null;
    if (path === '' && method === 'GET') return json(this.repo);
    if ((m = path.match(/^\/git\/ref\/(heads|tags)\/(.+)$/))) {
      const sha = this.refs.get(m[1] === 'tags' ? `tags/${m[2]}` : m[2]);
      return sha ? json({ object: { sha } }) : json({ message: 'Not Found' }, 404);
    }
    if ((m = path.match(/^\/git\/commits\/(.+)$/))) return json({ tree: { sha: this.commits.get(m[1])!.tree } });
    if ((m = path.match(/^\/git\/trees\/(.+)$/)) && method === 'GET')
      return json({ tree: [...this.trees.get(m[1])!].map(([p, sha]) => ({ path: p, sha, type: 'blob' })) });
    if ((m = path.match(/^\/git\/blobs\/(.+)$/))) return new Response(this.blobs.get(m[1])!, { status: 200 });
    if (path === '/git/blobs' && method === 'POST') { const s = this.sha('b'); this.blobs.set(s, body.content); return json({ sha: s }); }
    if (path === '/git/trees' && method === 'POST') {
      const t = new Map<string, string>(body.base_tree ? this.trees.get(body.base_tree)! : []);
      for (const e of body.tree) { if (e.sha === null) t.delete(e.path); else t.set(e.path, e.sha); }
      const s = this.sha('t'); this.trees.set(s, t); return json({ sha: s });
    }
    if (path === '/git/commits' && method === 'POST') { const s = this.sha('c'); this.commits.set(s, { tree: body.tree, parents: body.parents }); return json({ sha: s }); }
    if ((m = path.match(/^\/git\/refs\/heads\/(.+)$/)) && method === 'PATCH') {
      if (!body.force && !this.commits.get(body.sha)!.parents.includes(this.refs.get(m[1])!)) return json({ message: 'not fast-forward' }, 422);
      this.refs.set(m[1], body.sha); return json({});
    }
    if ((m = path.match(/^\/git\/matching-refs\/tags\/(.*)$/)))
      return json([...this.refs].filter(([k]) => k.startsWith(`tags/${m![1]}`)).map(([k, sha]) => ({ ref: `refs/${k}`, object: { sha } })));
    if ((m = path.match(/^\/git\/refs\/tags\/(.+)$/))) {
      const key = `tags/${m[1]}`;
      if (!this.refs.has(key)) return json({ message: 'Reference does not exist' }, 422);
      if (method === 'DELETE') { this.refs.delete(key); return new Response(null, { status: 204 }); }
      this.refs.set(key, body.sha); return json({});
    }
    if (path === '/git/refs' && method === 'POST') {
      this.refs.set(body.ref.replace(/^refs\/heads\//, '').replace(/^refs\//, ''), body.sha); return json({});
    }
    return json({ message: `unhandled ${method} ${path}` }, 500);
  };
}

let gh: FakeGitHub;
const cfg = { repo: 'me/data', token: 't', branch: 'caissa-data' };

beforeEach(async () => {
  await resetDb();
  gh = new FakeGitHub();
  gh.commitFiles('main', { 'README.md': 'data' });
  vi.stubGlobal('fetch', gh.fetch);
  setSyncConfig(cfg);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A second device: same repository, empty local database. */
const freshDevice = () => resetDb();

describe('sync config', () => {
  it('stores the config with the default branch', () => {
    setSyncConfig({ repo: 'a/b', token: 'x' } as any);
    expect(getSyncConfig()).toEqual({ branch: 'caissa-data', repo: 'a/b', token: 'x' });
    setSyncConfig(null);
    expect(getSyncConfig()).toBeNull();
  });

  it('checks the connection and warns about public repositories', async () => {
    expect(await testSync(cfg)).toContain('privates Repository');
    gh.repo.private = false;
    expect(await testSync(cfg)).toContain('öffentlich');
    gh.repo.permissions.push = false;
    await expect(testSync(cfg)).rejects.toThrow('keine Schreibrechte');
  });

  it.each([[401, 'Token ungültig'], [403, 'Zugriff verweigert'], [404, 'nicht gefunden'], [500, 'GitHub-Fehler 500']])(
    'explains HTTP %i', async (status, text) => {
      await importPgnText(SCHOLARS_MATE, 'PGN'); // something to upload, so the sync has to write
      gh.status = status;
      await expect(syncNow()).rejects.toThrow(text);
    });
});

describe('syncNow', () => {
  it('uploads local games and restores them on a fresh device', async () => {
    await importPgnText(SCHOLARS_MATE + '\n' + ANNOTATED, 'PGN');
    const up = await syncNow();
    expect(up.pushed).toBe(2);
    expect(Object.keys(gh.files('caissa-data')).every(p => /^shards\/[0-9a-f]{2}\.json$/.test(p))).toBe(true);
    expect(await db.games.where('dirty').equals(1).count()).toBe(0);

    await freshDevice();
    const down = await syncNow();
    expect(down.pulled).toBe(2);
    const rows = await db.games.toArray();
    expect(rows.map(r => r.white).sort()).toEqual(['A', 'Dony, Lukas']);
    expect((await db.pgns.get(rows[0].id!))?.pgn).toContain('[Event');
  });

  it('does nothing when nothing changed', async () => {
    await importPgnText(SCHOLARS_MATE, 'PGN');
    await syncNow();
    const head = gh.refs.get('caissa-data');
    expect(await syncNow()).toMatchObject({ pulled: 0, pushed: 0 });
    expect(gh.refs.get('caissa-data')).toBe(head);
  });

  it('carries changes and deletions to the other device, newest change winning', async () => {
    await importPgnText(SCHOLARS_MATE + '\n' + ANNOTATED, 'PGN');
    await syncNow();
    const [a, b] = await db.games.orderBy('id').toArray();
    await updateGame(a.id!, { fav: true });
    await deleteGames([b.id!]);
    expect((await syncNow()).pushed).toBe(2);

    await freshDevice();
    await syncNow();
    const rows = await db.games.toArray();
    expect(rows.find(r => r.uid === a.uid)?.fav).toBe(true);
    expect(rows.find(r => r.uid === b.uid)?.deleted).toBe(true);
    expect(await db.pgns.get(rows.find(r => r.uid === b.uid)!.id!)).toBeUndefined();
  });

  it('imports the inbox with its tag and empties it', async () => {
    gh.commitFiles('main', { 'inbox/game1.pgn': SCHOLARS_MATE, 'inbox/notes.md': 'ignored' });
    const r = await syncNow();
    expect(r.inbox).toBe(1);
    const [g] = await db.games.toArray();
    expect(g.tags).toContain(INBOX_TAG);
    expect(Object.keys(gh.files('main')).sort()).toEqual(['README.md', 'inbox/notes.md']);
  });

  it('runs one sync at a time', async () => {
    const a = syncNow(), b = syncNow();
    expect(a).toBe(b);
    await a;
  });

  it('reports a missing repository even when there is nothing to upload', async () => {
    gh.status = 404;
    await expect(syncNow()).rejects.toThrow('nicht gefunden');
  });

  it('syncs into an empty repository', async () => {
    gh.refs.clear();
    await importPgnText(SCHOLARS_MATE, 'PGN');
    expect((await syncNow()).pushed).toBe(1);
    expect(Object.keys(gh.files('caissa-data'))).toHaveLength(1);
  });

  it('refuses to run without config', async () => {
    setSyncConfig(null);
    await expect(syncNow()).rejects.toThrow('nicht eingerichtet');
  });
});

describe('snapshots', () => {
  const tags = () => [...gh.refs.keys()].filter(k => k.startsWith('tags/')).sort();

  it('keeps one tag per day on the latest push, while the branch stays a single commit', async () => {
    await importPgnText(SCHOLARS_MATE, 'PGN');
    await syncNow();
    const [g] = await db.games.toArray();
    await updateGame(g.id!, { fav: true });
    await syncNow();
    const head = gh.refs.get('caissa-data')!;
    expect(gh.commits.get(head)!.parents).toEqual([]);
    const snaps = await listSnapshots();
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ sha: head, time: undefined });
    expect(snaps[0].name).toMatch(new RegExp(`^${SNAPSHOT_PREFIX}\\d{4}-\\d{2}-\\d{2}$`));
  });

  it(`deletes the tags beyond the newest ${SNAPSHOT_KEEP}`, async () => {
    for (let d = 1; d <= SNAPSHOT_KEEP; d++) gh.refs.set(`tags/${SNAPSHOT_PREFIX}2000-01-${String(d).padStart(2, '0')}`, 'c0');
    await importPgnText(SCHOLARS_MATE, 'PGN');
    await syncNow();
    expect(tags()).toHaveLength(SNAPSHOT_KEEP);
    expect(tags()).not.toContain(`tags/${SNAPSHOT_PREFIX}2000-01-01`);
    expect(tags()).toContain(`tags/${SNAPSHOT_PREFIX}2000-01-02`);
  });

  it('restores an earlier day on every device and keeps the replaced state', async () => {
    await importPgnText(SCHOLARS_MATE + '\n' + ANNOTATED, 'PGN');
    await syncNow();
    // move today's tag back to an earlier day, so the next push opens a new one
    const old = `${SNAPSHOT_PREFIX}2000-01-01`;
    const [today] = tags();
    gh.refs.set(`tags/${old}`, gh.refs.get(today)!); gh.refs.delete(today);

    const [a, b] = await db.games.orderBy('id').toArray();
    await updateGame(a.id!, { fav: true });
    await deleteGames([b.id!]);
    await importPgnText(`[Event "Neu"]\n[White "C"]\n[Black "D"]\n[Result "1-0"]\n\n1. d4 d5 2. c4 1-0\n`, 'PGN');
    // the new game is still local only: the restore has to sync it before replacing it
    const r = await restoreSnapshot(old);
    expect(r).toEqual({ restored: 2, removed: 1 });

    const check = async () => {
      const live = (await db.games.toArray()).filter(g => !g.deleted);
      expect(live.map(g => g.uid).sort()).toEqual([a.uid, b.uid].sort());
      expect(live.find(g => g.uid === a.uid)?.fav).toBeFalsy();
      expect((await db.pgns.get(live.find(g => g.uid === b.uid)!.id!))?.pgn).toContain('[Event');
    };
    await check();
    expect(await db.games.where('dirty').equals(1).count()).toBe(0);
    expect((await listSnapshots()).some(s => s.time)).toBe(true); // the state before the restore

    await freshDevice();
    await syncNow();
    await check();
  });
});
