/**
 * A chat's timeline (Figma 12 Chat pane 306:3030). Port of DSH renderFeed (media/sidebar.js ~922-1153):
 *
 *   - consecutive tool entries form one batch (subagent tools are skipped, diff entries are not shown here);
 *     a batch shows its latest call with a count and expands into every call, nested batch children included
 *   - edit calls are their own row with the change streaming in as a small diff (EditPreview), in subagent chats
 *     too; a running subagent's row shows the line its current edit is writing. With `chats.liveEditPreview` off
 *     edit calls are plain tool rows in the batch
 *   - user messages: bubble with attached images; an edit button while idle; editing posts editMessage
 *   - assistant messages: markdown
 *   - approvals and questions are flat rows on a guide line, resolved ones collapse to a summary
 *   - media, DSH notes, subagents (open one to read its own feed)
 *   - images a tool call gave the agent show as prints under it; a subagent's row grows a strip of the images it
 *     sent the main agent, minus any already shown in this chat (MediaLines)
 *   - internal tool rows say what the call really did (`internal`), and expand to the raw call
 *   - explorer runs are an inline "Explored" row, not a subagent (ExplorerRow)
 *   - agent → agent messages are quiet rows (AgentMessageRow); ones this chat's own agent sends or receives are "To X" / "From X" bubbles
 *
 * Rows are keyed by timeline id, so streaming text and state changes update in place instead of remounting.
 */
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, untrack, type Accessor, type JSX } from 'solid-js';
import { Button, Icon, Loader, actionLabel, actionLoader, toolAction, tooltip, type AgentAction, type IconName } from '../../components';
import { isImage, mediaKey, openMediaViewer, thumbSource, uniqueMedia, type MediaItem } from '../../components/media';
import { chatProject } from '../../shell/fileLinks';
import { imageDragProps } from '../../shell/imageDrag';
import { Collapse, Presence, createSpring, driveSpring, useSpring } from '../../motion';
import { popoutChatId, post } from '../../bridge';
import type {
  SidebarEditPreview,
  SidebarInternalTool,
  SidebarMedia,
  SidebarSubagent,
  SidebarSubagentTool,
  SidebarTimelineItem,
  SidebarToolEvent,
  SidebarToolProgress,
} from '../../protocol';
import { agentName, isChatLoading, isRunning, requestChatHistory, userImages, viewState } from '../../store';
import { feature } from '../../store/features';
import { openTodoBoard } from '../todo/state';
import { AppChatCard } from '../apps/AppChatCard';
import { AgentMessageRow } from './AgentMessageRow';
import { explorerProfile, openedSubagent as openedSubagentOf, openSubagent } from './subagentView';
import { promptSentEvent } from './Composer';
import { ExplorerRow } from './ExplorerRow';
import { EditRow, LiveEditDetail } from './EditPreview';
import { InternalIcon, internalLoader } from './internalTools';
import { SubagentStrip, ToolMediaLine } from './MediaLines';
import { AudioPlayer, VideoPlayer } from './MediaPlayers';
import { QuestionRow } from './QuestionRow';
import { TuningPanelCard } from './TuningPanelCard';
import { WorkflowCard } from './workflow/WorkflowCard';
import { BrowserCard } from './browser/BrowserCard';
import { browserOpenRequest } from './browser/browserStore';
import { handleMarkdownClick, handleMarkdownKeyDown, renderMarkdown } from './markdown';
import { feedItems, pairUserMedia, type AgentBubbleItem, type FeedItem, type FeedSource } from './feed';
import './timeline.css';

type ToolLike = Pick<SidebarToolEvent, 'title' | 'detail' | 'full' | 'kind'> & {
  id?: string;
  state: SidebarToolEvent['state'];
  internal?: SidebarInternalTool;
  media?: SidebarMedia[];
  progress?: SidebarToolProgress;
  waitingFor?: string;
};

const noMediaIds: ReadonlySet<string> = new Set();
/** A subagent's feed has no attachment media to pair with its bubbles. */
const noUserMedia: ReadonlyMap<string, MediaItem[]> = new Map();
/** Feed rows mounted at the bottom; older rows mount a window at a time as the reader scrolls up. */
const mountedRows = 40;
/** Distance (px) from the top of the scroller that mounts the previous window, at least this many viewports. */
const mountEarlierDistance = 800;
const mountEarlierViewports = 2.5;
/** Quiet time (ms) after the last scroll event of a touch swipe before its momentum counts as settled. */
const touchSettleDelay = 140;

function isExplorer(chatId: string, agentId: string): boolean {
  return viewState.subagents[chatId]?.[agentId]?.profile === explorerProfile;
}


/**
 * The engine appends the names of non-image attachments to the echoed text as a final `[Files: …]` line. Split it
 * off so the bubble can show real attachment chips (and so image names the media already covers do not repeat).
 */
function splitFilesMarker(text: string): { text: string; files: string[] } {
  const match = /(?:^|\n\n)\[Files: ([\s\S]*)\]\s*$/.exec(text);
  if (!match) return { text, files: [] };
  const files = match[1].split(/,\s+/).map(name => name.trim()).filter(Boolean);
  if (!files.length) return { text, files: [] };
  return { text: text.slice(0, match.index).trimEnd(), files };
}

/* Tool rows */

function toolGlyph(tool: ToolLike): IconName {
  if (tool.state === 'error') return 'close';
  if (tool.state === 'cancelled') return 'stop';
  if (tool.kind === 'search') return 'search';
  return 'check';
}

/** The call this one is queued behind, while it has not started yet. */
function queuedBehind(tool: ToolLike): string | undefined {
  return tool.state === 'running' && tool.waitingFor ? tool.waitingFor : undefined;
}

/** The call as the agent made it (shown on hover, and when an internal row is opened). */
function rawCall(tool: ToolLike): string {
  return tool.full || tool.title + (tool.detail ? ` ${tool.detail}` : '');
}

function ToolGlyph(props: { tool: ToolLike }): JSX.Element {
  const internal = () => props.tool.internal;
  return (
    <span class="tool-glyph">
      <Switch fallback={<Icon name={toolGlyph(props.tool)} size={12} />}>
        <Match when={queuedBehind(props.tool)}>
          <Icon name="clock" size={12} />
        </Match>
        <Match when={props.tool.state === 'running'}>
          <Loader
            id={internal() ? internalLoader[internal()!.kind] : actionLoader[toolAction(props.tool)]}
            size={12}
          />
        </Match>
        <Match when={props.tool.state === 'complete' && internal()}>
          {current => <InternalIcon kind={current().kind} />}
        </Match>
      </Switch>
    </span>
  );
}

/* Progress on running tool rows */

/**
 * Where each call's bar was (by tool id). A row remounts on every tool event, so the bar starts from here and springs
 * on, instead of restarting from zero; an entry is dropped once the bar has faded out.
 */
const progressMemory = new Map<string, number>();

/** The share of `expectedMs` a call has reached: eases towards 95%, about 90% at expectedMs, never 100%. */
function expectedFraction(progress: SidebarToolProgress, now: number): number {
  const elapsed = Math.max(0, now - progress.startedAt);
  return 0.95 * (1 - Math.exp((-3 * elapsed) / Math.max(1, progress.expectedMs ?? 1)));
}

