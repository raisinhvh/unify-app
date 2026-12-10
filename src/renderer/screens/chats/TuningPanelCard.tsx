/**
 * A live tuning panel an agent added to the chat (docs/contracts/tuning.md).
 *
 *   - Controls and their optimistic, throttled editing come from TuningControlInput.tsx (shared with the
 *     project Interfaces pane): edits show at once and post `tuningChange` at most every ~60 ms, plus one final
 *     post when the gesture ends. Incoming `tuningEvent` values never overwrite a control the user is holding.
 *   - Keep (primary), Reset and Discard post `tuningAction`. Kept / discarded / replaced panels are read-only with
 *     a status line.
 *   - `applyState.error` shows inline under the title.
 */
import { createEffect, on, Show, type JSX } from 'solid-js';
import { Button } from '../../components';
import { post } from '../../bridge';
import type { TuningPanel } from '../../protocol';
import { createControlEditor, TuningControlList } from './TuningControlInput';
import './timeline.css';
import './tuning-panel.css';

export function TuningPanelCard(props: { chatId: string; panel: TuningPanel }): JSX.Element {
  const live = () => props.panel.status === 'live';

  const editor = createControlEditor({
    controls: () => props.panel.controls,
    editable: live,
    send: values => post({ type: 'tuningChange', sessionId: props.chatId, panelId: props.panel.panelId, values }),
  });

  // Reset / Discard / Keep / Replace end every local override.
  createEffect(on(() => props.panel.status, () => editor.clearLocal(), { defer: true }));

  const action = (kind: 'keep' | 'reset' | 'discard') => {
    editor.flush();
    if (kind !== 'keep') editor.clearLocal();
    post({ type: 'tuningAction', sessionId: props.chatId, panelId: props.panel.panelId, action: kind });
  };

  const statusLine = () => {
    if (props.panel.status === 'kept') return 'Kept. Final values sent to the agent.';
    if (props.panel.status === 'discarded') return 'Discarded. Original values restored.';
    if (props.panel.status === 'replaced') return 'Replaced by a newer panel.';
    return undefined;
  };

  const applyCaption = () => {
    const apply = props.panel.applyState;
    if (!apply || !props.panel.apply.tool) return undefined;
    if (apply.state === 'applying') return `Applying via ${props.panel.apply.tool}…`;
    if (apply.state === 'idle' && apply.appliedAt) return `Live via ${props.panel.apply.tool}`;
    return undefined;
  };

  return (
    <div
      class="feed-entry interrupt-row tuning-panel"
      classList={{ resolved: !live() }}
    >
      <div class="tuning-head">
        <div class="interrupt-title">{props.panel.title}</div>
        <Show when={props.panel.description}>
          <div class="tuning-description">{props.panel.description}</div>
        </Show>
        <Show when={props.panel.applyState?.state === 'error' && props.panel.applyState.error}>
          {error => <div class="tuning-error">{error()}</div>}
        </Show>
      </div>
      <TuningControlList editor={editor} />
      <Show
        when={live()}
        fallback={<div class="tuning-status type-caption">{statusLine()}</div>}
      >
        <div class="interrupt-actions tuning-actions">
          <Button variant="primary" onClick={() => action('keep')}>Keep</Button>
          <Button variant="secondary" disabled={editor.changedCount() === 0} onClick={() => action('reset')}>Reset</Button>
          <Button variant="ghost" onClick={() => action('discard')}>Discard</Button>
          <Show when={applyCaption()}>
            {caption => <span class="tuning-apply type-caption">{caption()}</span>}
          </Show>
        </div>
      </Show>
    </div>
  );
}
