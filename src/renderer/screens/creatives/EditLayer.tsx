/**
 * Hands on the picture: pick, move, resize, turn and crop layers. It covers the space around the picture too, so that
 * handles outside the edge can be reached and a click beside the picture lets go of everything.
 */
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { Layer, LayerPlacement } from '@engine/creatives/picture';
import type { Creative } from '@engine/creatives/types';
import { display, findLayer } from './display';
import {
  begin,
  cancel,
  commit,
  cropping,
  isHeld,
  preview,
  select,
  selectedLayer,
  setCropping,
  setValues,
  setWriting,
} from './editor';
import {
  boundsOf,
  crop,
  fromLocal,
  resize,
  rotate,
  snapLines,
  snapMove,
  snapResize,
  uncropped,
  type Handle,
  type Lines,
  type Point,
} from './geometry';
import { isOnLayer, layerAt, prepareMask } from './hitTest';
import { createImage } from './images';
import { longestSide } from './pixels';
import { moment } from './player';
import { mediaElement, onPicture } from './playerMedia';

/** A press that moves less than this is a click, px. */
const dragThreshold = 3;
/** How near something must come to a line to land on it, px. */
const snapReach = 6;
const hitSlack = 3;
const rotateDistance = 26;
/** Shorter sides have no room for a handle in their middle, px. */
const roomForEdge = 44;

const corners: Handle[] = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }];
const edges: Handle[] = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];
const cursors = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
const noGuides: Lines = { x: [], y: [] };

const handleName = (handle: Handle): string => `${handle.x},${handle.y}`;
const readHandle = (name: string): Handle => {
  const [x, y] = name.split(',').map(Number);
  return { x, y } as Handle;
};

/** The arrow points the way the side moves, also on a turned layer. */
function cursorOf(handle: Handle, rotation: number): string {
  const angle = Math.atan2(handle.y, handle.x) * 180 / Math.PI + rotation;
  return cursors[(Math.round(angle / 45) % 4 + 4) % 4];
}

export function boxStyle(placement: LayerPlacement, scale: number): JSX.CSSProperties {
  return {
    left: `${(placement.x - placement.width / 2) * scale}px`,
    top: `${(placement.y - placement.height / 2) * scale}px`,
    width: `${placement.width * scale}px`,
    height: `${placement.height * scale}px`,
    transform: placement.rotation ? `rotate(${placement.rotation}deg)` : undefined,
  };
}

interface Drag {
  kind: 'press' | 'move' | 'resize' | 'rotate' | 'crop';
  /** The layer as it was when it was taken hold of, where it showed. */
  layer?: Layer;
  /** Video: the clip's own values then. Movement puts it elsewhere, and a drag changes these by the same amount. */
  base?: Layer;
  handle?: Handle;
  from: Point;
  /** From the pointer to the middle of the handle. */
  grab: Point;
  clientX: number;
  clientY: number;
  /** What a click without a drag selects. */
  picks?: string;
  moved: boolean;
  lines: Lines;
}

