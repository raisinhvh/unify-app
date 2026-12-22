/**
 * The message composer (Figma 12 Chat pane bottom, 13 Composer menus 306:3748, Home 306:1556).
 *
 * Behaviour follows DSH (media/sidebar.js): Enter sends, Shift+Enter is a newline; while the chat runs, Enter
 * opens the send menu (send now = interrupt, or queue). Attachments: up to 8 files, 10 MB each, 20 MB total;
 * paste and drop add files. Queued messages show as chips above the input with a remove button.
 *
 *   <Composer chatId={id} placeholder="Reply, @ to mention a file" />            posts sendPrompt for that chat
 *   <Composer placeholder="…" onSubmit={(prompt, images) => …} />                 Home decides what sending means
 *
 * Slash commands: "/" at the start opens SlashMenu above the composer (commands, the approval-mode picker for
 * /permissions, quick times for /schedule). "@" at a word start opens MentionMenu (workspace file search); a
 * picked file stays plain "@path" text. Only one menu is open at a time; the input keeps focus and the open menu
 * reads the text and caret and gets first look at each keydown.
 *
 * Attach: the paperclip opens the system file picker directly (any file type). Clicking an attached image opens
 * imageMarkup/ to draw on it; Done swaps that attachment for the drawn-on picture.
 *
 * Dev screenshots: a fixture may persist `devComposer: { target: '<chatId>' | 'home', text }`; that composer
 * starts with the text typed (and its menus open), since tools/shot.mjs cannot type.
 */
import { batch, createEffect, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Button, Icon, IconButton, Menu, tooltip, type MenuEntry } from '../../components';
import { ModelPicker } from '../../components/ModelPicker';
import { EffortPicker } from '../../components/EffortPicker';
import { Collapse, Presence } from '../../motion';
import { post } from '../../bridge';
import { readPersisted } from '../../persist';
import type { SidebarImage } from '../../protocol';
import { rememberSentImages, setEngineError, viewState } from '../../store';
import { MentionMenu, type MentionMenuApi } from './MentionMenu';
import { SlashMenu, type SlashMenuApi } from './SlashMenu';
import { ActivityPeek, BackgroundIndicator, BrowserIndicator, SubagentIndicator } from './ActivityIndicators';
import { openedSubagent } from './subagentView';
import { dictation, VoiceButton, VoiceHint } from '../../voice';
import { openImageMarkup } from './imageMarkup/ImageMarkup';
import './composer.css';

/** Window event the composer fires on send ({ chatId }), so the timeline jumps to the bottom right away. */
export const promptSentEvent = 'unify:prompt-sent';

const maxAttachments = 8;
const maxAttachmentBytes = 10 * 1024 * 1024;
const maxTotalBytes = 20 * 1024 * 1024;
const isImageMime = (mime: string) => /^image\/(png|jpeg|gif|webp)$/.test(mime);
const isTextMime = (mime: string) => mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml';

/** Numbers composers, so each slash menu's option ids are unique on the page. */
let composerCount = 0;

interface Attachment extends SidebarImage {
  size: number;
}

export interface ComposerProps {
  /** The chat this composer sends to. Omit on Home. */
  chatId?: string;
  placeholder: string;
  /** Replaces the default send (Home starts a new chat first). */
  onSubmit?: (prompt: string, images: SidebarImage[]) => void;
  autofocus?: boolean;
  class?: string;
  /** Receives the composer's API (QuoteSelection quotes into it). */
  ref?: (api: ComposerApi) => void;
  /**
   * Chat panes: the input box shows only while `hovered` (the pointer is over the pane), focused, holding a draft
   * or taking a drop; otherwise it collapses into ActivityPeek's faint bottom line. Queued chips stay visible.
   */
  autoHide?: boolean;
  hovered?: boolean;
}

/** How long the box waits after the pointer leaves before it tucks away, so crossing an edge doesn't flicker it. */
const hideDelayMs = 350;

export interface ComposerApi {
  /** Adds `text` as a markdown quote ("> " lines) after what is typed, then focuses with the caret below it. */
  quote: (text: string) => void;
}

