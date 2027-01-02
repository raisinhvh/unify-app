/**
 * The picture as it is now, or the moment of the video at the playhead, as wide as the phone. In marking mode a drag on
 * it picks the part a note is about. It gives up height while a note is written and takes more while marking.
 */
import { createEffect, createMemo, createSignal, onCleanup, Show, type JSX } from 'solid-js';
import type { Creative, FrameArea } from '@engine/creatives/types';
import { Loader } from '../../../../renderer/components';
import { driveSpring, useSpring } from '../../../../renderer/motion';
import { createImage, liveSource } from '../../../../renderer/screens/creatives/images';
import { Picture } from '../../../../renderer/screens/creatives/Picture';
import { PictureCanvas } from '../../../../renderer/screens/creatives/PictureCanvas';
import { fps, frame, length, pause, toggle } from '../../../../renderer/screens/creatives/player';
import { shotFile } from '../../../../renderer/screens/creatives/sceneMotion';
import { isRunning, statusLine } from '../../../../renderer/screens/creatives/state';
import { hasLayers, viewSource } from '../../../../renderer/screens/creatives/view';
import { marking, noteDraft, setMarking, updateNote, writing } from './noteDrafts';
import { VideoControls } from './VideoControls';

/** How much of the page's height the picture may take. */
const share = {
  normal: 0.42,
  marking: 0.5,
  writing: 0.26,
};
/** A smaller drag, in px, is a slip of the finger. */
const smallestDrag = 14;

/** Nothing has been made yet, so there is nothing to look at or to mark. */
export function nothingYet(creative: Creative): boolean {
  return !hasLayers(creative) && !creative.sceneShot && !creative.final
    && (!creative.frame || (!creative.steps.length && !creative.milestones.length));
}

const limit = (value: number): number => Math.max(0, Math.min(1, value));

function MarkLayer(props: { creative: Creative }): JSX.Element {
  let layer!: HTMLDivElement;
  let start: { x: number; y: number } | undefined;
  const [drawn, setDrawn] = createSignal<FrameArea>();
  const shown = () => (marking() ? drawn() : noteDraft(props.creative.id).area);

  createEffect(() => {
    if (marking()) return;
    start = undefined;
    setDrawn(undefined);
  });

  const pointAt = (event: PointerEvent) => {
    const box = layer.getBoundingClientRect();
    return {
      x: limit((event.clientX - box.left) / box.width),
      y: limit((event.clientY - box.top) / box.height),
    };
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!marking() || start) return;
    // A drag from the left edge is not a back swipe here.
    event.stopPropagation();
    event.preventDefault();
    layer.setPointerCapture(event.pointerId);
    start = pointAt(event);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!start) return;
    const point = pointAt(event);
    setDrawn({
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x),
      height: Math.abs(point.y - start.y),
    });
  };
  const onPointerCancel = () => {
    start = undefined;
    setDrawn(undefined);
  };
  const onPointerUp = () => {
    if (!start) return;
    const area = drawn();
    const box = layer.getBoundingClientRect();
    if (!area || area.width * box.width < smallestDrag || area.height * box.height < smallestDrag) {
      onPointerCancel();
      return;
    }
    updateNote(props.creative.id, {
      area,
      moment: props.creative.kind === 'video' ? frame() / fps() : undefined,
    });
    setMarking(false);
  };

  return (
    <div
      ref={layer}
      class="phone-creative-mark-layer"
      classList={{ marking: marking(), empty: !shown() }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      // The tap that ends a drag must not start the video.
      onClick={event => event.stopPropagation()}
    >
      <Show when={shown()}>
        {area => (
          <div
            class="phone-creative-area"
            style={{
              left: `${area().x * 100}%`,
              top: `${area().y * 100}%`,
              width: `${area().width * 100}%`,
              height: `${area().height * 100}%`,
            }}
          />
        )}
      </Show>
    </div>
  );
}

export function Stage(props: {
  creative: Creative;
  /** The size of the whole page in px. */
  room: { width: number; height: number };
}): JSX.Element {
  let box!: HTMLDivElement;
  const ratio = () => props.creative.format.width / props.creative.format.height;
  const targetHeight = createMemo(() => {
    const part = marking() ? share.marking : writing() ? share.writing : share.normal;
    return Math.round(Math.min(props.room.width / ratio(), props.room.height * part));
  });

  const height = useSpring(0, 'sheet');
  height.onChange(value => {
    box.style.height = `${value}px`;
    box.style.width = `${value * ratio()}px`;
  });
  createEffect(() => {
    const next = targetHeight();
    if (height.value === 0) height.jump(next);
    else driveSpring(height, next);
  });

  const picture = createImage(() => {
    const { creative } = props;
    if (hasLayers(creative)) return liveSource(creative);
    const shot = shotFile(creative);
    return shot && !creative.final ? { id: creative.id, file: shot } : viewSource(creative);
  });
  const playable = () => props.creative.kind === 'video' && length() > 0;

  createEffect(() => {
    if (marking()) pause();
  });
  onCleanup(() => {
    pause();
    setMarking(false);
  });

  return (
    <div class="phone-creative-stage">
      <div
        ref={box}
        class="phone-creative-picture"
        onClick={() => {
          if (playable() && !marking()) toggle();
        }}
      >
        <Show
          when={!nothingYet(props.creative)}
          fallback={(
            <div class="phone-creative-nothing">
              <Loader id="trace" size={28} still={!isRunning(props.creative)} />
              <span>{statusLine(props.creative)}</span>
            </div>
          )}
        >
          <Picture url={picture()} alt={`${props.creative.name}, as it looks now`} />
          <Show when={hasLayers(props.creative) && targetHeight() > 0}>
            <PictureCanvas
              creative={props.creative}
              width={Math.round(targetHeight() * ratio())}
              height={targetHeight()}
              shown
            />
          </Show>
          <MarkLayer creative={props.creative} />
        </Show>
      </div>
      <Show when={playable()}>
        <VideoControls disabled={marking()} />
      </Show>
    </div>
  );
}
