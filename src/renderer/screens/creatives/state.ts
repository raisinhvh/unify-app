/**
 * What the Creatives screen knows: the creatives, the processes and whether Blender was found. Plain module state,
 * so a selection, a half written note or a draft is still there when the user comes back to the screen.
 *
 * The engine sends whole records. They are merged into the store by id, so only what changed is drawn again and the
 * pictures on screen never blink.
 */
import { createRoot, createMemo, createSignal } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type {
  Creative,
  CreativeDraft,
  CreativeKind,
  CreativeNote,
  CreativesState,
  FrameArea,
} from '@engine/creatives/types';
import type { NoticeData } from '../../components/Notice';
import { readPersisted, writePersisted } from '../../persist';
import { navigate } from '../../router';
import { openChatFromList } from '../chats/openChat';
import { viewState } from '../../store';
import { liveNow } from './activity';
import { creativeRequest, onCreativePush } from './adapter';

interface CreativesStore extends CreativesState {
  /** The engine answered at least once. */
  opened: boolean;
}

const [store, setStore] = createStore<CreativesStore>({
  opened: false,
  blender: {},
  video: { ready: false, canInstall: false },
  mediaBase: '',
  processes: [],
  brokenProcesses: [],
  creatives: [],
});

export const creativesStore = store;

const [selectedId, setSelectedId] = createSignal(readPersisted<string>('creatives.selected', ''));
const [creating, setCreating] = createSignal(false);
const [notice, setNotice] = createSignal<NoticeData>();

/** True while the New creative view is open over the work view. */
export { creating, setCreating, notice, setNotice };

/** The creative in the middle of the screen: the chosen one, or the newest. */
export const selectedCreative = createRoot(() => createMemo<Creative | undefined>(
  () => store.creatives.find(creative => creative.id === selectedId()) ?? store.creatives[0],
));

export function selectCreative(id: string): void {
  setSelectedId(id);
  writePersisted('creatives.selected', id);
}

/**
 * Shows one creative when the screen opens, also before the creatives are loaded: the id is looked up in the list as it
 * is then, and the newest one is shown when it is gone.
 */
export function showCreative(id: string): void {
  setCreating(false);
  selectCreative(id);
}

/** Shows why something did not work, in the words the engine used. */
export function report(error: unknown): void {
  setNotice({
    message: error instanceof Error ? error.message : String(error),
    tone: 'error',
  });
}

const newestFirst = (creatives: Creative[]): Creative[] => (
  [...creatives].sort((first, second) => second.createdAt - first.createdAt)
);

/**
 * The revision the picture had when a note was seen to reach the agent, by note id. Until a newer frame comes the
 * note stays on the picture. Notes that were already delivered when they were first loaded are not in here.
 */
const [deliveredRevisions, setDeliveredRevisions] = createStore<Record<string, number>>({});

function rememberDeliveries(before: Creative | undefined, after: Creative): void {
  for (const note of after.notes) {
    const previous = before?.notes.find(item => item.id === note.id);
    if (note.delivered && previous && !previous.delivered) setDeliveredRevisions(note.id, after.revision);
  }
}

/** True from sending until the agent has the note and has made its next picture. */
export function noteIsFresh(creative: Creative, note: CreativeNote): boolean {
  if (!note.delivered) return true;
  const revision = deliveredRevisions[note.id];
  return revision !== undefined && creative.revision <= revision;
}

/** Kept so many, newest last. */
const maxAnchors = 200;

/**
 * The newest entry of the creative's chat when a note was sent, by note id. Notes that reach the agent in the middle
 * of its work are no messages in that chat, so this is how the little chat knows where they belong.
 */
const [anchors, setAnchors] = createStore<Record<string, string>>(readPersisted('creatives.noteAnchors', {}));
export const noteAnchors = anchors;

function rememberAnchors(before: Creative | undefined, after: Creative): void {
  const last = viewState.timeline[after.chatId]?.at(-1)?.id;
  if (!before || !last) return;
  const sent = after.notes.filter(note => !before.notes.some(item => item.id === note.id));
  if (!sent.length) return;
  for (const note of sent) setAnchors(note.id, last);
  writePersisted('creatives.noteAnchors', Object.fromEntries(Object.entries(anchors).slice(-maxAnchors)));
}

function upsert(creative: Creative): void {
  const before = store.creatives.find(item => item.id === creative.id);
  rememberDeliveries(before, creative);
  rememberAnchors(before, creative);
  const index = store.creatives.findIndex(item => item.id === creative.id);
  if (index >= 0) setStore('creatives', index, reconcile(creative, { key: 'id' }));
  else setStore('creatives', newestFirst([...store.creatives, creative]));
}

function remove(id: string): void {
  setStore('creatives', creatives => creatives.filter(creative => creative.id !== id));
}

onCreativePush(push => {
  switch (push.type) {
    case 'creativeChanged':
      upsert(push.creative);
      break;
    // The director (director.ts), the 3D window (sceneMotion.ts) and making.ts listen for these themselves.
    case 'creativeEdited':
    case 'creativeSceneMotion':
    case 'creativeMaking':
    case 'creativeExporting':
      break;
    case 'creativeRemoved':
      remove(push.id);
      break;
    case 'creativeProcesses':
      setStore('processes', reconcile(push.processes, { key: 'id' }));
      setStore('brokenProcesses', reconcile(push.brokenProcesses, { key: 'id' }));
      break;
  }
});

