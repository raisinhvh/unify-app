/**
 * Line and bar charts: one value axis, dates at their true distance or categories side by side, a crosshair that snaps
 * to the nearest day with every series in one tooltip. The marks themselves are in LineMarks and BarMarks.
 */
import { createMemo, Show, type JSX } from 'solid-js';
import type { ChartData } from '@engine/unify/pageScope';
import type { ChartBlock } from '../../../../protocol';
import { formatValue, noValue } from '../format';
import { axisGap, BarKey, crisp, LineKey, TargetLine, xAxisGap, XAxis, YAxis } from './Axis';
import { BarMarks, stackLimits } from './BarMarks';
import { ChartFrame, type PlotBox } from './ChartFrame';
import { TipRows, type TipAnchor, type TipRow } from './ChartTip';
import { createGlide, type GlideNumbers } from './glide';
import { LineMarks } from './LineMarks';
import { colorOf, niceOptions, plotPoints, valueLimits, type PlotPoint } from './plot';
import { axisUnit, niceScale, project, tickTexts, timeTicks, type Domain } from './scale';
import { placeLabels, textWidth, type LabelTick } from './text';

/** Vertical room per value tick; more ticks than this would only add noise. */
const tickRoom = 44;
/** A category label is cut to its own space from here on; narrower, neighbours are left out instead. */
const readableLabel = 56;
/** Horizontal room a date label needs, in label lines. */
const dateRoom = 4.6;

export function SeriesChart(props: { block: ChartBlock; data: ChartData }): JSX.Element {
  const isBar = () => props.block.chart === 'bar';
  const plot = createMemo(() => plotPoints(props.data.points, isBar() ? 'bar' : 'line'));
  const points = () => plot().points;
  const series = () => props.block.series;
  const stacked = () => isBar() && Boolean(props.block.stacked) && series().length > 1;

  const allValues = createMemo(() => {
    const values = points().flatMap(point => point.values.filter((value): value is number => value !== undefined));
    return props.data.target === undefined ? values : [...values, props.data.target];
  });
  const limits = createMemo<Domain>(() => {
    const plain = valueLimits(allValues(), isBar());
    if (!stacked()) {
      return plain;
    }
    const stack = stackLimits(points());
    return { min: Math.min(plain.min, stack.min), max: Math.max(plain.max, stack.max) };
  });
  const xDomain = createMemo<Domain>(() => {
    const list = points();
    if (!list.length) {
      return { min: 0, max: 1 };
    }
    const first = list[0].position;
    const last = list[list.length - 1].position;
    const half = plot().step / 2;
    return isBar() ? { min: first - half, max: last + half } : { min: first, max: last };
  });

  const legend = createMemo(() => series().map((entry, index) => ({
    label: entry.label,
    color: colorOf(index),
    mark: isBar() ? <BarKey /> : <LineKey />,
  })));

  let findPoint: (x: number) => number | undefined = () => undefined;
  let anchorOf: (index: number) => TipAnchor | undefined = () => undefined;

  const tipRows = (point: PlotPoint): TipRow[] => {
    const rows: TipRow[] = series().map((entry, index) => ({
      label: entry.label,
      value: formatValue(point.values[index], props.block),
      color: colorOf(index),
      key: isBar() ? <BarKey /> : <LineKey />,
    }));
    if (stacked()) {
      const total = point.values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
      rows.push({ label: 'Total', value: formatValue(total, props.block) });
    }
    return rows;
  };
  const describe = (index: number) => {
    const point = points()[index];
    const values = series().map((entry, position) => {
      const value = formatValue(point.values[position], props.block);
      return `${entry.label} ${value === noValue ? 'no value' : value}`;
    });
    return `${point.title}: ${values.join(', ')}`;
  };

  return (
    <ChartFrame
      label={props.block.title ?? series().map(entry => entry.label).join(', ')}
      xLabel={props.block.xLabel}
      yLabel={props.block.yLabel ?? axisUnit(props.block)}
      legend={legend()}
      count={points().length}
      find={x => findPoint(x)}
      anchor={index => anchorOf(index)}
      tip={index => <TipRows title={points()[index].title} rows={tipRows(points()[index])} />}
      describe={describe}
    >
      {(box, active) => (
        <Drawing
          block={props.block}
          data={props.data}
          points={points()}
          kind={plot().kind}
          step={plot().step}
          stacked={stacked()}
          limits={limits()}
          values={allValues()}
          xDomain={xDomain()}
          box={box()}
          active={active()}
          onLayout={(find, anchor) => {
            findPoint = find;
            anchorOf = anchor;
          }}
        />
      )}
    </ChartFrame>
  );
}

interface DrawingProps {
  block: ChartBlock;
  data: ChartData;
  points: readonly PlotPoint[];
  kind: 'time' | 'number' | 'category';
  step: number;
  stacked: boolean;
  limits: Domain;
  values: readonly number[];
  xDomain: Domain;
  box: PlotBox;
  active: number | undefined;
  onLayout: (find: (x: number) => number | undefined, anchor: (index: number) => TipAnchor | undefined) => void;
}

const pointKey = (point: PlotPoint) => `p:${point.key}`;

