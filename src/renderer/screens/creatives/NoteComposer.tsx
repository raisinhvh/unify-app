/**
 * Where the user tells the agent what to change: words, mentions and a marked part of the picture. What is marked in a
 * video is about one moment, so the note says which.
 */
import { createEffect, createMemo, createRoot, createSignal, on, Show, type JSX } from 'solid-js';
import { createStore } from 'solid-js/store';
import type { Creative } from '@engine/creatives/types';
import { Button, IconButton } from '../../components';
import { Collapse, Presence } from '../../motion';
import { Crop } from './Crop';
import { MentionBox } from './MentionBox';
import { fps, frame, isVideo, pause, playing } from './player';
import { isRunning, noteIsFresh, sendNote } from './state';
import { clock } from './timelineView';
import { canEdit, markedArea, marking, setMarkedArea, showView, startMarking, stopMarking, tool } from './view';

/** Unsent words of each creative, kept while the user looks at another one. */
const [drafts, setDrafts] = createStore<Record<string, string>>({});

/** The second of the video that was marked. Shared, because the box under the picture and the chat's show one note. */
const [moment, setMoment] = createSignal<number>();
createRoot(() => {
  createEffect(on(markedArea, area => setMoment(area && isVideo() ? frame() / fps() : undefined)));
});

export function NoteComposer(props: {
  creative: Creative;
  frameUrl: string | undefined;
  ref: (input: HTMLTextAreaElement) => void;
}): JSX.Element {
  const [sending, setSending] = createSignal(false);
  createEffect(() => {
    if (marking() && playing()) pause();
  });

  const text = () => drafts[props.creative.id] ?? '';
  const canSend = () => !!text().trim() && !sending();

  const send = async () => {
    if (!canSend()) return;
    const { id } = props.creative;
    const words = text().trim();
    const area = markedArea();
    const when = moment();
    setSending(true);
    setDrafts(id, '');
    setMarkedArea(undefined);
    stopMarking();
    showView(props.creative, undefined);
    const sent = await sendNote(id, when === undefined ? words : `At ${clock(when)}: ${words}`, area && { ...area }, when);
    if (!sent) {
      // Give everything back, unless the user already wrote something new.
      if (!drafts[id]) setDrafts(id, words);
      if (props.creative.id === id && area && !markedArea()) {
        setMarkedArea(area);
        setMoment(when);
      }
    }
    setSending(false);
  };

  /** Where the newest note is on its way. The last words stay while the line fades. */
  const status = createMemo<{ shown: boolean; text: string }>(previous => {
    const note = props.creative.notes.at(-1);
    if (!note || !noteIsFresh(props.creative, note)) return { shown: false, text: previous.text };
    if (note.delivered) return { shown: true, text: 'The AI has your note' };
    return {
      shown: true,
      text: isRunning(props.creative) ? 'Sent. The AI gets it at its next step' : 'Sent. The AI is starting on it',
    };
  }, { shown: false, text: '' });

  const placeholder = () => (props.creative.status === 'done'
    ? 'Ask for a change'
    : 'Tell the AI what to change');

  return (
    <div class="creative-composer-area">
      <div class="creative-note-status type-label" role="status">
        <Presence
          when={status().shown}
          from={1}
          offsetY={4}
          enter="panel"
        >
          <span>{status().text}</span>
        </Presence>
      </div>
      <div class="creative-composer">
        <Collapse open={!!markedArea()}>
          <div class="creative-marked-line">
            {/* The picture at hand is the newest one, not the moment of the video that was marked. */}
            <Show when={!isVideo()}>
              <Crop
                url={props.frameUrl}
                area={markedArea()}
                format={props.creative.format}
                size={28}
              />
            </Show>
            <span class="type-label">Only about the marked area</span>
            <IconButton
              icon="close"
              label="Remove the area"
              size="small"
              onClick={() => setMarkedArea(undefined)}
            />
            <Show when={moment() === undefined ? undefined : clock(moment()!)}>
              {when => (
                <span class="creative-marked-moment type-label">
                  {`At ${when()}`}
                  <IconButton
                    icon="close"
                    label="Leave the time out"
                    size="small"
                    onClick={() => setMoment(undefined)}
                  />
                </span>
              )}
            </Show>
          </div>
        </Collapse>
        <div class="creative-composer-row">
          <MentionBox
            ref={props.ref}
            value={text()}
            onInput={next => setDrafts(props.creative.id, next)}
            label="Note to the AI"
            placeholder={placeholder()}
            subjects={props.creative.subjects}
            frameUrl={props.frameUrl}
            format={props.creative.format}
            project={props.creative.project?.path}
            placement="top-start"
            onSubmit={() => void send()}
          />
          <div class="creative-composer-actions">
            {/* With layers on screen the switch above the picture does this. */}
            <Show when={!canEdit(props.creative)}>
              <Button
                variant="secondary"
                class={tool() === 'mark' ? 'active' : ''}
                aria-pressed={tool() === 'mark'}
                disabled={!props.creative.frame}
                onClick={() => (tool() === 'mark' ? stopMarking() : startMarking(props.creative))}
              >
                Mark area
              </Button>
            </Show>
            <Button
              variant="primary"
              disabled={!canSend()}
              onClick={() => void send()}
            >
              Send
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
