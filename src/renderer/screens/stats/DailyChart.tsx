/**
 * Daily usage: one stacked bar per day over the selected range, a segment per model (the all-time top four plus
 * Other), newest day on the right. Drawn in pixels into an SVG sized from a ResizeObserver.
 *
 * Motion: every day of the longest range is drawn once and laid out from the right edge; the visible day count
 * and the y scale spring, so switching range slides bars in or out and rescales them instead of redrawing.
 * Bars grow from the baseline on first data (one 0 → 1 spring). Hover: crosshair + tooltip per day.
 */
import { createMemo, createSignal, For, Index, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { UsageStats } from '@engine/unify/requests/stats';
import { createSpring } from '../../motion';
import { ChartTip } from './ChartTip';
import { denseDays, otherSeries, rangeLength, seriesFor, type RangeDay, type RangeId, type SeriesInfo } from './derive';
import { compactNumber, longDate, niceTicks, shortDate } from './format';

const plotHeight = 168;
const axisWidth = 44;
const topPad = 8;
const maxBarWidth = 24;
const segmentGap = 2;
const cornerRadius = 4;

export interface DailyChartProps {
  stats: UsageStats;
  today: Date;
  range: RangeId;
}

/** Per-series values for a day, in series order (bottom of the stack first). */
function seriesValues(day: RangeDay, series: SeriesInfo[]): number[] {
  if (!day.day) return series.map(() => 0);
  const byModel = day.day.byModel;
  const named = series.filter(entry => entry.name !== otherSeries);
  const values = named.map(entry => byModel[entry.name] ?? 0);
  if (named.length < series.length) {
    const namedTotal = values.reduce((sum, value) => sum + value, 0);
    values.push(Math.max(0, day.day.total - namedTotal));
  }
  return values;
}

/** A rect with rounded top corners only (the data end); square at the baseline. */
function topRoundedPath(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.max(0, Math.min(radius, width / 2, height));
  return [
    `M${x} ${y + height}`,
    `V${y + r}`,
    `Q${x} ${y} ${x + r} ${y}`,
    `H${x + width - r}`,
    `Q${x + width} ${y} ${x + width} ${y + r}`,
    `V${y + height}`,
    'Z',
  ].join(' ');
}

export function DailyChart(props: DailyChartProps): JSX.Element {
  let frame!: HTMLDivElement;
  const [width, setWidth] = createSignal(0);
  const [revealed, setRevealed] = createSignal(false);
  const [hoveredIndex, setHoveredIndex] = createSignal<number>();
  const [shownIndex, setShownIndex] = createSignal<number>();

  onMount(() => {
    setWidth(frame.clientWidth);
    const observer = new ResizeObserver(() => setWidth(frame.clientWidth));
    observer.observe(frame);
    const raf = requestAnimationFrame(() => setRevealed(true));
    onCleanup(() => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    });
  });

  const series = createMemo(() => seriesFor(props.stats));
  const length = createMemo(() => rangeLength(props.stats, props.range, props.today));
  /** Every day any range can show, so switching ranges never creates or drops bars. */
  const allDays = createMemo(() => denseDays(props.stats, Math.max(90, rangeLength(props.stats, 'all', props.today)), props.today));
  const allValues = createMemo(() => allDays().map(day => seriesValues(day, series())));
  const rangeMax = createMemo(() => {
    const visible = allDays().slice(-length());
    return Math.max(0, ...visible.map(day => day.day?.total ?? 0));
  });
  const ticks = createMemo(() => niceTicks(rangeMax()));
  const scaleTop = createMemo(() => ticks()[ticks().length - 1] || 1);

  const springLength = createSpring(() => length(), 'panel', { precision: 1 });
  const springTop = createSpring(() => scaleTop(), 'panel', { precision: Math.max(1, scaleTop() / 200) });
  const grow = createSpring(() => (revealed() ? 1 : 0), 'sheet', { precision: 0.01 });

  const plotWidth = () => Math.max(0, width() - axisWidth);
  const slot = () => plotWidth() / Math.max(1, springLength());
  const barWidth = () => Math.max(1, Math.min(maxBarWidth, slot() * 0.72, slot() - 1));
  const drawHeight = plotHeight - topPad;
  const y = (value: number) => topPad + drawHeight - (value / Math.max(1, springTop())) * drawHeight;

  /** Left edge of a day's bar; index into allDays. */
  const barX = (index: number) => {
    const fromRight = allDays().length - 1 - index;
    return axisWidth + plotWidth() - (fromRight + 1) * slot() + (slot() - barWidth()) / 2;
  };

  const segmentsFor = (index: number) => {
    const values = allValues()[index] ?? [];
    const x = barX(index);
    if (x + barWidth() < axisWidth - 1) return [];
    const scale = (drawHeight / Math.max(1, springTop())) * grow();
    const heights = values.map(value => value * scale);
    const topVisible = heights.reduce((last, height, position) => (height >= 0.5 ? position : last), -1);
    const segments: { path: string; colorClass: string }[] = [];
    let base = topPad + drawHeight;
    heights.forEach((height, position) => {
      if (height < 0.5) return;
      // The gap comes out of the segment above, so the stack's total height stays true.
      const gap = segments.length ? segmentGap : 0;
      const drawn = Math.max(0, height - gap);
      const top = base - height;
      if (drawn > 0) {
        segments.push({
          path: topRoundedPath(x, top, barWidth(), drawn, position === topVisible ? cornerRadius : 0),
          colorClass: series()[position]?.colorClass ?? 'stats-series-other',
        });
      }
      base = top;
    });
    return segments;
  };

  const onPointerMove = (event: PointerEvent) => {
    const bounds = (event.currentTarget as SVGElement).getBoundingClientRect();
    const localX = event.clientX - bounds.left - axisWidth;
    if (localX < 0 || localX > plotWidth()) {
      setHoveredIndex(undefined);
      return;
    }
    const targetSlot = plotWidth() / Math.max(1, length());
    const fromRight = Math.floor((plotWidth() - localX) / targetSlot);
    const index = allDays().length - 1 - Math.min(length() - 1, Math.max(0, fromRight));
    setHoveredIndex(index);
    setShownIndex(index);
  };

  const crosshairX = () => {
    const index = hoveredIndex();
    return index === undefined ? 0 : barX(index) + barWidth() / 2;
  };

  const shownDay = () => {
    const index = shownIndex();
    return index === undefined ? undefined : allDays()[index];
  };

  const tipY = () => {
    const index = shownIndex();
    const total = index === undefined ? 0 : allDays()[index]?.day?.total ?? 0;
    return Math.max(topPad, y(total));
  };

  const axisDates = createMemo(() => {
    const visible = allDays().slice(-length());
    return {
      first: visible[0]?.date,
      last: visible[visible.length - 1]?.date,
    };
  });

  return (
    <section class="stats-section" aria-label="Daily usage">
      <header class="stats-section-header">
        <h2 class="stats-section-title type-heading">Daily usage</h2>
        <span class="stats-section-caption type-caption">Total tokens per day by model</span>
        <span class="stats-section-spacer" />
        <div class="stats-legend type-caption">
          <For each={series()}>
            {entry => (
              <span class="stats-legend-item">
                <span class={`stats-swatch ${entry.colorClass}`} />
                <span>{entry.name}</span>
              </span>
            )}
          </For>
        </div>
      </header>
      <div class="stats-daily-frame" ref={frame}>
        <Show when={width() > 0}>
          <svg
            class="stats-daily"
            width={width()}
            height={plotHeight + 20}
            role="img"
            aria-label={`Total tokens per day, last ${length()} days`}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHoveredIndex(undefined)}
          >
            <defs>
              <clipPath id="stats-daily-clip">
                <rect x={axisWidth} y={0} width={plotWidth()} height={plotHeight} />
              </clipPath>
            </defs>
            <Index each={ticks()}>
              {tick => (
                <g>
                  <line
                    class="stats-gridline"
                    x1={axisWidth}
                    x2={width()}
                    y1={Math.round(y(tick())) + 0.5}
                    y2={Math.round(y(tick())) + 0.5}
                  />
                  <text
                    class="stats-axis-text stats-axis-tick"
                    x={axisWidth - 8}
                    y={y(tick()) + 3.5}
                    text-anchor="end"
                  >
                    {compactNumber(tick())}
                  </text>
                </g>
              )}
            </Index>
            <Show when={hoveredIndex() !== undefined}>
              <line
                class="stats-crosshair"
                x1={crosshairX()}
                x2={crosshairX()}
                y1={topPad}
                y2={plotHeight}
              />
            </Show>
            <g clip-path="url(#stats-daily-clip)">
              <Index each={allDays()}>
                {(_day, index) => (
                  <g classList={{ 'stats-bar-dim': hoveredIndex() !== undefined && hoveredIndex() !== index }}>
                    <Index each={segmentsFor(index)}>
                      {segment => <path class={`stats-bar ${segment().colorClass}`} d={segment().path} />}
                    </Index>
                  </g>
                )}
              </Index>
            </g>
            <text class="stats-axis-text" x={axisWidth} y={plotHeight + 15}>
              {axisDates().first ? shortDate(axisDates().first!) : ''}
            </text>
            <text class="stats-axis-text" x={width()} y={plotHeight + 15} text-anchor="end">
              {axisDates().last ? shortDate(axisDates().last!) : ''}
            </text>
          </svg>
          <ChartTip
            open={hoveredIndex() !== undefined}
            x={crosshairX()}
            y={tipY()}
            width={width()}
          >
            <DayTip day={shownDay()} series={series()} />
          </ChartTip>
        </Show>
      </div>
    </section>
  );
}

function DayTip(props: { day: RangeDay | undefined; series: SeriesInfo[] }): JSX.Element {
  const values = () => (props.day ? seriesValues(props.day, props.series) : []);
  return (
    <Show when={props.day}>
      {day => (
        <div class="stats-tip-body">
          <div class="stats-tip-head">
            <span class="stats-tip-title">{longDate(day().date)}</span>
            <span class="stats-tip-value">{day().day ? `${compactNumber(day().day!.total)} tokens` : 'No usage'}</span>
          </div>
          <Show when={day().day}>
            <For each={props.series}>
              {(entry, position) => (
                <Show when={values()[position()] > 0}>
                  <div class="stats-tip-row">
                    <span class={`stats-swatch ${entry.colorClass}`} />
                    <span class="stats-tip-name">{entry.name}</span>
                    <span class="stats-tip-value">{compactNumber(values()[position()])}</span>
                  </div>
                </Show>
              )}
            </For>
            <div class="stats-tip-row stats-tip-muted">
              <span class="stats-swatch-space" />
              <span class="stats-tip-name">Turns</span>
              <span class="stats-tip-value">{day().day!.turns.toLocaleString('en-US')}</span>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