/** "> " before every line; blank lines stay quoted so the block holds together. */
export function quoteBlock(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map(line => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

function readFileBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

export function Composer(props: ComposerProps): JSX.Element {
  const [text, setText] = createSignal('');
  const [attachments, setAttachments] = createSignal<Attachment[]>([]);
  const [reading, setReading] = createSignal(0);
  const [sendMenuOpen, setSendMenuOpen] = createSignal(false);
  const [dragOver, setDragOver] = createSignal(false);
  const [sendButton, setSendButton] = createSignal<HTMLButtonElement>();
  const [form, setForm] = createSignal<HTMLFormElement>();
  const [caret, setCaret] = createSignal(0);
  composerCount += 1;
  const composerId = `composer-${composerCount}`;
  const [slashMenu, setSlashMenu] = createSignal<SlashMenuApi>();
  const [mentionMenu, setMentionMenu] = createSignal<MentionMenuApi>();
  /** The menu that owns the keys and the combobox state right now, if any. */
  const openMenu = () => (slashMenu()?.open() ? slashMenu() : mentionMenu()?.open() ? mentionMenu() : undefined);
  let input: HTMLTextAreaElement | undefined;
  let fileInput: HTMLInputElement | undefined;
  let attachmentQueue: Promise<void> = Promise.resolve();

  const run = () => (props.chatId ? viewState.runStates[props.chatId] : undefined);
  const running = () => (run()?.state || 'idle') !== 'idle';
  const queue = () => (props.chatId ? viewState.queues[props.chatId] || [] : []);
  const canSend = () => reading() === 0 && (text().trim().length > 0 || attachments().length > 0);
  /** The subagent whose feed the chat shows (subagentView.ts), when a message can still reach it. */
  const openAgent = () => {
    if (!props.chatId) return undefined;
    const agentId = openedSubagent(props.chatId);
    return agentId ? viewState.subagents[props.chatId]?.[agentId] : undefined;
  };
  const subagentTarget = () => (openAgent()?.state === 'running' ? openAgent() : undefined);
  /** A finished subagent's feed has no input: it cannot take messages, and the main chat is one Back away. */
  const finishedSubagentOpen = () => !!openAgent() && !subagentTarget();
  const placeholder = () => (subagentTarget() ? 'Send to subagent' : props.placeholder);

  // autoHide: shows at once, hides a beat after the last reason to show goes away.
  const [focused, setFocused] = createSignal(false);
  const wantsShown = () =>
    !props.autoHide ||
    !!props.hovered ||
    focused() ||
    dragOver() ||
    sendMenuOpen() ||
    reading() > 0 ||
    dictation.listensTo(input) ||
    text().length > 0 ||
    attachments().length > 0;
  const [shown, setShown] = createSignal(wantsShown());
  createEffect(() => {
    // Leaves no focused (hidden) input behind that Enter could still send from.
    if (finishedSubagentOpen()) {
      input?.blur();
      setShown(false);
      return;
    }
    if (wantsShown()) {
      setShown(true);
      return;
    }
    const timer = window.setTimeout(() => setShown(false), hideDelayMs);
    onCleanup(() => window.clearTimeout(timer));
  });

  const resize = () => {
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 240)}px`;
  };

  async function readFiles(files: File[]): Promise<void> {
    if (!files.length) return;
    setEngineError(undefined);
    for (const file of files) {
      const current = attachments();
      if (current.length >= maxAttachments) {
        setEngineError(`Attach up to ${maxAttachments} files.`);
        break;
      }
      if (file.size > maxAttachmentBytes) {
        setEngineError(`${file.name} must be under 10 MB.`);
        continue;
      }
      const total = current.reduce((sum, item) => sum + item.size, 0);
      if (total + file.size > maxTotalBytes) {
        setEngineError('Total attachments must stay under 20 MB.');
        break;
      }
      try {
        const data = await readFileBase64(file);
        setAttachments([...attachments(), { name: file.name, mimeType: file.type || 'application/octet-stream', data, size: file.size }]);
      } catch {
        setEngineError(`Could not read ${file.name}.`);
      }
    }
  }

  function addFiles(files: File[]): void {
    setReading(count => count + 1);
    attachmentQueue = attachmentQueue
      .then(() => readFiles(files))
      .catch(error => {
        setEngineError(String(error));
      })
      .finally(() => setReading(count => count - 1));
  }

  /** The thumbnail buttons on screen, so the image editor can open out of one and return to it. */
  const thumbnails = new WeakMap<Attachment, HTMLButtonElement>();
  let closeMarkup: (() => void) | undefined;
  onCleanup(() => closeMarkup?.());

  /** Opens the drawing editor on an attached image; Done puts the drawn-on picture in the same place. */
  function drawOn(original: Attachment): void {
    let current = original;
    closeMarkup?.();
    closeMarkup = openImageMarkup({
      source: `data:${original.mimeType};base64,${original.data}`,
      name: original.name,
      mimeType: original.mimeType,
      origin: () => thumbnails.get(current)?.querySelector('img') ?? undefined,
      maxBytes: () => {
        const others = attachments().reduce((sum, item) => (item === original ? sum : sum + item.size), 0);
        return Math.min(maxAttachmentBytes, maxTotalBytes - others);
      },
      onSave: async ({ name, mimeType, blob }) => {
        const data = await readFileBase64(blob);
        // Matched by identity: an attachment that was removed or sent meanwhile stays gone.
        if (!attachments().includes(original)) return;
        const drawn: Attachment = { name, mimeType, data, size: blob.size };
        current = drawn;
        setAttachments(attachments().map(item => (item === original ? drawn : item)));
        // The editor shrinks back into the new thumbnail, which has no size until it is decoded.
        await thumbnails.get(drawn)?.querySelector('img')?.decode().catch(() => undefined);
      },
      onTooLarge: () => {
        const message = `${original.name} must be under 10 MB.`;
        setEngineError(message);
        return message;
      },
      onClose: saved => {
        closeMarkup = undefined;
        // Ready to type or press Enter after drawing; on a phone that would only raise the keyboard.
        if (saved && window.matchMedia('(pointer: fine)').matches) input?.focus();
        else thumbnails.get(current)?.focus({ preventScroll: true });
      },
    });
  }

  function clear(): void {
    setText('');
    setCaret(0);
    setAttachments([]);
    resize();
  }

  const readCaret = () => {
    if (input) setCaret(input.selectionStart ?? input.value.length);
  };

  /** Replaces the text (a picked slash command) and keeps typing at the end. */
  function insertText(value: string): void {
    if (input) {
      input.value = value;
      input.focus();
      input.setSelectionRange(value.length, value.length);
    }
    // One update: the slash menu never sees the new text with the old caret.
    batch(() => {
      setText(value);
      setCaret(value.length);
    });
    resize();
  }

  /** Replaces text[start, end) (an "@query") and puts the caret after the new text. */
  function replaceRange(start: number, end: number, value: string): void {
    const current = text();
    const next = current.slice(0, start) + value + current.slice(end);
    const caretAt = start + value.length;
    if (input) {
      input.value = next;
      input.focus();
      input.setSelectionRange(caretAt, caretAt);
    }
    batch(() => {
      setText(next);
      setCaret(caretAt);
    });
    resize();
  }

  props.ref?.({
    quote(quoted: string) {
      const block = quoteBlock(quoted);
      if (!block) return;
      const current = text().replace(/\s+$/, '');
      insertText(`${current ? `${current}\n\n` : ''}${block}\n\n`);
    },
  });

  onMount(() => {
    if (!import.meta.env.DEV) return;
    const preset = readPersisted<{ target?: string; text?: string } | undefined>('devComposer', undefined);
    // `?compose=<text>` overrides the fixture's text; `?slash=<text>` types "/<text>" (a "/" can't be in a
    // tools/shot.mjs query, it lands in the file name).
    const query = new URLSearchParams(window.location.search);
    const slashText = query.get('slash');
    const presetText = query.get('compose') ?? (slashText !== null ? `/${slashText}` : preset?.text);
    if (!presetText || preset?.target !== (props.chatId ?? 'home')) return;
    window.setTimeout(() => insertText(presetText), 300);
  });

  function send(mode?: 'interrupt' | 'queue'): void {
    const prompt = text().trim();
    if (reading() || (!prompt && !attachments().length)) return;
    const images: SidebarImage[] = attachments().map(({ name, mimeType, data }) => ({ name, mimeType, data }));
    const target = subagentTarget();
    if (props.onSubmit) {
      props.onSubmit(prompt, images);
    } else if (target) {
      // Goes straight into the subagent's turn; the parent's interrupt/queue choice does not apply.
      post({ type: 'sendPrompt', prompt, images, chatId: props.chatId, subagentId: target.id });
    } else {
      if (props.chatId) rememberSentImages(props.chatId, images);
      post({ type: 'sendPrompt', prompt, images, ...(mode ? { mode } : {}), chatId: props.chatId });
    }
    if (props.chatId) window.dispatchEvent(new CustomEvent(promptSentEvent, { detail: { chatId: props.chatId } }));
    clear();
    input?.focus();
  }

  function submit(): void {
    if (!canSend()) return;
    if (running() && !subagentTarget()) {
      setSendMenuOpen(!sendMenuOpen());
      return;
    }
    send();
  }

  const sendMenuItems: MenuEntry[] = [
    { id: 'interrupt', label: 'Send now', hint: 'stops this turn' },
    { id: 'queue', label: 'Queue', hint: 'after this turn' },
  ];

  return (
    <div
      class={props.class ? `composer-stack ${props.class}` : 'composer-stack'}
      onFocusIn={() => setFocused(true)}
      onFocusOut={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <Collapse open={queue().length > 0}>
        <div class="composer-queue">
          <For each={queue()}>
            {(queued, index) => (
              <div class="composer-queue-item">
                <Icon name="arrowUp" size={12} />
                <span class="composer-queue-text" title={queued}>{queued}</span>
                <IconButton
                  icon="close"
                  label="Remove queued message"
                  size="small"
                  onClick={() => props.chatId && post({ type: 'unqueue', sessionId: props.chatId, index: index(), chatId: props.chatId })}
                />
              </div>
            )}
          </For>
        </div>
      </Collapse>
      {/* One box: the input and the peek line swap heights, so the timeline above follows a single size change. */}
      <div class="composer-swap">
        <Collapse open={shown()} keepMounted>
          <form
            ref={setForm}
            class="composer"
            classList={{ 'drag-over': dragOver() }}
            onSubmit={event => {
              event.preventDefault();
              submit();
            }}
            onDragOver={event => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
            }}
            onDrop={event => {
              event.preventDefault();
              setDragOver(false);
              addFiles([...(event.dataTransfer?.files || [])]);
            }}
          >
            <Show when={attachments().length > 0}>
              <div class="composer-attachments">
                <For each={attachments()}>
                  {(file, index) => (
                    <div class="composer-attachment" title={isImageMime(file.mimeType) ? undefined : file.name}>
                      <Show
                        when={isImageMime(file.mimeType)}
                        fallback={
                          <span class="composer-attachment-file">
                            <span class="type-caption">{isTextMime(file.mimeType) ? 'Text' : 'Binary'}</span>
                            <span class="composer-attachment-name">{file.name}</span>
                          </span>
                        }
                      >
                        <button
                          type="button"
                          class="composer-attachment-draw"
                          aria-label={`Draw on this image, ${file.name}`}
                          ref={element => {
                            thumbnails.set(file, element);
                            tooltip(element, 'Draw on this image', { placement: 'top-start' });
                          }}
                          onClick={() => drawOn(file)}
                        >
                          <img src={`data:${file.mimeType};base64,${file.data}`} alt={file.name} />
                          <Icon name="edit" />
                        </button>
                      </Show>
                      <IconButton
                        icon="close"
                        label={`Remove ${file.name}`}
                        size="small"
                        class="composer-attachment-remove"
                        onClick={() => setAttachments(attachments().filter((_, at) => at !== index()))}
                      />
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <textarea
              ref={element => {
                input = element;
                if (props.autofocus) queueMicrotask(() => element.focus());
              }}
              class="composer-input"
              data-dictation="own"
              rows={1}
              aria-label="Message"
              role={openMenu() ? 'combobox' : undefined}
              aria-autocomplete={openMenu() ? 'list' : undefined}
              aria-expanded={openMenu() ? true : undefined}
              aria-activedescendant={openMenu()?.activeId()}
              placeholder={placeholder()}
              value={text()}
              onInput={event => {
                setText(event.currentTarget.value);
                readCaret();
                resize();
              }}
              onKeyUp={readCaret}
              onPointerUp={readCaret}
              onKeyDown={event => {
                if (slashMenu()?.handleKey(event)) return;
                if (mentionMenu()?.handleKey(event)) return;
                if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                  event.preventDefault();
                  if (running() && event.altKey && !subagentTarget()) send('queue');
                  else submit();
                }
              }}
              onPaste={event => {
                const files = [...(event.clipboardData?.files || [])];
                if (files.length) {
                  event.preventDefault();
                  addFiles(files);
                }
              }}
            />
            <VoiceHint field={() => input} />
            <div class="composer-bar">
              <IconButton
                icon="paperclip"
                label="Attach files"
                class="composer-attach"
                onClick={() => fileInput?.click()}
              />
              <ModelPicker
                class="composer-choice"
                chatId={props.chatId}
                variant="compact"
                placement="top-start"
                title="Model"
              />
              <EffortPicker
                class="composer-choice"
                chatId={props.chatId}
                placement="top-start"
              />
              {/* What else the chat has running: subagents, background tasks, an open browser (Home has no chat yet). */}
              <Show when={props.chatId} keyed>
                {chatId => (
                  <>
                    <SubagentIndicator chatId={chatId} />
                    <BackgroundIndicator chatId={chatId} />
                    <BrowserIndicator chatId={chatId} />
                  </>
                )}
              </Show>
              <span class="composer-spacer" />
              <Presence when={running()}>
                <IconButton
                  icon="stop"
                  label="Stop"
                  disabled={run()?.state === 'cancelling'}
                  onClick={() => post({ type: 'cancel', chatId: props.chatId })}
                />
              </Presence>
              <VoiceButton field={() => input} />
              <Button
                ref={setSendButton}
                type="submit"
                variant="primary"
                class="composer-send"
                aria-label={subagentTarget() ? 'Send to subagent' : running() ? 'Send options' : 'Send'}
                title={subagentTarget() ? `Send to ${subagentTarget()?.title ?? 'subagent'}` : undefined}
                aria-haspopup={running() && !subagentTarget() ? 'menu' : undefined}
                aria-expanded={running() && !subagentTarget() ? sendMenuOpen() : undefined}
                disabled={reading() > 0}
                icon="arrowUp"
              />
            </div>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={event => {
                const files = [...(event.currentTarget.files || [])];
                event.currentTarget.value = '';
                addFiles(files);
              }}
            />
          </form>
        </Collapse>
        <Show when={props.autoHide && props.chatId} keyed>
          {chatId => (
            <Collapse open={!shown()}>
              <ActivityPeek chatId={chatId} />
            </Collapse>
          )}
        </Show>
      </div>
      <SlashMenu
        anchor={form()}
        text={text()}
        caret={caret()}
        idPrefix={composerId}
        onInsert={insertText}
        onApplied={() => {
          clear();
          input?.focus();
        }}
        ref={setSlashMenu}
      />
      <MentionMenu
        anchor={form()}
        text={text()}
        caret={caret()}
        idPrefix={composerId}
        disabled={!!slashMenu()?.open()}
        onReplace={replaceRange}
        ref={setMentionMenu}
      />
      <Menu
        anchor={sendButton()}
        open={sendMenuOpen() && running()}
        onClose={() => setSendMenuOpen(false)}
        placement="top-end"
        items={sendMenuItems}
        highlightFirst
        onSelect={id => {
          setSendMenuOpen(false);
          send(id as 'interrupt' | 'queue');
        }}
      />
    </div>
  );
}
