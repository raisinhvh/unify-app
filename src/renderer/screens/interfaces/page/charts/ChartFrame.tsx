/**
 * The part every page chart shares: it measures the box it is given, draws the legend and axis names around the plot,
 * and turns pointer and arrow keys into one active point with a tooltip and a spoken description.
 *
 *   <ChartFrame label="Players" count={points().length} find={(x, y) => index} anchor={i => ({ x, y, room })} describe={...}
 *     tip={i => <TipRows ... />} legend={series()}>
 *     {(box, active) => <svg width={box().width} height={box().height}>...</svg>}
 *   </ChartFrame>
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Accessor, type JSX } from 'solid-js';
import { appliedLook } from '../../../../theme';
import { ChartTip, type TipAnchor } from './ChartTip';
import { fontOf, forgetWidths } from './text';

export interface PlotBox {
  width: number;
  height: number;
  /** For `textWidth`: the font of the axis labels. */
  font: string;
  /** Height of one label line, px. */
  line: number;
}

export interface LegendEntry {
  label: string;
  color: string;
  mark: JSX.Element;
}

export interface ChartFrameProps {
  label: string;
  xLabel?: string;
  yLabel?: string;
  /** Shown when there are two entries or more. */
  legend: readonly LegendEntry[];
  count: number;
  /** The point at a place in the plot. */
  find: (x: number, y: number) => number | undefined;
  /** Where the tooltip points to. */
  anchor: (index: number) => TipAnchor | undefined;
  tip: (index: number) => JSX.Element;
  /** The tooltip in words, for screen readers. */
  describe: (index: number) => string;
  /** The point an arrow key goes to; left out, the neighbour in the list. */
  move?: (index: number, key: ArrowKey) => number;
  children: (box: Accessor<PlotBox>, active: Accessor<number | undefined>) => JSX.Element;
}

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

function neighbour(index: number, key: ArrowKey): number {
  return key === 'ArrowLeft' || key === 'ArrowUp' ? index - 1 : index + 1;
}

export function ChartFrame(props: ChartFrameProps): JSX.Element {
  let plot!: HTMLDivElement;
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  const [text, setText] = createSignal({ font: '11px sans-serif', line: 16 });
  const [chosen, setChosen] = createSignal<number>();
  const active = createMemo(() => {
    const index = chosen();
    return index !== undefined && index < props.count ? index : undefined;
  });

  const readText = () => {
    const fontSize = Number.parseFloat(getComputedStyle(plot).fontSize) || 11;
    setText({ font: fontOf(plot), line: Math.ceil(fontSize * 1.45) });
  };
  const measure = () => {
    readText();
    setSize({ width: plot.clientWidth, height: plot.clientHeight });
  };

  onMount(() => {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(plot);
    const fontLoaded = () => {
      forgetWidths();
      readText();
      setSize(current => ({ ...current }));
    };
    document.fonts.addEventListener('loadingdone', fontLoaded);
    onCleanup(() => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', fontLoaded);
    });
  });
  createEffect(on(appliedLook, measure, { defer: true }));

  const box = createMemo<PlotBox>(() => ({ ...size(), ...text() }));

  const point = (event: PointerEvent) => {
    const bounds = plot.getBoundingClientRect();
    setChosen(props.find(event.clientX - bounds.left, event.clientY - bounds.top));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const last = props.count - 1;
    const current = active();
    const go = (index: number) => {
      event.preventDefault();
      setChosen(Math.max(0, Math.min(last, index)));
    };
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown':
        go(current === undefined ? last : (props.move ?? neighbour)(current, event.key));
        break;
      case 'Home':
        go(0);
        break;
      case 'End':
        go(last);
        break;
      case 'Escape':
        if (current !== undefined) {
          event.stopPropagation();
          setChosen(undefined);
        }
        break;
    }
  };

  const onFocus = () => {
    if (active() === undefined && plot.matches(':focus-visible')) {
      setChosen(props.count - 1);
    }
  };

  return (
    <div class="page-chart type-caption">
      <Show when={props.yLabel || props.legend.length > 1}>
        <div class="page-chart-head">
          <Show when={props.yLabel}>
            <span class="page-chart-axis-name" title={props.yLabel}>{props.yLabel}</span>
          </Show>
          <Show when={props.legend.length > 1}>
            <ul class="page-chart-legend">
              <For each={props.legend}>
                {entry => (
                  <li class="page-chart-legend-item" title={entry.label}>
                    <span class="page-chart-key" style={{ color: entry.color }}>{entry.mark}</span>
                    <span class="page-chart-legend-text">{entry.label}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </Show>
      <div
        ref={plot}
        class="page-chart-plot"
        tabIndex={0}
        role="group"
        aria-roledescription="chart"
        aria-label={`${props.label}. Use the arrow keys to read the points.`}
        onPointerMove={point}
        onPointerDown={point}
        onPointerLeave={() => setChosen(undefined)}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={() => setChosen(undefined)}
      >
        <Show when={size().width > 0 && size().height > 0}>{props.children(box, active)}</Show>
        <span class="page-chart-spoken" aria-live="polite">
          {active() === undefined ? '' : props.describe(active()!)}
        </span>
      </div>
      <Show when={props.xLabel}>
        <div class="page-chart-axis-name end" title={props.xLabel}>{props.xLabel}</div>
      </Show>
      <ChartTip plot={() => plot} active={active()} count={props.count} anchor={props.anchor}>
        {props.tip}
      </ChartTip>
    </div>
  );
}
