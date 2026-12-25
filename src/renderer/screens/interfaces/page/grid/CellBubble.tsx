/**
 * The small surface at a cell: what a typed change gives, why something was refused, and the choice for a cell that
 * changed in the file. It sits under its cell, above it when there is no room, and never takes the focus by itself.
 */
import { createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Button } from '../../../../components';
import { createSpring } from '../../../../motion';
import { shownText } from './columns';
import type { CellRef, Grid } from './createGrid';
import type { GridEdits } from './edits';

interface CellBubbleProps {
  grid: Grid;
  at: CellRef;
  tone?: 'info' | 'error' | 'conflict';
  children: JSX.Element;
}

const gap = 4;
const margin = 6;

function CellBubble(props: CellBubbleProps): JSX.Element {
  let surface!: HTMLDivElement;
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  const [shown, setShown] = createSignal(0);
  const opacity = createSpring(shown, 'control', { fadeOnly: true });
  onMount(() => {
    const read = () => setSize({ width: surface.offsetWidth, height: surface.offsetHeight });
    const watch = new ResizeObserver(read);
    watch.observe(surface);
    read();
    setShown(1);
    onCleanup(() => watch.disconnect());
  });
  const place = createMemo(() => {
    const at = props.grid.locate(props.at);
    const box = at && props.grid.layout.boxOf(at);
    const root = props.grid.root();
    if (!box?.visible || !root) {
      return undefined;
    }
    const { width, height } = size();
    const below = box.top + box.height + gap;
    const above = box.top - height - gap;
    const fitsBelow = below + height + margin <= root.clientHeight || above < 0;
    return {
      left: Math.max(margin, Math.min(root.clientWidth - width - margin, box.left)),
      top: fitsBelow ? below : above,
    };
  });
  return (
    <div
      ref={surface}
      class="sheet-bubble"
      classList={{ error: props.tone === 'error', conflict: props.tone === 'conflict' }}
      style={{
        left: `${place()?.left ?? 0}px`,
        top: `${place()?.top ?? 0}px`,
        opacity: opacity(),
        visibility: place() ? 'visible' : 'hidden',
      }}
    >
      {props.children}
    </div>
  );
}

function ConflictCard(props: { grid: Grid; edits: GridEdits; at: CellRef; ref: (element: HTMLElement) => void }): JSX.Element {
  const cell = () => props.grid.cellAt(props.at);
  const text = (value: unknown) => {
    const column = props.edits.columnOf(props.at);
    return column ? shownText(column, value) || 'nothing' : '';
  };
  return (
    <div
      ref={props.ref}
      class="sheet-conflict"
      role="group"
      aria-label="This cell changed in the file"
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          props.grid.focusCell();
        }
      }}
    >
      <p>
        The file now says <strong>{text(cell()?.cell?.value)}</strong>. It said {text(cell()?.pending?.from)} when you typed {text(cell()?.pending?.to)}.
      </p>
      <div class="sheet-conflict-actions">
        <Button variant="secondary" onClick={() => props.edits.keepMine(props.at)}>
          Keep mine
        </Button>
        <Button variant="secondary" onClick={() => props.edits.useFile(props.at)}>
          Use the file's
        </Button>
      </div>
    </div>
  );
}

/** One bubble at a time: a message first, then the preview of what is typed, then the conflict at the active cell. */
export function CellBubbles(props: { grid: Grid; edits: GridEdits; conflictRef: (element: HTMLElement) => void }): JSX.Element {
  const { grid, edits } = props;
  const preview = createMemo(() => (grid.message() ? undefined : edits.preview()));
  const conflict = createMemo(() => {
    const ref = edits.activeRef();
    return ref && !grid.message() && !grid.editor() && grid.cellAt(ref)?.outdated ? ref : undefined;
  }, undefined, { equals: (left, right) => left?.row === right?.row && left?.column === right?.column });
  return (
    <>
      <Show when={grid.message()} keyed>
        {message => (
          <CellBubble grid={grid} at={message.at} tone={message.tone}>
            {message.text}
          </CellBubble>
        )}
      </Show>
      <Show when={preview() !== undefined && grid.editor()?.at} keyed>
        {at => (
          <CellBubble grid={grid} at={at}>
            {preview()}
          </CellBubble>
        )}
      </Show>
      <Show when={conflict()} keyed>
        {at => (
          <CellBubble grid={grid} at={at} tone="conflict">
            <ConflictCard grid={grid} edits={edits} at={at} ref={props.conflictRef} />
          </CellBubble>
        )}
      </Show>
    </>
  );
}
