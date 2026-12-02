import { useState } from 'react';
import { Modal } from './ui';
import { createRep, repName, repsOf, sideName, type Side } from '../lib/repertoire';
import { useStore } from '../lib/store';

/**
 * Which repertoire a line goes into, for the colours the owner keeps more than one for. A name typed
 * into the field creates a further repertoire and takes the line straight into it.
 */
export function RepPick({ side, lead, onPick, onClose }: {
  side: Side; lead?: string; onPick: (id: number) => void; onClose: () => void;
}) {
  const { reps } = useStore();
  const list = repsOf(side, reps);
  const [name, setName] = useState('');
  const create = async () => { if (name.trim()) onPick(await createRep(side, name)); };

  return (
    <Modal title={`In welches ${sideName(side)}-Repertoire?`} onClose={onClose}>
      <div className="pad rep-pick">
        {lead && <p className="muted small">{lead}</p>}
        {list.map(m => (
          <button key={m.id} className="btn" onClick={() => onPick(m.id!)}>
            {repName(m)}{m.opening && <span className="muted"> · {m.opening}</span>}
          </button>
        ))}
        <div className="row">
          <input value={name} placeholder="Neues Repertoire, z. B. London" autoFocus
            onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') create(); }} />
          <button className="btn" disabled={!name.trim()} onClick={create}>Anlegen</button>
        </div>
      </div>
      <div className="modal-foot"><button className="btn" onClick={onClose}>Abbrechen</button></div>
    </Modal>
  );
}
