/**
 * What the user is writing about each creative: the words, the photos and the marked part of the picture. Kept here so
 * it is still there after going back to the list or losing the connection.
 */
import { createSignal } from 'solid-js';
import { createStore } from 'solid-js/store';
import type { FrameArea } from '@engine/creatives/types';
import type { Photo } from './photos';

export interface NoteDraft {
  text: string;
  photos: Photo[];
  area?: FrameArea;
  /** The second of the video the area is on. */
  moment?: number;
}

const emptyNote: NoteDraft = {
  text: '',
  photos: [],
  area: undefined,
  moment: undefined,
};

const [drafts, setDrafts] = createStore<Record<string, NoteDraft>>({});
/** The next drag on the picture marks a part of it. */
const [marking, setMarking] = createSignal(false);
/** The note is being written, so the picture makes room for the keyboard. */
const [writing, setWriting] = createSignal(false);
export { marking, setMarking, setWriting, writing };

export const noteDraft = (id: string): NoteDraft => drafts[id] ?? emptyNote;

export function updateNote(id: string, change: Partial<NoteDraft>): void {
  setDrafts(id, { ...noteDraft(id), ...change });
}

export const clearNote = (id: string): void => updateNote(id, emptyNote);
