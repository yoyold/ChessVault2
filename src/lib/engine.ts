// Thin UCI layer over Stockfish (WASM, runs entirely in the browser as a Web Worker).
export interface PV {
  depth: number;
  cp?: number; // from White's point of view
  mate?: number; // from White's point of view (positive = White mates)
  pv: string[]; // UCI moves
}

export interface AnalyzeOpts {
  /** With both set, the search ends at whichever is reached first. */
  depth?: number; movetime?: number; multipv?: number;
  /** Threads for this search, never more than the engine is set to; unset = all of them. */
  threads?: number;
  /** Play at this rating (UCI_LimitStrength); unset = full strength. */
  elo?: number;
}

/** The range of UCI_Elo Stockfish accepts. */
export const ELO_MIN = 1320, ELO_MAX = 3190;

/**
 * The options a search needs for its strength, given whether the engine is limited right now: nothing
 * when it already plays as asked, so a plain analysis after a plain analysis sends no extra command.
 */
export function strengthCommands(elo: number | undefined, limited: boolean): string[] {
  if (!elo) return limited ? ['setoption name UCI_LimitStrength value false'] : [];
  const v = Math.round(Math.min(ELO_MAX, Math.max(ELO_MIN, elo)));
  return ['setoption name UCI_LimitStrength value true', `setoption name UCI_Elo value ${v}`];
}

/** The UCI command that starts a search: by depth, by time (ms), or by depth with a time limit. */
export function goCommand(opts: Pick<AnalyzeOpts, 'depth' | 'movetime'>): string {
  if (!opts.movetime) return `go depth ${opts.depth ?? 16}`;
  return `go ${opts.depth ? `depth ${opts.depth} ` : ''}movetime ${opts.movetime}`;
}

export class Job {
  cancelled = false;
  started = false;
  constructor(private engine: Engine) {}
  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    if (this.started) this.engine.post('stop');
  }
}

export interface EngineSetup { file: string; threads: number; hash: number }

const MULTI = 'stockfish-19-lite.js';
/** More threads than this gain little for the lite net and only heat the machine – the automatic choice stops here. */
const AUTO_MAX_THREADS = 16;
/**
 * The most threads one can pick. Browsers may report fewer logical processors than the machine has
 * (Brave randomises the value, fingerprinting protection lowers it), so a pick may go past the report.
 */
export const maxThreads = (cores: number) => Math.max(cores, 32);

export interface EngineEnv {
  isolated: boolean; cores?: number; memory?: number; touch?: boolean;
  /** Threads the user asked for; 0 or missing = automatic. */
  wanted?: number;
}

/**
 * Which build to load and how to size it. The multi-threaded build needs SharedArrayBuffer, which
 * only a cross-origin isolated page gets (see isolation.ts). Automatically one core stays free for the
 * interface; a number the user picked is taken as it is, up to maxThreads. The hash follows the
 * device memory; browsers that do not report it get a phone-safe value on touch devices and a
 * moderate one elsewhere.
 */
export function engineSetup(env: EngineEnv): EngineSetup {
  const cores = env.cores ?? 2;
  const threads = !env.isolated ? 1
    : env.wanted && env.wanted > 0 ? Math.min(env.wanted, maxThreads(cores))
    : Math.max(1, Math.min(AUTO_MAX_THREADS, cores - 1));
  const memory = env.memory ?? (env.touch ? 2 : 4);
  const hash = memory >= 8 ? 128 : memory >= 4 ? 64 : 32;
  return { file: env.isolated ? MULTI : SINGLE.file, threads, hash };
}

const SINGLE: Omit<EngineSetup, 'hash'> = { file: 'stockfish-19-lite-single.js', threads: 1 };
const START_TIMEOUT = 20000;

