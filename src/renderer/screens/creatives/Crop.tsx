/** A small square cut out of a frame around one thing, made with CSS only: the frame is scaled behind a window. */
import { Show, type JSX } from 'solid-js';
import type { CreativeFormat, FrameArea } from '@engine/creatives/types';

/** The smallest part of the frame's short side a crop shows, so a tiny subject is not a handful of pixels. */
const smallestShare = 0.12;

const clamp = (value: number, least: number, most: number): number => Math.max(least, Math.min(most, value));

/** The part of an area that is inside the picture, or nothing when it is entirely outside. */
export function visibleArea(area: FrameArea): FrameArea | undefined {
  const left = clamp(area.x, 0, 1);
  const top = clamp(area.y, 0, 1);
  const width = clamp(area.x + area.width, 0, 1) - left;
  const height = clamp(area.y + area.height, 0, 1) - top;
  return width > 0.005 && height > 0.005
    ? {
      x: left,
      y: top,
      width,
      height,
    }
    : undefined;
}

export function Crop(props: {
  url: string | undefined;
  area: FrameArea | undefined;
  format: CreativeFormat;
  size: number;
}): JSX.Element {
  const style = (): JSX.CSSProperties => {
    const area = props.area && visibleArea(props.area);
    if (!props.url || !area) return {};
    const { width, height } = props.format;
    const shortSide = Math.min(width, height);
    const side = clamp(
      Math.sqrt(area.width * width * area.height * height),
      shortSide * smallestShare,
      shortSide,
    );
    const left = clamp((area.x + area.width / 2) * width - side / 2, 0, width - side);
    const top = clamp((area.y + area.height / 2) * height - side / 2, 0, height - side);
    const scale = props.size / side;
    return {
      'background-image': `url("${props.url}")`,
      'background-size': `${width * scale}px ${height * scale}px`,
      'background-position': `${-left * scale}px ${-top * scale}px`,
    };
  };
  return (
    <span
      class="creative-crop"
      style={{
        width: `${props.size}px`,
        height: `${props.size}px`,
      }}
      aria-hidden="true"
    >
      <Show when={props.url && props.area}>
        <span class="creative-crop-picture" style={style()} />
      </Show>
    </span>
  );
}
