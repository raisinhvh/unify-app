/**
 * Everything drawn over the picture: the area being marked, the outline of the subject under the pointer, and notes
 * that were sent but not worked in yet. Areas are kept in 0..1 and drawn in percent, so they stay right at any size.
 *
 * Marking: drag on the picture, with the marking tool when it has layers. The box follows the pointer exactly while it is
 * drawn and glides when a subject is picked. A click clears it, so does Escape.
 */
import {
  createEffect,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  type Accessor,
  type JSX,
} from 'solid-js';
import { createStore } from 'solid-js/store';
import type { Creative, CreativeNote, FrameArea } from '@engine/creatives/types';
import { driveSpring, Presence, useSpring } from '../../motion';
import { visibleArea } from './Crop';
import { belongsHere } from './keys';
import { noteIsFresh } from './state';
import {
  hasLayers,
  hoveredSubject,
  markArea,
  markedArea,
  marking,
  sceneIsMain,
  setMarkedArea,
  stopMarking,
} from './view';

/** A press that moves less than this is a click. */
const dragThreshold = 6;
/** Smaller boxes are slips of the hand. */
const smallestSide = 0.015;
const noteWidth = 232;
const noteGap = 14;

const clampUnit = (value: number): number => Math.max(0, Math.min(1, value));

/** A rectangle that fades in and out and, unless `follows`, glides to each new area. */
function AreaBox(props: {
  area: FrameArea | undefined;
  class: string;
  follows?: boolean;
}): JSX.Element {
  let element!: HTMLDivElement;
  const sides = [0, 0, 0, 0].map(() => useSpring(0, 'panel', 100));
  const opacity = useSpring(0, 'control');
  const paint = () => {
    const [left, top, width, height] = sides;
    element.style.left = `${left.value}%`;
    element.style.top = `${top.value}%`;
    element.style.width = `${Math.max(0, width.value)}%`;
    element.style.height = `${Math.max(0, height.value)}%`;
    element.style.opacity = String(Math.max(0, Math.min(1, opacity.value)));
  };
  for (const spring of [...sides, opacity]) spring.onChange(paint);
  createEffect(() => {
    const area = props.area;
    if (!area) {
      opacity.set(0, 'control');
      return;
    }
    const hidden = opacity.value < 0.05;
    [area.x, area.y, area.width, area.height].forEach((value, index) => {
      if (props.follows || hidden) sides[index].jump(value * 100);
      else driveSpring(sides[index], value * 100, 'panel');
    });
    opacity.set(1, 'control');
  });
  return (
    <div
      ref={element}
      class={props.class}
      style={{ opacity: 0 }}
      aria-hidden="true"
    />
  );
}

export interface AreaLayerProps {
  creative: Creative;
  /** The picture's size in px, and the free space beside it where a note may also sit. */
  width: number;
  height: number;
  space: number;
  /** False on older stages: only looking. */
  enabled: boolean;
  /** A drag draws an area. Otherwise the pointer belongs to the layers below. */
  draws: boolean;
  /** An area was drawn: the composer takes the keyboard. */
  onMarked: () => void;
}

