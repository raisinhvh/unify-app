/**
 * The 3D scene behind the picture. Small, it floats over a corner of the canvas: drag its title to another corner,
 * enlarge it over the picture, or tuck it away. Without layers the scene is the picture and takes the whole place.
 *
 *   SceneView     the shot itself, its motion and the names of what just changed
 *   SceneLarge    the shot over the whole picture
 *   SceneWindow   the small floating window and the button it leaves when tucked away
 */
import { createEffect, createMemo, For, on, onCleanup, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Button, IconButton } from '../../components';
import { driveSpring, Presence, useSpring } from '../../motion';
import { visibleArea } from './Crop';
import { Glyph } from './glyphs';
import { createImage } from './images';
import { Picture } from './Picture';
import { frameTime, highlight, motion, sceneActive, shotFile } from './sceneMotion';
import {
  hasLayers,
  isOlderView,
  sceneCorner,
  sceneIsMain,
  sceneMode,
  setSceneCorner,
  setSceneMode,
  smallPreview,
  type Corner,
} from './view';

const titleHeight = 32;
const inset = 12;
/** `beside` is the least width that is worth keeping clear of the picture for; `over` is the most while it covers some of it. */
const width = { share: 0.28, least: 190, most: 320, beside: 150, over: 230 };
/** In a little canvas it gets smaller still, down to what its title needs. */
const little = { share: 0.42, least: 136 };
/** A tall format would otherwise cover most of the picture. */
const tallestShare = 0.5;

function SceneView(props: { creative: Creative }): JSX.Element {
  let canvas!: HTMLCanvasElement;
  let request = 0;
  const url = createImage(() => {
    const file = shotFile(props.creative);
    return file ? { id: props.creative.id, file } : undefined;
  });

  const draw = () => {
    const current = motion();
    if (!current) return;
    const { images, start } = current;
    const position = Math.min(images.length - 1, Math.max(0, (performance.now() - start) / frameTime));
    const index = Math.floor(position);
    const context = canvas.getContext('2d')!;
    context.globalAlpha = 1;
    context.drawImage(images[index], 0, 0, canvas.width, canvas.height);
    if (position > index) {
      context.globalAlpha = position - index;
      context.drawImage(images[index + 1], 0, 0, canvas.width, canvas.height);
    }
    if (position < images.length - 1) request = requestAnimationFrame(draw);
  };

  createEffect(on(motion, current => {
    cancelAnimationFrame(request);
    if (!current) return;
    canvas.width = current.images[0].naturalWidth;
    canvas.height = current.images[0].naturalHeight;
    draw();
  }));
  onCleanup(() => cancelAnimationFrame(request));

  const boxOf = (name: string) => {
    const box = props.creative.subjects.find(subject => subject.name === name)?.box;
    return box && visibleArea(box);
  };
  /** Kept by name while they fade, so a cleared highlight does not vanish at once. */
  const names = createMemo<string[]>(previous => [...new Set([...previous, ...highlight()])], []);

  return (
    <div class="creative-scene-view">
      <Picture url={url()} alt={`The 3D scene of ${props.creative.name}`} />
      <canvas ref={canvas} class="creative-scene-motion" classList={{ shown: !!motion() }} aria-hidden="true" />
      <For each={names()}>
        {name => (
          <Show when={boxOf(name)}>
            {box => (
              <div
                class="creative-scene-changed"
                classList={{ shown: highlight().includes(name) }}
                style={{
                  left: `${box().x * 100}%`,
                  top: `${box().y * 100}%`,
                  width: `${box().width * 100}%`,
                  height: `${box().height * 100}%`,
                }}
              >
                <span classList={{ inside: box().y < 0.16 }}>{name}</span>
              </div>
            )}
          </Show>
        )}
      </For>
    </div>
  );
}

/** Lies over the picture, at the same size. */
export function SceneLarge(props: { creative: Creative }): JSX.Element {
  return (
    <Presence
      when={sceneIsMain(props.creative) && !smallPreview()}
      from={1}
      enter="panel"
      exit="panel"
    >
      <div class="creative-scene-large">
        <SceneView creative={props.creative} />
      </div>
    </Presence>
  );
}

