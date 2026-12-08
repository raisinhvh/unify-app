/** Files: up to three 28 px rows (icon, name, size, Open), then "N more files" which expands the rest. */
import { createSignal, For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { post } from '../../../bridge';
import { Icon } from '../../../components';
import { Collapse } from '../../../motion';
import { baseName, formatBytes } from './shared';

type FilesElement = Extract<WorkflowElement, { type: 'files' }>;
type FileItem = FilesElement['items'][number];

const visibleFiles = 3;

function FileRow(props: { item: FileItem }): JSX.Element {
  const open = () => post({ type: 'openFile', path: props.item.path });
  return (
    <div class="wf-file" title={props.item.path} onClick={open}>
      <Icon name="file" size={16} class="wf-file-icon" />
      <span class="wf-file-name">{baseName(props.item.path)}</span>
      <span class="wf-file-size">{formatBytes(props.item.size)}</span>
      <button
        type="button"
        class="wf-link"
        onClick={event => {
          event.stopPropagation();
          open();
        }}
      >
        Open
      </button>
    </div>
  );
}

export function WorkflowFiles(props: { element: FilesElement }): JSX.Element {
  const [expanded, setExpanded] = createSignal(false);
  const head = () => props.element.items.slice(0, visibleFiles);
  const rest = () => props.element.items.slice(visibleFiles);
  return (
    <div class="wf-files">
      <For each={head()}>{item => <FileRow item={item} />}</For>
      <Show when={rest().length}>
        <Collapse open={expanded()}>
          <div class="wf-files">
            <For each={rest()}>{item => <FileRow item={item} />}</For>
          </div>
        </Collapse>
        <button type="button" class="wf-more" onClick={() => setExpanded(!expanded())}>
          {expanded() ? 'Fewer files' : `${rest().length} more ${rest().length === 1 ? 'file' : 'files'}`}
        </button>
      </Show>
    </div>
  );
}
