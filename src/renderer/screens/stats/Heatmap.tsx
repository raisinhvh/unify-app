/**
 * Contribution heatmap: the last 53 weeks ending today, one column per week (Sunday on top), one square per day
 * coloured by that day's tokens. Five levels: empty, then four steps of the accent picked from the quartiles of
 * the non-zero days, so a single huge day doesn't wash out the rest. Today has a ring.
 *
 * Hover shows one tooltip for the whole grid (event delegation, the cell is found from data attributes). The grid
 * fades in once, column by column (capped at ~300 ms), when it first mounts; later refreshes only recolour.
 * The scroller starts at the newest week on narrow widths.
 */
import { createMemo, createSignal, Index, onCleanup, onMount, type JSX } from 'solid-js';
import type { UsageStats } from '@engine/unify/requests/stats';
import { Select } from '../../components';
import { prefersReducedMotion } from '../../motion';
import { ChartTip } from './ChartTip';
import {
  heatmapGrid,
  heatmapWeeks,
  levelFor,
  levelThresholds,
  topModel,
  type HeatmapCell,
  type HeatmapMetric,
} from './derive';
import { compactNumber, dateKey, longDate, monthName } from './format';

const cellSize = 11;
const cellGap = 3;
const pitch = cellSize + cellGap;
const labelWidth = 30;
const monthHeight = 18;
/** Room after the last column so a month label starting there isn't clipped. */
const trailingRoom = 16;
const gridWidth = labelWidth + heatmapWeeks * pitch - cellGap + trailingRoom;
const gridHeight = monthHeight + 7 * pitch - cellGap;
/** Column stagger: total spread of the entrance across all columns, ms. */
const staggerSpread = 260;

const weekdayLabels = [
  { weekday: 1, label: 'Mon' },
  { weekday: 3, label: 'Wed' },
  { weekday: 5, label: 'Fri' },
];

const metricOptions: { value: HeatmapMetric; label: string }[] = [
  { value: 'total', label: 'Total tokens' },
  { value: 'output', label: 'Output tokens' },
];

export interface HeatmapProps {
  stats: UsageStats;
  today: Date;
}

