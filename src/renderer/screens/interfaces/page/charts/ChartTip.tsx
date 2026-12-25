/**
 * The tooltip of a page chart. It lives on <body>, because a chart may be only 140 px high while its tooltip lists
 * six series; it stands beside the point it names, on the side with room, and never leaves the window.
 *
 *   <ChartTip plot={() => element} active={index()} count={points().length} anchor={i => ({ x, y, room: 4 })}>
 *     {i => <TipRows title="Dec 14, 2026" rows={[{ label: 'Players', value: '1,204', key: <LineKey /> }]} />}
 *   </ChartTip>
 */
import { createEffect, createSignal, For, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Presence } from '../../../../motion';

const distance = 12;
const windowEdge = 8;

export interface TipAnchor {
  /** In the plot's own coordinates. */
  x: number;
  y: number;
  /** Half the width of the mark, so the tooltip stands beside it and not on it. */
  room: number;
}

export function ChartTip(props: {
  plot: () => HTMLElement;
  active: number | undefined;
  count: number;
  anchor: (index: number) => TipAnchor | undefined;
  children: (index: number) => JSX.Element;
}): JSX.Element {
  let holder: HTMLDivElement | undefined;
  // Kept while the tooltip fades out.
  const [shown, setShown] = createSignal<number>();
  const [place, setPlace] = createSignal({ left: 0, top: 0 });

  createEffect(() => {
    if (props.active !== undefined) {
      setShown(props.active);
    }
  });

  createEffect(() => {
    const index = shown();
    const point = index !== undefined && index < props.count ? props.anchor(index) : undefined;
    if (props.active === undefined || !point || !holder) {
      return;
    }
    const plot = props.plot().getBoundingClientRect();
    const x = plot.left + point.x;
    const y = plot.top + point.y;
    const width = holder.offsetWidth;
    const height = holder.offsetHeight;
    const away = point.room + distance;
    const right = x + away;
    const left = right + width > window.innerWidth - windowEdge ? x - away - width : right;
    setPlace({
      left: Math.max(windowEdge, left),
      top: Math.max(windowEdge, Math.min(window.innerHeight - windowEdge - height, y - height / 2)),
    });
  });

  return (
    <Portal>
      <div
        ref={holder}
        class="page-chart-tip-holder type-caption"
        style={{ transform: `translate(${Math.round(place().left)}px, ${Math.round(place().top)}px)` }}
        aria-hidden="true"
      >
        <Presence when={props.active !== undefined} origin="left center" from={0.98} offsetY={0}>
          <div class="page-chart-tip">
            <Show when={shown() !== undefined && shown()! < props.count}>{props.children(shown()!)}</Show>
          </div>
        </Presence>
      </div>
    </Portal>
  );
}

export interface TipRow {
  label: string;
  value: string;
  color?: string;
  key?: JSX.Element;
}

/** A name and its values: the value first and strong, what it measures second and quiet. */
export function TipRows(props: { title: string; rows: readonly TipRow[] }): JSX.Element {
  return (
    <>
      <div class="page-chart-tip-title">{props.title}</div>
      <div class="page-chart-tip-rows">
        <For each={props.rows}>
          {row => (
            <>
              <span class="page-chart-key" style={{ color: row.color }}>{row.key}</span>
              <span class="page-chart-tip-value">{row.value}</span>
              <span class="page-chart-tip-label">{row.label}</span>
            </>
          )}
        </For>
      </div>
    </>
  );
}
