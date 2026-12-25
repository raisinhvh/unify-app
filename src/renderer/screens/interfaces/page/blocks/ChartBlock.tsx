/**
 * A chart of an interface page: line, bar, funnel or scatter, drawn by page/charts from the block's rows. Pending table
 * edits are already in the page's scope, so a value being typed moves its mark at once.
 */
import { createMemo, Match, Show, Switch, type JSX } from 'solid-js';
import { chartData } from '@engine/unify/pageScope';
import type { ChartBlock as ChartBlockData } from '../../../../protocol';
import { BlockNotice } from '../BlockNotice';
import { FunnelChart } from '../charts/FunnelChart';
import { ScatterChart } from '../charts/ScatterChart';
import { SeriesChart } from '../charts/SeriesChart';
import type { BlockProps } from './types';
import './chartBlock.css';

export function ChartBlock(props: BlockProps<ChartBlockData>): JSX.Element {
  const data = createMemo(() => chartData(props.block, props.model.scope()));
  const problem = createMemo(() => {
    const { error, points } = data();
    if (error) {
      return { text: error, tone: 'error' as const };
    }
    if (!points.length) {
      return { text: 'Nothing to show for these rows yet.', tone: 'quiet' as const };
    }
    if (points.every(point => point.values.every(value => value === undefined))) {
      return { text: 'These rows have no numbers to draw.', tone: 'quiet' as const };
    }
    if (points.every(point => point.x === undefined || point.x === null || point.x === '')) {
      return { text: 'These rows have no value for the horizontal axis.', tone: 'quiet' as const };
    }
    return undefined;
  });

  return (
    <Show when={!problem()} fallback={<BlockNotice text={problem()!.text} tone={problem()!.tone} />}>
      <Switch fallback={<SeriesChart block={props.block} data={data()} />}>
        <Match when={props.block.chart === 'funnel'}>
          <FunnelChart block={props.block} data={data()} />
        </Match>
        <Match when={props.block.chart === 'scatter'}>
          <ScatterChart block={props.block} data={data()} />
        </Match>
      </Switch>
    </Show>
  );
}
