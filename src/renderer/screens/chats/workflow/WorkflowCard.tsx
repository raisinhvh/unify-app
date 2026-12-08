/**
 * The live card of one workflow run in the chat (docs/contracts/workflows.md "Card", Figma 29 · Element kit and
 * 30 · Cards in chat). The 36 px header always shows; the body holds the script's elements in first-set order,
 * then the auto Log, then the actions derived from the run state. The body caps at 420 px and scrolls. Folding
 * (chevron or header click) is local and springs the height. Every snapshot replaces `run`; the store reconciles
 * elements by id, so element components keep their state and animate between values.
 */
import { createSignal, For, Show, type JSX } from 'solid-js';
import type { WorkflowRun } from '@engine/workflows/types';
import { Collapse } from '../../../motion';
import { WorkflowActions } from './Actions';
import { WorkflowElementView } from './ElementView';
import { WorkflowHeader } from './Header';
import { WorkflowLog } from './Log';
import { formatDuration, useNow } from './shared';
import './workflow.css';

export function WorkflowCard(props: { chatId: string; run: WorkflowRun }): JSX.Element {
  const now = useNow();
  const [open, setOpen] = createSignal(true);
  const [logOpen, setLogOpen] = createSignal(props.run.state === 'failed');
  let body: HTMLDivElement | undefined;
  let log: HTMLDivElement | undefined;

  const elapsed = () => formatDuration((props.run.endedAt ?? (props.run.state === 'running' ? now() : props.run.startedAt)) - props.run.startedAt);

  const openLog = () => {
    setOpen(true);
    setLogOpen(true);
    // After the log's reveal spring has settled, bring it into view inside the body (and the chat).
    window.setTimeout(() => {
      if (body && log) {
        body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' });
      }
      log?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 320);
  };

  return (
    <div class="feed-entry wf-card" classList={{ [`wf-card-${props.run.state}`]: true }} data-run-id={props.run.runId}>
      <WorkflowHeader run={props.run} open={open()} onToggle={() => setOpen(!open())} />
      <Collapse open={open()}>
        <div class="wf-body" ref={body}>
          <For each={props.run.elements}>
            {entry => (
              <div class="wf-element" data-element-id={entry.id}>
                <WorkflowElementView element={entry.element} elapsed={elapsed()} />
              </div>
            )}
          </For>
          <Show when={!props.run.logHidden && props.run.logTotal > 0}>
            <WorkflowLog run={props.run} open={logOpen()} onToggle={() => setLogOpen(!logOpen())} ref={element => (log = element)} />
          </Show>
          <WorkflowActions run={props.run} chatId={props.chatId} onOpenLog={openLog} />
        </div>
      </Collapse>
    </div>
  );
}