export function Heatmap(props: HeatmapProps): JSX.Element {
  let scroller!: HTMLDivElement;
  let frame!: HTMLDivElement;
  let svg!: SVGSVGElement;
  const [metric, setMetric] = createSignal<HeatmapMetric>('total');
  const [hovered, setHovered] = createSignal<HeatmapCell>();
  const [shown, setShown] = createSignal<HeatmapCell>();
  const [scrollLeft, setScrollLeft] = createSignal(0);
  /** The grid's left edge inside the frame: the svg is centred when the frame is wider than it. */
  const [gridLeft, setGridLeft] = createSignal(0);
  const [frameWidth, setFrameWidth] = createSignal(0);
  const animate = !prefersReducedMotion();

  const grid = createMemo(() => heatmapGrid(props.stats, props.today, monthName));
  const valueOf = (cell: HeatmapCell) => (cell.day ? cell.day[metric()] : 0);
  const thresholds = createMemo(() => levelThresholds(grid().cells.map(valueOf)));
  const todayKey = createMemo(() => dateKey(props.today));

  onMount(() => {
    scroller.scrollLeft = scroller.scrollWidth;
    setScrollLeft(scroller.scrollLeft);
    setFrameWidth(frame.clientWidth);
    const observer = new ResizeObserver(() => setFrameWidth(frame.clientWidth));
    observer.observe(frame);
    onCleanup(() => observer.disconnect());
  });

  const cellAt = (target: EventTarget | null): HeatmapCell | undefined => {
    const element = target instanceof Element ? target.closest('[data-cell]') : null;
    if (!element) return undefined;
    return grid().cells[Number(element.getAttribute('data-cell'))];
  };

  const onPointerMove = (event: PointerEvent) => {
    const cell = cellAt(event.target);
    if (cell === hovered()) return;
    setHovered(cell);
    if (cell) {
      setScrollLeft(scroller.scrollLeft);
      setGridLeft(svg.getBoundingClientRect().left + scroller.scrollLeft - frame.getBoundingClientRect().left);
      setShown(cell);
    }
  };

  const tip = () => {
    const cell = shown();
    if (!cell) {
      return {
        x: 0,
        y: 0,
      };
    }
    return {
      x: gridLeft() + labelWidth + cell.week * pitch + cellSize / 2 - scrollLeft(),
      y: monthHeight + cell.weekday * pitch,
    };
  };

  const tipText = () => {
    const cell = shown();
    if (!cell) return '';
    const date = longDate(cell.date);
    if (!cell.day) return `${date}: no usage`;
    const label = metric() === 'output' ? 'output tokens' : 'tokens';
    const parts = [`${compactNumber(cell.day[metric()])} ${label}`, `${cell.day.turns.toLocaleString('en-US')} turns`];
    const model = topModel(cell.day);
    if (model) parts.push(`top model ${model}`);
    return `${date}: ${parts.join(', ')}`;
  };

  return (
    <section class="stats-section stats-heatmap-section" aria-label="Daily activity">
      <header class="stats-section-header">
        <h2 class="stats-section-title type-heading">Activity</h2>
        <span class="stats-section-caption type-caption">Last 12 months</span>
        <span class="stats-section-spacer" />
        <Select
          value={metric()}
          options={metricOptions}
          onChange={value => setMetric(value as HeatmapMetric)}
          placement="bottom-end"
          class="stats-select"
          title="What the colour shows"
        />
      </header>
      <div class="stats-heatmap-frame" ref={frame}>
        <div
          class="stats-heatmap-scroller"
          ref={scroller}
          onScroll={() => setScrollLeft(scroller.scrollLeft)}
        >
          <svg
            ref={svg}
            class="stats-heatmap"
            classList={{ entering: animate }}
            width={gridWidth}
            height={gridHeight}
            viewBox={`0 0 ${gridWidth} ${gridHeight}`}
            role="img"
            aria-label={`Tokens per day over the last ${heatmapWeeks} weeks`}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHovered(undefined)}
          >
            <Index each={grid().months}>
              {month => (
                <text
                  class="stats-axis-text"
                  x={labelWidth + month().week * pitch}
                  y={11}
                >
                  {month().label}
                </text>
              )}
            </Index>
            <Index each={weekdayLabels}>
              {entry => (
                <text
                  class="stats-axis-text"
                  x={0}
                  y={monthHeight + entry().weekday * pitch + cellSize - 1.5}
                >
                  {entry().label}
                </text>
              )}
            </Index>
            <Index each={grid().cells}>
              {(cell, index) => (
                <rect
                  data-cell={index}
                  class={`stats-heat-cell stats-heat-${levelFor(valueOf(cell()), thresholds())}`}
                  classList={{
                    today: cell().key === todayKey(),
                    hovered: hovered() === cell(),
                  }}
                  x={labelWidth + cell().week * pitch}
                  y={monthHeight + cell().weekday * pitch}
                  width={cellSize}
                  height={cellSize}
                  rx={2}
                  style={{ 'animation-delay': `${Math.round((cell().week / (heatmapWeeks - 1)) * staggerSpread)}ms` }}
                />
              )}
            </Index>
          </svg>
        </div>
        <ChartTip
          open={hovered() !== undefined}
          x={tip().x}
          y={tip().y}
          width={frameWidth()}
        >
          <span class="stats-tip-line">{tipText()}</span>
        </ChartTip>
      </div>
      <div
        class="stats-heatmap-legend type-caption"
        style={{ width: `${gridWidth - trailingRoom}px` }}
        aria-hidden="true"
      >
        <span>Less</span>
        <Index each={[0, 1, 2, 3, 4]}>
          {level => <span class={`stats-legend-cell stats-heat-${level()}`} />}
        </Index>
        <span>More</span>
      </div>
    </section>
  );
}