/** The label beside the bar: the engine's own text, else the percentage, else the time left from expectedMs. */
function progressLabel(progress: SidebarToolProgress, now: number): string {
  if (progress.label) return progress.label;
  if (progress.fraction !== undefined) return `${Math.round(progress.fraction * 100)}%`;
  // First run of this command: no history to estimate from, so count up instead.
  if (!progress.expectedMs) return `${Math.floor(Math.max(0, now - progress.startedAt) / 1000)}s`;
  const remaining = (progress.expectedMs ?? 0) - (now - progress.startedAt);
  if (remaining <= 0) return 'Longer than usual';
  return `~${Math.ceil(remaining / 1000)}s left`;
}

/**
 * The 2px bar along the bottom edge of a tool row, with a muted label after the row's text (the row keeps its height).
 * A known fraction drives the bar with a spring; with only expectedMs the bar creeps on its own, animated by a
 * requestAnimationFrame loop that runs only while the call is running and the row is on screen. When the call
 * completes the bar fills to 100% and fades out; on error or cancel it fades out in its own tone.
 */
function ToolProgress(props: {
  id?: string;
  state: () => ToolLike['state'];
  progress: () => SidebarToolProgress | undefined;
}): JSX.Element {
  let bar!: HTMLSpanElement;
  const [now, setNow] = createSignal(Date.now());
  const [onScreen, setOnScreen] = createSignal(true);
  const [fill, setFill] = createSignal(0);
  const running = () => props.state() === 'running';
  const creeping = () => running() && !!props.progress() && props.progress()!.fraction === undefined;

  const startValue = (props.id !== undefined && progressMemory.get(props.id)) || 0;
  let high = startValue;
  // Never moves back: a fresh estimate or fraction below the bar's current place is ignored.
  const target = (): number => {
    if (props.state() === 'complete') {
      high = 1;
      return 1;
    }
    const progress = props.progress();
    if (running() && progress) {
      const value = progress.fraction ?? (progress.expectedMs ? expectedFraction(progress, now()) : 0);
      high = Math.max(high, Math.min(1, value));
    }
    return high;
  };

  const width = useSpring(startValue, 'panel');
  const stopFill = width.onChange(value => setFill(value));
  onCleanup(stopFill);
  createEffect(() => {
    const value = target();
    if (props.id !== undefined) progressMemory.set(props.id, high);
    driveSpring(width, value);
  });

  createEffect(() => {
    if (!creeping() || !onScreen()) return;
    let frame = 0;
    const step = () => {
      setNow(Date.now());
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    onCleanup(() => cancelAnimationFrame(frame));
  });

  onMount(() => {
    const observer = new IntersectionObserver(entries => setOnScreen(entries.some(entry => entry.isIntersecting)));
    observer.observe(bar);
    onCleanup(() => observer.disconnect());
  });

  const faded = () => props.state() !== 'running' && (props.state() !== 'complete' || fill() >= 0.995);
  const opacity = createSpring(() => (faded() ? 0 : 1), 'control', { fadeOnly: true });
  createEffect(on(faded, isFaded => {
    if (isFaded && props.id !== undefined) progressMemory.delete(props.id);
  }));

  return (
    <>
      <Show when={running() && props.progress()}>
        {current => <span class="tool-progress-label">{progressLabel(current(), now())}</span>}
      </Show>
      <span
        ref={bar}
        class="tool-progress"
        classList={{
          'tool-progress-error': props.state() === 'error',
          'tool-progress-cancelled': props.state() === 'cancelled',
          'tool-progress-indeterminate': creeping() && !props.progress()!.expectedMs,
        }}
        style={{ opacity: String(Math.max(0, Math.min(1, opacity()))) }}
        role="progressbar"
        aria-label="Progress of this call"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fill() * 100)}
      >
        <span class="tool-progress-fill" style={{ transform: `scaleX(${fill()})` }} />
      </span>
    </>
  );
}

/** One call on one line. An internal call shows what it really did; the raw call stays in the tooltip. */
export function ToolRow(props: { tool: ToolLike; class?: string; trailing?: JSX.Element }): JSX.Element {
  const title = () => props.tool.internal?.label ?? props.tool.title;
  const detail = () => (props.tool.internal ? props.tool.internal.detail : props.tool.detail);
  // A row that remounts after its call ended still shows the bar it had, so it can fill and fade out.
  const hasBar = () => !queuedBehind(props.tool) && (!!props.tool.progress || (props.tool.id !== undefined && progressMemory.has(props.tool.id)));
  return (
    <div
      class={props.class ? `tool-row ${props.class}` : 'tool-row'}
      classList={{
        [`tool-${props.tool.state}`]: true,
        'tool-internal': !!props.tool.internal,
      }}
      ref={element => tooltip(element, () => <span class="type-mono tool-tip">{rawCall(props.tool)}</span>, { placement: 'top-start', delay: 600 })}
    >
      <ToolGlyph tool={props.tool} />
      <span class="tool-row-title">{title()}</span>
      <Show when={detail()}>
        {text => <span class="tool-row-detail">{text().replace(/\s+/g, ' ')}</span>}
      </Show>
      <Show when={queuedBehind(props.tool)}>
        {name => <span class="tool-progress-label">Queued behind {name()}</span>}
      </Show>
      <Show when={hasBar()}>
        <ToolProgress
          id={props.tool.id}
          state={() => props.tool.state}
          progress={() => props.tool.progress}
        />
      </Show>
      {props.trailing}
    </div>
  );
}

/** A tool row in a feed or list. An internal call opens to the raw call underneath, on a guide line. */
function ToolEntry(props: { tool: ToolLike; class?: string }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  return (
    <Show
      when={props.tool.internal}
      fallback={
        <ToolRow
          tool={props.tool}
          class={props.class}
        />
      }
    >
      <div class="tool-entry">
        <button
          type="button"
          class="tool-row-button"
          aria-expanded={open()}
          aria-label={open() ? 'Hide the raw call' : 'Show the raw call'}
          onClick={() => setOpen(!open())}
        >
          <ToolRow
            tool={props.tool}
            class={props.class}
            trailing={
              <Icon
                name="chevronRight"
                size={12}
                class="tool-batch-chevron"
                style={{ rotate: open() ? '90deg' : '0deg' }}
              />
            }
          />
        </button>
        <Collapse open={open()}>
          <div class="tool-raw-slot">
            <pre class="tool-raw type-mono">{rawCall(props.tool)}</pre>
          </div>
        </Collapse>
      </div>
    </Show>
  );
}

/** Images the calls gave the agent, once per image, when `chats.toolImages` is on. */
function toolMedia(tools: ToolLike[]): MediaItem[] {
  if (!feature('chats.toolImages')) {
    return [];
  }
  return uniqueMedia(tools.flatMap(tool => tool.media ?? []));
}

function childKind(child: { title: string; kind?: SidebarToolEvent['kind'] }): SidebarToolEvent['kind'] {
  if (child.kind) return child.kind;
  if (/search/i.test(child.title)) return 'search';
  if (/read|list|summar|history/i.test(child.title)) return 'read';
  return 'other';
}

function ToolList(props: { tools: SidebarToolEvent[] }): JSX.Element {
  return (
    <div class="tool-list">
      <For each={props.tools}>
        {tool => (
          <>
            <ToolEntry tool={tool} />
            <Show when={tool.children?.length}>
              <div class="tool-children">
                <For each={tool.children}>
                  {child => (
                    <ToolEntry
                      tool={{ ...child, kind: childKind(child) }}
                      class="tool-child"
                    />
                  )}
                </For>
              </div>
            </Show>
          </>
        )}
      </For>
    </div>
  );
}

