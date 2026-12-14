import { useMemo } from 'react';
import { Pool, poolOfGame, setPool, useStore } from '../lib/store';

export const POOL_LABEL: Record<Pool, string> = { otb: 'OTB', online: 'Online', engine: 'Engine' };

/**
 * Switches every game-based view between the over-the-board, the online and the engine database. The
 * engine database – games played against Stockfish on the analysis board – shows up once it has a game.
 */
export function PoolSwitch() {
  const { allGames, pool } = useStore();
  const n = useMemo(() => {
    const c: Record<Pool, number> = { otb: 0, online: 0, engine: 0 };
    for (const g of allGames) c[poolOfGame(g)]++;
    return c;
  }, [allGames]);
  const pools: Pool[] = n.engine || pool === 'engine' ? ['otb', 'online', 'engine'] : ['otb', 'online'];
  return (
    <div className="seg pool-switch" title="OTB-, Online- und Engine-Partien getrennt anzeigen">
      {pools.map(p => (
        <button key={p} className={pool === p ? 'on' : ''} onClick={() => setPool(p)}
          title={p === 'engine' ? 'Partien gegen Stockfish, am Analysebrett ausgespielt' : undefined}
        >{POOL_LABEL[p]} <span className="muted">{n[p].toLocaleString('de')}</span></button>
      ))}
    </div>
  );
}