export function AreaLayer(props: AreaLayerProps): JSX.Element {
  let layer!: HTMLDivElement;
  const [dragging, setDragging] = createSignal(false);
  let start: { x: number; y: number } | undefined;

  const pointAt = (event: PointerEvent) => {
    const box = layer.getBoundingClientRect();
    return {
      x: clampUnit((event.clientX - box.left) / box.width),
      y: clampUnit((event.clientY - box.top) / box.height),
    };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!props.enabled || !props.draws || event.button !== 0) return;
    event.preventDefault();
    start = pointAt(event);
    layer.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!start) return;
    const point = pointAt(event);
    const moved = Math.hypot((point.x - start.x) * props.width, (point.y - start.y) * props.height);
    if (!dragging() && moved < dragThreshold) return;
    setDragging(true);
    setMarkedArea({
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x),
      height: Math.abs(point.y - start.y),
    });
  };

  const finish = () => {
    if (!start) return;
    start = undefined;
    const area = markedArea();
    if (dragging() && area && area.width >= smallestSide && area.height >= smallestSide) {
      markArea(props.creative, area);
      props.onMarked();
    } else {
      setMarkedArea(undefined);
    }
    setDragging(false);
  };

  const cancel = () => {
    start = undefined;
    setDragging(false);
    setMarkedArea(undefined);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !belongsHere(event.target)) return;
    if (!marking() && !markedArea()) return;
    event.preventDefault();
    cancel();
    stopMarking();
  };
  window.addEventListener('keydown', onKeyDown);
  onCleanup(() => window.removeEventListener('keydown', onKeyDown));

  const hoveredArea = (): FrameArea | undefined => {
    const name = hoveredSubject();
    const box = name ? props.creative.subjects.find(subject => subject.name === name)?.box : undefined;
    return box && visibleArea(box);
  };

  return (
    <div
      ref={layer}
      class="creative-areas"
      classList={{
        enabled: props.enabled && props.draws,
        marking: props.enabled && marking(),
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={cancel}
    >
      <Presence
        when={props.enabled && marking() && !dragging()}
        from={1}
        offsetY={-4}
        enter="control"
      >
        <div class="creative-marking-hint type-label">Drag over what you want changed</div>
      </Presence>
      <AreaBox class="creative-area hovered" area={props.enabled && (!hasLayers(props.creative) || sceneIsMain(props.creative)) ? hoveredArea() : undefined} />
      <Show when={props.enabled}>
        <SentNotes
          creative={props.creative}
          width={props.width}
          height={props.height}
          space={props.space}
        />
      </Show>
      <AreaBox
        class="creative-area marked"
        area={props.enabled ? markedArea() : undefined}
        follows={dragging()}
      />
    </div>
  );
}

interface NotePlace {
  left: number;
  top: number;
}

/** Notes with an area, each beside its own box. They fade once the agent has them and made its next picture. */
function SentNotes(props: {
  creative: Creative;
  width: number;
  height: number;
  space: number;
}): JSX.Element {
  const [heights, setHeights] = createStore<Record<string, number>>({});
  const visible = (note: CreativeNote): boolean => !!note.area && noteIsFresh(props.creative, note);

  /** Right of its area, else left of it, else over it; moved down past the notes already placed there. */
  const places: Accessor<Map<string, NotePlace>> = () => {
    const placed = new Map<string, NotePlace>();
    const room = Math.max(0, props.space - 8);
    for (const note of props.creative.notes) {
      const area = note.area && visible(note) ? visibleArea(note.area) : undefined;
      if (!area) continue;
      const height = heights[note.id] ?? 64;
      const areaLeft = area.x * props.width;
      const areaRight = (area.x + area.width) * props.width;
      const fitsRight = areaRight + noteGap + noteWidth <= props.width + room;
      const fitsLeft = areaLeft - noteGap - noteWidth >= -room;
      const beside = fitsRight ? areaRight + noteGap : areaLeft - noteGap - noteWidth;
      const left = fitsRight || fitsLeft
        ? beside
        : Math.max(8, Math.min(areaLeft, props.width - noteWidth - 8));
      let top = fitsRight || fitsLeft
        ? area.y * props.height
        : (area.y + area.height) * props.height + noteGap;
      for (const [id, other] of placed) {
        const otherBottom = other.top + (heights[id] ?? 64);
        const overlaps = Math.abs(other.left - left) < noteWidth && top < otherBottom + 8 && top + height > other.top;
        if (overlaps) top = otherBottom + 8;
      }
      placed.set(note.id, {
        left,
        top: Math.max(8, Math.min(top, props.height - height - 8)),
      });
    }
    return placed;
  };

  return (
    <For each={props.creative.notes}>
      {note => {
        // The last place is kept so a note fades where it was.
        const [place, setPlace] = createSignal<NotePlace>({ left: 0, top: 0 });
        createEffect(on(() => places().get(note.id), next => {
          if (next) setPlace(next);
        }));
        return (
          <Presence
            when={visible(note)}
            from={1}
            offsetY={4}
            enter="sheet"
            exit="sheet"
          >
            <div class="creative-sent">
              <div
                class="creative-area sent"
                style={{
                  left: `${(note.area?.x ?? 0) * 100}%`,
                  top: `${(note.area?.y ?? 0) * 100}%`,
                  width: `${(note.area?.width ?? 0) * 100}%`,
                  height: `${(note.area?.height ?? 0) * 100}%`,
                }}
              />
              <div
                ref={element => {
                  const observer = new ResizeObserver(() => setHeights(note.id, element.offsetHeight));
                  observer.observe(element);
                  onCleanup(() => observer.disconnect());
                }}
                class="creative-sent-note"
                style={{
                  width: `${noteWidth}px`,
                  left: `${place().left}px`,
                  top: `${place().top}px`,
                }}
              >
                <span class="type-label creative-strong">You</span>
                <span class="creative-sent-text">{note.text}</span>
              </div>
            </div>
          </Presence>
        );
      }}
    </For>
  );
}