function ToolBatch(props: { item: Extract<FeedItem, { kind: 'toolbatch' }> }): JSX.Element {
  const [expanded, setExpanded] = createSignal(false);
  const last = () => props.item.tools[props.item.tools.length - 1];
  const single = () => props.item.tools.length === 1 && !last().children?.length;
  // The prints sit under the batch (not under each call), so they stay put when the batch opens or closes.
  const media = createMemo(() => toolMedia(props.item.tools));
  // A batch call counts as its children, so "Batch · 2 calls" never shows a count of 1.
  const callCount = () => props.item.tools.reduce((total, tool) => total + (tool.children?.length || 1), 0);
  return (
    <div class="feed-entry tool-batch">
      <Show when={!single()} fallback={<ToolEntry tool={last()} />}>
        <button
          type="button"
          class="tool-batch-head"
          aria-expanded={expanded()}
          aria-label={expanded() ? 'Collapse tool calls' : 'Expand tool calls'}
          onClick={() => setExpanded(!expanded())}
        >
          <Show when={!expanded()} fallback={<span class="tool-row-title">{callCount()} tool calls</span>}>
            <ToolRow tool={last()} class="tool-ticker" />
          </Show>
          <span class="tool-count">{callCount()}</span>
          <Icon name="chevronRight" size={12} class="tool-batch-chevron" style={{ rotate: expanded() ? '90deg' : '0deg' }} />
        </button>
        <Collapse open={expanded()}>
          <ToolList tools={props.item.tools} />
        </Collapse>
      </Show>
      <Show when={media().length}>
        <ToolMediaLine media={media()} />
      </Show>
    </div>
  );
}

/* Messages */

