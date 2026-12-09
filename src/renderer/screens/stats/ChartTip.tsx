/**
 * A hover tooltip for the Stats charts: absolutely placed in the chart's (position: relative) wrapper at an
 * anchor point, drawn above it, popping in with Presence. The outer element carries the position, the inner one
 * the Presence motion, so the two transforms never fight. Near the edges it aligns to the anchor's side instead
 * of centring, so it never spills out of the card.
 */
import { createMemo, Show, type JSX } from 'solid-js';
import { Presence } from '../../motion';

export interface ChartTipProps {
  open: boolean;
  /** Anchor in the wrapper's coordinates, px. The tip sits above `y`. */
  x: number;
  y: number;
  /** Width of the wrapper, px, to decide the alignment near the edges. */
  width: number;
  children: JSX.Element;
}

const edgeRoom = 120;

export function ChartTip(props: ChartTipProps): JSX.Element {
  const align = createMemo(() => {
    if (props.x < edgeRoom) return 'start';
    if (props.width - props.x < edgeRoom) return 'end';
    return 'center';
  });
  const shift = () => {
    if (align() === 'start') return '-12px';
    if (align() === 'end') return 'calc(-100% + 12px)';
    return '-50%';
  };
  const origin = () => {
    if (align() === 'start') return 'left bottom';
    if (align() === 'end') return 'right bottom';
    return 'center bottom';
  };

  return (
    <div
      class="stats-tip-anchor"
      style={{
        left: `${props.x}px`,
        top: `${props.y}px`,
        transform: `translate(${shift()}, calc(-100% - 8px))`,
      }}
    >
      <Presence when={props.open} origin={origin()} from={0.96} offsetY={3}>
        <div class="stats-tip" role="tooltip">
          <Show when={props.children}>{props.children}</Show>
        </div>
      </Presence>
    </div>
  );
}
