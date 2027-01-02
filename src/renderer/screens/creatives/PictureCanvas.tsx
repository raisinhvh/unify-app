/**
 * The composed picture. It lies over the flat one and fades in once it has been drawn, so there is always a picture to
 * see; after that each new drawing replaces the last in one go. A video draws the moment at the playhead.
 */
import { createEffect, createSignal, onCleanup, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { busy, picture } from './display';
import { createComposer, createVideoScreen, filesOf, longestSide } from './pixels';
import { attachPlayer, frame, gliding, moment, playing, scrubbing } from './player';

export function PictureCanvas(props: {
  creative: Creative;
  /** The size on screen in px. */
  width: number;
  height: number;
  /** False while another picture is being looked at. */
  shown: boolean;
}): JSX.Element {
  let canvas!: HTMLCanvasElement;
  const [drawn, setDrawn] = createSignal(false);
  const [density, setDensity] = createSignal(window.devicePixelRatio);

  const onResize = () => setDensity(window.devicePixelRatio);
  window.addEventListener('resize', onResize);
  onCleanup(() => window.removeEventListener('resize', onResize));

  const size = () => {
    const { format } = props.creative;
    const scale = Math.min(
      density(),
      longestSide / Math.max(props.width, props.height, 1),
      format.width / Math.max(props.width, 1),
    );
    return { width: Math.round(props.width * scale), height: Math.round(props.height * scale) };
  };

  const format = () => ({ width: props.creative.format.width, height: props.creative.format.height });

  const showPicture = () => {
    const composer = createComposer({
      id: props.creative.id,
      state: () => {
        const current = picture();
        return current && { picture: current, format: format(), ...size(), busy: busy() };
      },
      onDrawn: image => {
        if (canvas.width !== image.width || canvas.height !== image.height) {
          canvas.width = image.width;
          canvas.height = image.height;
        }
        canvas.getContext('2d')!.putImageData(image, 0, 0);
        setDrawn(true);
      },
    });
    createEffect(() => {
      picture();
      size();
      busy();
      composer.refresh();
    });
  };

  const moving = () => playing() || scrubbing() || gliding() || busy();

  const showVideo = () => {
    onCleanup(attachPlayer());
    const screen = createVideoScreen({
      id: props.creative.id,
      canvas: () => canvas,
      state: () => {
        const now = moment();
        const current = picture();
        return now && current && {
          moment: now,
          frame: frame(),
          format: format(),
          ...size(),
          moving: moving(),
          files: filesOf(current),
        };
      },
      onDrawn: () => setDrawn(true),
    });
    createEffect(() => {
      moment();
      size();
      moving();
      screen.refresh();
    });
  };

  if (props.creative.kind === 'video') showVideo();
  else showPicture();

  return (
    <canvas
      ref={canvas}
      class="creative-composed"
      classList={{ shown: drawn() && props.shown }}
      role="img"
      aria-label={`${props.creative.name}, as it looks now`}
    />
  );
}
