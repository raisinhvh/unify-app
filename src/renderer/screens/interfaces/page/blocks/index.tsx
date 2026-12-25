/** Draws a block with the component of its type. */
import { Match, Switch, type JSX } from 'solid-js';
import type { PageBlock } from '../../../../protocol';
import { ChartBlock } from './ChartBlock';
import { ControlsBlock } from './ControlsBlock';
import { CustomBlock } from './CustomBlock';
import { GridBlock } from './GridBlock';
import { StatsBlock } from './StatsBlock';
import { TableBlock } from './TableBlock';
import { TextBlock } from './TextBlock';
import type { BlockProps } from './types';

export function BlockContent(props: BlockProps<PageBlock>): JSX.Element {
  const as = <Type extends PageBlock['type']>(type: Type) => (
    props.block.type === type ? props.block as Extract<PageBlock, { type: Type }> : undefined
  );
  return (
    <Switch>
      <Match when={as('controls')}>{block => <ControlsBlock model={props.model} block={block()} />}</Match>
      <Match when={as('text')}>{block => <TextBlock model={props.model} block={block()} />}</Match>
      <Match when={as('stats')}>{block => <StatsBlock model={props.model} block={block()} />}</Match>
      <Match when={as('chart')}>{block => <ChartBlock model={props.model} block={block()} />}</Match>
      <Match when={as('table')}>{block => <TableBlock model={props.model} block={block()} />}</Match>
      <Match when={as('grid')}>{block => <GridBlock model={props.model} block={block()} />}</Match>
      <Match when={as('custom')}>{block => <CustomBlock model={props.model} block={block()} />}</Match>
    </Switch>
  );
}
