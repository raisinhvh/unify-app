/** Table: bordered, a 24 px caption header, 26 px rows with hairline separators; status cells show glyph + word. */
import { For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { StateGlyph } from './shared';

type TableElement = Extract<WorkflowElement, { type: 'table' }>;
type Cell = TableElement['rows'][number][number];

function TableCell(props: { cell: Cell; first: boolean }): JSX.Element {
  const text = () => (typeof props.cell === 'string' ? props.cell : props.cell?.text ?? '');
  const state = () => (typeof props.cell === 'string' ? undefined : props.cell?.state);
  return (
    <span class="wf-table-cell" classList={{ 'wf-table-first': props.first, [`wf-state-${state()}`]: !!state() }} title={text()}>
      <Show when={state()}>
        <StateGlyph state={state()!} />
      </Show>
      <span class="wf-truncate">{text()}</span>
    </span>
  );
}

export function WorkflowTable(props: { element: TableElement }): JSX.Element {
  const columns = () => `repeat(${Math.max(1, props.element.columns.length)}, minmax(0, 1fr))`;
  return (
    <div class="wf-table">
      <div class="wf-table-row wf-table-head" style={{ 'grid-template-columns': columns() }}>
        <For each={props.element.columns}>{column => <span class="wf-table-cell wf-truncate">{column}</span>}</For>
      </div>
      <div class="wf-table-body">
        <For each={props.element.rows}>
          {row => (
            <div class="wf-table-row" style={{ 'grid-template-columns': columns() }}>
              <For each={props.element.columns}>{(_, index) => <TableCell cell={row[index()]} first={index() === 0} />}</For>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
