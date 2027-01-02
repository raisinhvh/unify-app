/**
 * A change to the style that the agent suggests, in the little chat of a creative. Closed it only says what it is about;
 * opened it explains itself in plain words, with the exact lines one step further for whoever wants them.
 */
import { createMemo, createSignal, createUniqueId, For, Show, type JSX } from 'solid-js';
import type { StyleChange, StyleChangeFile } from '@engine/creatives/types';
import { Button, Icon } from '../../components';
import { Arrive, Collapse } from '../../motion';
import { answerStyleChange } from './state';

interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

const marks = { same: '', removed: '−', added: '+' };

function linesOf(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && !lines.at(-1)) lines.pop();
  return lines;
}

/** Lines that are the same at the start and the end only show where the change is. */
function diffLines(edit: StyleChangeFile['edits'][number]): DiffLine[] {
  const before = linesOf(edit.before);
  const after = linesOf(edit.after);
  const shared = Math.min(before.length, after.length);
  let start = 0;
  while (start < shared && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < shared - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;
  const as = (kind: DiffLine['kind'], lines: string[]): DiffLine[] => lines.map(text => ({ kind, text }));
  return [
    ...as('same', before.slice(0, start)),
    ...as('removed', before.slice(start, before.length - end)),
    ...as('added', after.slice(start, after.length - end)),
    ...as('same', before.slice(before.length - end)),
  ];
}

function DiffLineRow(props: { line: DiffLine }): JSX.Element {
  const content = () => (
    <>
      <span class="style-change-mark" aria-hidden="true">{marks[props.line.kind]}</span>
      {/* An empty line keeps its height. */}
      <span>{props.line.text || '​'}</span>
    </>
  );
  return (
    <Show when={props.line.kind !== 'same'} fallback={<div class="style-change-line">{content()}</div>}>
      <Show
        when={props.line.kind === 'added'}
        fallback={<del class="style-change-line removed">{content()}</del>}
      >
        <ins class="style-change-line added">{content()}</ins>
      </Show>
    </Show>
  );
}

function ChangedFile(props: { file: StyleChangeFile }): JSX.Element {
  return (
    <div>
      <p class="style-change-file-name">
        <span class="type-mono">{props.file.path}</span>
        <Show when={props.file.added}>
          <span class="type-label">New file</span>
        </Show>
      </p>
      <div class="style-change-diff type-mono">
        <For each={props.file.edits}>
          {edit => (
            <div>
              <For each={diffLines(edit)}>{line => <DiffLineRow line={line} />}</For>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

export interface StyleChangeCardProps {
  creativeId: string;
  change: StyleChange;
  /** The reader opened a part of it, so the chat can bring that into view. */
  onOpened?: (button: HTMLElement, card: HTMLElement) => void;
}

export function StyleChangeCard(props: StyleChangeCardProps): JSX.Element {
  let card!: HTMLElement;
  let head!: HTMLButtonElement;
  let actions: HTMLDivElement | undefined;
  const bodyId = createUniqueId();
  const filesId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [filesOpen, setFilesOpen] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const waiting = () => props.change.status === 'open';
  const label = createMemo(() => {
    switch (props.change.status) {
      case 'accepted':
        return `Added to ${props.change.styleName}`;
      case 'declined':
        return 'Declined';
      default:
        return `Suggested change to ${props.change.styleName}`;
    }
  });

  const toggle = (button: HTMLElement, isOpen: boolean, set: (open: boolean) => void) => {
    if (!isOpen) props.onOpened?.(button, card);
    set(!isOpen);
  };
  const answer = async (accept: boolean) => {
    if (sending() || !waiting()) return;
    const hadFocus = !!actions?.contains(document.activeElement);
    setSending(true);
    await answerStyleChange(props.creativeId, props.change.id, accept);
    setSending(false);
    // The buttons leave, so the keyboard goes on from the title.
    if (hadFocus && !waiting() && (document.activeElement === document.body || actions?.contains(document.activeElement))) {
      head.focus({ preventScroll: true });
    }
  };

  return (
    <section ref={card} class="style-change" data-status={props.change.status}>
      <button
        ref={head}
        type="button"
        class="style-change-head"
        aria-expanded={open()}
        aria-controls={bodyId}
        onClick={event => toggle(event.currentTarget, open(), setOpen)}
      >
        <span class="style-change-words">
          <Show when={label()} keyed>
            {text => <Arrive class="style-change-label type-label" title={text} fromY={3}>{text}</Arrive>}
          </Show>
          <span>{props.change.title}</span>
        </span>
        <Icon name="chevronRight" size={12} class="style-change-chevron" />
      </button>
      <div id={bodyId}>
        <Collapse open={open()}>
          <div class="style-change-body">
            <p class="style-change-description">{props.change.description}</p>
            <Show when={props.change.files.length}>
              <button
                type="button"
                class="style-change-more"
                aria-expanded={filesOpen()}
                aria-controls={filesId}
                onClick={event => toggle(event.currentTarget, filesOpen(), setFilesOpen)}
              >
                <Icon name="chevronRight" size={12} class="style-change-chevron" />
                <span>See what changed</span>
              </button>
              <div id={filesId}>
                <Collapse open={filesOpen()}>
                  <div class="style-change-files">
                    <For each={props.change.files}>{file => <ChangedFile file={file} />}</For>
                  </div>
                </Collapse>
              </div>
            </Show>
            <Collapse open={waiting()}>
              <div ref={actions} class="style-change-actions" aria-busy={sending()}>
                <Button variant="primary" disabled={sending() || !waiting()} onClick={() => void answer(true)}>Accept</Button>
                <Button variant="secondary" disabled={sending() || !waiting()} onClick={() => void answer(false)}>Decline</Button>
              </div>
            </Collapse>
          </div>
        </Collapse>
      </div>
    </section>
  );
}
