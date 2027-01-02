/**
 * How the apps inside Unify (Creatives, ...) reach the phone. Each app has one channel here; the bridge (index.ts) and
 * the phone (src/companion/bridge/connection.ts) both read this list, so an app is added in one place.
 *
 * An app fits when it talks to the engine like Creatives does:
 *   request  { type, requestId, ...fields }, answered by one { type: reply, requestId, ok: true, data? }
 *            or { type: reply, requestId, ok: false, message }
 *   push     its own message types, sent whenever something changes
 *
 * A reply goes only to the phone that asked. Pushes go only to phones that have the app open (`watchApp`).
 * Leave out of `requests` whatever opens a window or a file picker on the PC: nobody is there to answer it.
 *
 * Runs in Electron main and in the phone's browser: no imports from node, the engine or the renderer.
 */

type Fields = Record<string, unknown>;

export interface AppChannel {
  /** The app's id. The app is on when the feature `apps.<id>` is. */
  id: string;
  name: string;
  /** What a phone may ask, each with a check of its fields. */
  requests: Record<string, (message: Fields) => boolean>;
  reply: string;
  pushes: readonly string[];
  /** A push that may be skipped while a phone is behind, because a newer one follows. */
  canSkip?(message: Fields): boolean;
  /** Files the app shows: addresses on the PC start with `prefix`; the phone gets them from the bridge instead. */
  files?: { prefix: string };
  /** Requests after which the item's chat may send this phone notifications. */
  acts?: readonly string[];
  /** The chat behind each item a message from the engine mentions, as [item id, chat id]. */
  itemChats?(message: Fields): [string, string][];
}

const maxId = 128;
const maxText = 20_000;
const maxFiles = 20;

const isRecord = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown, limit = maxText): value is string => typeof value === 'string' && value.length <= limit;
const isId = (value: unknown): value is string => isText(value, maxId) && value.length > 0;
const isNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
const optional = (value: unknown, check: (value: unknown) => boolean): boolean => value === undefined || check(value);

const anything = (): boolean => true;
const withId = (message: Fields): boolean => isId(message.id);

function isArea(value: unknown): boolean {
  return isRecord(value) && [value.x, value.y, value.width, value.height].every(isNumber);
}

function isUpload(value: unknown): boolean {
  return isRecord(value) && isText(value.name, 300) && isText(value.mimeType, 200) && typeof value.data === 'string';
}

function isCreativeDraft(value: unknown): boolean {
  return isRecord(value)
    && (value.kind === 'thumbnail' || value.kind === 'video')
    && isText(value.brief)
    && isText(value.processId, maxId)
    && isRecord(value.format)
    && isNumber(value.format.width)
    && isNumber(value.format.height)
    && optional(value.project, project => isRecord(project) && isText(project.name, 300) && isText(project.path, 2000));
}

/** [id, chatId] of a creative record. */
function creativeChat(value: unknown): [string, string][] {
  return isRecord(value) && isId(value.id) && isId(value.chatId) ? [[value.id, value.chatId]] : [];
}

/** The screen of Creatives is described in src/engine/creatives/types.ts. Editing layers and the timeline stays on the PC. */
const creatives: AppChannel = {
  id: 'creatives',
  name: 'Creatives',
  requests: {
    creativesOpen: anything,
    creativeStart: message => isCreativeDraft(message.draft),
    creativeNote: message => isId(message.id)
      && isText(message.text)
      && optional(message.area, isArea)
      && optional(message.moment, isNumber)
      && optional(message.mode, mode => mode === 'now')
      && optional(message.files, files => Array.isArray(files) && files.length <= maxFiles && files.every(isUpload)),
    creativePause: withId,
    creativeResume: withId,
    creativeStyleChange: message => isId(message.id) && isId(message.changeId) && typeof message.accept === 'boolean',
    creativeRename: message => isId(message.id) && isText(message.name, 300) && !!message.name.trim(),
    creativeDelete: withId,
    creativeImage: message => isId(message.id) && isText(message.file, 300) && optional(message.longSide, isNumber),
    creativeUndo: withId,
    creativeRedo: withId,
    creativeMedia: message => isId(message.id) && isText(message.file, 300),
    creativeAssets: message => isText(message.query, 300) && optional(message.project, project => isText(project, 2000)),
    creativeRefreshProcesses: anything,
    creativeProcessCover: withId,
    creativeStopExport: withId,
  },
  reply: 'creativeReply',
  // creativeEdited and creativeSceneMotion only act out the agent's work in the desktop's editor.
  pushes: ['creativeChanged', 'creativeMaking', 'creativeExporting', 'creativeRemoved', 'creativeProcesses'],
  // The empty list says that nothing is being made any more, so it always arrives.
  canSkip: message => message.type === 'creativeMaking' && Array.isArray(message.clips) && message.clips.length > 0,
  files: { prefix: 'unify-creative://files/' },
  acts: ['creativeStart', 'creativeNote', 'creativeResume'],
  itemChats(message) {
    if (message.type === 'creativeChanged') return creativeChat(message.creative);
    if (!isRecord(message.data)) return [];
    return Array.isArray(message.data.creatives) ? message.data.creatives.flatMap(creativeChat) : creativeChat(message.data);
  },
};

