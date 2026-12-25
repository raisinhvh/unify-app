/**
 * A block's quiet message when it has nothing to draw: no rows, an expression error, a file that is missing.
 *
 *   <BlockNotice text="No rows." />
 *   <BlockNotice text={error()} tone="error" action={{ label: 'Refresh', run: () => model.refresh() }} />
 *   <BlockGate model={model} block={block()}>...</BlockGate>   the content, or why its data is not there yet
 */
import { blockSources } from '@engine/unify/pageScope';
import { createMemo, Show, type JSX } from 'solid-js';
import { Button } from '../../../components';
import type { PageBlock, PageSourceState } from '../../../protocol';
import type { PageModel } from './model';
import { sourceName } from './PageNotices';
import './blockNotice.css';

export function BlockNotice(props: {
  text: string;
  tone?: 'quiet' | 'error';
  action?: { label: string; run: () => void };
}): JSX.Element {
  return (
    <div class="block-notice" classList={{ error: props.tone === 'error' }}>
      <p class="block-notice-text">{props.text}</p>
      <Show when={props.action}>
        {action => <Button variant="secondary" onClick={() => action().run()}>{action().label}</Button>}
      </Show>
    </div>
  );
}

function hasData(state: PageSourceState | undefined): boolean {
  return state?.data !== undefined || state?.rows !== undefined;
}

/**
 * Shows a block once everything it draws from has data. What to do about missing data (allow a workflow, try again)
 * is said once at the top of the page (PageNotices.tsx), so here it is only named. A custom block always shows.
 */
export function BlockGate(props: { model: PageModel; block: PageBlock; children: JSX.Element }): JSX.Element {
  const missing = createMemo(() => {
    if (props.block.type === 'custom') {
      return [];
    }
    return blockSources(props.block, props.model.page()).filter(id => !hasData(props.model.source(id)));
  });
  const open = createMemo(() => missing().length === 0);
  const text = () => {
    const states = missing().map(id => props.model.source(id));
    const named = (kind: PageSourceState['state']) => {
      const id = states.find(state => state?.state === kind)?.sourceId;
      const source = props.model.page().sources.find(candidate => candidate.id === id);
      return source ? sourceName(source) : 'the data';
    };
    if (!props.model.ready()) {
      return '';
    }
    if (states.some(state => state?.state === 'approval')) {
      return `Waiting for you to allow ${named('approval')}.`;
    }
    if (states.some(state => state?.state === 'error')) {
      return `Could not load ${named('error')}.`;
    }
    const running = states.find(state => state?.state === 'running');
    return running ? running.progress ?? 'Getting data…' : 'No data yet.';
  };
  return (
    <Show when={open()} fallback={<BlockNotice text={text()} />}>
      {props.children}
    </Show>
  );
}