export function EditLayer(props: {
  creative: Creative;
  /** The picture's size on screen in px. */
  width: number;
  height: number;
}): JSX.Element {
  let surface!: HTMLDivElement;
  let frame!: HTMLDivElement;
  const [drag, setDrag] = createSignal<Drag>();
  const [guides, setGuides] = createSignal<Lines>(noGuides);
  const [hovered, setHovered] = createSignal<string>();
  const scale = () => props.width / props.creative.format.width;
  /** What can be taken hold of: every layer of a picture, and of a video the clips at the playhead, where they show. */
  const layers = createMemo((): readonly Layer[] => props.creative.kind === 'video'
    ? moment()?.picture.layers.filter(layer => !layer.id.endsWith('~old')) ?? []
    : display.layers);
  const shownAs = (id: string | undefined): Layer | undefined => layers().find(layer => layer.id === id);
  /** The selected layer as it shows; a clip that is not at the playhead has no handles. */
  const selection = (): Layer | undefined => {
    const layer = selectedLayer();
    return props.creative.kind === 'video' ? shownAs(layer?.id) : layer;
  };

  createEffect(() => {
    for (const layer of layers()) prepareMask(props.creative.id, layer);
  });

  const pointAt = (event: PointerEvent | MouseEvent): Point => {
    const box = frame.getBoundingClientRect();
    return { x: (event.clientX - box.left) / scale(), y: (event.clientY - box.top) / scale() };
  };

  const hit = (point: Point): Layer | undefined => (
    layerAt(props.creative.id, layers(), point, hitSlack / scale())
  );
  /** A background: it is picked with a click, and only moves once it is. */
  const covers = ({ placement }: Layer): boolean => {
    const { left, top, right, bottom } = boundsOf(placement);
    const { width, height } = props.creative.format;
    return left <= 1 && top <= 1 && right >= width - 1 && bottom >= height - 1;
  };

  const linesFor = (layer: Layer): Lines => snapLines(
    props.creative.format,
    layers().filter(other => other.id !== layer.id && !other.hidden).map(other => other.placement),
  );

  const copyOf = (layer: Layer): Layer => ({
    ...layer,
    placement: { ...layer.placement },
    crop: { ...layer.crop },
  });
  const baseOf = (layer: Layer): Layer | undefined => {
    const own = props.creative.kind === 'video' ? findLayer(layer.id) : undefined;
    return own && copyOf(own);
  };

  /** A placement on screen as the clip's own: moved by the same amount, and sized back from the movement's scale. */
  const own = ({ layer, base }: Drag, next: LayerPlacement): LayerPlacement => {
    if (!base) return next;
    const moved = (key: 'x' | 'y' | 'rotation') => base.placement[key] + next[key] - layer!.placement[key];
    return {
      ...next,
      x: moved('x'),
      y: moved('y'),
      rotation: moved('rotation'),
      width: next.width * base.placement.width / layer!.placement.width,
      height: next.height * base.placement.height / layer!.placement.height,
    };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    // Lets go of a field being typed in; a press on the picture would not take the keyboard from it by itself.
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const point = pointAt(event);
    const selected = selection();
    const name = (event.target as Element).closest<HTMLElement>('[data-handle]')?.dataset.handle;
    const base = {
      from: point,
      grab: { x: 0, y: 0 },
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
      lines: noGuides,
    };
    surface.setPointerCapture(event.pointerId);
    if (name && selected) {
      const layer = copyOf(selected);
      if (name === 'rotate') {
        setDrag({ ...base, kind: 'rotate', layer, base: baseOf(layer) });
        return;
      }
      const handle = readHandle(name);
      const middle = fromLocal(layer.placement, {
        x: handle.x * layer.placement.width / 2,
        y: handle.y * layer.placement.height / 2,
      });
      setDrag({
        ...base,
        kind: cropping() ? 'crop' : 'resize',
        layer,
        base: baseOf(layer),
        handle,
        grab: { x: middle.x - point.x, y: middle.y - point.y },
        lines: linesFor(layer),
      });
      return;
    }
    if (cropping()) {
      setCropping(false);
      return;
    }
    const top = hit(point);
    const onSelected = selected && !selected.hidden && isOnLayer(props.creative.id, selected, point, hitSlack / scale());
    const taken = onSelected ? selected : top;
    if (!onSelected) select(top?.id);
    setDrag({
      ...base,
      kind: taken && (onSelected || !covers(taken)) ? 'move' : 'press',
      layer: taken && copyOf(taken),
      base: taken && baseOf(taken),
      picks: top?.id,
      lines: taken ? linesFor(taken) : noGuides,
    });
  };

  const placed = (current: Drag, event: PointerEvent): { placement: LayerPlacement; crop?: Layer['crop']; guides: Lines } => {
    const layer = current.layer!;
    const pointer = pointAt(event);
    const point = { x: pointer.x + current.grab.x, y: pointer.y + current.grab.y };
    const reach = event.altKey ? 0 : snapReach / scale();
    switch (current.kind) {
      case 'rotate':
        return { placement: rotate(layer.placement, current.from, pointer, event.shiftKey), guides: noGuides };
      case 'crop':
        return { ...crop(layer, current.handle!, point), guides: noGuides };
      case 'resize': {
        const keepShape = layer.content.type === 'text' || !event.shiftKey;
        const next = resize(layer.placement, current.handle!, point, keepShape);
        return snapResize(layer.placement, next, current.handle!, current.lines, reach, keepShape);
      }
      default: {
        let x = pointer.x - current.from.x;
        let y = pointer.y - current.from.y;
        if (event.shiftKey) {
          if (Math.abs(x) > Math.abs(y)) y = 0;
          else x = 0;
        }
        return snapMove({
          ...layer.placement,
          x: Math.round(layer.placement.x + x),
          y: Math.round(layer.placement.y + y),
        }, current.lines, reach);
      }
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const current = drag();
    if (!current) {
      const under = event.target === frame || event.target === surface ? hit(pointAt(event)) : undefined;
      setHovered(under && !covers(under) ? under.id : undefined);
      return;
    }
    if (current.kind === 'press' || !current.layer) return;
    if (!current.moved) {
      if (Math.hypot(event.clientX - current.clientX, event.clientY - current.clientY) < dragThreshold) return;
      begin(current.layer.id);
      setHovered(undefined);
      setDrag({ ...current, moved: true });
    } else if (!isHeld()) {
      // Given up with Escape.
      stop();
      return;
    }
    const next = placed(current, event);
    setGuides(next.guides);
    preview(setValues(current.layer.id, {
      placement: own(current, next.placement),
      ...(next.crop ? { crop: next.crop } : {}),
    }));
  };

  const stop = () => {
    setDrag(undefined);
    setGuides(noGuides);
  };

  const words: Record<Drag['kind'], string> = {
    press: '',
    move: 'Moved',
    resize: 'Resized',
    rotate: 'Turned',
    crop: 'Cropped',
  };

  const onPointerUp = () => {
    const current = drag();
    stop();
    if (!current) return;
    if (current.moved && current.layer) commit(`${words[current.kind]} ${current.layer.name}`);
    else if (!current.handle && current.kind !== 'rotate') select(current.picks);
  };

  const onDoubleClick = (event: MouseEvent) => {
    const layer = hit(pointAt(event));
    if (!layer) return;
    select(layer.id);
    if (layer.content.type === 'image') setCropping(true);
    if (layer.content.type === 'text') setWriting(layer.id);
  };

  const cursor = () => {
    const current = drag();
    if (current?.kind === 'rotate') return 'grabbing';
    if (current?.handle && current.layer) return cursorOf(current.handle, current.layer.placement.rotation);
    if (current?.moved) return 'move';
    return hovered() ? 'pointer' : undefined;
  };

  return (
    <div
      ref={surface}
      class="creative-edit"
      style={{ cursor: cursor() }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        stop();
        cancel();
      }}
      onPointerLeave={() => setHovered(undefined)}
      onDblClick={onDoubleClick}
    >
      <div
        ref={frame}
        class="creative-edit-frame"
        style={{
          width: `${props.width}px`,
          height: `${props.height}px`,
        }}
      >
        <For each={guides().x}>
          {x => <div class="creative-guide down" style={{ left: `${x * scale()}px` }} />}
        </For>
        <For each={guides().y}>
          {y => <div class="creative-guide across" style={{ top: `${y * scale()}px` }} />}
        </For>
        <Show when={hovered() !== selectedLayer()?.id && shownAs(hovered())}>
          {layer => <div class="creative-outline hovered" style={boxStyle(layer().placement, scale())} />}
        </Show>
        <Show when={selection()}>
          {layer => (
            <Selection
              creative={props.creative}
              layer={layer()}
              scale={scale()}
              drag={drag()}
              surface={surface}
              frame={frame}
            />
          )}
        </Show>
      </div>
    </div>
  );
}