function Drawing(props: DrawingProps): JSX.Element {
  const isBar = () => props.block.chart === 'bar';
  const top = () => Math.ceil(props.box.line / 2);
  const bottom = () => props.box.height - props.box.line - xAxisGap;

  const yScale = createMemo(() => {
    const count = Math.max(1, Math.min(6, Math.floor((bottom() - top()) / tickRoom)));
    return niceScale(props.limits.min, props.limits.max, count, niceOptions(props.values, props.block));
  });
  const yTexts = createMemo(() => tickTexts(yScale().ticks, props.block));
  const left = createMemo(() => Math.ceil(Math.max(...yTexts().map(text => textWidth(text, props.box.font)))) + axisGap);
  const right = () => props.box.width - 1;
  /** Lines keep half a dot of room at both ends; bars have room in their slots. */
  const inset = () => (isBar() ? 0 : 5);
  const xStart = () => left() + inset();
  const xEnd = () => right() - inset();

  const drawn = createGlide(
    () => {
      const entries = new Map<string, GlideNumbers>(props.points.map(point => [pointKey(point), [point.position, ...point.values]]));
      entries.set('#x', [props.xDomain.min, props.xDomain.max]);
      entries.set('#y', [yScale().min, yScale().max]);
      if (props.data.target !== undefined) {
        entries.set('#target', [props.data.target]);
      }
      return entries;
    },
    (key, numbers) => (isBar() && key.startsWith('p:') ? [numbers[0], ...numbers.slice(1).map(value => (value === undefined ? value : 0))] : numbers),
  );

  const domain = (key: string): Domain => {
    const [min = 0, max = 1] = drawn(key);
    return { min, max };
  };
  const xAt = (position: number) => project(position, domain('#x'), xStart(), xEnd());
  const yAt = (value: number) => project(value, domain('#y'), bottom(), top());
  /** Where a point rests, for hovering while things still move. */
  const restingX = (point: PlotPoint) => project(point.position, props.xDomain, xStart(), xEnd());
  const slot = createMemo(() => {
    const span = props.xDomain.max - props.xDomain.min;
    return isBar() && span ? (xEnd() - xStart()) * props.step / span : 0;
  });

  props.onLayout(
    x => {
      if (x < left() - axisGap || !props.points.length) {
        return undefined;
      }
      let best = 0;
      props.points.forEach((point, index) => {
        if (Math.abs(restingX(point) - x) < Math.abs(restingX(props.points[best]) - x)) {
          best = index;
        }
      });
      return best;
    },
    index => {
      const point = props.points[index];
      if (!point) {
        return undefined;
      }
      return {
        x: restingX(point),
        y: (top() + bottom()) / 2,
        room: isBar() ? Math.min(slot() / 2, 60) : 4,
      };
    },
  );

  const xLabels = createMemo(() => {
    let ticks: LabelTick[];
    if (props.kind === 'time' && props.points.length > 1) {
      const first = props.points[0].position;
      const last = props.points[props.points.length - 1].position;
      const count = Math.max(2, Math.floor((xEnd() - xStart()) / (props.box.line * dateRoom)));
      ticks = timeTicks(first, last, count, props.step).map(tick => ({
        at: project(tick.time, props.xDomain, xStart(), xEnd()),
        text: tick.text,
      }));
    } else if (props.kind === 'number' && props.points.length > 1) {
      const count = Math.max(1, Math.floor((xEnd() - xStart()) / 72));
      const numbers = niceScale(props.xDomain.min, props.xDomain.max, count).ticks
        .filter(tick => tick >= props.xDomain.min && tick <= props.xDomain.max);
      const texts = tickTexts(numbers, {});
      ticks = numbers.map((tick, index) => ({ at: project(tick, props.xDomain, xStart(), xEnd()), text: texts[index] }));
    } else {
      ticks = props.points.map(point => ({ at: restingX(point), text: point.text }));
    }
    return placeLabels(ticks, left() - axisGap, right(), props.box.font, props.kind === 'category' ? readableLabel : Infinity);
  });

  const target = () => {
    const [value] = drawn('#target');
    return props.data.target === undefined || value === undefined ? undefined : yAt(value);
  };
  const activePoint = () => (props.active === undefined ? undefined : props.points[props.active]);
  const marks = {
    points: () => props.points.map(point => drawn(pointKey(point))),
    xAt,
    yAt,
  };

  return (
    <svg class="page-chart-svg" width={props.box.width} height={props.box.height} aria-hidden="true">
      <Show when={isBar() && activePoint()}>
        {point => (
          <rect
            class="page-chart-slot"
            x={restingX(point()) - slot() / 2}
            y={top()}
            width={slot()}
            height={Math.max(0, bottom() - top())}
          />
        )}
      </Show>
      <YAxis
        ticks={yScale().ticks.map((tick, index) => ({ y: yAt(tick), text: yTexts()[index], zero: tick === 0 }))
          .filter(tick => tick.y >= top() - 1 && tick.y <= bottom() + 1)}
        left={left()}
        right={right()}
      />
      <Show when={!isBar() && activePoint()}>
        {point => (
          <line class="page-chart-crosshair" x1={crisp(restingX(point()))} x2={crisp(restingX(point()))} y1={top()} y2={bottom()} />
        )}
      </Show>
      <svg
        x={left() - (isBar() ? 0 : 1)}
        y={0}
        width={Math.max(0, right() - left() + 2)}
        height={bottom() + 6}
        viewBox={`${left() - (isBar() ? 0 : 1)} 0 ${Math.max(1, right() - left() + 2)} ${bottom() + 6}`}
      >
        <Show
          when={isBar()}
          fallback={(
            <LineMarks
              {...marks}
              series={props.block.series.length}
              step={props.step}
              active={props.active}
              wash={props.block.series.length === 1 && yScale().min <= 0 && yScale().max >= 0}
            />
          )}
        >
          <BarMarks {...marks} series={props.block.series.length} stacked={props.stacked} slot={slot()} />
        </Show>
      </svg>
      <TargetLine y={target()} left={left()} right={right()} line={props.box.line} text={`Target ${formatValue(props.data.target, props.block)}`} />
      <XAxis labels={xLabels()} y={props.box.height - props.box.line / 2} number={props.kind !== 'category'} />
    </svg>
  );
}
