/**
 * "Not working": what the user saw, with optional photos, for the chat that made a To-do item. Shown under the row on
 * the desktop and in a sheet on the phone. Photos are picked, taken or pasted, and can be drawn on by tapping them.
 *
 *   <ReportForm onSend={(note, images) => …} onCancel={close} />
 */
import { createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { SidebarImage } from '@engine/sidebar/view';
import { Button, Icon } from '../../components';
import { Collapse } from '../../motion';
import { openImageMarkup } from '../chats/imageMarkup/ImageMarkup';
import './todo.css';

const maxPhotos = 8;
const maxPhotoBytes = 10 * 1024 * 1024;
const maxTotalBytes = 20 * 1024 * 1024;

interface Photo extends SidebarImage {
  size: number;
}

const base64Of = (file: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

export interface ReportFormProps {
  onSend: (note: string, images: SidebarImage[]) => void;
  onCancel?: () => void;
  autofocus?: boolean;
}

export function ReportForm(props: ReportFormProps): JSX.Element {
  const [note, setNote] = createSignal('');
  const [photos, setPhotos] = createSignal<Photo[]>([]);
  const [problem, setProblem] = createSignal('');
  const [reading, setReading] = createSignal(0);
  const thumbnails = new WeakMap<Photo, HTMLImageElement>();
  let input!: HTMLInputElement;
  let closeMarkup: (() => void) | undefined;
  onCleanup(() => closeMarkup?.());

  const totalBytes = (without?: Photo) => photos().reduce((sum, photo) => (photo === without ? sum : sum + photo.size), 0);

  async function add(files: File[]): Promise<void> {
    setProblem('');
    setReading(count => count + 1);
    try {
      for (const file of files) {
        if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) setProblem(`${file.name} is not a picture that can be sent.`);
        else if (photos().length >= maxPhotos) setProblem(`Up to ${maxPhotos} photos.`);
        else if (file.size > maxPhotoBytes) setProblem(`${file.name} must be under 10 MB.`);
        else if (totalBytes() + file.size > maxTotalBytes) setProblem('The photos must be under 20 MB together.');
        else {
          const data = await base64Of(file);
          setPhotos(current => [...current, { name: file.name || 'photo.png', mimeType: file.type, data, size: file.size }]);
        }
      }
    } catch {
      setProblem('That photo could not be read.');
    } finally {
      setReading(count => count - 1);
    }
  }

  function drawOn(original: Photo): void {
    let current = original;
    closeMarkup?.();
    closeMarkup = openImageMarkup({
      source: `data:${original.mimeType};base64,${original.data}`,
      name: original.name,
      mimeType: original.mimeType,
      origin: () => thumbnails.get(current),
      maxBytes: () => Math.min(maxPhotoBytes, maxTotalBytes - totalBytes(original)),
      onSave: async ({ name, mimeType, blob }) => {
        const data = await base64Of(blob);
        if (!photos().includes(original)) return;
        const drawn: Photo = { name, mimeType, data, size: blob.size };
        current = drawn;
        setPhotos(list => list.map(photo => (photo === original ? drawn : photo)));
        await thumbnails.get(drawn)?.decode().catch(() => undefined);
      },
      onTooLarge: () => {
        const message = `${original.name} must be under 10 MB.`;
        setProblem(message);
        return message;
      },
      onClose: () => undefined,
    });
  }

  const send = () => {
    if (reading()) return;
    props.onSend(note(), photos().map(({ name, mimeType, data }) => ({ name, mimeType, data })));
  };

  return (
    <form
      class="todo-report"
      onSubmit={event => {
        event.preventDefault();
        send();
      }}
      onPaste={event => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (!files.length) return;
        event.preventDefault();
        void add(files);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && props.onCancel) {
          event.stopPropagation();
          props.onCancel();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          send();
        }
      }}
    >
      <textarea
        class="todo-report-note"
        rows={2}
        maxLength={4000}
        placeholder="What went wrong? (optional)"
        aria-label="What went wrong"
        ref={element => {
          if (props.autofocus) queueMicrotask(() => element.focus({ preventScroll: true }));
        }}
        value={note()}
        onInput={event => setNote(event.currentTarget.value)}
      />
      <Collapse open={photos().length > 0}>
        <div class="todo-report-photos">
          <For each={photos()}>
            {photo => (
              <span class="todo-report-photo">
                <button type="button" class="todo-report-thumb" aria-label={`Draw on ${photo.name}`} onClick={() => drawOn(photo)}>
                  <img
                    ref={element => thumbnails.set(photo, element)}
                    src={`data:${photo.mimeType};base64,${photo.data}`}
                    alt=""
                  />
                </button>
                <button
                  type="button"
                  class="todo-report-drop"
                  aria-label={`Remove ${photo.name}`}
                  onClick={() => setPhotos(list => list.filter(item => item !== photo))}
                >
                  <span>
                    <Icon name="close" size={10} />
                  </span>
                </button>
              </span>
            )}
          </For>
        </div>
      </Collapse>
      <Show when={problem()}>
        <p class="todo-report-problem" role="alert">{problem()}</p>
      </Show>
      <div class="todo-report-actions">
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={event => {
            void add([...(event.currentTarget.files ?? [])]);
            event.currentTarget.value = '';
          }}
        />
        <Button variant="text" icon="paperclip" class="todo-report-attach" onClick={() => input.click()}>
          Add photo
        </Button>
        <Show when={props.onCancel}>
          <Button variant="text" onClick={() => props.onCancel!()}>Cancel</Button>
        </Show>
        <Button variant="primary" type="submit" class="todo-report-send" disabled={reading() > 0}>
          Report
        </Button>
      </div>
    </form>
  );
}