function UserMessage(props: {
  chatId: string;
  item: Extract<FeedItem, { kind: 'message' }>;
  media: MediaItem[];
  /** In a subagent's feed: its prompt and the messages sent to it are not the user's turns, so they cannot be edited. */
  readOnly?: boolean;
}): JSX.Element {
  const [editing, setEditing] = createSignal(false);
  let editor: HTMLTextAreaElement | undefined;
  const thumbs = new Map<string, HTMLElement>();
  const legacyImages = (): MediaItem[] =>
    (userImages()[props.item.id] || [])
      .filter(image => image.mimeType.startsWith('image/'))
      .map(image => ({ name: image.name, mimeType: image.mimeType, file: `data:${image.mimeType};base64,${image.data}` }));
  // Backend media wins when it is there; the store's sent-image copy keeps older engines working before it arrives.
  const images = createMemo((): MediaItem[] => {
    const received = props.media.filter(isImage);
    return uniqueMedia(received.length ? received : legacyImages());
  });
  const parts = createMemo(() => {
    const parsed = splitFilesMarker(props.item.text);
    const imageNames = new Set(images().map(image => image.name));
    return { text: parsed.text, files: parsed.files.filter(name => !imageNames.has(name)) };
  });
  const openImage = (image: MediaItem) => {
    const items = images();
    const index = items.findIndex(item => mediaKey(item) === mediaKey(image));
    openMediaViewer({ items, index: Math.max(0, index), origin: at => thumbs.get(mediaKey(items[at])) });
  };
  const save = () => {
    const text = editor?.value.trim();
    if (text) {
      // Keep non-image attachment names when editing; the engine only re-adds them on a fresh send.
      const files = parts().files;
      post({
        type: 'editMessage',
        sessionId: props.chatId,
        entryId: props.item.id,
        text: files.length ? `${text}\n\n[Files: ${files.join(', ')}]` : text,
        chatId: props.chatId,
      });
    }
    setEditing(false);
  };
  return (
    <div class="feed-entry bubble user" classList={{ editing: editing() }}>
      <Show
        when={!editing()}
        fallback={
          <div class="message-editor">
            <textarea
              ref={element => {
                editor = element;
                queueMicrotask(() => element.focus());
              }}
              aria-label="Edit message"
              value={parts().text}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  save();
                }
                if (event.key === 'Escape') setEditing(false);
              }}
            />
            <div class="message-edit-actions">
              <Button variant="text" onClick={() => setEditing(false)}>Cancel</Button>
              <Button variant="primary" onClick={save}>Save</Button>
            </div>
          </div>
        }
      >
        <Show when={feature('chats.imagesInBubble') && images().length}>
          <div class="bubble-images">
            <For each={images()}>
              {image => (
                <button
                  type="button"
                  class="bubble-image"
                  title={image.name}
                  aria-label={`View ${image.name}`}
                  ref={element => thumbs.set(mediaKey(image), element)}
                  onClick={() => openImage(image)}
                >
                  <img src={thumbSource(image)} alt="" {...imageDragProps(() => image.file, () => image.name)} />
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={parts().text}>
          <div class="message-content">{parts().text}</div>
        </Show>
        <Show when={parts().files.length}>
          <div class="bubble-files">
            <For each={parts().files}>
              {name => (
                <span class="bubble-file" title={name}>
                  <Icon name="file" size={12} />
                  <span class="bubble-file-name">{name}</span>
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={!props.readOnly}>
          <div class="message-actions">
            <Show when={!isRunning(props.chatId)}>
              <button type="button" class="message-action" aria-label="Edit message" title="Edit" onClick={() => setEditing(true)}>
                <Icon name="edit" size={12} />
              </button>
            </Show>
            <button
              type="button"
              class="message-action"
              aria-label="Fork into a new chat from here"
              title="Fork into a new chat"
              onClick={() => post({ type: 'forkChat', sessionId: props.chatId, entryId: props.item.id, chatId: props.chatId })}
            >
              <Icon name="branch" size={12} />
            </button>
          </div>
        </Show>
      </Show>
    </div>
  );
}

/**
 * Puts rendered markdown into `container`, keeping every leading top-level block that is unchanged. A streamed reply
 * only ever changes its last block or two, so replacing the whole innerHTML each frame rebuilt (and re-laid out) the
 * entire message per frame, and dropped any selection the reader had made in it.
 */
function patchBlocks(container: HTMLElement, html: string): void {
  const template = document.createElement('template');
  template.innerHTML = html;
  const next = [...template.content.childNodes];
  const current = [...container.childNodes];
  let same = 0;
  while (same < next.length && same < current.length && current[same].isEqualNode(next[same])) same += 1;
  for (let index = current.length - 1; index >= same; index -= 1) current[index].remove();
  for (let index = same; index < next.length; index += 1) container.appendChild(next[index]);
}

export function AssistantMessage(props: { text: string }): JSX.Element {
  // Streaming text grows by a small chunk per engine message; re-parsing the whole message for each chunk adds up.
  // Render at most once per frame, always from the latest text.
  // A slow timer backs the frame up: hidden windows and headless screenshots get no animation frames.
  let root!: HTMLDivElement;
  let frame = 0;
  let fallback = 0;
  const render = () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(fallback);
    frame = 0;
    fallback = 0;
    patchBlocks(root, renderMarkdown(untrack(() => props.text)));
  };
  createEffect(on(() => props.text, () => {
    if (frame) return;
    frame = requestAnimationFrame(render);
    fallback = window.setTimeout(render, 100);
  }, { defer: true }));
  onCleanup(() => {
    cancelAnimationFrame(frame);
    window.clearTimeout(fallback);
  });
  return (
    <div
      ref={element => {
        root = element;
        patchBlocks(element, renderMarkdown(untrack(() => props.text)));
      }}
      class="feed-entry assistant markdown"
      onClick={handleMarkdownClick}
      onKeyDown={handleMarkdownKeyDown}
    />
  );
}

/* Approvals */

export function ApprovalRow(props: { item: Extract<FeedItem, { kind: 'approval' }> }): JSX.Element {
  const id = () => props.item.id.slice('approval:'.length);
  const pending = () => props.item.status === 'pending';
  return (
    <div class="feed-entry interrupt-row approval-row" classList={{ [`approval-${props.item.status}`]: true }}>
      <div class="interrupt-title">
        <Switch>
          <Match when={pending()}>
            <Loader id="knock" size={12} />
          </Match>
          <Match when={props.item.status === 'allowed'}>
            <Icon name="check" size={12} />
          </Match>
          <Match when={props.item.status === 'rejected'}>
            <Icon name="close" size={12} />
          </Match>
        </Switch>
        <span>{pending() ? props.item.title : props.item.status === 'allowed' ? 'Allowed' : 'Rejected'}</span>
      </div>
      <pre class="approval-detail type-mono">{props.item.detail}</pre>
      <Collapse open={pending()}>
        <div class="interrupt-actions">
          <Button variant="primary" onClick={() => post({ type: 'approvalResponse', id: id(), allow: true })}>Allow</Button>
          <Show when={props.item.canAlwaysAllow}>
            <Button
              variant="text"
              onClick={() => post({ type: 'approvalResponse', id: id(), allow: true, always: true })}
            >
              Always allow
            </Button>
          </Show>
          <Button variant="secondary" onClick={() => post({ type: 'approvalResponse', id: id(), allow: false })}>Deny</Button>
        </div>
      </Collapse>
    </div>
  );
}

/* Media, notes, subagents */

function mediaKind(media: MediaItem): 'audio' | 'video' | 'other' {
  if (media.mimeType.startsWith('audio/')) return 'audio';
  if (media.mimeType.startsWith('video/')) return 'video';
  return 'other';
}

/** Sound and video play in place; the file name under the player opens the file with the OS. */
function MediaPlayer(props: { media: MediaItem; onOpen: () => void }): JSX.Element {
  return (
    <div class="media-player">
      <Show when={mediaKind(props.media) === 'audio'} fallback={<VideoPlayer media={props.media} />}>
        <AudioPlayer media={props.media} />
      </Show>
      <button
        type="button"
        class="media-player-name"
        title={props.media.name}
        onClick={() => props.onOpen()}
      >
        {props.media.name}
      </button>
    </div>
  );
}

/** Images open the full viewer from where they sit, sound and video play in place; other files open with the OS. */
export function MediaEntry(props: { item: Extract<FeedItem, { kind: 'media' }>; sender?: string }): JSX.Element {
  const thumbs = new Map<string, HTMLElement>();
  const open = (media: MediaItem) => {
    if (!isImage(media)) {
      post({ type: 'openMedia', file: media.file });
      return;
    }
    const images = props.item.items.filter(isImage);
    openMediaViewer({
      items: images,
      index: images.indexOf(media),
      sender: props.sender,
      origin: index => thumbs.get(mediaKey(images[index])),
    });
  };
  return (
    <div class="feed-entry assistant media-entry" classList={{ generated: !!props.item.generated }}>
      <Show when={props.item.caption}>
        <div
          class="markdown"
          innerHTML={renderMarkdown(props.item.caption!)}
          onClick={handleMarkdownClick}
          onKeyDown={handleMarkdownKeyDown}
        />
      </Show>
      <div class="media-items">
        <Show
          when={!props.item.status}
          fallback={
            <div class="media-status" classList={{ failed: props.item.status === 'failed', sound: !!props.item.sound }}>
              <Show
                when={props.item.status === 'pending'}
                fallback={<span class="type-caption">{props.item.sound ? 'Could not make the sound' : 'Could not make the image'}</span>}
              >
                <Loader id={props.item.sound ? actionLoader.sounding : actionLoader.imaging} size={16} />
              </Show>
            </div>
          }
        >
          <For each={props.item.items}>
            {media => (
              <Show when={mediaKind(media) === 'other'} fallback={<MediaPlayer media={media} onOpen={() => open(media)} />}>
                <Presence when>
                  <button
                    type="button"
                    class="media-thumb"
                    title={media.name}
                    ref={element => thumbs.set(mediaKey(media), element)}
                    onClick={() => open(media)}
                  >
                    <Show when={isImage(media)} fallback={<span class="media-file"><Icon name="file" size={14} />{media.name}</span>}>
                      <img
                        src={props.item.generated ? thumbSource(media) : media.file}
                        alt={media.name}
                        {...imageDragProps(() => media.file, () => media.name)}
                      />
                    </Show>
                  </button>
                </Presence>
              </Show>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}

/**
 * A quiet line in the feed. One about the To-do board (`todo:` id) opens that pane on the chat's project, except
 * in a pop-out window, which has no panes, or while the board is turned off.
 */
function NoteEntry(props: { chatId: string; item: Extract<FeedItem, { kind: 'note' }> }): JSX.Element {
  const opensTodo = () => props.item.id.startsWith('todo:') && !popoutChatId() && feature('features.todo');
  return (
    <Show
      when={opensTodo()}
      fallback={<div class="feed-entry feed-note type-caption">{props.item.text}</div>}
    >
      <div class="feed-entry feed-note type-caption">
        <button
          type="button"
          class="feed-note-link"
          title="Open the To-do list"
          onClick={() => openTodoBoard(chatProject(props.chatId)?.path)}
        >
          <Icon name="checklist" size={12} />
          <span>{props.item.text}</span>
        </button>
      </div>
    </Show>
  );
}

function subagentDetail(agent: SidebarSubagent): string {
  if (agent.state === 'running') return 'Working…';
  if (agent.state === 'error') return 'Failed';
  if (agent.state === 'cancelled') return 'Cancelled';
  return agent.messages.length ? 'View subagent chat' : 'Completed';
}

function SubagentEntry(props: {
  chatId: string;
  agentId: string;
  parentMedia: Accessor<ReadonlySet<string>>;
  onOpen: (agentId: string) => void;
}): JSX.Element {
  const agent = () => viewState.subagents[props.chatId]?.[props.agentId];
  return (
    <Show when={agent()}>
      {current => (
        <Show
          when={current().profile !== explorerProfile}
          fallback={<ExplorerRow agent={current()} />}
        >
          <SubagentRow
            agent={current()}
            parentMedia={props.parentMedia}
            onOpen={() => props.onOpen(props.agentId)}
          />
        </Show>
      )}
    </Show>
  );
}

/**
 * A subagent in the parent chat. With `chats.subagentImageStrip` on, it grows a strip of the images it sent the
 * main agent (as they arrive), leaving out any this chat already shows inline.
 */
function SubagentRow(props: {
  agent: SidebarSubagent;
  parentMedia: Accessor<ReadonlySet<string>>;
  onOpen: () => void;
}): JSX.Element {
  const strip = createMemo(() => {
    if (!feature('chats.subagentImageStrip')) {
      return [];
    }
    return uniqueMedia(props.agent.sentToParent ?? [], props.parentMedia());
  });
  const liveEdit = createMemo(() => (feature('chats.liveEditPreview') ? subagentLiveEdit(props.agent) : undefined));
  return (
    <div class="feed-entry subagent-entry">
      <button type="button" class="subagent-row" onClick={() => props.onOpen()}>
        <span class="tool-glyph">
          <Switch fallback={<Icon name="check" size={12} />}>
            <Match when={props.agent.state === 'running'}>
              <Loader id={actionLoader[props.agent.delegated ? 'delegating' : 'spawning']} size={12} />
            </Match>
            <Match when={props.agent.state === 'error'}>
              <Icon name="close" size={12} />
            </Match>
            <Match when={props.agent.state === 'cancelled'}>
              <Icon name="stop" size={12} />
            </Match>
          </Switch>
        </span>
        <span class="subagent-title">{subagentLabel(props.agent)}</span>
        <LiveEditDetail
          edit={liveEdit()}
          text={subagentDetail(props.agent)}
        />
        <Icon name="chevronRight" size={12} />
      </button>
      <Collapse open={strip().length > 0}>
        <SubagentStrip
          media={strip()}
          sender={props.agent.title}
        />
      </Collapse>
    </div>
  );
}

type SubagentMessage = SidebarSubagent['messages'][number];

/** What a running subagent is doing, for the status row under its feed: its latest call while that runs, else thinking. */
function subagentAction(agent: SidebarSubagent): AgentAction | undefined {
  if (agent.state !== 'running') return undefined;
  const last = agent.messages[agent.messages.length - 1];
  if (last?.role === 'tool' && last.tool && subagentToolState(agent, last.tool) === 'running') return toolAction(last.tool);
  return 'thinking';
}

/** The edit a running subagent is making right now: its latest tool call, while that call is an edit still running. */
function subagentLiveEdit(agent: SidebarSubagent): SidebarEditPreview | undefined {
  if (agent.state !== 'running') return undefined;
  for (let index = agent.messages.length - 1; index >= 0; index -= 1) {
    const message = agent.messages[index];
    if (message.role !== 'tool' || !message.tool) continue;
    const edit = message.tool.edit;
    if (!edit) return undefined;
    return message.tool.state === 'running' || (message.tool.state === undefined && edit.streaming) ? edit : undefined;
  }
  return undefined;
}

/**
 * A subagent tool call's state. Rows saved before the engine sent a state for every call have none: those read as
 * complete (a streaming edit as running). A call still "running" when the agent stopped did not finish.
 */
function subagentToolState(agent: SidebarSubagent, tool: SidebarSubagentTool): SidebarToolEvent['state'] {
  const state = tool.state ?? (tool.edit?.streaming ? 'running' : 'complete');
  if (state !== 'running' || agent.state === 'running') return state;
  return agent.state === 'cancelled' || agent.state === 'error' ? 'cancelled' : 'complete';
}

/* A subagent's messages as feed entries */

/**
 * The entries are cached per store object, and text that streams in is read through getters, so the entry list keeps
 * its objects while the agent writes: rows stay mounted (no replayed entry animations) and an unchanged run of tool
 * calls keeps its batch. The store replaces a call's `tool` (and a row's `media`) when it changes, so a new object
 * there means a new entry; a message's `workflow` is reconciled in place, so its card keeps its state.
 */
const subagentMessageEntries = new WeakMap<SubagentMessage, FeedSource>();
const subagentToolEntries = new WeakMap<SidebarSubagentTool, { state: SidebarToolEvent['state']; entry: FeedSource }>();
const subagentMediaEntries = new WeakMap<SidebarMedia[], FeedSource>();
const subagentPromptEntries = new WeakMap<SidebarSubagent, FeedSource>();

/** The cached entry for a message, rebuilt only when the message now shows as another kind of row. */
function subagentMessageEntry(message: SubagentMessage, kind: FeedSource['kind'], build: () => FeedSource): FeedSource {
  const cached = subagentMessageEntries.get(message);
  if (cached?.kind === kind) return cached;
  const entry = build();
  subagentMessageEntries.set(message, entry);
  return entry;
}

/** A tool call as the main feed's tool entry. Its id is scoped to the agent, as progress and edit rows key by it. */
function subagentToolEntry(agent: SidebarSubagent, message: SubagentMessage, tool: SidebarSubagentTool): FeedSource {
  const state = subagentToolState(agent, tool);
  const cached = subagentToolEntries.get(tool);
  if (cached?.state === state) return cached.entry;
  const event: SidebarToolEvent = { ...tool, id: `${agent.id}:${message.id}`, state };
  const entry: FeedSource = { id: message.id, kind: 'tool', event };
  subagentToolEntries.set(tool, { state, entry });
  return entry;
}

/** A message's images as an inline media entry (send_media and the like), captioned by its text when `caption`. */
function subagentMediaEntry(message: SubagentMessage, media: SidebarMedia[], caption: boolean): FeedSource {
  const cached = subagentMediaEntries.get(media);
  if (cached) return cached;
  const entry: FeedSource = {
    id: `media:${message.id}`,
    kind: 'media',
    items: media,
    get caption() {
      return caption && message.text ? message.text : undefined;
    },
  };
  subagentMediaEntries.set(media, entry);
  return entry;
}

function subagentPromptEntry(agent: SidebarSubagent): FeedSource {
  let entry = subagentPromptEntries.get(agent);
  if (!entry) {
    entry = {
      id: `prompt:${agent.id}`,
      kind: 'message',
      role: 'user',
      get text() {
        return agent.prompt ?? '';
      },
    };
    subagentPromptEntries.set(agent, entry);
  }
  return entry;
}

/** An agent → agent bubble for a message the subagent sent (`to`) or got from another agent (`from`). */
function subagentBubbleEntry(message: SubagentMessage, direction: AgentBubbleItem['direction'], name: string): FeedSource {
  return subagentMessageEntry(message, 'agentBubble', () => ({
    id: message.id,
    kind: 'agentBubble',
    direction,
    name,
    get text() {
      return message.text;
    },
  }));
}

/** A plain message row (a reply, or a message the parent sent), with its text read live. */
function subagentTextEntry(message: SubagentMessage, role: 'user' | 'assistant'): FeedSource {
  return subagentMessageEntry(message, 'message', () => ({
    id: message.id,
    kind: 'message',
    role,
    get text() {
      return message.text;
    },
  }));
}

/**
 * A subagent's messages as the main timeline's entries, so its feed goes through the same rows: tool batches, edit
 * rows, media, notes, workflow cards and markdown replies. Agent → agent messages become bubbles.
 */
function subagentTimeline(agent: SidebarSubagent): FeedSource[] {
  const entries: FeedSource[] = [];
  if (agent.prompt) entries.push(subagentPromptEntry(agent));
  for (const message of agent.messages) {
    if (message.to) {
      entries.push(subagentBubbleEntry(message, 'to', message.to));
    } else if (message.role === 'user' && message.from) {
      entries.push(subagentBubbleEntry(message, 'from', message.from));
    } else if (message.role === 'user') {
      entries.push(subagentTextEntry(message, 'user'));
    } else if (message.role === 'tool' && message.tool) {
      entries.push(subagentToolEntry(agent, message, message.tool));
      // Media the call itself sent (send_media) stays its own entry, as the main agent's does.
      if (message.media?.length) entries.push(subagentMediaEntry(message, message.media, false));
    } else if (message.workflow) {
      entries.push(subagentMessageEntry(message, 'workflow', () => ({
        id: message.id,
        kind: 'workflow',
        get run() {
          return message.workflow!;
        },
      })));
    } else if (message.media?.length) {
      entries.push(subagentMediaEntry(message, message.media, true));
    } else if (message.role === 'tool') {
      // A note from Unify (compaction, account switch).
      if (message.text) {
        entries.push(subagentMessageEntry(message, 'note', () => ({
          id: message.id,
          kind: 'note',
          get text() {
            return message.text;
          },
        })));
      }
    } else {
      entries.push(subagentTextEntry(message, 'assistant'));
    }
  }
  return entries;
}

/**
 * What a subagent's row and feed bar call it: the model only. Its messaging name and profile are shown only by the
 * pane's paper icon tooltip (AgentNameTag). Subagents without a recorded model fall back to the profile title.
 */
/** The subagent's profile name ("Opus (Low)"), never the model behind it. */
function subagentLabel(agent: SidebarSubagent): string {
  return agent.title;
}

/** The static bar above the timeline scroller while a subagent's feed is open. Lives outside the scroller so it never scrolls. */
function SubagentBar(props: { agent: SidebarSubagent; onBack: () => void }): JSX.Element {
  return (
    <div class="subagent-bar">
      <button type="button" class="subagent-back" onClick={() => props.onBack()}>
        <Icon name="chevronRight" size={12} style={{ rotate: '180deg' }} />
        <span class="type-label">{subagentLabel(props.agent)}</span>
      </button>
    </div>
  );
}

/**
 * An agent → agent message the shown agent sent ("To X", on the left like its replies) or received ("From X",
 * on the right like a user message).
 */
function AgentBubble(props: { direction: 'to' | 'from'; name: string; text: string }): JSX.Element {
  return (
    <div
      class="feed-entry bubble"
      classList={{
        user: props.direction === 'from',
        outgoing: props.direction === 'to',
      }}
    >
      <div class="bubble-from type-caption">
        {props.direction === 'to' ? 'To' : 'From'} <span class="agent-name">{props.name}</span>
      </div>
      <div class="message-content">{props.text}</div>
    </div>
  );
}

/** The line under a running subagent's feed saying what it is doing (a subagent has no composer status of its own). */
function SubagentStatus(props: { agent: SidebarSubagent }): JSX.Element {
  const action = () => subagentAction(props.agent);
  return (
    <Presence when={action() !== undefined} from={0.96}>
      <div class="feed-entry subagent-status type-caption" role="status">
        <Loader id={actionLoader[action() ?? 'thinking']} size={12} />
        <span class="subagent-status-label">{actionLabel[action() ?? 'thinking']}</span>
      </div>
    </Presence>
  );
}

/* Feed */

type AgentMessageEntry = Extract<FeedItem, { kind: 'agentMessage' }>;

/** Agent messages are hidden when the setting is off, and never shown for explorer runs (they are lookups). */
function showAgentMessage(chatId: string, entry: AgentMessageEntry): boolean {
  if (!feature('agents.messaging.showInChat')) {
    return false;
  }
  return !isExplorer(chatId, entry.message.fromId) && !isExplorer(chatId, entry.message.toId);
}

function FeedRow(props: {
  chatId: string;
  item: Accessor<FeedItem | undefined>;
  userMedia: Accessor<ReadonlyMap<string, MediaItem[]>>;
  parentMedia: Accessor<ReadonlySet<string>>;
  onOpenSubagent: (id: string) => void;
  /** Set in a subagent's feed: its user bubbles are not the user's turns, so they cannot be edited. */
  readOnly?: boolean;
  /** Who sent the feed's images, for the media viewer (the subagent's name in its feed). */
  mediaSender?: string;
}): JSX.Element {
  return (
    <Show when={props.item()}>
      {item => (
        <Switch>
          <Match when={item().kind === 'message' && (item() as Extract<FeedItem, { kind: 'message' }>)}>
            {message => (
              <Show when={message().role === 'user'} fallback={<AssistantMessage text={message().text} />}>
                <UserMessage
                  chatId={props.chatId}
                  item={message()}
                  media={props.userMedia().get(message().id) || []}
                  readOnly={props.readOnly}
                />
              </Show>
            )}
          </Match>
          <Match when={item().kind === 'toolbatch' && (item() as Extract<FeedItem, { kind: 'toolbatch' }>)}>
            {batch => <ToolBatch item={batch()} />}
          </Match>
          <Match when={item().kind === 'edit' && (item() as Extract<FeedItem, { kind: 'edit' }>)}>
            {edit => (
              <EditRow
                id={edit().event.id}
                tool={edit().event}
              />
            )}
          </Match>
          <Match when={item().kind === 'approval' && (item() as Extract<FeedItem, { kind: 'approval' }>)}>
            {approval => <ApprovalRow item={approval()} />}
          </Match>
          <Match when={item().kind === 'question' && (item() as Extract<FeedItem, { kind: 'question' }>)}>
            {question => <QuestionRow chatId={props.chatId} item={question()} />}
          </Match>
          <Match when={item().kind === 'media' && (item() as Extract<FeedItem, { kind: 'media' }>)}>
            {media => (
              <MediaEntry
                item={media()}
                sender={props.mediaSender}
              />
            )}
          </Match>
          <Match when={item().kind === 'note' && (item() as Extract<FeedItem, { kind: 'note' }>)}>
            {note => <NoteEntry chatId={props.chatId} item={note()} />}
          </Match>
          <Match when={item().kind === 'workflow' && (item() as Extract<FeedItem, { kind: 'workflow' }>)}>
            {workflow => <WorkflowCard chatId={props.chatId} run={workflow().run} />}
          </Match>
          <Match when={item().kind === 'app' && (item() as Extract<FeedItem, { kind: 'app' }>)}>
            {app => <AppChatCard card={app().card} sessionId={props.chatId} />}
          </Match>
          <Match when={item().kind === 'tuning' && (item() as Extract<FeedItem, { kind: 'tuning' }>)}>
            {tuning => <TuningPanelCard chatId={props.chatId} panel={tuning().panel} />}
          </Match>
          <Match when={item().kind === 'browser' && (item() as Extract<FeedItem, { kind: 'browser' }>)}>
            {browser => <BrowserCard chatId={props.chatId} item={browser()} />}
          </Match>
          <Match when={item().kind === 'subagent' && (item() as Extract<FeedItem, { kind: 'subagent' }>)}>
            {subagent => (
              <SubagentEntry
                chatId={props.chatId}
                agentId={subagent().agentId}
                parentMedia={props.parentMedia}
                onOpen={props.onOpenSubagent}
              />
            )}
          </Match>
          <Match when={item().kind === 'agentBubble' && (item() as AgentBubbleItem)}>
            {bubble => (
              <AgentBubble
                direction={bubble().direction}
                name={bubble().name}
                text={bubble().text}
              />
            )}
          </Match>
          <Match when={item().kind === 'agentMessage' && (item() as AgentMessageEntry)}>
            {entry => (
              <Show when={showAgentMessage(props.chatId, entry())}>
                {/* A top-level agent's id is its chat id: its own messages are bubbles, like the subagent feed's. */}
                <Switch fallback={<AgentMessageRow item={entry()} />}>
                  <Match when={entry().message.fromId === props.chatId}>
                    <AgentBubble
                      direction="to"
                      name={entry().message.toName || agentName(entry().message.toId) || entry().message.toId}
                      text={entry().message.text}
                    />
                  </Match>
                  <Match when={entry().message.toId === props.chatId}>
                    <AgentBubble
                      direction="from"
                      name={entry().message.fromName || agentName(entry().message.fromId) || entry().message.fromId}
                      text={entry().message.text}
                    />
                  </Match>
                </Switch>
              </Show>
            )}
          </Match>
        </Switch>
      )}
    </Show>
  );
}

/** True when the event target is a text field, so Escape belongs to the field rather than the subagent view. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}

/** Per-entry image keys, so a streamed update only re-keys the entries that changed. */
const inlineEntryKeys = new WeakMap<SidebarTimelineItem, readonly string[]>();
const inlineToolKeys = new WeakMap<SidebarToolEvent, readonly string[]>();

/** Keys of every image this chat already shows inline: media entries, and tool prints when those are on. */
function inlineMediaKeys(timeline: SidebarTimelineItem[]): ReadonlySet<string> {
  const keys = new Set<string>();
  const toolImages = feature('chats.toolImages');
  for (const entry of timeline) {
    if (entry.kind === 'media') {
      let entryKeys = inlineEntryKeys.get(entry);
      if (!entryKeys) {
        entryKeys = entry.items.map(mediaKey);
        inlineEntryKeys.set(entry, entryKeys);
      }
      for (const key of entryKeys) {
        keys.add(key);
      }
    } else if (toolImages && entry.kind === 'tool' && entry.event.kind !== 'edit' && entry.event.kind !== 'subagent') {
      let eventKeys = inlineToolKeys.get(entry.event);
      if (!eventKeys) {
        eventKeys = (entry.event.media ?? []).map(mediaKey);
        inlineToolKeys.set(entry.event, eventKeys);
      }
      for (const key of eventKeys) {
        keys.add(key);
      }
    }
  }
  return keys;
}
export function Timeline(props: { chatId: string }): JSX.Element {
  // Shared per chat (subagentView.ts), so the composer's subagent indicator can open one too.
  const openedSubagent = () => openedSubagentOf(props.chatId);
  const setOpenedSubagent = (agentId: string) => openSubagent(props.chatId, agentId);
  // A chat shown again later starts on its own feed, as it did when this was local state.
  onCleanup(() => openSubagent(props.chatId, ''));
  // DEV: `?subagent=<agentId>` opens that subagent's feed so tools/shot.mjs can capture it.
  if (import.meta.env.DEV) {
    const subagent = new URLSearchParams(window.location.search).get('subagent');
    if (subagent) window.setTimeout(() => setOpenedSubagent(subagent), 300);
  }
  let scroller: HTMLDivElement | undefined;
  let stickToBottom = true;
  let lastScrollTop = 0;

  const openedAgent = () => (openedSubagent() ? viewState.subagents[props.chatId]?.[openedSubagent()] : undefined);
  const subagentOpen = createMemo(() => !!openedAgent());

  /**
   * The rows on screen: the chat's own timeline, or the open subagent's messages turned into the same entries, so
   * both feeds share one path (batching, windowing, pinning). `key` names the feed; a new key starts a fresh feed.
   */
  // Track source row identity and tool/media replacements, not reactive text fields. Streaming text
  // continues to update through the store proxy read by each mounted row.
  const mainStructure = createMemo(() => {
    const timeline = viewState.timeline[props.chatId] || [];
    return timeline.map(entry => {
      // Reconciliation can retain a proxy while changing its id or role.
      void entry.id;
      if (entry.kind === 'message') void entry.role;
      return entry.kind === 'tool' ? entry.event : entry.kind === 'media' ? entry.items : entry;
    });
  });
  let mainById = new Map<string, FeedItem>();
  let mainOrder: string[] = [];
  const feed = createMemo(() => {
    const agent = openedAgent();
    if (agent) {
      const items = feedItems(subagentTimeline(agent), noMediaIds, true, !!feature('chats.liveEditPreview'));
      const byId = new Map(items.map(item => [item.id, item]));
      return { key: `${props.chatId}/subagent/${agent.id}`, order: items.map(item => item.id), byId, userMedia: noUserMedia };
    }
    mainStructure();
    const imagesInBubble = feature('chats.imagesInBubble');
    const editRows = !!feature('chats.liveEditPreview');
    const { paired, items } = untrack(() => {
      const timeline = viewState.timeline[props.chatId] || [];
      const paired = pairUserMedia(timeline);
      // With the feature off the engine's media row stays where it was.
      return { paired, items: feedItems(timeline, imagesInBubble ? paired.hidden : noMediaIds, false, editRows) };
    });
    const order = items.map(item => item.id);
    // Appends keep the lookup; any other order change rebuilds it. Every row is still identity-checked, because one
    // batched update can append a row and replace an earlier tool event at once.
    const shared = order.length >= mainOrder.length && mainOrder.every((id, index) => order[index] === id);
    if (!shared) mainById = new Map();
    for (const item of items) {
      if (mainById.get(item.id) !== item) mainById.set(item.id, item);
    }
    mainOrder = order;
    return { key: props.chatId, order, byId: mainById, userMedia: paired.media };
  });

  // Only the last window of rows is mounted. The window stays pinned on the bottom while output streams in; a
  // reader who scrolls up mounts the previous window, and a feed change (or a reset to fewer rows) starts at the end.
  const [mountedFrom, setMountedFrom] = createSignal(Math.max(0, feed().order.length - mountedRows));
  let mountedFeed = feed().key;
  let mountedLength = feed().order.length;
  createEffect(() => {
    const length = feed().order.length;
    if (feed().key !== mountedFeed || length < mountedLength) {
      mountedFeed = feed().key;
      mountedLength = length;
      setMountedFrom(Math.max(0, length - mountedRows));
      return;
    }
    if (mountedLength === 0 && length > 0) {
      mountedLength = length;
      setMountedFrom(Math.max(0, length - mountedRows));
      return;
    }
    mountedLength = length;
  });

  const visibleOrder = createMemo(() => {
    const order = feed().order;
    // A feed switch renders its own bottom window before the effect above has run.
    const from = feed().key === mountedFeed ? mountedFrom() : Math.max(0, order.length - mountedRows);
    return order.slice(Math.min(from, order.length));
  });

  // The composer's browser indicator asks to open the chat's browser: its live card (the newest browser row) must be
  // mounted to expand, so a card above the mounted window mounts down to it. The card clears the request itself.
  createEffect(() => {
    const request = browserOpenRequest();
    if (!request || request.chatId !== props.chatId || openedAgent()) return;
    const order = untrack(() => feed().order);
    const timeline = untrack(() => viewState.timeline[props.chatId] || []);
    let cardId: string | undefined;
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
      if (timeline[index].kind === 'browser') {
        cardId = timeline[index].id;
        break;
      }
    }
    const index = cardId ? order.indexOf(cardId) : -1;
    if (index >= 0 && index < untrack(mountedFrom)) setMountedFrom(index);
  });

  // Mounting rows above the viewport grows the scroller; keep the reader's place by the height that was added.
  let mountPending = false;
  const mountEarlier = (element: HTMLDivElement) => {
    const from = mountedFrom();
    if (from <= 0 || mountPending) return;
    mountPending = true;
    const previousHeight = element.scrollHeight;
    const previousTop = element.scrollTop;
    setMountedFrom(Math.max(0, from - mountedRows));
    queueMicrotask(() => {
      mountPending = false;
      if (!scroller) return;
      scroller.scrollTop = previousTop + (scroller.scrollHeight - previousHeight);
    });
  };

  const nearTop = (element: HTMLDivElement) =>
    element.scrollTop < Math.max(mountEarlierDistance, element.clientHeight * mountEarlierViewports);

  // Touch scrolling (the phone): iOS ignores scrollTop writes while a swipe's momentum is still coasting, so the
  // place-keeping write above was dropped and the feed jumped by the mounted rows' height. Mount once the finger is
  // up and the scroll has gone quiet instead; the wider distance above leaves room to coast before the top.
  let touching = false;
  let touchScrolling = false;
  let touchSettleTimer = 0;
  const settleTouchScroll = () => {
    window.clearTimeout(touchSettleTimer);
    touchSettleTimer = window.setTimeout(() => {
      if (touching) return;
      touchScrolling = false;
      if (scroller && nearTop(scroller)) mountEarlier(scroller);
    }, touchSettleDelay);
  };
  onCleanup(() => window.clearTimeout(touchSettleTimer));

  // Keep the Set's identity while the images shown inline do not change, so subagent rows do not rerun per chunk.
  let parentMediaKeys: ReadonlySet<string> = new Set();
  const parentMedia = createMemo(() => {
    mainStructure();
    const next = untrack(() => inlineMediaKeys(viewState.timeline[props.chatId] || []));
    if (next.size === parentMediaKeys.size) {
      let unchanged = true;
      for (const key of next) {
        if (!parentMediaKeys.has(key)) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return parentMediaKeys;
    }
    parentMediaKeys = next;
    return next;
  });

  // A chat restored on screen (app start, pop-out) asks the engine for its history.
  createEffect(() => requestChatHistory(props.chatId));
  const loading = () => !subagentOpen() && isChatLoading(props.chatId) && !feed().order.length;
  // The loader waits a beat so a history that arrives at once does not flash it.
  const [showLoader, setShowLoader] = createSignal(false);
  createEffect(() => {
    if (!loading()) {
      setShowLoader(false);
      return;
    }
    const timer = window.setTimeout(() => setShowLoader(true), 150);
    onCleanup(() => window.clearTimeout(timer));
  });

  // If the open subagent leaves the store (history reloaded, chat changed), fall back to the chat.
  // Only clears once the subagent has been seen, so a feed opened before its data arrives is kept.
  let openedSeen = '';
  createEffect(() => {
    const id = openedSubagent();
    if (!id) return;
    if (viewState.subagents[props.chatId]?.[id]) {
      openedSeen = id;
    } else if (openedSeen === id) {
      setOpenedSubagent('');
    }
  });

  // Opening or leaving a subagent's feed starts the reader at the bottom, like a new chat.
  createEffect(on(openedSubagent, () => {
    stickToBottom = true;
    queueMicrotask(() => {
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
  }, { defer: true }));

  // Escape goes back while a subagent's feed is open, unless the key is handled elsewhere or typed into a field.
  createEffect(() => {
    if (!subagentOpen()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isTypingTarget(event.target)) return;
      setOpenedSubagent('');
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  // Follow new output while the reader is at the bottom (DSH: within 60px).
  // Once per frame at most: the feed updates per streamed chunk, and reading scrollHeight right after each update
  // forced a synchronous layout per chunk. The ResizeObserver below covers growth within the frame.
  // A message the user just sent jumps the reader back to the bottom, even if they had scrolled up.
  let stickFrame = 0;
  let lastUserMessage = '';
  createMemo(() => {
    const current = feed();
    let newestUser = '';
    for (let index = current.order.length - 1; index >= 0; index -= 1) {
      const item = current.byId.get(current.order[index]);
      if (item?.kind === 'message' && item.role === 'user') {
        newestUser = `${current.key}/${item.id}`;
        break;
      }
    }
    if (newestUser && lastUserMessage.startsWith(`${current.key}/`) && newestUser !== lastUserMessage) {
      stickToBottom = true;
    }
    lastUserMessage = newestUser;
    if (stickFrame) return;
    stickFrame = requestAnimationFrame(() => {
      stickFrame = 0;
      if (scroller && stickToBottom) scroller.scrollTop = scroller.scrollHeight;
    });
  });
  onCleanup(() => cancelAnimationFrame(stickFrame));

  // Pin the bottom whenever the scroller or its content changes size: the pane's bottom (hover-revealed composer,
  // changes list) springing its height, and content growing (streamed text, a tool row filling in, an image
  // loading). Observing the content's size replaces serialising the last entry on every update.
  onMount(() => {
    if (!scroller) return;
    const element = scroller;
    const observer = new ResizeObserver(() => {
      if (stickToBottom) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    // The content root is swapped when a subagent's feed opens or closes; observe whichever is current.
    const children = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) observer.observe(node);
        }
        for (const node of record.removedNodes) {
          if (node instanceof Element) observer.unobserve(node);
        }
      }
    });
    children.observe(element, { childList: true });
    onCleanup(() => {
      observer.disconnect();
      children.disconnect();
    });
  });

  // The composer just sent (Composer.tsx `promptSentEvent`): jump to the bottom now, not when the message comes back
  // from the host (the phone waits a round trip through the PC). iOS ignores scrollTop while momentum scrolling
  // is still coasting, so overflow is switched off for one frame to stop it first.
  onMount(() => {
    const onSent = (event: Event) => {
      if ((event as CustomEvent<{ chatId?: string }>).detail?.chatId !== props.chatId || !scroller) return;
      const element = scroller;
      stickToBottom = true;
      element.style.overflowY = 'hidden';
      element.scrollTop = element.scrollHeight;
      requestAnimationFrame(() => {
        element.style.overflowY = '';
        element.scrollTop = element.scrollHeight;
      });
    };
    window.addEventListener(promptSentEvent, onSent);
    onCleanup(() => window.removeEventListener(promptSentEvent, onSent));
  });

  return (
    <div class="timeline-pane">
      {/* Keyed, so the subagent view gets the agent itself rather than <Show>'s narrowed accessor. Something that
          outlives the view for a moment (a row's tooltip in the global host) would otherwise read that accessor
          after Back, throw "stale value from <Show>" and abort the update, leaving the view stuck open. */}
      <Show when={openedAgent()} keyed>
        {agent => <SubagentBar agent={agent} onBack={() => setOpenedSubagent('')} />}
      </Show>
      <div
        class="timeline"
        data-chat-id={props.chatId}
        ref={scroller}
        onScroll={event => {
          const element = event.currentTarget;
          // Content that grew since the last frame also leaves a gap below; only scrolling up lets go of the bottom.
          if (element.scrollHeight - element.scrollTop - element.clientHeight < 60) stickToBottom = true;
          else if (element.scrollTop < lastScrollTop) stickToBottom = false;
          lastScrollTop = element.scrollTop;
          if (touching) touchScrolling = true;
          if (touchScrolling) {
            settleTouchScroll();
          } else if (nearTop(element)) {
            mountEarlier(element);
          }
        }}
        onTouchStart={() => {
          touching = true;
        }}
        onTouchEnd={() => {
          touching = false;
          if (touchScrolling) settleTouchScroll();
        }}
        onTouchCancel={() => {
          touching = false;
          if (touchScrolling) settleTouchScroll();
        }}
      >
        {/* Keyed by feed, so opening or leaving a subagent mounts a fresh feed, as opening another chat does. */}
        <Show when={feed().key} keyed>
          {(_feedKey: string) => {
            // Fixed for this feed's life: the key changes (and this remounts) whenever the open agent does.
            const agent = untrack(openedAgent);
            return (
              <div class="feed">
                <Show when={!agent && !feed().order.length && !loading()}>
                  <div class="feed-empty type-caption">Ask about your workspace or request an edit.</div>
                </Show>
                <Presence when={showLoader()} from={0.96}>
                  <div class="feed-loading type-caption" role="status">
                    <Loader id={actionLoader.loading} size={16} />
                    <span>Loading history</span>
                  </div>
                </Presence>
                <For each={visibleOrder()}>
                  {id => (
                    <FeedRow
                      chatId={props.chatId}
                      item={() => feed().byId.get(id)}
                      userMedia={() => feed().userMedia}
                      parentMedia={parentMedia}
                      onOpenSubagent={setOpenedSubagent}
                      readOnly={!!agent}
                      mediaSender={agent?.title}
                    />
                  )}
                </For>
                <Show when={agent}>
                  {current => <SubagentStatus agent={current()} />}
                </Show>
              </div>
            );
          }}
        </Show>
      </div>
    </div>
  );
}
