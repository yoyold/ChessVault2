import { ReactNode, useEffect, useRef } from 'react';
import { Node, moveNumber } from '../lib/tree';
import { NAG_SYMBOL, cleanComment, moveNag } from '../lib/pgn';
import { CLASS_INFO, isError, isHighlight, MoveClass, nagColor } from '../lib/report';
import { authorBadge } from '../lib/annotator';

interface Props {
  root: Node;
  cur: Node;
  classes: Map<number, MoveClass>;
  onSelect: (n: Node) => void;
  onContext: (n: Node, x: number, y: number) => void;
}

/** Comment text; a leading "Stockfish:" / "Hermes:" (any configured bot name) is shown as a symbol. */
export function CommentText({ text }: { text: string }) {
  const a = authorBadge(text);
  if (!a) return <>{text}</>;
  return <><span className="author-badge" title={a.author} aria-label={a.author}>{a.badge}</span>{a.rest}</>;
}

/** Comments of one node: the owner's in the normal style, an engine's/agent's in the bot style. */
function comments(n: Node, bot: boolean): ReactNode[] {
  const out: ReactNode[] = [];
  const c = cleanComment(n.comment);
  // a comment signed by an engine or bot ("Hermes: …") is shown in the bot colour, too
  if (c) out.push(<span key={'c' + n.id} className={'mv-comment' + (bot || authorBadge(c) ? ' bot' : '')}><CommentText text={c} /></span>);
  const b = cleanComment(n.botComment);
  if (b) out.push(<span key={'b' + n.id} className="mv-comment bot" title="Kommentar von Engine / Bot"><CommentText text={b} /></span>);
  return out;
}

export function MoveList({ root, cur, classes, onSelect, onContext }: Props) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector('.mv.cur')?.scrollIntoView({ block: 'nearest' });
  }, [cur]);

  const move = (n: Node, force: boolean, bot: boolean, numbered = true): ReactNode => {
    const cls = classes.get(n.id);
    // Only errors and standout moves get a symbol – a forced or merely solid move is not worth one.
    const marked = !!cls && (isError(cls) || isHighlight(cls));
    const all = n.nags ?? [];
    const nags = all.filter(g => g <= 6).map(g => NAG_SYMBOL[g] ?? '').join('');
    const extra = all.filter(g => g > 6).map(g => NAG_SYMBOL[g] ?? '').filter(Boolean).join(' ');
    // The owner's own symbol wins over the report, as on the board badge – the colour follows the symbol shown.
    const own = moveNag(all);
    const color = own ? nagColor(own) : marked ? CLASS_INFO[cls!].color : undefined;
    return (
      <span
        key={n.id}
        className={'mv' + (n === cur ? ' cur' : '') + (bot ? ' bot' : '')}
        style={color && !bot ? { color } : undefined}
        title={cls ? CLASS_INFO[cls].label : bot ? 'Engine- / Bot-Variante' : undefined}
        onClick={() => onSelect(n)}
        onContextMenu={e => { e.preventDefault(); onContext(n, e.clientX, e.clientY); }}
      >
        {numbered && <span className="mv-no">{moveNumber(n, force)}</span>}
        {n.san}
        {nags ? <span className="mv-mark" style={color ? { color } : undefined}>{nags}</span>
          : marked ? <sup className="mv-mark">{CLASS_INFO[cls!].symbol}</sup> : null}
        {extra ? <span className="mv-nag">{extra}</span> : null}
      </span>
    );
  };

  /** A side line written out inline; sub-variations go in brackets. `bot` is inherited by everything inside. */
  const line = (from: Node, bot: boolean): ReactNode[] => {
    const out: ReactNode[] = [];
    let n = from;
    let force = true;
    while (n.children.length) {
      const [main, ...vars] = n.children;
      out.push(move(main, force, bot));
      force = false;
      const cm = comments(main, bot);
      if (cm.length) { out.push(...cm); force = true; }
      for (const v of vars) {
        const vb = bot || !!v.vBot;
        out.push(<span key={'v' + v.id} className={'mv-var' + (vb ? ' bot' : '')}>({variation(v, vb)})</span>);
        force = true;
      }
      n = main;
    }
    return out;
  };
  const variation = (v: Node, bot: boolean) => (
    <>
      {cleanComment(v.pre) ? <span className={'mv-comment' + (bot || authorBadge(cleanComment(v.pre)) ? ' bot' : '')}><CommentText text={cleanComment(v.pre)} /></span> : null}
      {move(v, true, bot)}
      {comments(v, bot)}
      {line(v, bot)}
    </>
  );

  // The main line as a score sheet: number | White | Black. A comment or a variation breaks the row
  // with a full-width block, and the row picks up again with "…" in the column that was skipped.
  const cells: ReactNode[] = [];
  const rootNotes = comments(root, false);
  if (rootNotes.length) cells.push(<div key="i-root" className="ml-interrupt">{rootNotes}</div>);
  let open = false; // a White move stands in the current row and Black's cell is still to come
  for (let n = root; n.children.length; ) {
    const [main, ...vars] = n.children;
    const white = main.ply % 2 === 1;
    const no = Math.floor((main.ply + 1) / 2);
    if (white) {
      cells.push(<span key={'n' + main.id} className="ml-no">{no}</span>);
      open = true;
    } else if (!open) {
      cells.push(<span key={'n' + main.id} className="ml-no">{no}</span>, <span key={'e' + main.id} className="ml-empty">…</span>);
    } else open = false;
    cells.push(move(main, false, false, false));
    const cm = comments(main, false);
    if (cm.length || vars.length) {
      if (open) { cells.push(<span key={'f' + main.id} className="ml-empty">…</span>); open = false; }
      cells.push(
        <div key={'i' + main.id} className="ml-interrupt">
          {cm.length ? <div className="ml-comments">{cm}</div> : null}
          {vars.map(v => {
            const vb = !!v.vBot;
            return <div key={'v' + v.id} className={'mv-var block' + (vb ? ' bot' : '')}>{variation(v, vb)}</div>;
          })}
        </div>
      );
    }
    n = main;
  }

  return (
    <div className="movelist" ref={box}>
      {root.children.length || rootNotes.length
        ? <div className="ml-grid">{cells}</div>
        : <div className="muted pad">Noch keine Züge – ziehe einfach auf dem Brett.</div>}
    </div>
  );
}
