/**
 * Actions, derived from the run state (scripts don't set them):
 *   running              Cancel, Open folder
 *   done / cancelled     Re-run, Open folder
 *   failed               Re-run (primary), Open log, Open folder
 */
import { Show, type JSX } from 'solid-js';
import type { WorkflowRun } from '@engine/workflows/types';
import { post } from '../../../bridge';
import { Button } from '../../../components';

export function WorkflowActions(props: { run: WorkflowRun; chatId: string; onOpenLog: () => void }): JSX.Element {
  const runId = () => props.run.runId;
  const openFolder = () => post({ type: 'openWorkflowRunFolder', runId: runId() });
  return (
    <div class="wf-actions">
      <Show
        when={props.run.state === 'running'}
        fallback={
          <Button
            variant={props.run.state === 'failed' ? 'primary' : 'secondary'}
            class="wf-action"
            onClick={() => post({ type: 'rerunWorkflow', runId: runId(), chatId: props.chatId })}
          >
            Re-run
          </Button>
        }
      >
        <Button variant="secondary" class="wf-action" onClick={() => post({ type: 'cancelWorkflowRun', runId: runId() })}>
          Cancel
        </Button>
      </Show>
      <Show when={props.run.state === 'failed' && !props.run.logHidden}>
        <Button variant="secondary" class="wf-action" onClick={() => props.onOpenLog()}>
          Open log
        </Button>
      </Show>
      <Button variant="secondary" class="wf-action" onClick={openFolder}>
        Open folder
      </Button>
    </div>
  );
}
