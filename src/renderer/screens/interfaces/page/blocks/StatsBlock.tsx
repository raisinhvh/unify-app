/**
 * Stat tiles of an interface page: a label, one big number, how much it changed and a small line of how it got there.
 *
 *   columns: as many as fit, but rows of equal length (5 tiles become 3 and 2, never 4 and 1). A tile that would
 *   still be alone in the last row takes the whole row.
 */
import { createMemo, createSignal, Index, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { statData, type StatData } from '@engine/unify/pageScope';
import type { StatItem, StatsBlock as StatsBlockData } from '../../../../protocol';
import { RollingNumber } from '../../../../motion/organic/RollingNumber';
import { BlockNotice } from '../BlockNotice';
import { formatValue, noValue } from '../format';
import { cutTooltip } from '../charts/cutTooltip';
import { StatTrend } from '../charts/StatTrend';
import { fontOf, textWidth } from '../charts/text';
import type { BlockProps } from './types';
import './statsBlock.css';

/** Narrowest tile and the gap between tiles, in px at text scale 1. */
const tileWidth = 136;
const tileGap = 24;

/** The change as text with its sign, or undefined when there is none to show. */
function changeText(delta: number | undefined): string | undefined {
  if (delta === undefined || !Number.isFinite(delta)) {
    return undefined;
  }
  const digits = Math.abs(delta) >= 100 ? 0 : 1;
  const text = formatValue(Math.abs(delta), { format: 'percent', digits });
  if (text === '0%') {
    return text;
  }
  return `${delta < 0 ? '-' : '+'}${text}`;
}

function changeTone(item: StatItem, delta: number | undefined): 'good' | 'bad' | 'plain' {
  if (!item.goodWhen || !delta || changeText(delta) === '0%') {
    return 'plain';
  }
  return (delta > 0) === (item.goodWhen === 'up') ? 'good' : 'bad';
}

function StatTile(props: {
  item: StatItem;
  data: StatData;
  alone: boolean;
  /** Width of the tile in px. */
  room: number;
}): JSX.Element {
  const [font, setFont] = createSignal('');
  let valueElement: HTMLSpanElement | undefined;
  onMount(() => {
    if (valueElement) {
      setFont(fontOf(valueElement));
    }
  });
  const fullText = createMemo(() => (props.data.error ? noValue : formatValue(props.data.value, props.item)));
  const isNumber = () => typeof props.data.value === 'number' && !props.data.error;
  /** A number is never cut, which would read as a smaller one: where it does not fit it becomes "98.2T". */
  const numberText = createMemo(() => {
    const format = props.item.format ?? 'number';
    const fits = !font() || !props.room || textWidth(fullText(), font()) <= props.room;
    const text = fits || format !== 'number' ? fullText() : formatValue(props.data.value, { ...props.item, format: 'compact', digits: 1 });
    // The rolling digits are laid out one by one, where a normal space has no width.
    return text.replaceAll(' ', ' ');
  });
  /** What the tile could not show in full. */
  const wholeText = () => {
    const isShort = isNumber() && numberText().replaceAll(' ', ' ') !== fullText();
    const isCut = valueElement !== undefined && valueElement.scrollWidth > valueElement.clientWidth;
    return isShort || isCut ? fullText() : undefined;
  };
  const change = createMemo(() => changeText(props.data.delta));
  const trend = () => props.data.trend ?? [];
  return (
    <div class="page-stat" classList={{ alone: props.alone }}>
      <dt class="page-stat-label type-label">{props.item.label}</dt>
      <dd class="page-stat-body">
        <span class="page-stat-line">
          <span
            class="page-stat-value"
            ref={element => {
              valueElement = element;
              cutTooltip(element, wholeText);
            }}
          >
            <Show when={isNumber()} fallback={fullText()}>
              <RollingNumber value={numberText()} token="control" />
            </Show>
          </span>
          <Show when={change()}>
            <span class={`page-stat-change type-label ${changeTone(props.item, props.data.delta)}`}>{change()}</span>
          </Show>
        </span>
        <Show when={props.data.error}>
          <span class="page-stat-error type-caption">{props.data.error}</span>
        </Show>
        <Show when={trend().length > 1}>
          <StatTrend values={trend()} />
        </Show>
      </dd>
    </div>
  );
}

export function StatsBlock(props: BlockProps<StatsBlockData>): JSX.Element {
  let list: HTMLDListElement | undefined;
  const [width, setWidth] = createSignal(0);
  const [scale, setScale] = createSignal(1);
  const stats = createMemo(() => props.block.items.map(item => statData(item, props.model.scope())));

  onMount(() => {
    if (!list) {
      return;
    }
    const element = list;
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
      setScale(Number.parseFloat(getComputedStyle(element).getPropertyValue('--text-scale')) || 1);
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  });

  const columns = createMemo(() => {
    const count = props.block.items.length;
    const fit = Math.max(1, Math.floor((width() + tileGap) / (tileWidth * scale() + tileGap)));
    return Math.ceil(count / Math.ceil(count / fit));
  });
  const room = (alone: boolean) => (alone ? width() : (width() - (columns() - 1) * tileGap) / columns());
  const isAlone = (index: number) => columns() > 1 && index === props.block.items.length - 1 && index % columns() === 0;

  return (
    <Show when={props.block.items.length} fallback={<BlockNotice text="This block has no stats yet." />}>
      <dl ref={list} class="page-stats" style={{ '--stat-columns': columns() }}>
        <Index each={props.block.items}>
          {(item, index) => <StatTile item={item()} data={stats()[index] ?? { value: undefined }} alone={isAlone(index)} room={room(isAlone(index))} />}
        </Index>
      </dl>
    </Show>
  );
}