function isSchedule(value: unknown): boolean {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case 'once':
      return isNumber(value.at);
    case 'interval':
      return isNumber(value.every) && (value.unit === 'minutes' || value.unit === 'hours');
    case 'weekly':
      return Array.isArray(value.days) && value.days.length <= 7 && value.days.every(isNumber) && isText(value.time, 5);
    default:
      return false;
  }
}

function isTaskDraft(value: unknown): boolean {
  return isRecord(value)
    && isText(value.name, 300)
    && isText(value.prompt)
    && optional(value.project, project => isRecord(project) && isText(project.name, 300) && isText(project.path, 2000))
    && optional(value.model, model => isText(model, 300))
    && isSchedule(value.schedule)
    && (value.background === 'tray' || value.background === 'open')
    && (value.access === 'ask' || value.access === 'full');
}

/** The chat of a task's newest run. */
function taskChat(value: unknown): [string, string][] {
  if (!isRecord(value) || !isId(value.id) || !Array.isArray(value.runs)) return [];
  const newest: unknown = value.runs[0];
  return isRecord(newest) && isId(newest.chatId) ? [[value.id, newest.chatId]] : [];
}

/** Agent tasks that start by themselves: src/engine/scheduler/types.ts. */
const scheduler: AppChannel = {
  id: 'scheduler',
  name: 'Scheduler',
  requests: {
    schedulerOpen: anything,
    schedulerSave: message => optional(message.id, isId) && isTaskDraft(message.draft),
    schedulerToggle: message => isId(message.id) && typeof message.enabled === 'boolean',
    schedulerRun: withId,
    schedulerStop: withId,
    schedulerDelete: withId,
  },
  reply: 'schedulerReply',
  pushes: ['schedulerChanged', 'schedulerRemoved'],
  acts: ['schedulerRun'],
  itemChats(message) {
    if (message.type === 'schedulerChanged') return taskChat(message.task);
    if (!isRecord(message.data)) return [];
    return Array.isArray(message.data.tasks) ? message.data.tasks.flatMap(taskChat) : taskChat(message.data);
  },
};

export const APP_CHANNELS: readonly AppChannel[] = [creatives, scheduler];

export const appChannel = (id: string): AppChannel | undefined => APP_CHANNELS.find(channel => channel.id === id);

/** The app that answers this kind of request from a phone. */
export const channelOfRequest = (type: string): AppChannel | undefined => (
  APP_CHANNELS.find(channel => Object.prototype.hasOwnProperty.call(channel.requests, type))
);

/** The app this message from the engine belongs to, and whether it answers a request. */
export function channelOfMessage(type: string): { channel: AppChannel; reply: boolean } | undefined {
  for (const channel of APP_CHANNELS) {
    if (channel.reply === type) return { channel, reply: true };
    if (channel.pushes.includes(type)) return { channel, reply: false };
  }
  return undefined;
}

/** A well formed request that a phone may make, with the app it is for. */
export function allowedRequest(value: unknown): AppChannel | undefined {
  if (!isRecord(value) || typeof value.type !== 'string' || !isId(value.requestId)) return undefined;
  const channel = channelOfRequest(value.type);
  return channel?.requests[value.type](value) ? channel : undefined;
}
