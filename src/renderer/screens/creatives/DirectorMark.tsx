/**
 * Where the agent is working, on the picture: an outline that glides from layer to layer and stays on the layer while
 * it moves, with what is being done written next to it.
 */
import { createEffect, createMemo, createSignal, on, type JSX } from 'solid-js';
import type { LayerPlacement } from '@engine/creatives/picture';
import type { Creative } from '@engine/creatives/types';
import { driveSpring, useSpring, type SpringToken } from '../../motion';
import { focus, type Focus } from './director';
import { findLayer } from './display';
import { boundsOf } from './geometry';
import { moment } from './player';

const travel: SpringToken = { period: 0.34, damping: 1 };
const labelHeight = 24;
const gap = 6;

type Box = Pick<LayerPlacement, 'x' | 'y' | 'width' | 'height' | 'rotation'>;
const sides = ['x', 'y', 'width', 'height', 'rotation'] as const;

export function DirectorMark(props: {
  creative: Creative;
  width: number;
  height: number;
}): JSX.Element {
  let outline!: HTMLDivElement;
  let label!: HTMLDivElement;
  const scale = () => props.width / props.creative.format.width;
  /** 1 when it has just left the last place, 0 when it has arrived. */
  const away = useSpring(0, travel, 1_000);
  const opacity = useSpring(0, 'panel');
  const [shown, setShown] = createSignal<Focus>();
  let painted: Box | undefined;
  /** From the new place back to where the outline was. */
  let offset: Box | undefined;
  let goal: Box | undefined;

  /** Null: a clip that is not at the playhead, so there is nothing to outline. */
  const target = createMemo((): Box | null | undefined => {
    const current = focus();
    if (!current) return undefined;
    if (current.layer) {
      const own = findLayer(current.layer);
      if (props.creative.kind !== 'video') return own && { ...own.placement };
      const placement = moment()?.picture.layers.find(layer => layer.id === current.layer)?.placement;
      return placement ? { ...placement } : own && null;
    }
    const { width, height } = props.creative.format;
    return { x: width / 2, y: height / 2, width, height, rotation: 0 };
  });

  const paint = () => {
    outline.style.opacity = label.style.opacity = String(Math.max(0, Math.min(1, opacity.value)));
    if (!goal) return;
    const box = { ...goal };
    if (offset) for (const side of sides) box[side] += offset[side] * away.value;
    painted = box;
    const size = scale();
    outline.style.width = `${box.width * size}px`;
    outline.style.height = `${box.height * size}px`;
    outline.style.transform = `translate(${(box.x - box.width / 2) * size}px, ${(box.y - box.height / 2) * size}px) rotate(${box.rotation}deg)`;
    const { left, top, bottom } = boundsOf({ ...box, flip: false });
    const space = { x: props.width - label.offsetWidth - gap, y: props.height - labelHeight - gap };
    const above = top * size - labelHeight - gap;
    const below = bottom * size + gap;
    const y = above >= gap ? above : below <= space.y ? below : top * size + gap;
    const x = Math.max(gap, Math.min(space.x, left * size));
    label.style.transform = `translate(${x}px, ${Math.max(gap, Math.min(space.y, y))}px)`;
  };
  away.onChange(paint);
  opacity.onChange(paint);

  createEffect(on(focus, (next, previous) => {
    if (!next) {
      opacity.set(0, 'panel');
      return;
    }
    setShown(next);
    const place = target();
    const moved = !previous || previous.layer !== next.layer;
    if (moved && place) {
      if (painted && opacity.value > 0.1) {
        offset = { ...place };
        for (const side of sides) offset[side] = painted[side] - place[side];
        // The short way round.
        offset.rotation = ((offset.rotation % 360) + 540) % 360 - 180;
        away.jump(1);
        driveSpring(away, 0, travel);
      } else {
        offset = undefined;
      }
    }
    opacity.set(place === null ? 0 : 1, 'panel');
  }));
  createEffect(on(() => target() !== null, present => {
    if (focus()) opacity.set(present ? 1 : 0, 'panel');
  }, { defer: true }));

  createEffect(() => {
    // A layer that was just deleted keeps its outline where it was while it fades.
    goal = target() ?? goal;
    scale();
    shown();
    paint();
  });

  return (
    <div
      class="creative-director"
      style={{
        width: `${props.width}px`,
        height: `${props.height}px`,
      }}
      aria-hidden="true"
    >
      <div ref={outline} class="creative-outline agent" style={{ opacity: 0 }} />
      <div ref={label} class="creative-director-label type-label" style={{ opacity: 0 }}>{shown()?.label}</div>
    </div>
  );
}
