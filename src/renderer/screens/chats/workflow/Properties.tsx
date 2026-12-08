/**
 * Properties: key/value rows. Paths and URLs truncate in the middle (the start and the file name stay); hovering
 * a row fills it and shows Copy (unless the script set `copy: false`).
 */
import { createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { copyText, isPathLike, middleTruncate } from './shared';

type PropertiesElement = Extract<WorkflowElement, { type: 'properties' }>;

function PropertyRow(props: { item: PropertiesElement['items'][number] }): JSX.Element {
  const [copied, setCopied] = createSignal(false);
  let valueElement: HTMLSpanElement | undefined;
  const [maxChars, setMaxChars] = createSignal(64);
  const shown = () => (isPathLike(props.item.value) ? middleTruncate(props.item.value, maxChars()) : props.item.value);

  const measure = (element: HTMLSpanElement) => {
    valueElement = element;
    const observer = new ResizeObserver(() => {
      if (!valueElement) return;
      // Space Mono is monospaced: 12 px text is ~7.2 px per character.
      const charWidth = 7.2 * (parseFloat(getComputedStyle(valueElement).fontSize) / 12 || 1);
      setMaxChars(Math.max(8, Math.floor(valueElement.clientWidth / charWidth)));
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  };

  const copy = () => {
    copyText(props.item.value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div class="wf-property">
      <span class="wf-property-key wf-truncate" title={props.item.key}>{props.item.key}</span>
      <span class="wf-property-value" ref={measure} title={props.item.value}>{shown()}</span>
      <Show when={props.item.copy !== false}>
        <button type="button" class="wf-link wf-property-copy" onClick={copy}>
          {copied() ? 'Copied' : 'Copy'}
        </button>
      </Show>
    </div>
  );
}

export function WorkflowProperties(props: { element: PropertiesElement }): JSX.Element {
  return (
    <div class="wf-properties">
      <For each={props.element.items}>{item => <PropertyRow item={item} />}</For>
    </div>
  );
}
