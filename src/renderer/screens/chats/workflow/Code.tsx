/**
 * Code: a dark block with a top bar (file icon, path, +N / −N) and numbered lines. With `diff`, lines starting
 * with "+" or "-" are tinted green or red and the sign moves into its own column.
 */
import { createMemo, For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { Icon } from '../../../components';
import { WORKFLOW_LIMITS } from '@engine/workflows/types';

type CodeElement = Extract<WorkflowElement, { type: 'code' }>;

interface CodeLine {
  number: number | undefined;
  sign: '+' | '-' | '';
  text: string;
}

export function WorkflowCode(props: { element: CodeElement }): JSX.Element {
  const lines = createMemo<CodeLine[]>(() => {
    const raw = props.element.text.replace(/\n$/, '').split('\n').slice(0, WORKFLOW_LIMITS.codeLines);
    let number = 0;
    return raw.map(line => {
      if (props.element.diff && (line.startsWith('+') || line.startsWith('-'))) {
        const sign = line[0] as '+' | '-';
        if (sign === '+') number += 1;
        return { number: sign === '+' ? number : undefined, sign, text: line.slice(1) };
      }
      number += 1;
      return { number, sign: '', text: props.element.diff && line.startsWith(' ') ? line.slice(1) : line };
    });
  });
  const counts = createMemo(() => ({
    additions: props.element.additions ?? lines().filter(line => line.sign === '+').length,
    deletions: props.element.deletions ?? lines().filter(line => line.sign === '-').length,
  }));

  return (
    <div class="wf-code">
      <Show when={props.element.path || props.element.diff}>
        <div class="wf-code-bar">
          <Icon name="file" size={14} />
          <span class="wf-code-path" title={props.element.path}>{props.element.path ?? props.element.language ?? ''}</span>
          <Show when={props.element.diff}>
            <span class="wf-tone-add">+{counts().additions}</span>
            <span class="wf-tone-del">−{counts().deletions}</span>
          </Show>
        </div>
      </Show>
      <div class="wf-code-lines">
        <For each={lines()}>
          {line => (
            <div class="wf-code-line" classList={{ 'wf-code-add': line.sign === '+', 'wf-code-del': line.sign === '-' }}>
              <span class="wf-code-number">{line.number ?? ''}</span>
              <span class="wf-code-sign">{line.sign === '-' ? '−' : line.sign}</span>
              <span class="wf-code-text">{line.text}</span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
