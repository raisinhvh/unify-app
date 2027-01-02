/**
 * Files a message takes along, shared by the chat composer and the one of a creative: reading them (up to 8 files,
 * 10 MB each, 20 MB total), the strip that shows them, and drawing on an attached image (imageMarkup/).
 *
 *   const list = createAttachmentList();
 *   const attachments = createAttachments({ list: () => list, onError, focus });
 *   <AttachmentStrip attachments={attachments} />
 *
 * The list stands apart from what works on it, so a screen can keep one per thing it writes to. Work that was started
 * on a list ends on that list, also when the user has moved on to another one.
 */
import { createSignal, For, onCleanup, Show, type Accessor, type JSX, type Setter } from 'solid-js';
import { Icon, IconButton, tooltip } from '../../components';
import type { SidebarImage } from '../../protocol';
import { openImageMarkup } from './imageMarkup/ImageMarkup';
import './composer.css';

const maxAttachments = 8;
const maxAttachmentBytes = 10 * 1024 * 1024;
const maxTotalBytes = 20 * 1024 * 1024;
const isImageMime = (mime: string) => /^image\/(png|jpeg|gif|webp)$/.test(mime);
const isTextMime = (mime: string) => mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml';

/** Matched by identity: the same object as long as it is the same file. */
export interface Attachment extends SidebarImage {
  size: number;
}

export interface AttachmentList {
  items: Accessor<Attachment[]>;
  setItems: Setter<Attachment[]>;
  /** How many additions are being read. Nothing can be sent until then. */
  reading: Accessor<number>;
  setReading: Setter<number>;
  /** Additions are read one after the other, so the limits count what came before. */
  queue: Promise<void>;
}

export function createAttachmentList(): AttachmentList {
  const [items, setItems] = createSignal<Attachment[]>([]);
  const [reading, setReading] = createSignal(0);
  return {
    items,
    setItems,
    reading,
    setReading,
    queue: Promise.resolve(),
  };
}

/** What goes out with the message. */
export const sentFiles = (items: Attachment[]): SidebarImage[] => (
  items.map(({ name, mimeType, data }) => ({ name, mimeType, data }))
);

export interface Attachments {
  items: Accessor<Attachment[]>;
  reading: Accessor<number>;
  addFiles: (files: File[]) => void;
  remove: (file: Attachment) => void;
  /** Opens the drawing editor on an attached image; Done puts the drawn-on picture in the same place. */
  drawOn: (file: Attachment) => void;
  /** Takes pasted files; pasted text is left to the input. */
  onPaste: (event: ClipboardEvent) => void;
  /** The thumbnail buttons on screen, so the image editor can open out of one and return to it. */
  thumbnails: WeakMap<Attachment, HTMLButtonElement>;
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

export function createAttachments(options: {
  list: () => AttachmentList;
  /** Why a file was not taken; nothing when new ones are tried. */
  onError: (message?: string) => void;
  /** Back to the words, after drawing. */
  focus: () => void;
}): Attachments {
  const thumbnails = new WeakMap<Attachment, HTMLButtonElement>();

  async function readFiles(list: AttachmentList, files: File[]): Promise<void> {
    if (!files.length) return;
    options.onError(undefined);
    for (const file of files) {
      const current = list.items();
      if (current.length >= maxAttachments) {
        options.onError(`Attach up to ${maxAttachments} files.`);
        break;
      }
      if (file.size > maxAttachmentBytes) {
        options.onError(`${file.name} must be under 10 MB.`);
        continue;
      }
      const total = current.reduce((sum, item) => sum + item.size, 0);
      if (total + file.size > maxTotalBytes) {
        options.onError('Total attachments must stay under 20 MB.');
        break;
      }
      try {
        const data = await readFileBase64(file);
        list.setItems(items => [...items, {
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          data,
          size: file.size,
        }]);
      } catch {
        options.onError(`Could not read ${file.name}.`);
      }
    }
  }

  function addFiles(files: File[]): void {
    const list = options.list();
    list.setReading(count => count + 1);
    list.queue = list.queue
      .then(() => readFiles(list, files))
      .catch(error => {
        options.onError(String(error));
      })
      .finally(() => list.setReading(count => count - 1));
  }

  let closeMarkup: (() => void) | undefined;
  onCleanup(() => closeMarkup?.());

  function drawOn(original: Attachment): void {
    const list = options.list();
    let current = original;
    closeMarkup?.();
    closeMarkup = openImageMarkup({
      source: `data:${original.mimeType};base64,${original.data}`,
      name: original.name,
      mimeType: original.mimeType,
      origin: () => thumbnails.get(current)?.querySelector('img') ?? undefined,
      maxBytes: () => {
        const others = list.items().reduce((sum, item) => (item === original ? sum : sum + item.size), 0);
        return Math.min(maxAttachmentBytes, maxTotalBytes - others);
      },
      onSave: async ({ name, mimeType, blob }) => {
        const data = await readFileBase64(blob);
        // An attachment that was removed or sent meanwhile stays gone.
        if (!list.items().includes(original)) return;
        const drawn: Attachment = { name, mimeType, data, size: blob.size };
        current = drawn;
        list.setItems(items => items.map(item => (item === original ? drawn : item)));
        // The editor shrinks back into the new thumbnail, which has no size until it is decoded.
        await thumbnails.get(drawn)?.querySelector('img')?.decode().catch(() => undefined);
      },
      onTooLarge: () => {
        const message = `${original.name} must be under 10 MB.`;
        options.onError(message);
        return message;
      },
      onClose: saved => {
        closeMarkup = undefined;
        // Ready to type or press Enter after drawing; on a phone that would only raise the keyboard.
        if (saved && window.matchMedia('(pointer: fine)').matches) options.focus();
        else thumbnails.get(current)?.focus({ preventScroll: true });
      },
    });
  }

  return {
    items: () => options.list().items(),
    reading: () => options.list().reading(),
    addFiles,
    remove: file => options.list().setItems(items => items.filter(item => item !== file)),
    drawOn,
    onPaste: event => {
      const files = [...(event.clipboardData?.files || [])];
      if (!files.length) return;
      event.preventDefault();
      addFiles(files);
    },
    thumbnails,
  };
}

/** The attached files above the words. */
export function AttachmentStrip(props: { attachments: Attachments }): JSX.Element {
  return (
    <Show when={props.attachments.items().length > 0}>
      <div class="composer-attachments">
        <For each={props.attachments.items()}>
          {file => (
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
                    props.attachments.thumbnails.set(file, element);
                    tooltip(element, 'Draw on this image', { placement: 'top-start' });
                  }}
                  onClick={() => props.attachments.drawOn(file)}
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
                onClick={() => props.attachments.remove(file)}
              />
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

/** The paperclip: opens the system's file picker directly, for any kind of file. */
export function AttachButton(props: { attachments: Attachments }): JSX.Element {
  let input!: HTMLInputElement;
  return (
    <>
      <IconButton
        icon="paperclip"
        label="Attach files"
        class="composer-attach"
        onClick={() => input.click()}
      />
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={event => {
          const files = [...(event.currentTarget.files || [])];
          event.currentTarget.value = '';
          props.attachments.addFiles(files);
        }}
      />
    </>
  );
}
