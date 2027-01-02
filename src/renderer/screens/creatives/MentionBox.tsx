/**
 * A growing text box where "@" mentions stand out while you type. The words are drawn by a layer that lies exactly over
 * a plain textarea (whose own text is transparent), so typing, selecting, undo and spell checking stay native.
 *
 * Typing "@" opens MentionList next to it.
 */
import { createEffect, createMemo, createSignal, For, on, type JSX } from 'solid-js';
import type { CreativeFormat, SceneSubject } from '@engine/creatives/types';
import { MentionList, type MentionListApi } from './MentionList';
import { mentionQuery, mentionText, splitMentions } from './mentions';

export interface MentionBoxProps {
  value: string;
  onInput: (text: string) => void;
  label: string;
  placeholder: string;
  class?: string;
  /** What is in the scene, offered first. */
  subjects?: readonly SceneSubject[];
  /** The current frame and its format, for the small pictures of subjects. */
  frameUrl?: string;
  format?: CreativeFormat;
  /** Folder whose files can be mentioned. */
  project?: string;
  placement: 'top-start' | 'bottom-start';
  /** Enter was pressed (Shift+Enter starts a new line). Without it Enter starts a new line. */
  onSubmit?: () => void;
  ref?: (element: HTMLTextAreaElement) => void;
}

export function MentionBox(props: MentionBoxProps): JSX.Element {
  let input!: HTMLTextAreaElement;
  let mirror!: HTMLDivElement;
  let marker!: HTMLSpanElement;
  let list: MentionListApi | undefined;
  const [caret, setCaret] = createSignal(0);
  const [focused, setFocused] = createSignal(false);
  /** The text when the menu was closed with Escape; it opens again once the text changes. */
  const [dismissedAt, setDismissedAt] = createSignal<string>();

  const mention = createMemo(() => mentionQuery(props.value, caret()));
  const open = () => focused() && !!mention() && dismissedAt() !== props.value;

  const readCaret = () => setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : -1);

  // The menu hangs from the "@" itself: an unseen marker is put where that character is drawn.
  createEffect(on(() => mention()?.start, start => {
    if (start === undefined) return;
    const walker = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
    let passed = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (start < passed + length) {
        const range = document.createRange();
        range.setStart(node, start - passed);
        range.setEnd(node, start - passed + 1);
        const box = range.getBoundingClientRect();
        const origin = mirror.getBoundingClientRect();
        marker.style.left = `${box.left - origin.left}px`;
        marker.style.top = `${box.top - origin.top}px`;
        marker.style.height = `${box.height}px`;
        return;
      }
      passed += length;
    }
  }));

  const pick = (target: string) => {
    const current = mention();
    if (!current) return;
    const before = props.value.slice(0, current.start);
    const after = props.value.slice(caret()).replace(/^"/, '');
    const inserted = `${mentionText(target)}${/^\s/.test(after) ? '' : ' '}`;
    props.onInput(before + inserted + after);
    const next = before.length + inserted.length + (/^\s/.test(after) ? 1 : 0);
    queueMicrotask(() => {
      input.focus();
      input.setSelectionRange(next, next);
      readCaret();
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (open() && list?.handleKey(event)) return;
    if (event.key === 'Enter' && !event.shiftKey && props.onSubmit) {
      event.preventDefault();
      props.onSubmit();
    }
  };

  return (
    <div class={`creative-box type-body${props.class ? ` ${props.class}` : ''}`}>
      <div class="creative-box-stack">
        <textarea
          ref={element => {
            input = element;
            props.ref?.(element);
          }}
          class="creative-box-input"
          rows={1}
          value={props.value}
          aria-label={props.label}
          placeholder={props.placeholder}
          aria-activedescendant={open() ? list?.activeId() : undefined}
          onInput={event => {
            props.onInput(event.currentTarget.value);
            readCaret();
          }}
          onKeyDown={onKeyDown}
          onKeyUp={readCaret}
          onPointerUp={readCaret}
          onFocus={() => {
            setFocused(true);
            readCaret();
          }}
          onBlur={() => setFocused(false)}
        />
        <div
          ref={mirror}
          class="creative-box-mirror"
          data-text-mirror
          aria-hidden="true"
        >
          <For each={splitMentions(props.value)}>
            {part => <span classList={{ 'creative-mention': part.mention }}>{part.text}</span>}
          </For>
          {'\u200b'}
        </div>
        <span ref={marker} class="creative-box-marker" aria-hidden="true" />
      </div>
      <MentionList
        ref={api => {
          list = api;
        }}
        anchor={marker}
        open={open()}
        query={mention()?.query ?? ''}
        subjects={props.subjects ?? []}
        frameUrl={props.frameUrl}
        format={props.format}
        project={props.project}
        placement={props.placement}
        onPick={pick}
        onDismiss={() => setDismissedAt(props.value)}
      />
    </div>
  );
}
