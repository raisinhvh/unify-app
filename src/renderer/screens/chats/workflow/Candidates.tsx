/**
 * Candidates: attempts side by side. Rejected tiles dim, the best one gets an accent border and a "best" chip,
 * a running attempt shows a spinner over an empty tile. Label row on top ("Attempt 5 / 5" … "picked #4 · 0.92").
 */
import { For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { thumbSource } from '../../../components/media';
import { Presence } from '../../../motion';
import { openWorkflowMedia } from './Preview';
import { Spinner } from './shared';

type CandidatesElement = Extract<WorkflowElement, { type: 'candidates' }>;

export function WorkflowCandidates(props: { element: CandidatesElement }): JSX.Element {
  const tiles: HTMLElement[] = [];
  const best = () => {
    const index = props.element.items.findIndex(item => item.state === 'best');
    return index < 0 ? undefined : { index, score: props.element.items[index].score };
  };
  const open = (index: number) =>
    openWorkflowMedia(
      props.element.items.map(item => item.src),
      index,
      at => tiles[at],
    );
  return (
    <div class="wf-candidates">
      <Show when={props.element.label || best()}>
        <div class="wf-label-row">
          <span class="wf-label wf-truncate">{props.element.label}</span>
          <Show when={best()}>
            <span class="wf-meta">
              picked #{best()!.index + 1}
              {best()!.score ? ` · ${best()!.score}` : ''}
            </span>
          </Show>
        </div>
      </Show>
      <div class="wf-tiles" style={{ 'grid-template-columns': `repeat(${Math.max(1, props.element.items.length)}, minmax(0, 1fr))` }}>
        <For each={props.element.items}>
          {(item, index) => (
            <Presence when from={0.98}>
              <div class="wf-tile wf-candidate" classList={{ [`wf-candidate-${item.state}`]: true }}>
                <button
                  type="button"
                  class="wf-tile-image"
                  ref={element => (tiles[index()] = element)}
                  disabled={item.state === 'running'}
                  onClick={() => open(index())}
                >
                  <Show when={item.state !== 'running'} fallback={<span class="wf-candidate-spinner"><Spinner /></span>}>
                    <img src={thumbSource(item.src)} alt={item.src.name} draggable={false} />
                  </Show>
                  <Show when={item.state === 'best'}>
                    <span class="wf-chip wf-best-chip">best</span>
                  </Show>
                </button>
                <span class="wf-candidate-caption">
                  <span>#{index() + 1}</span>
                  <Show when={item.score}>
                    <span class="wf-candidate-score">{item.score}</span>
                  </Show>
                </span>
              </div>
            </Presence>
          )}
        </For>
      </div>
    </div>
  );
}