/** Loads everything. Called each time the screen opens, so it also catches up after the engine was restarted. */
export async function openCreatives(): Promise<void> {
  try {
    const state = await creativeRequest('creativesOpen', {});
    setStore('blender', reconcile(state.blender));
    setStore('video', reconcile(state.video));
    setStore('mediaBase', state.mediaBase);
    setStore('processes', reconcile(state.processes, { key: 'id' }));
    setStore('brokenProcesses', reconcile(state.brokenProcesses, { key: 'id' }));
    setStore('creatives', reconcile(newestFirst(state.creatives), { key: 'id' }));
    setStore('opened', true);
  } catch (error) {
    setNotice({
      message: error instanceof Error ? error.message : String(error),
      tone: 'error',
      action: {
        label: 'Try again',
        run: () => {
          setNotice(undefined);
          void openCreatives();
        },
      },
    });
  }
}

/** Runs a request that answers with nothing; a failure becomes a notice. True when it worked. */
export async function attempt(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

export async function startCreative(draft: CreativeDraft): Promise<boolean> {
  return attempt(async () => {
    const creative = await creativeRequest('creativeStart', { draft });
    upsert(creative);
    selectCreative(creative.id);
    setCreating(false);
  });
}

export function sendNote(id: string, text: string, area?: FrameArea, moment?: number): Promise<boolean> {
  return attempt(() => creativeRequest('creativeNote', {
    id,
    text,
    ...(area ? { area } : {}),
    ...(area && moment !== undefined ? { moment } : {}),
  }));
}

export const pauseCreative = (id: string) => attempt(() => creativeRequest('creativePause', { id }));
export const resumeCreative = (id: string) => attempt(() => creativeRequest('creativeResume', { id }));
export const renameCreative = (id: string, name: string) => (
  attempt(() => creativeRequest('creativeRename', { id, name }))
);
export const deleteCreative = (id: string) => attempt(() => creativeRequest('creativeDelete', { id }));

/** Puts a change the agent suggested in its style, or sets it aside. */
export const answerStyleChange = (id: string, changeId: string, accept: boolean) => (
  attempt(() => creativeRequest('creativeStyleChange', { id, changeId, accept }))
);

export function exportCreative(id: string): Promise<boolean> {
  return attempt(async () => {
    const folder = await creativeRequest('creativeExport', { id });
    if (folder) {
      setNotice({
        message: `Exported to ${folder}`,
        tone: 'info',
      });
    }
  });
}

export function chooseBlender(): Promise<boolean> {
  return attempt(async () => {
    const blender = await creativeRequest('creativeChooseBlender', {});
    setStore('blender', reconcile(blender));
  });
}

/** Without them a video cannot use recordings or be exported. */
export function installVideoTools(): Promise<boolean> {
  return attempt(async () => {
    const video = await creativeRequest('creativeInstallVideo', {});
    setStore('video', reconcile(video));
  });
}

export const stopExport = (id: string) => attempt(() => creativeRequest('creativeStopExport', { id }));

/** Looks for styles that were written since. Quiet, because the ones already shown are still good. */
export const refreshProcesses = () => creativeRequest('creativeRefreshProcesses', {}).catch(() => undefined);

export const removeProcess = (id: string) => attempt(() => creativeRequest('creativeRemoveProcess', { id }));

export function openCreativeChat(creative: Creative): void {
  navigate('chats');
  openChatFromList(creative.chatId, false);
}

/* Words ------------------------------------------------------------------------------------------------------ */

export const isRunning = (creative: Creative): boolean => creative.status === 'starting' || creative.status === 'working';

/** The one line under a creative's name. */
export function statusLine(creative: Creative): string {
  switch (creative.status) {
    case 'starting':
    case 'working':
      return liveNow(creative);
    case 'waiting':
      return creative.problem ? `Needs you: ${creative.problem}` : 'Needs you';
    case 'paused':
      return 'Paused';
    case 'done':
      return 'Finished';
    case 'error':
      return creative.problem ?? 'Something went wrong';
  }
}

/* New creative draft ----------------------------------------------------------------------------------------- */

export interface NewCreativeDraft {
  kind: CreativeKind;
  brief: string;
  /** What was chosen for a thumbnail. */
  processId: string;
  formatId: string;
  customWidth: string;
  customHeight: string;
  /** What was chosen for a video, kept apart. */
  videoProcessId: string;
  videoFormatId: string;
  videoWidth: string;
  videoHeight: string;
  fps: number;
  /** Missing: the project the user is in. Empty: no project. */
  projectPath?: string;
}

const emptyDraft: NewCreativeDraft = {
  kind: 'thumbnail',
  brief: '',
  processId: '',
  formatId: 'wide',
  customWidth: '1280',
  customHeight: '720',
  videoProcessId: '',
  videoFormatId: 'video-wide',
  videoWidth: '1920',
  videoHeight: '1080',
  fps: 30,
};

const [draft, setDraftStore] = createStore<NewCreativeDraft>({
  ...emptyDraft,
  ...readPersisted<Partial<NewCreativeDraft>>('creatives.draft', {}),
});

export const newDraft = draft;

export function updateDraft(change: Partial<NewCreativeDraft>): void {
  setDraftStore(change);
  writePersisted('creatives.draft', { ...draft });
}
