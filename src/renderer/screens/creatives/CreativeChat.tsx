/**
 * The little chat of a creative: what the user asked, what the agent says and asks, and its work in plain words. It
 * shows the same chat as the Chats screen would, without what only makes sense for code (chatRows.ts, activity.ts).
 */
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, untrack, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Icon, Loader, actionLoader, chatAction } from '../../components';
import { Arrive, Collapse, prefersReducedMotion } from '../../motion';
import type { SidebarToolEvent } from '../../protocol';
import { isChatLoading, requestChatHistory, viewState } from '../../store';
import { QuestionRow } from '../chats/QuestionRow';
import { ApprovalRow, AssistantMessage, MediaEntry } from '../chats/Timeline';
import { callWords, liveNow } from './activity';
import { chatRows, type ChatRow } from './chatRows';
import { isRunning, noteAnchors } from './state';
import { StyleChangeCard } from './StyleChangeCard';
import './creative-chat.css';

/** Rows drawn at the end; older ones come as the reader scrolls up. */
const mountedRows = 60;
const mountEarlierDistance = 300;
/** Further than this from the end it jumps instead of gliding. */
const glideDistance = 700;
/** A history that is there at once must not flash a loader. */
const loaderDelay = 150;
/** As long as it takes a suggested change to open. */
const openingTime = 700;
/** Space kept above what was opened. */
const openedMargin = 8;

interface Line {
  id: string;
  text: string;
  failed: boolean;
}

const lineOf = (event: SidebarToolEvent): Line => ({
  id: event.id,
  text: callWords(event).done,
  failed: event.state === 'error',
});

function WorkLine(props: { line: Line }): JSX.Element {
  return (
    <Arrive class="creative-chat-step" classList={{ failed: props.line.failed }} fromY={4}>
      <Icon name={props.line.failed ? 'close' : 'check'} size={12} />
      <span>
        {props.line.text}
        <Show when={props.line.failed}>
          <span class="creative-chat-failed">, did not work</span>
        </Show>
      </span>
    </Arrive>
  );
}

/** A stretch of work: every step of the creative, and the small things around them folded into one line. */
function Work(props: { tools: SidebarToolEvent[] }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const finished = createMemo(() => props.tools.filter(tool => tool.state !== 'running'));
  const linesById = createMemo(() => new Map(finished().map(tool => [tool.id, lineOf(tool)])));
  const idsOf = (step: boolean) => createMemo(() => (
    finished().filter(tool => !!callWords(tool).step === step).map(tool => tool.id)
  ), undefined, { equals: (before, after) => before.join() === after.join() });
  const steps = idsOf(true);
  const small = idsOf(false);

  const summary = () => {
    const count = small().length;
    if (steps().length) return count === 1 ? '1 small thing' : `${count} small things`;
    const newest = linesById().get(small().at(-1)!)?.text ?? '';
    return count > 1 ? `${newest} and ${count - 1} more` : newest;
  };

  return (
    <Show when={finished().length}>
      <div class="creative-chat-work">
        <For each={steps()}>
          {id => <Show when={linesById().get(id)}>{line => <WorkLine line={line()} />}</Show>}
        </For>
        <Show when={small().length}>
          <div>
            <button
              type="button"
              class="creative-chat-more"
              aria-expanded={open()}
              onClick={() => setOpen(!open())}
            >
              <Icon name="chevronRight" size={12} />
              <span class="creative-ellipsis">{summary()}</span>
            </button>
            <Collapse open={open()}>
              <div class="creative-chat-small">
                <For each={small()}>
                  {id => (
                    <p classList={{ failed: linesById().get(id)?.failed }}>
                      {linesById().get(id)?.text}
                      <Show when={linesById().get(id)?.failed}>
                        <span class="creative-chat-failed">, did not work</span>
                      </Show>
                    </p>
                  )}
                </For>
              </div>
            </Collapse>
          </div>
        </Show>
      </div>
    </Show>
  );
}

type OpenedHandler = (button: HTMLElement, card: HTMLElement) => void;

function Row(props: { creative: Creative; row: ChatRow; onOpened: OpenedHandler }): JSX.Element {
  const as = <Kind extends ChatRow['kind']>(kind: Kind) => (
    props.row.kind === kind ? props.row as Extract<ChatRow, { kind: Kind }> : undefined
  );
  return (
    <Switch>
      <Match when={as('user')}>
        {row => <div class="creative-chat-bubble">{row().text}</div>}
      </Match>
      <Match when={as('note')}>
        {row => (
          <div class="creative-chat-bubble">
            {row().note.text}
            <Show when={row().note.area}>
              <span class="creative-chat-tag type-label">About the marked area</span>
            </Show>
          </div>
        )}
      </Match>
      <Match when={as('line')}>
        {row => <p class="creative-chat-line type-label">{row().text}</p>}
      </Match>
      <Match when={as('assistant')}>
        {row => <AssistantMessage text={row().entry.text} />}
      </Match>
      <Match when={as('media')}>
        {row => <MediaEntry item={row().entry} />}
      </Match>
      <Match when={as('approval')}>
        {row => <ApprovalRow item={row().entry} />}
      </Match>
      <Match when={as('question')}>
        {row => <QuestionRow chatId={props.creative.chatId} item={row().entry} />}
      </Match>
      <Match when={as('work')}>
        {row => <Work tools={row().tools} />}
      </Match>
      <Match when={as('styleChange')}>
        {row => (
          <StyleChangeCard
            creativeId={props.creative.id}
            change={props.creative.styleChanges?.find(change => change.id === row().change.id) ?? row().change}
            onOpened={props.onOpened}
          />
        )}
      </Match>
      <Match when={as('steps')}>
        {row => (
          <div class="creative-chat-work">
            <For each={row().steps}>
              {step => <WorkLine line={{ id: step.id, text: step.label, failed: !!step.failed }} />}
            </For>
          </div>
        )}
      </Match>
    </Switch>
  );
}

