/**
 * Everything in the picture, as a list: the top layer first, the whole picture last. Two highlights live in it: the
 * user's selection, and the layer the agent is working on. For a video it lists the clips in the order they come, and
 * what is in front is decided by the tracks of the timeline, so there the rows cannot be dragged.
 */
import { createSignal, onCleanup, Show, untrack, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Button } from '../../components';
import { AnimatedList, Collapse, useSpring } from '../../motion';
import { focus } from './director';
import { display } from './display';
import { addImage, addText, openEntry, orderLayer, redo, select, selection, undo, wholePicture } from './editor';
import { GlyphButton } from './glyphs';
import { createImage } from './images';
import { Inspector } from './Inspector';
import { LayerRow } from './LayerRow';
import { createRowGlide } from './rowGlide';
import { thumbLongSide } from './hitTest';
import { selectClip } from './timelineActions';

/** A press that moves less than this is a click, px. */
const dragThreshold = 4;
/** A row with its gap, as in layers.css. */
const rowPitch = 44;

interface Sorting {
  id: string;
  /** Top first. */
  order: string[];
}

export function LayerPanel(props: { creative: Creative }): JSX.Element {
  let list!: HTMLDivElement;
  const rows = new Map<string, HTMLElement>();
  const [known, setKnown] = createSignal(0);
  const [sorting, setSorting] = createSignal<Sorting>();
  const addRow = (id: string) => (element: HTMLElement) => {
    rows.set(id, element);
    setKnown(known() + 1);
    onCleanup(() => {
      if (rows.get(id) === element) rows.delete(id);
    });
  };
  const rowOf = (id: string | undefined): HTMLElement | undefined => {
    known();
    return id === undefined ? undefined : rows.get(id);
  };

  const video = () => props.creative.kind === 'video';
  const inTime = () => display.layers
    .map(layer => ({ id: layer.id, start: layer.time?.start ?? 0, track: layer.time?.track ?? 0 }))
    .sort((first, second) => first.start - second.start || first.track - second.track)
    .map(clip => clip.id);
  const topFirst = () => {
    if (video()) return inTime();
    return sorting()?.order ?? display.layers.map(layer => layer.id).reverse();
  };
  const choose = (id: string) => {
    if (video() && id !== wholePicture) selectClip(id);
    else select(id);
  };
  // A clip that gets another start time changes its place in the list, so the highlight has to look again.
  const followOrder = () => {
    if (video()) topFirst();
  };
  const mine = createRowGlide(() => list, () => {
    followOrder();
    return rowOf(selection());
  });
  const theirs = createRowGlide(() => list, () => {
    followOrder();
    const current = focus();
    return current && rowOf(current.layer ?? wholePicture);
  });

  /* Dragging a row: it stays under the pointer and the others make room. */
  const settle = useSpring(0, 'panel', 100);
  let landing: HTMLElement | undefined;
  settle.onChange(value => {
    if (landing) landing.style.transform = Math.abs(value) < 0.05 ? '' : `translateY(${value}px)`;
  });
  let grip: { id: string; row: HTMLElement; from: number; grab: number; pointer: number } | undefined;
  let frame = 0;

  const follow = () => {
    frame = 0;
    if (!grip) return;
    const box = grip.row.closest<HTMLElement>('.creative-layer')!;
    const place = box.parentElement!.getBoundingClientRect().top;
    box.style.transform = `translateY(${grip.pointer - grip.grab - place}px)`;
    frame = requestAnimationFrame(follow);
  };

  const onMove = (event: PointerEvent) => {
    if (!grip) return;
    grip.pointer = event.clientY;
    const current = sorting();
    if (!current) {
      if (video()) return;
      if (Math.abs(event.clientY - grip.from) < dragThreshold) return;
      setSorting({ id: grip.id, order: topFirst() });
      follow();
      return;
    }
    const middle = event.clientY - grip.grab + rowPitch / 2 - list.getBoundingClientRect().top;
    const index = Math.max(0, Math.min(current.order.length - 1, Math.floor(middle / rowPitch)));
    if (current.order[index] === current.id) return;
    const order = current.order.filter(id => id !== current.id);
    order.splice(index, 0, current.id);
    setSorting({ id: current.id, order });
  };

  const release = (drop: boolean) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    cancelAnimationFrame(frame);
    frame = 0;
    const held = grip;
    const current = sorting();
    grip = undefined;
    if (!held) return;
    if (!current) {
      choose(held.id);
      held.row.focus({ preventScroll: true });
      return;
    }
    const box = held.row.closest<HTMLElement>('.creative-layer')!;
    const left = box.getBoundingClientRect().top - box.parentElement!.getBoundingClientRect().top;
    settle.stop();
    landing = box;
    settle.jump(left);
    settle.set(0, 'panel');
    const index = current.order.length - 1 - current.order.indexOf(current.id);
    if (drop && display.layers[index]?.id !== current.id) orderLayer(current.id, index);
    setSorting(undefined);
    select(held.id);
  };
  const onUp = () => release(true);
  const onCancel = () => release(false);
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    release(false);
  };

  const onGrab = (id: string) => (event: PointerEvent, row: HTMLElement) => {
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    grip = {
      id,
      row,
      from: event.clientY,
      grab: event.clientY - row.getBoundingClientRect().top,
      pointer: event.clientY,
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };
  onCleanup(() => {
    grip = undefined;
    release(false);
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.target as Element).matches('.creative-layer-row')) return;
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    // With Shift or a layer that was just picked on the picture the arrows still nudge; in the list they walk.
    if (!step || event.shiftKey) return;
    event.preventDefault();
    const entries = [...topFirst(), wholePicture];
    const next = entries[Math.max(0, Math.min(entries.length - 1, entries.indexOf(selection() ?? '') + step))];
    choose(next);
    rows.get(next)?.focus({ preventScroll: true });
  };

  const url = createImage(() => (
    props.creative.frame
      ? { id: props.creative.id, file: props.creative.frame, longSide: thumbLongSide }
      : undefined
  ));

  return (
    <div class="creative-layers">
      <div class="creative-layer-tools">
        <Button icon="plus" onClick={() => addImage()}>{video() ? 'File' : 'Image'}</Button>
        <Button icon="plus" onClick={addText}>Text</Button>
        <span class="creative-layer-travel">
          <GlyphButton name="undo" label="Undo" disabled={!props.creative.canUndo} onClick={undo} />
          <GlyphButton name="redo" label="Redo" disabled={!props.creative.canRedo} onClick={redo} />
        </span>
      </div>
      <div
        ref={list}
        class="creative-layer-list"
        classList={{ sorting: !!sorting() }}
        role="listbox"
        aria-label={video() ? 'Clips' : 'Layers'}
        onKeyDown={onKeyDown}
      >
        <div ref={mine} class="creative-row-glide mine" aria-hidden="true" />
        <div ref={theirs} class="creative-row-glide theirs" aria-hidden="true" />
        <AnimatedList each={topFirst()} key={id => id} itemClass="creative-layer-place">
          {id => {
            // The key of the row, so it never changes for it. Read without tracking, or every change of the list would
            // build the row anew.
            const own = untrack(id);
            return (
              <LayerRow
                creative={props.creative.id}
                id={own}
                sorting={!!sorting()}
                dragged={sorting()?.id === own}
                rowRef={addRow(own)}
                onGrab={onGrab(own)}
              />
            );
          }}
        </AnimatedList>
        <div class="creative-layer whole">
          <div
            ref={addRow(wholePicture)}
            class="creative-layer-row"
            role="option"
            tabindex={selection() === wholePicture || selection() === undefined ? 0 : -1}
            aria-selected={selection() === wholePicture}
            onClick={() => select(wholePicture)}
          >
            <span class="creative-layer-eye" />
            <span class="creative-thumb">
              <Show when={url()}>
                <img class="covers" src={url()} alt="" draggable={false} />
              </Show>
            </span>
            <span class="creative-layer-name type-body">{video() ? 'Whole video' : 'Whole picture'}</span>
          </div>
          <Collapse open={openEntry() === wholePicture && !sorting()}>
            <Inspector entry={wholePicture} />
          </Collapse>
        </div>
      </div>
    </div>
  );
}
