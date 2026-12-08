/**
 * Notice: a raised strip with a tone glyph and up to two lines of text. `until` adds a live "in m:ss" countdown
 * (mainly for the waiting tone). No link: scripts can't receive clicks.
 */
import { Show, type JSX } from 'solid-js';
import type { WorkflowElement, WorkflowTone } from '@engine/workflows/types';
import { formatDuration, Glyph, useNow, type GlyphName } from './shared';

const toneGlyphs: Record<WorkflowTone, GlyphName> = {
  info: 'info',
  success: 'check',
  warning: 'warning',
  error: 'cross',
  waiting: 'clock',
};

export function WorkflowNotice(props: { element: Extract<WorkflowElement, { type: 'notice' }> }): JSX.Element {
  const now = useNow();
  const remaining = () => (props.element.until === undefined ? undefined : Math.max(0, props.element.until - now()));
  return (
    <div class="wf-notice" classList={{ [`wf-notice-${props.element.tone}`]: true }}>
      <Glyph name={toneGlyphs[props.element.tone] ?? 'info'} class="wf-notice-glyph" />
      <span class="wf-notice-text" title={props.element.text}>
        {props.element.text}
        <Show when={remaining() !== undefined}>
          {` in ${formatDuration(remaining()!)}`}
        </Show>
      </span>
    </div>
  );
}