export function CreativeChat(props: { creative: Creative }): JSX.Element {
  let scroller!: HTMLDivElement;
  let content!: HTMLDivElement;
  const chatId = () => props.creative.chatId;
  createEffect(() => requestChatHistory(chatId()));

  // Which rows there are, not their words: those are read by the rows, so streaming text only touches its own row.
  const structure = createMemo(() => {
    const entries = (viewState.timeline[chatId()] ?? []).map(entry => {
      void entry.id;
      if (entry.kind === 'message') void entry.role;
      return entry.kind === 'tool' ? entry.event : entry;
    });
    const notes = props.creative.notes.map(note => note.id);
    const steps = props.creative.steps.length;
    const styleChanges = props.creative.styleChanges?.map(change => change.id);
    return { entries, notes, steps, styleChanges };
  });
  const rows = createMemo(() => {
    structure();
    return untrack(() => chatRows(viewState.timeline[chatId()] ?? [], props.creative, noteAnchors));
  });
  const byId = createMemo(() => new Map(rows().map(row => [row.id, row])));
  const [mounted, setMounted] = createSignal(mountedRows);
  const ids = createMemo(() => rows().slice(-mounted()).map(row => row.id), undefined, {
    equals: (before, after) => before.length === after.length && before.every((id, index) => id === after[index]),
  });

  const loading = () => isChatLoading(chatId()) && !(viewState.timeline[chatId()]?.length);
  const [showLoader, setShowLoader] = createSignal(false);
  createEffect(() => {
    setShowLoader(false);
    if (!loading()) return;
    const timer = window.setTimeout(() => setShowLoader(true), loaderDelay);
    onCleanup(() => window.clearTimeout(timer));
  });
  const asking = () => (viewState.timeline[chatId()] ?? []).some(entry => (
    (entry.kind === 'question' || entry.kind === 'approval') && entry.status === 'pending'
  ));
  const live = () => (isRunning(props.creative) && !asking() ? liveNow(props.creative) : undefined);

  /* Staying at the end, until the reader scrolls up */
  let following = true;
  let settled = false;
  let lastTop = 0;
  const toEnd = () => {
    const distance = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    const glide = settled && distance < glideDistance && !prefersReducedMotion();
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: glide ? 'smooth' : 'auto' });
  };
  const isAtEnd = () => scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 32;

  // What the reader just opened comes into view as it grows, but never so far that its own beginning leaves.
  let opened: { button: HTMLElement; card: HTMLElement } | undefined;
  let openedTimer: number | undefined;
  const releaseOpened = () => {
    window.clearTimeout(openedTimer);
    if (!opened) return;
    opened = undefined;
    following = isAtEnd();
  };
  const onOpened: OpenedHandler = (button, card) => {
    window.clearTimeout(openedTimer);
    opened = { button, card };
    openedTimer = window.setTimeout(releaseOpened, openingTime);
  };
  const showOpened = ({ button, card }: { button: HTMLElement; card: HTMLElement }) => {
    const view = scroller.getBoundingClientRect();
    const hidden = card.getBoundingClientRect().bottom + openedMargin - view.bottom;
    const room = button.getBoundingClientRect().top - openedMargin - view.top;
    const distance = Math.min(hidden, room);
    if (distance > 0) scroller.scrollTop += distance;
  };
  onCleanup(() => window.clearTimeout(openedTimer));

  const onScroll = () => {
    const top = scroller.scrollTop;
    const atEnd = isAtEnd();
    if (atEnd) following = true;
    else if (top < lastTop - 1) following = false;
    lastTop = top;
    if (top < mountEarlierDistance && mounted() < rows().length) {
      const height = scroller.scrollHeight;
      setMounted(mounted() + mountedRows);
      scroller.scrollTop = top + scroller.scrollHeight - height;
      lastTop = scroller.scrollTop;
    }
  };
  onMount(() => {
    const observer = new ResizeObserver(() => {
      if (opened) showOpened(opened);
      else if (following) toEnd();
    });
    observer.observe(content);
    observer.observe(scroller);
    // What is there when it opens stands at its end; only what comes later glides.
    const timer = window.setTimeout(() => {
      settled = true;
    }, 400);
    onCleanup(() => {
      observer.disconnect();
      window.clearTimeout(timer);
    });
  });
  createEffect(on(() => props.creative.notes.length, () => {
    releaseOpened();
    following = true;
    queueMicrotask(toEnd);
  }, { defer: true }));

  return (
    <div
      ref={scroller}
      class="creative-chat type-body"
      data-chat-id={chatId()}
      role="log"
      tabindex="0"
      aria-label="Chat with the AI"
      onScroll={onScroll}
      onWheel={releaseOpened}
    >
      <div ref={content} class="creative-chat-rows">
        <For each={ids()}>
          {id => (
            <Show when={byId().get(id)}>
              {row => (
                <Arrive class="creative-chat-row" data-kind={row().kind}>
                  <Row creative={props.creative} row={row()} onOpened={onOpened} />
                </Arrive>
              )}
            </Show>
          )}
        </For>
        <Show when={showLoader()}>
          <p class="creative-chat-line type-label">Loading the chat</p>
        </Show>
        <Show when={!!live()}>
          <Arrive class="creative-chat-live" role="status">
            <Loader id={actionLoader[chatAction(chatId()) ?? 'thinking']} size={14} />
            <Show when={live()} keyed>
              {now => <Arrive class="creative-chat-live-text" title={now} fromY={3}>{now}</Arrive>}
            </Show>
          </Arrive>
        </Show>
      </div>
    </div>
  );
}