export function SceneWindow(props: {
  creative: Creative;
  /** The canvas it floats over, in px. */
  area: { width: number; height: number };
  /** The picture in the middle of it. */
  picture: { width: number; height: number };
}): JSX.Element {
  let element: HTMLElement | undefined;
  let dragging: { pointerX: number; pointerY: number; x: number; y: number } | undefined;
  /** Let go over another corner: it travels there instead of jumping. */
  let settling = false;
  const x = useSpring(0, 'panel');
  const y = useSpring(0, 'panel');
  const place = () => {
    if (element) element.style.transform = `translate3d(${x.value}px, ${y.value}px, 0)`;
  };
  x.onChange(place);
  y.onChange(place);

  const size = createMemo(() => {
    const { format } = props.creative;
    // In the free space beside the picture when it fits there, and else small, to cover little.
    const free = (props.area.width - props.picture.width) / 2 - inset * 2;
    const fits = free >= width.beside;
    const least = fits
      ? width.beside
      : Math.max(little.least, Math.min(width.least, props.area.width * little.share));
    const most = fits ? Math.min(width.most, free) : width.over;
    const wide = Math.max(least, Math.min(most, props.area.width * width.share));
    const tall = Math.min(wide * format.height / format.width, props.area.height * tallestShare);
    return {
      width: Math.round(Math.max(least, Math.min(wide, tall * format.width / format.height))),
      height: Math.round(tall),
    };
  });
  const cornerPoint = (corner: Corner) => ({
    x: corner.endsWith('left') ? inset : props.area.width - size().width - inset,
    y: corner.startsWith('top') ? inset : props.area.height - size().height - titleHeight - inset,
  });

  // The canvas changed size: the window belongs to its corner, so it goes along without travelling.
  createEffect(() => {
    const point = cornerPoint(sceneCorner());
    if (dragging) return;
    if (settling) {
      driveSpring(x, point.x, 'panel');
      driveSpring(y, point.y, 'panel');
      settling = false;
      return;
    }
    x.jump(point.x);
    y.jump(point.y);
    place();
  });

  const onPointerDown = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      x: x.value,
      y: y.value,
    };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) return;
    const most = {
      x: props.area.width - size().width - 4,
      y: props.area.height - size().height - titleHeight - 4,
    };
    x.jump(Math.max(4, Math.min(most.x, dragging.x + event.clientX - dragging.pointerX)));
    y.jump(Math.max(4, Math.min(most.y, dragging.y + event.clientY - dragging.pointerY)));
    place();
  };
  const onPointerUp = () => {
    if (!dragging) return;
    dragging = undefined;
    const right = x.value + size().width / 2 > props.area.width / 2;
    const bottom = y.value + (size().height + titleHeight) / 2 > props.area.height / 2;
    const corner = `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}` as Corner;
    if (corner === sceneCorner()) {
      const point = cornerPoint(corner);
      driveSpring(x, point.x, 'panel');
      driveSpring(y, point.y, 'panel');
      return;
    }
    settling = true;
    setSceneCorner(corner);
  };

  /** There is both a scene and a picture, and the picture is the one being looked at. */
  const beside = () => (
    !!props.creative.sceneShot
    && hasLayers(props.creative)
    && !isOlderView(props.creative)
    && !smallPreview()
    && props.area.width > 0
  );
  const active = () => sceneActive(props.creative);
  const title = () => (active() && props.creative.now) || '3D scene';

  return (
    <>
      <Presence
        when={beside() && sceneMode() === 'window'}
        from={1}
        offsetY={6}
        enter="panel"
        exit="exit"
      >
        <div class="creative-scene-float">
          <section
            ref={current => {
              element = current;
              place();
            }}
            class="creative-scene-window"
            classList={{ active: active() }}
            style={{ width: `${size().width}px` }}
            aria-label="3D scene"
          >
            <header
              class="creative-scene-title type-label"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <span class="creative-ellipsis" title={title()}>{title()}</span>
              <IconButton
                icon="minimize"
                label="Tuck away"
                size="small"
                onClick={() => setSceneMode('tucked')}
              />
              <IconButton
                icon="maximize"
                label="Enlarge"
                size="small"
                onClick={() => setSceneMode('large')}
              />
            </header>
            <div class="creative-scene-shot" style={{ height: `${size().height}px` }}>
              <SceneView creative={props.creative} />
            </div>
          </section>
        </div>
      </Presence>
      <Presence
        when={beside() && sceneMode() === 'tucked'}
        from={1}
        offsetY={6}
        enter="panel"
        exit="exit"
      >
        <button
          type="button"
          class={`creative-scene-tucked type-label ${sceneCorner()}`}
          classList={{ active: active() }}
          onClick={() => setSceneMode('window')}
        >
          <Glyph name="cube" size={15} />
          3D scene
        </button>
      </Presence>
      <Presence
        when={beside() && sceneMode() === 'large'}
        from={1}
        offsetY={6}
        enter="panel"
        exit="exit"
      >
        <div class="creative-back">
          <Button variant="primary" onClick={() => setSceneMode('window')}>Back to the picture</Button>
        </div>
      </Presence>
    </>
  );
}