/** What this browser offers: whether the multi-threaded build can run, and how many logical processors it reports. */
export function engineCapabilities(): { isolated: boolean; cores: number } {
  return {
    isolated: globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer !== 'undefined',
    cores: (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 1,
  };
}

function browserSetup(wanted: number): EngineSetup {
  const nav = typeof navigator !== 'undefined' ? navigator as Navigator & { deviceMemory?: number } : undefined;
  return engineSetup({ ...engineCapabilities(), memory: nav?.deviceMemory, touch: (nav?.maxTouchPoints ?? 0) > 0, wanted });
}

export class Engine {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private listener: ((line: string) => void) | null = null;
  failed = false;
  /** The build and sizing in use, once the engine has started. */
  setup: EngineSetup | null = null;
  private wanted = 0;
  private fellBack = false;
  /** Whether UCI_LimitStrength is on in the running engine. */
  private limited = false;

  post(cmd: string) { this.worker?.postMessage(cmd); }

  /** Threads for the multi-threaded build, 0 = automatic. Takes effect with the next analysis. */
  setThreads(n: number) { this.wanted = n; }

  /** The setup the next analysis runs with. */
  plan(): EngineSetup {
    const s = browserSetup(this.wanted);
    return this.fellBack ? { ...s, ...SINGLE } : s;
  }

  private init(): Promise<void> {
    if (this.ready) return this.ready;
    const want = this.plan();
    // A multi-threaded build that fails to start falls back to the single-threaded one.
    this.ready = this.start(want).catch(e => {
      if (want.file === SINGLE.file) throw e;
      this.fellBack = true;
      return this.start({ ...want, ...SINGLE });
    }).catch(e => { this.failed = true; throw e; });
    return this.ready;
  }

  private start(s: EngineSetup): Promise<void> {
    this.worker?.terminate();
    return new Promise<void>((resolve, reject) => {
      // A build whose threads cannot start may never answer at all.
      const timer = setTimeout(() => reject(new Error('Engine antwortet nicht')), START_TIMEOUT);
      try {
        this.worker = new Worker(new URL('engine/' + s.file, document.baseURI).toString());
      } catch (e) { clearTimeout(timer); reject(e); return; }
      this.worker.onerror = e => {
        e.preventDefault?.();
        clearTimeout(timer);
        reject(new Error('Engine konnte nicht geladen werden: ' + e.message));
      };
      this.worker.onmessage = ev => {
        const line = typeof ev.data === 'string' ? ev.data : '';
        if (line === 'uciok') {
          if (s.file === MULTI) this.post(`setoption name Threads value ${s.threads}`);
          this.post(`setoption name Hash value ${s.hash}`);
          this.post('isready');
        } else if (line === 'readyok') { clearTimeout(timer); this.setup = s; this.limited = false; resolve(); }
        this.listener?.(line);
      };
      this.post('uci');
    });
  }

  /** Starts an analysis. Jobs run strictly one after another; cancel with job.cancel(). */
  analyze(fen: string, opts: AnalyzeOpts, onUpdate?: (lines: PV[]) => void): { job: Job; done: Promise<PV[]> } {
    const job = new Job(this);
    const done = this.chain.then(() => this.exec(fen, opts, job, onUpdate));
    this.chain = done.catch(() => {});
    return { job, done };
  }

  /**
   * The move the engine chooses – with `elo` set, a weaker one than its main line. Resolves to null when
   * the job is cancelled or there is no move.
   */
  bestMove(fen: string, opts: AnalyzeOpts): { job: Job; done: Promise<string | null> } {
    const job = new Job(this);
    let best: string | null = null;
    const done = this.chain.then(() => this.exec(fen, opts, job, undefined, m => { best = m; })).then(() => (job.cancelled ? null : best));
    this.chain = done.catch(() => {});
    return { job, done };
  }

  private async exec(fen: string, opts: AnalyzeOpts, job: Job, onUpdate?: (lines: PV[]) => void, onBest?: (uci: string | null) => void): Promise<PV[]> {
    if (job.cancelled) return [];
    await this.init();
    if (job.cancelled) return [];
    const black = fen.split(' ')[1] === 'b';
    const sign = black ? -1 : 1;
    const multipv = opts.multipv ?? 1;
    let lines: PV[] = [];
    return new Promise<PV[]>(resolve => {
      this.listener = line => {
        if (line.startsWith('info ') && line.includes(' score ')) {
          if (line.includes('upperbound') || line.includes('lowerbound')) return;
          const depth = +(line.match(/ depth (\d+)/)?.[1] ?? 0);
          const idx = +(line.match(/ multipv (\d+)/)?.[1] ?? 1) - 1;
          const cp = line.match(/ score cp (-?\d+)/);
          const mate = line.match(/ score mate (-?\d+)/);
          const pv = line.match(/ pv (.+)$/)?.[1].trim().split(/\s+/) ?? [];
          const entry: PV = { depth, pv };
          if (cp) entry.cp = sign * +cp[1];
          if (mate) entry.mate = +mate[1] === 0 ? (black ? 1 : -1) * 0.5 : sign * +mate[1];
          if (idx === 0 && lines[0] && depth > lines[0].depth) lines = lines.filter(l => l.depth >= depth - 1);
          lines[idx] = entry;
          if (!job.cancelled) onUpdate?.(lines.filter(Boolean));
        } else if (line.startsWith('bestmove')) {
          this.listener = null;
          const m = line.split(/\s+/)[1];
          onBest?.(m && m !== '(none)' ? m : null);
          resolve(lines.filter(Boolean));
        }
      };
      job.started = true;
      // A changed thread count applies between two searches, never during one.
      const all = this.plan().threads;
      const threads = Math.min(opts.threads ?? all, all);
      if (this.setup?.file === MULTI && this.setup.threads !== threads) {
        this.post(`setoption name Threads value ${threads}`);
        this.setup = { ...this.setup, threads };
      }
      for (const cmd of strengthCommands(opts.elo, this.limited)) this.post(cmd);
      this.limited = !!opts.elo;
      this.post(`setoption name MultiPV value ${multipv}`);
      this.post(`position fen ${fen}`);
      this.post(goCommand(opts));
      if (job.cancelled) this.post('stop');
    });
  }
}

export const engine = new Engine();

export function formatScore(pv: { cp?: number; mate?: number } | undefined): string {
  if (!pv) return '–';
  if (pv.mate !== undefined) {
    if (Math.abs(pv.mate) < 1) return pv.mate > 0 ? '1-0' : '0-1';
    return (pv.mate > 0 ? '+' : '−') + 'M' + Math.abs(pv.mate);
  }
  const v = (pv.cp ?? 0) / 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
}

/** Win probability for White in percent (Lichess formula). */
export function winPct(pv: { cp?: number; mate?: number } | undefined): number {
  if (!pv) return 50;
  if (pv.mate !== undefined) return pv.mate > 0 ? 100 : 0;
  const cp = Math.max(-1500, Math.min(1500, pv.cp ?? 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}
