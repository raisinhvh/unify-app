/**
 * Funnel: one row per step with its count and the share kept from the step before. The part lost since the step before
 * stays visible behind the bar; at the biggest drop that part and its number carry the one warm tint of the chart.
 */
import { createMemo, Index, Show, type JSX } from 'solid-js';
import type { ChartData } from '@engine/unify/pageScope';
import type { ChartBlock } from '../../../../protocol';
import { formatValue } from '../format';
import { ChartFrame } from './ChartFrame';
import { TipRows, type TipRow } from './ChartTip';
import { createGlide, type GlideNumbers } from './glide';
import { plotPoints } from './plot';
import { textWidth } from './text';

interface Step {
  key: string;
  name: string;
  value: number;
  before?: number;
  /** Share of the step before, in percent. Absent for the first step and after a step of zero. */
  kept?: number;
  /** Share of the first step, in percent. */
  overall?: number;
}

/** Under this width a step's name stands above its bar. */
const narrow = 460;
const tallestRow = 56;

function share(part: number, whole: number | undefined): number | undefined {
  return whole ? part / whole * 100 : undefined;
}

function percent(value: number | undefined): string {
  return formatValue(value, { format: 'percent', digits: value !== undefined && Math.abs(value) < 10 ? 1 : 0 });
}

export function FunnelChart(props: { block: ChartBlock; data: ChartData }): JSX.Element {
  let list: HTMLOListElement | undefined;
  const steps = createMemo<Step[]>(() => {
    const points = plotPoints(props.data.points, 'bar').points;
    return points.map((point, index) => {
      const value = point.values[0] ?? 0;
      const before = index ? points[index - 1].values[0] ?? 0 : undefined;
      return {
        key: point.key,
        name: point.title,
        value,
        before,
        kept: share(value, before),
        overall: share(value, points[0].values[0]),
      };
    });
  });
  const largest = createMemo(() => Math.max(1e-9, ...steps().map(step => step.value)));
  /** The step that keeps the smallest share, unless nothing is lost anywhere. */
  const worst = createMemo(() => {
    let found: Step | undefined;
    for (const step of steps()) {
      if (step.kept !== undefined && step.kept < (found?.kept ?? 100)) {
        found = step;
      }
    }
    return found?.key;
  });

  const drawn = createGlide(
    () => new Map<string, GlideNumbers>(steps().map(step => [step.key, [
      Math.max(0, step.value) / largest() * 100,
      Math.max(0, step.before ?? step.value) / largest() * 100,
    ]])),
    (_key, numbers) => numbers.map(() => 0),
  );

  const tipRows = (step: Step): TipRow[] => [
    { label: props.block.series[0]?.label ?? '', value: formatValue(step.value, props.block) },
    ...(step.kept === undefined ? [] : [
      { label: 'of the step before', value: percent(step.kept) },
      { label: 'of the first step', value: percent(step.overall) },
      { label: 'lost here', value: formatValue((step.before ?? 0) - step.value, props.block) },
    ]),
  ];

  const rowAt = (y: number): number | undefined => {
    const rows = [...(list?.children ?? [])];
    const top = list?.parentElement?.getBoundingClientRect().top ?? 0;
    const index = rows.findIndex(row => {
      const bounds = row.getBoundingClientRect();
      return y >= bounds.top - top && y <= bounds.bottom - top;
    });
    return index < 0 ? undefined : index;
  };
  const anchor = (index: number) => {
    const row = list?.children[index];
    const plot = list?.parentElement?.getBoundingClientRect();
    if (!row || !plot) {
      return undefined;
    }
    const bounds = row.getBoundingClientRect();
    return {
      x: plot.width / 2,
      y: bounds.bottom - plot.top + 40,
      room: 0,
    };
  };

  return (
    <ChartFrame
      label={props.block.title ?? props.block.series[0]?.label ?? 'Funnel'}
      xLabel={props.block.xLabel}
      yLabel={props.block.yLabel}
      legend={[]}
      count={steps().length}
      find={(_x, y) => rowAt(y)}
      anchor={anchor}
      tip={index => <TipRows title={steps()[index].name} rows={tipRows(steps()[index])} />}
      describe={index => {
        const step = steps()[index];
        const kept = step.kept === undefined ? '' : `, ${percent(step.kept)} of the step before`;
        return `${step.name}: ${formatValue(step.value, props.block)}${kept}${step.key === worst() ? ', the biggest drop' : ''}`;
      }}
    >
      {(box, active) => {
        const isNarrow = () => box().width < narrow;
        const nameWidth = createMemo(() => Math.min(
          box().width * 0.34,
          Math.ceil(Math.max(...steps().map(step => textWidth(step.name, box().font)))) + 2,
        ));
        const numberWidth = createMemo(() => Math.ceil(Math.max(
          ...steps().map(step => textWidth(formatValue(step.value, props.block), box().font)),
        )) + 4);
        const keptWidth = () => Math.ceil(textWidth('100% kept', box().font)) + 4;
        return (
          <ol
            ref={list}
            class="page-funnel"
            classList={{ narrow: isNarrow() }}
            style={{
              '--funnel-name': `${nameWidth()}px`,
              '--funnel-number': `${numberWidth()}px`,
              '--funnel-kept': `${keptWidth()}px`,
              '--funnel-row': `${tallestRow}px`,
            }}
          >
            <Index each={steps()}>
              {(step, index) => {
                const size = () => drawn(step().key);
                return (
                  <li class="page-funnel-step" classList={{ worst: step().key === worst(), active: active() === index }}>
                    <span class="page-funnel-name">{step().name}</span>
                    <span class="page-funnel-track">
                      <span class="page-funnel-lost" style={{ width: `${size()[1] ?? 0}%` }} />
                      <span class="page-funnel-bar" style={{ width: `${size()[0] ?? 0}%` }} />
                    </span>
                    <span class="page-funnel-number">{formatValue(step().value, props.block)}</span>
                    <span class="page-funnel-kept">
                      <Show when={step().kept !== undefined}>{percent(step().kept)} kept</Show>
                    </span>
                  </li>
                );
              }}
            </Index>
          </ol>
        );
      }}
    </ChartFrame>
  );
}
