/**
 * Scatter chart: one dot per row, named directly where there is room, coloured (and with many groups shaped) by group.
 * Dots glide to their new place when a value changes. Hover picks the nearest dot, not the nearest column.
 */
import { createMemo, For, Show, type JSX } from 'solid-js';
import type { ChartData } from '@engine/unify/pageScope';
import type { ChartBlock } from '../../../../protocol';
import { formatValue } from '../format';
import { axisGap, crisp, DotKey, shapeOf, shapePath, TargetLine, xAxisGap, XAxis, YAxis } from './Axis';
import { ChartFrame, type ArrowKey, type PlotBox } from './ChartFrame';
import { TipRows, type TipAnchor } from './ChartTip';
import { createGlide, type GlideNumbers } from './glide';
import { placeDotLabels, type DotLabel } from './dotLabels';
import { colorOf, momentOf, niceOptions, uniqueKeys, valueLimits } from './plot';
import { axisUnit, momentText, niceScale, project, tickTexts, timeTicks, type Domain } from './scale';
import { placeLabels, textWidth } from './text';

const dotRadius = 5;
/** Pointer distance that still picks a dot, px. */
const reach = 44;
/** More dots than this are a cloud: smaller, without names. */
const cloud = 150;

interface Dot {
  key: string;
  name: string;
  x: number;
  y: number;
  /** Index of the group (or of the series, when there are several). */
  group: number;
}

export function ScatterChart(props: { block: ChartBlock; data: ChartData }): JSX.Element {
  // A group keeps its colour while the page is open, whatever a sort or an edit does to the order of the rows.
  const groupOrder: string[] = [];
  const isTime = createMemo(() => props.data.points.length > 0 && props.data.points.every(point => momentOf(point.x) !== undefined));

  const groups = createMemo(() => {
    const found = [...new Set(props.data.points.map(point => point.group).filter((group): group is string => group !== undefined))].sort();
    groupOrder.push(...found.filter(group => !groupOrder.includes(group)));
    return groupOrder.filter(group => found.includes(group)).map(label => ({ label, index: groupOrder.indexOf(label) }));
  });
  const entries = createMemo(() => (
    props.block.series.length > 1 ? props.block.series.map((series, index) => ({ label: series.label, index })) : groups()
  ));

  const dots = createMemo<Dot[]>(() => {
    const keys = uniqueKeys(props.data.points.map((point, index) => point.label ?? String(index)));
    const list = props.data.points.flatMap((point, row) => {
      const x = isTime() ? momentOf(point.x) : point.x;
      if (typeof x !== 'number' || !Number.isFinite(x)) {
        return [];
      }
      return point.values.flatMap((y, series) => (y === undefined ? [] : [{
        key: `${series}:${keys[row]}`,
        name: point.label ?? '',
        x,
        y,
        group: point.values.length > 1 ? series : Math.max(0, groupOrder.indexOf(point.group ?? '')),
      }]));
    });
    // Reading order for the arrow keys: left to right.
    return list.sort((a, b) => a.x - b.x || a.y - b.y);
  });

  const shape = (dot: Dot) => shapeOf(dot.group, entries().length);
  const xText = (value: number) => (isTime() ? momentText(value) : formatValue(value));
  const xName = () => props.block.xLabel ?? props.block.x;
  const yName = (dot: Dot) => (props.block.series[props.block.series.length > 1 ? dot.group : 0]?.label ?? props.block.yLabel ?? '');

  let findDot: (x: number, y: number) => number | undefined = () => undefined;
  let anchorOf: (index: number) => TipAnchor | undefined = () => undefined;

  const tip = (index: number) => {
    const dot = dots()[index];
    const group = entries().find(entry => entry.index === dot.group);
    return (
      <TipRows
        title={dot.name || group?.label || yName(dot)}
        rows={[
          { label: yName(dot), value: formatValue(dot.y, props.block), color: colorOf(dot.group), key: <DotKey shape={shape(dot)} /> },
          { label: xName(), value: xText(dot.x) },
          ...(group && dot.name && props.block.series.length === 1 ? [{ label: 'Group', value: group.label }] : []),
        ]}
      />
    );
  };

  const move = (index: number, key: ArrowKey) => {
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      return index + (key === 'ArrowLeft' ? -1 : 1);
    }
    // Up and down go to the next higher or lower dot.
    const current = dots()[index];
    const up = key === 'ArrowUp';
    let best = index;
    dots().forEach((dot, candidate) => {
      const further = up ? dot.y > current.y : dot.y < current.y;
      const closer = best === index || (up ? dot.y < dots()[best].y : dot.y > dots()[best].y);
      if (further && closer) {
        best = candidate;
      }
    });
    return best;
  };

  return (
    <ChartFrame
      label={props.block.title ?? `${yName(dots()[0] ?? { group: 0 } as Dot)} by ${xName()}`}
      xLabel={props.block.xLabel}
      yLabel={props.block.yLabel ?? axisUnit(props.block)}
      legend={entries().map(entry => ({
        label: entry.label,
        color: colorOf(entry.index),
        mark: <DotKey shape={shapeOf(entry.index, entries().length)} />,
      }))}
      count={dots().length}
      find={(x, y) => findDot(x, y)}
      anchor={index => anchorOf(index)}
      tip={tip}
      describe={index => {
        const dot = dots()[index];
        return `${dot.name ? `${dot.name}: ` : ''}${yName(dot)} ${formatValue(dot.y, props.block)}, ${xName()} ${xText(dot.x)}`;
      }}
      move={move}
    >
      {(box, active) => (
        <Drawing
          block={props.block}
          target={props.data.target}
          dots={dots()}
          time={isTime()}
          groups={entries().length}
          box={box()}
          active={active()}
          onLayout={(find, anchor) => {
            findDot = find;
            anchorOf = anchor;
          }}
        />
      )}
    </ChartFrame>
  );
}