function Selection(props: {
  creative: Creative;
  layer: Layer;
  scale: number;
  drag: Drag | undefined;
  surface: HTMLElement;
  frame: HTMLElement;
}): JSX.Element {
  const placement = () => props.layer.placement;
  const handles = (): Handle[] => {
    if (props.layer.content.type === 'text') return corners;
    const { width, height } = placement();
    return [
      ...corners,
      ...edges.filter(edge => (edge.x ? height : width) * props.scale >= roomForEdge),
    ];
  };
  const names = createMemo(() => handles().map(handleName).join(' '));

  /** Above the layer, below it when there is no room, and inside it when it fills the view. */
  const rotateAt = createMemo<number>(previous => {
    if (props.drag?.kind === 'rotate') return previous;
    const half = placement().height / 2;
    const away = rotateDistance / props.scale;
    const room = props.surface.getBoundingClientRect();
    const frame = props.frame.getBoundingClientRect();
    const fits = (y: number) => {
      const point = fromLocal(placement(), { x: 0, y });
      const x = frame.left + point.x * props.scale;
      const top = frame.top + point.y * props.scale;
      return x > room.left + 8 && x < room.right - 8 && top > room.top + 6 && top < room.bottom - 6;
    };
    return [-half - away, half + away].find(fits) ?? -half + away;
  }, 0);

  const readout = () => {
    if (!props.drag?.moved) return undefined;
    const { width, height, rotation } = placement();
    if (props.drag.kind === 'rotate') return `${Math.round(rotation * 10) / 10}°`;
    return props.drag.kind === 'resize' || props.drag.kind === 'crop'
      ? `${Math.round(width)} x ${Math.round(height)}`
      : undefined;
  };
  const readoutPlace = (): JSX.CSSProperties => {
    const { right, bottom } = boundsOf(placement());
    const left = Math.min(props.creative.format.width, Math.max(0, right)) * props.scale;
    const top = Math.min(props.creative.format.height * props.scale - 32, Math.max(0, bottom * props.scale + 8));
    return { left: `${left}px`, top: `${top}px` };
  };

  return (
    <>
      <Show when={cropping() && props.layer.content.type === 'image'}>
        <CropGhost creative={props.creative} layer={props.layer} scale={props.scale} />
      </Show>
      <div
        class="creative-outline selected"
        classList={{ hidden: props.layer.hidden, cropping: cropping() }}
        style={boxStyle(placement(), props.scale)}
      >
        <Show when={!cropping()}>
          <div
            class="creative-rotate"
            data-handle="rotate"
            title="Turn"
            style={{ top: `calc(50% + ${rotateAt() * props.scale}px)` }}
          />
        </Show>
        <For each={names().split(' ')}>
          {name => {
            const handle = readHandle(name);
            return (
              <div
                class="creative-handle"
                data-handle={name}
                style={{
                  left: `${(handle.x + 1) * 50}%`,
                  top: `${(handle.y + 1) * 50}%`,
                  cursor: cursorOf(handle, placement().rotation),
                }}
              />
            );
          }}
        </For>
      </div>
      <Show when={readout()}>
        {text => <span class="creative-readout type-label" style={readoutPlace()}>{text()}</span>}
      </Show>
    </>
  );
}

