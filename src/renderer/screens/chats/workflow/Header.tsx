/**
 * The card's 36 px header: workflow icon, name (truncates first), status glyph and word, elapsed time (ticks
 * every second while running, from startedAt), the fold chevron and the overflow menu.
 */
import { createSignal, Show, type JSX } from 'solid-js';
import type { WorkflowRun, WorkflowRunState } from '@engine/workflows/types';
import { IconButton, Menu, type MenuEntry } from '../../../components';
import { createSpring } from '../../../motion';
import { openPane } from '../../../shell/layout';
import { feature } from '../../../store/features';
import { WorkflowIcon } from '../../workflows/WorkflowIcon';
import { workflowItems } from '../../workflows/adapter';
import { selectWorkflow } from '../../workflows/state';
import { copyText, formatDuration, Glyph, Spinner, useNow } from './shared';

const statusWords: Record<WorkflowRunState, string> = {
  running: 'running',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
};

function normalisePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function WorkflowHeader(props: { run: WorkflowRun; open: boolean; onToggle: () => void }): JSX.Element {
  const now = useNow();
  const [menuOpen, setMenuOpen] = createSignal(false);
  let moreButton: HTMLButtonElement | undefined;

  const elapsed = () => formatDuration((props.run.endedAt ?? (props.run.state === 'running' ? now() : props.run.startedAt)) - props.run.startedAt);
  const chevronTurn = createSpring(() => (props.open ? 180 : 0), 'indicator', { precision: 100 });

  const workflowId = () => {
    const target = normalisePath(props.run.path);
    return workflowItems().find(item => normalisePath(item.path) === target)?.id;
  };

  const menuItems = (): MenuEntry[] => {
    const items: MenuEntry[] = [{ id: 'copy-id', label: 'Copy run id' }];
    if (workflowId() && feature('features.workflows')) {
      items.push({ id: 'open-workflow', label: 'Open workflow' });
    }
    return items;
  };

  const select = (id: string) => {
    setMenuOpen(false);
    if (id === 'copy-id') {
      copyText(props.run.runId);
    } else if (id === 'open-workflow') {
      const target = workflowId();
      if (target) {
        selectWorkflow({ id: target });
        openPane('workflows');
      }
    }
  };

  return (
    <div class="wf-header" onClick={() => props.onToggle()}>
      <WorkflowIcon size={16} class="wf-header-icon" />
      <span class="wf-header-name" title={props.run.name}>{props.run.name}</span>
      <span class="wf-header-status" classList={{ [`wf-status-${props.run.state}`]: true }}>
        <Show when={props.run.state === 'running'}>
          <Spinner />
        </Show>
        <Show when={props.run.state === 'done'}>
          <Glyph name="check" class="wf-tone-add" />
        </Show>
        <Show when={props.run.state === 'failed'}>
          <Glyph name="cross" />
        </Show>
        <Show when={props.run.state === 'cancelled'}>
          <Glyph name="slash" />
        </Show>
        <span class="wf-header-status-word">{statusWords[props.run.state]}</span>
        <span class="wf-header-elapsed">{elapsed()}</span>
      </span>
      <span class="wf-header-buttons" onClick={event => event.stopPropagation()}>
        <IconButton
          icon="chevronUp"
          label={props.open ? 'Fold' : 'Unfold'}
          size="small"
          class="wf-header-button wf-header-chevron"
          style={{ '--wf-turn': `${180 - chevronTurn()}deg` }}
          onClick={() => props.onToggle()}
        />
        <IconButton
          ref={element => (moreButton = element)}
          icon="more"
          label="More"
          size="small"
          class="wf-header-button"
          active={menuOpen()}
          onClick={() => setMenuOpen(!menuOpen())}
        />
        <Menu
          anchor={moreButton}
          open={menuOpen()}
          onClose={() => setMenuOpen(false)}
          onSelect={select}
          items={menuItems()}
          placement="bottom-end"
        />
      </span>
    </div>
  );
}