function Drawing(props: {
  block: ChartBlock;
  target: number | undefined;
  dots: readonly Dot[];
  time: boolean;
  groups: number;
  box: PlotBox;
  active: number | undefined;
  onLayout: (find: (x: number, y: number) => number | undefined, anchor: (index: number) => TipAnchor | undefined) => void;
}): JSX.Element {
  const top = () => Math.ceil(props.box.line / 2);
  const bottom = () => props.box.height - props.box.line - xAxisGap;
  const radius = () => (props.dots.length > cloud ? 3 : dotRadius);
  const inset = dotRadius + 3;

  const yScale = createMemo(() => {
    const values = props.dots.map(dot => dot.y);
    if (props.target !== undefined) {
      values.push(props.target);
    }
    const limits = valueLimits(values, false);
    const count = Math.max(1, Math.min(6, Math.floor((bottom() - top()) / 44)));
    return niceScale(limits.min, limits.max, count, niceOptions(values, props.block));
  });
  const yTexts = createMemo(() => tickTexts(yScale().ticks, props.block));
  const left = createMemo(() => Math.ceil(Math.max(...yTexts().map(text => textWidth(text, props.box.font)))) + axisGap);
  const right = () => props.box.width - 1;
  const xStart = () => left() + inset;
  const xEnd = () => right() - inset;

  const xScale = createMemo(() => {
    const values = props.dots.map(dot => dot.x);
    const room = xEnd() - xStart();
    if (props.time) {
      const min = Math.min(...values);
      const max = Math.max(...values);
      const ticks = timeTicks(min, max, Math.max(2, Math.floor(room / (props.box.line * 4.6))));
      return { min, max, ticks: ticks.map(tick => tick.time), texts: ticks.map(tick => tick.text) };
    }
    const limits = valueLimits(values, false);
    const scale = niceScale(limits.min, limits.max, Math.max(1, Math.min(10, Math.floor(room / 64))), niceOptions(values, {}));
    return { ...scale, texts: tickTexts(scale.ticks, {}) };
  });

  const drawn = createGlide(() => {
    const entries = new Map<string, GlideNumbers>(props.dots.map(dot => [`p:${dot.key}`, [dot.x, dot.y]]));
    entries.set('#x', [xScale().min, xScale().max]);
    entries.set('#y', [yScale().min, yScale().max]);
    entries.set('#target', [props.target]);
    return entries;
  });
  const domain = (key: string): Domain => {
    const [min = 0, max = 1] = drawn(key);
    return { min, max };
  };
  const xAt = (value: number) => project(value, domain('#x'), xStart(), xEnd());
  const yAt = (value: number) => project(value, domain('#y'), bottom(), top());

  /** Where the dots come to rest: hovering and names go by it, so names do not jump about during a glide. */
  const resting = createMemo(() => props.dots.map(dot => ({
    x: project(dot.x, xScale(), xStart(), xEnd()),
    y: project(dot.y, yScale(), bottom(), top()),
    name: dot.name,
  })));
  const labels = createMemo<(DotLabel | undefined)[]>(() => (
    props.dots.length > cloud ? [] : placeDotLabels(resting(), {
      left: left(),
      right: right(),
      top: 0,
      bottom: bottom(),
      radius: radius(),
      line: props.box.line,
      font: props.box.font,
    })
  ));

  props.onLayout(
    (x, y) => {
      let best: number | undefined;
      let nearest = reach;
      resting().forEach((dot, index) => {
        const distance = Math.hypot(dot.x - x, dot.y - y);
        if (distance < nearest) {
          nearest = distance;
          best = index;
        }
      });
      return best;
    },
    index => {
      const dot = resting()[index];
      return dot && { x: dot.x, y: dot.y, room: dotRadius };
    },
  );

  const target = () => {
    const [value] = drawn('#target');
    return props.target === undefined || value === undefined ? undefined : yAt(value);
  };
  const spotOf = (dot: Dot) => {
    const [x = dot.x, y = dot.y] = drawn(`p:${dot.key}`);
    return { x: xAt(x), y: yAt(y) };
  };
  const activeDot = () => (props.active === undefined ? undefined : props.dots[props.active]);
  const byKey = createMemo(() => new Map(props.dots.map((dot, index) => [dot.key, { dot, index }])));
  const keys = createMemo(() => props.dots.map(dot => dot.key));

  return (
    <svg class="page-chart-svg" width={props.box.width} height={props.box.height} aria-hidden="true">
      <YAxis
        ticks={yScale().ticks.map((tick, index) => ({ y: yAt(tick), text: yTexts()[index], zero: tick === 0 }))
          .filter(tick => tick.y >= top() - 1 && tick.y <= bottom() + 1)}
        left={left()}
        right={right()}
      />
      <Show when={activeDot()}>
        {dot => (
          <path
            class="page-chart-crosshair"
            d={`M${left()} ${crisp(spotOf(dot()).y)}H${spotOf(dot()).x}M${crisp(spotOf(dot()).x)} ${bottom()}V${spotOf(dot()).y}`}
          />
        )}
      </Show>
      <TargetLine y={target()} left={left()} right={right()} line={props.box.line} text={`Target ${formatValue(props.target, props.block)}`} />
      <For each={keys()}>
        {key => {
          const entry = createMemo<{ dot: Dot; index: number }>(before => byKey().get(key) ?? before!);
          const spot = createMemo(() => spotOf(entry().dot));
          const label = () => labels()[entry().index];
          return (
            <>
              <path
                class="page-chart-dot"
                style={{ color: colorOf(entry().dot.group) }}
                d={shapePath(shapeOf(entry().dot.group, props.groups), props.active === entry().index ? radius() + 1.5 : radius())}
                transform={`translate(${spot().x.toFixed(2)} ${spot().y.toFixed(2)})`}
              />
              <Show when={label()}>
                {place => (
                  <text
                    class="page-chart-label halo"
                    x={spot().x + place().dx}
                    y={spot().y + place().dy}
                    dy="0.34em"
                    text-anchor={place().anchor}
                  >
                    {entry().dot.name}
                  </text>
                )}
              </Show>
            </>
          );
        }}
      </For>
      <XAxis
        labels={placeLabels(
          xScale().ticks.map((tick, index) => ({ at: project(tick, xScale(), xStart(), xEnd()), text: xScale().texts[index] })),
          left() - axisGap,
          right(),
          props.box.font,
        )}
        y={props.box.height - props.box.line / 2}
        number
      />
    </svg>
  );
}