/** What is cut away stays visible while cropping. */
function CropGhost(props: { creative: Creative; layer: Layer; scale: number }): JSX.Element {
  const recording = () => props.layer.content.type === 'image' && props.layer.content.file.startsWith('media/');
  const url = createImage(() => {
    const { content } = props.layer;
    return content.type === 'image' && !recording() ? { id: props.creative.id, file: content.file, longSide: longestSide } : undefined;
  });
  let canvas: HTMLCanvasElement | undefined;
  const paint = () => {
    const video = mediaElement(props.layer.id);
    if (!canvas || !(video instanceof HTMLVideoElement) || !video.videoWidth) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')!.drawImage(video, 0, 0);
  };
  onCleanup(onPicture(paint));
  const style = (): JSX.CSSProperties => {
    const placement = uncropped(props.layer);
    const { transform, ...box } = boxStyle(placement, props.scale);
    return { ...box, transform: `${transform ?? ''}${placement.flip ? ' scaleX(-1)' : ''}` };
  };
  return (
    <Show
      when={recording()}
      fallback={(
        <Show when={url()}>
          <img class="creative-crop-ghost" src={url()} alt="" draggable={false} style={style()} />
        </Show>
      )}
    >
      <canvas
        ref={element => {
          canvas = element;
          queueMicrotask(paint);
        }}
        class="creative-crop-ghost"
        style={style()}
      />
    </Show>
  );
}
