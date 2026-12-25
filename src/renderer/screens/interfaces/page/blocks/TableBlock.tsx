/**
 * A read-only table of an interface page: rows and columns from expressions, drawn by charts/PageTable.tsx.
 */
import { createMemo, Show, type JSX } from 'solid-js';
import { tableData } from '@engine/unify/pageScope';
import type { TableBlock as TableBlockData } from '../../../../protocol';
import { BlockNotice } from '../BlockNotice';
import { PageTable } from '../charts/PageTable';
import type { BlockProps } from './types';
import './tableBlock.css';

export function TableBlock(props: BlockProps<TableBlockData>): JSX.Element {
  const data = createMemo(() => tableData(props.block, props.model.scope()));
  return (
    <Show when={!data().error} fallback={<BlockNotice text={data().error ?? ''} tone="error" />}>
      <Show when={data().rows.length > 0} fallback={<BlockNotice text="No rows." />}>
        <PageTable block={props.block} rows={data().rows} />
      </Show>
    </Show>
  );
}
