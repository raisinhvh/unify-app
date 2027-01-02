/** A note to the agent: words, photos and a marked part of the picture. It stays above the keyboard. */
import { createEffect, createSignal, For, on, onCleanup, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Button, Icon, IconButton, Loader } from '../../../../renderer/components';
import { Collapse } from '../../../../renderer/motion';
import { creativeRequest } from '../../../../renderer/screens/creatives/adapter';
import { Glyph } from '../../../../renderer/screens/creatives/glyphs';
import { attempt, report, sendNote, setNotice } from '../../../../renderer/screens/creatives/state';
import { clock } from '../../../../renderer/screens/creatives/timelineView';
import { isOnline } from '../../../bridge/connection';
import { clearNote, marking, noteDraft, setMarking, setWriting, updateNote } from './noteDrafts';
import { maxPhotos, readPhoto } from './photos';
import { nothingYet } from './Stage';

/** The engine takes 8000 characters, and the moment of a marked video goes in front. */
const longestText = 7900;
const tallestInput = 120;

export function NoteBox(props: { creative: Creative }): JSX.Element {
  let input!: HTMLTextAreaElement;
  let fileInput!: HTMLInputElement;
  const [sending, setSending] = createSignal(false);
  const [reading, setReading] = createSignal(false);
  const note = () => noteDraft(props.creative.id);
  const ready = () => isOnline() && !sending() && !reading() && (!!note().text.trim() || note().photos.length > 0);

  createEffect(on(() => note().text, () => requestAnimationFrame(() => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(tallestInput, input.scrollHeight)}px`;
  })));
  onCleanup(() => setWriting(false));

  const addPhotos = async (files: File[]) => {
    const id = props.creative.id;
    const room = maxPhotos - note().photos.length;
    if (files.length > room) {
      setNotice({
        message: `A note takes up to ${maxPhotos} photos.`,
        tone: 'info',
      });
    }
    setReading(true);
    for (const file of files.slice(0, room)) {
      try {
        const photo = await readPhoto(file);
        updateNote(id, { photos: [...noteDraft(id).photos, photo] });
      } catch (error) {
        report(error);
      }
    }
    setReading(false);
  };

  const send = async () => {
    if (!ready()) return;
    const id = props.creative.id;
    const draft = { ...note() };
    const { area, photos } = draft;
    const moment = area ? draft.moment : undefined;
    const words = draft.text.trim();
    const text = moment === undefined ? words : `At ${clock(moment)}: ${words}`;
    setMarking(false);
    setSending(true);
    clearNote(id);
    const sent = photos.length
      ? await attempt(() => creativeRequest('creativeNote', {
        id,
        text,
        ...(area ? { area } : {}),
        ...(moment === undefined ? {} : { moment }),
        files: photos.map(({ name, mimeType, data }) => ({ name, mimeType, data })),
      }))
      : await sendNote(id, text, area, moment);
    setSending(false);
    if (sent) return;
    // Nothing is lost: what was typed meanwhile goes after what did not arrive.
    const since = noteDraft(id);
    updateNote(id, {
      text: [draft.text, since.text].filter(Boolean).join('\n'),
      photos: [...photos, ...since.photos].slice(0, maxPhotos),
      area: since.area ?? area,
      moment: since.area ? since.moment : draft.moment,
    });
  };

  const startMarking = () => {
    input.blur();
    setMarking(true);
  };
  const markedLine = () => {
    const { moment } = note();
    return moment === undefined ? 'About the marked part' : `About the marked part at ${clock(moment)}`;
  };

  return (
    <div class="phone-creative-note">
      <Collapse open={marking()}>
        <div class="phone-creative-note-line">
          <span>Drag over what you want changed</span>
          <Button class="phone-creative-note-action" onClick={() => setMarking(false)}>
            Cancel
          </Button>
        </div>
      </Collapse>
      <Collapse open={!marking() && !!note().area}>
        <div class="phone-creative-note-line">
          <span>{markedLine()}</span>
          <Button
            class="phone-creative-note-action"
            onClick={() => updateNote(props.creative.id, { area: undefined, moment: undefined })}
          >
            Remove
          </Button>
        </div>
      </Collapse>
      <Collapse open={note().photos.length > 0}>
        <div class="phone-creative-photos">
          <For each={note().photos}>
            {photo => (
              <button
                type="button"
                class="phone-creative-photo"
                aria-label={`Remove ${photo.name}`}
                onClick={() => updateNote(props.creative.id, {
                  photos: note().photos.filter(item => item.id !== photo.id),
                })}
              >
                <img src={photo.url} alt="" />
                <span class="phone-creative-photo-remove">
                  <Icon name="close" size={12} />
                </span>
              </button>
            )}
          </For>
        </div>
      </Collapse>
      <div class="phone-creative-note-box">
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={event => {
            const files = [...event.currentTarget.files ?? []];
            event.currentTarget.value = '';
            void addPhotos(files);
          }}
        />
        <button
          type="button"
          class="icon-button phone-creative-tap"
          aria-label="Add photos"
          disabled={reading() || note().photos.length >= maxPhotos}
          onClick={() => fileInput.click()}
        >
          <Show when={!reading()} fallback={<Loader id="relay" size={14} />}>
            <Icon name="paperclip" size={18} />
          </Show>
        </button>
        <button
          type="button"
          class="icon-button phone-creative-tap"
          classList={{ active: marking() }}
          aria-label="Mark a part of the picture"
          aria-pressed={marking()}
          disabled={nothingYet(props.creative)}
          onClick={() => (marking() ? setMarking(false) : startMarking())}
        >
          <Glyph name="crop" size={18} />
        </button>
        <textarea
          ref={input}
          rows={1}
          maxlength={longestText}
          value={note().text}
          placeholder={props.creative.status === 'done' ? 'Ask for a change' : 'Write a note'}
          aria-label="Note to the agent"
          onFocus={() => {
            setMarking(false);
            setWriting(true);
          }}
          onBlur={() => setWriting(false)}
          onInput={event => updateNote(props.creative.id, { text: event.currentTarget.value })}
        />
        <IconButton
          icon="arrowUp"
          label="Send"
          class="phone-creative-tap phone-creative-send"
          disabled={!ready()}
          // Keeps the keyboard up, so the button does not move away from under the finger.
          onPointerDown={event => event.preventDefault()}
          onClick={() => void send()}
        />
      </div>
    </div>
  );
}
