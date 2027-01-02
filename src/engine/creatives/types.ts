/**
 * Creatives: the shared contract between the engine, the Blender scene server and the Creatives app.
 * See docs/contracts/creatives.md. Types and constants only: nothing here may import engine or renderer code.
 */
import type { ClipTime, Picture, PictureChange, TextContent } from './picture';

/* Records (saved as ~/.unify/creatives/<id>/creative.json) ------------------------------------------------- */

/**
 * starting  the chat is being prepared
 * working   the agent's turn is running
 * waiting   the agent is blocked on an approval or a question in its chat
 * paused    stopped by the user, by a restart of Unify, or because the agent ended its turn unfinished
 * done      the agent finished; a note starts it again
 * error     it cannot continue without the user (see `problem`)
 */
export type CreativeStatus = 'starting' | 'working' | 'waiting' | 'paused' | 'done' | 'error';

export type CreativeKind = 'thumbnail' | 'video';

export interface CreativeFormat {
  /** A preset id from CREATIVE_FORMATS or VIDEO_FORMATS, or "custom". */
  id: string;
  label: string;
  width: number;
  height: number;
  /** Frames per second. Every video has it, no picture does. */
  fps?: number;
}

/**
 * How the agent works, called a style on the screen. It is a folder with STYLE.md, pictures and whatever else it needs
 * (styles.ts), made by an agent in a normal chat. There are no built-in ones. This is what the screen knows of one.
 */
export interface CreativeProcess {
  id: string;
  name: string;
  /** One or two plain sentences for the picker. */
  description: string;
  /** What it makes. */
  kind: CreativeKind;
  /** The start of its instructions, as plain words. */
  excerpt: string;
  /** Its instructions ask for the 3D scene. */
  usesBlender: boolean;
  /** It has a cover picture (see `creativeProcessCover`). Another number means another picture. */
  cover?: number;
}

/** A style folder with something wrong in it. It is shown with the reason and cannot be chosen. */
export interface BrokenProcess {
  id: string;
  /** From its STYLE.md, or the name of its folder. */
  name: string;
  /** Missing when it does not say. */
  kind?: CreativeKind;
  /** What to put right, for the user and for the agent they ask. */
  problem: string;
}

/** A rectangle on the frame, in 0..1 from the top left. Boxes of things out of frame go below 0 or above 1. */
export interface FrameArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneSubject {
  name: string;
  /** Where it is in the camera's view; missing when it is behind the camera or hidden. */
  box?: FrameArea;
  /** Scenery that is meant to run out of frame (floor, sky, walls). Never checked for being cut off. */
  backdrop: boolean;
}

export interface CreativeCheck {
  id: string;
  level: 'ok' | 'warn';
  text: string;
}

/** One thing the agent did, in plain words. */
export interface CreativeStep {
  id: string;
  label: string;
  at: number;
  /** Image file of the picture after this step (see `creativeImage`). */
  frame?: string;
  /** The script failed; the label is still shown. */
  failed?: boolean;
  /** It was done because of a note from the user. */
  fromNote?: boolean;
  /** `frame` shows the 3D scene, not the picture. */
  scene?: boolean;
  /** Video: the second of the video `frame` shows. */
  moment?: number;
}

/** A named stage the agent finished (Blocked in, Posed...). Its layers and 3D scene, if any, are saved to go back to. */
export interface CreativeMilestone {
  id: string;
  name: string;
  at: number;
  frame: string;
  /** `frame` shows the 3D scene: there was no picture yet. */
  scene?: boolean;
}

/** The newest look at the 3D scene, shown in its own small window next to the picture. */
export interface SceneShot {
  /** Image file (see `creativeImage`). */
  frame: string;
  at: number;
  /** Subjects the last step added, moved or changed. */
  changed: string[];
}

/** A file sent with a note: its name as the user knows it, and where the agent can read it. */
export interface CreativeNoteFile {
  name: string;
  path: string;
}

/** A file on its way from the screen, as the chat composer sends them too. */
export interface CreativeUpload {
  name: string;
  mimeType: string;
  /** Base64. */
  data: string;
}

export interface CreativeNote {
  id: string;
  /** Empty when only files were sent. */
  text: string;
  files?: CreativeNoteFile[];
  at: number;
  /** The part of the picture the user marked. */
  area?: FrameArea;
  /** The second of a video that was marked. */
  moment?: number;
  /** The agent has received it. */
  delivered: boolean;
}

/** One file of a style change. Each edit is whole lines: what is there and what replaces it. */
export interface StyleChangeFile {
  /** Relative to the style's folder, with forward slashes. */
  path: string;
  /** A new file, whose one edit has an empty `before`. */
  added?: boolean;
  edits: { before: string; after: string }[];
}

/** Something the agent learned that it suggests to put in its style. Nothing is written until the user accepts it. */
export interface StyleChange {
  id: string;
  at: number;
  title: string;
  /** Plain words: what will be different from now on, and why. */
  description: string;
  styleId: string;
  styleName: string;
  status: 'open' | 'accepted' | 'declined';
  files: StyleChangeFile[];
}

/** A clip that is being rendered or brought in, drawn on the timeline where it will be. */
export interface ClipInMaking {
  id: string;
  /** The name its layer gets, or has when it is made again. */
  name: string;
  /** What is happening to it, in plain words: "Rendering", "Bringing in". */
  label: string;
  /** A sound, so it is on a sound track. */
  sound?: boolean;
  time: Pick<ClipTime, 'start' | 'length' | 'track'>;
  /** 0..1, or missing while that is not known. */
  done?: number;
  /** The newest finished frame, as a small JPEG data URL. */
  frame?: string;
}

/** What the timeline draws of a recording and its player needs to know. Saved next to it as media/<uuid>.json. */
export interface MediaInfo {
  duration: number;
  /** Zero for sound alone. */
  width: number;
  height: number;
  fps: number;
  sound: boolean;
  /**
   * media/<uuid>.strip.jpg: `count` small pictures side by side, evenly spaced over the recording, each from the middle of
   * its part. Missing for sound alone.
   */
  strip?: { file: string; count: number; width: number; height: number };
  /** The loudest point of each of `peaksPerSecond` parts of every second, 0..255. Empty without sound. */
  peaks: number[];
  peaksPerSecond: number;
}

export interface CreativeProject {
  name: string;
  /** Absolute folder path. */
  path: string;
}

export interface Creative {
  id: string;
  /** The Unify chat its agent works in. */
  chatId: string;
  /** The chat whose agent started it with use_app; `awaiting` while that agent still has to hear how it ended. */
  startedBy?: { chatId: string; awaiting?: boolean };
  kind: CreativeKind;
  name: string;
  brief: string;
  project?: CreativeProject;
  processId: string;
  processName: string;
  format: CreativeFormat;
  status: CreativeStatus;
  /** Why it is waiting or stopped, in plain words. */
  problem?: string;
  /** What the agent is doing now, while it works. */
  now?: string;
  createdAt: number;
  updatedAt: number;
  /** The agent's context was cleared and it has not been given the brief again. */
  cleared?: boolean;
  /** The layers the picture is made of, or the clips of the video. Missing on creatives from before there were layers, which only have `frame`. */
  picture?: Picture;
  /** For the undo and redo buttons. Only known while Unify runs. */
  canUndo?: boolean;
  canRedo?: boolean;
  /** Small flat copy of the picture as it is now, for lists. The live view composes `picture` itself. */
  frame?: string;
  /** Goes up with every change of `frame` or `sceneShot`. */
  revision: number;
  /** The agent built a 3D scene. */
  scene?: boolean;
  sceneShot?: SceneShot;
  /** What is in the 3D scene and what the checks found there, as seen in `sceneShot`. */
  subjects: SceneSubject[];
  checks: CreativeCheck[];
  steps: CreativeStep[];
  milestones: CreativeMilestone[];
  notes: CreativeNote[];
  /** Oldest first. Missing until the agent suggests one. */
  styleChanges?: StyleChange[];
  /** The finished picture at the exact format size. A finished video is only written when it is exported, so it has none. */
  final?: { file: string; at: number; width: number; height: number };
}

/* Constants ------------------------------------------------------------------------------------------------ */

export const CREATIVE_FORMATS: readonly CreativeFormat[] = [
  { id: 'wide', label: 'Thumbnail 16:9', width: 1920, height: 1080 },
  { id: 'tall', label: 'Short cover 9:16', width: 1080, height: 1920 },
  { id: 'square', label: 'Square 1:1', width: 1080, height: 1080 },
];
export const VIDEO_FORMATS: readonly CreativeFormat[] = [
  { id: 'video-wide', label: 'Video 16:9', width: 1920, height: 1080, fps: 30 },
  { id: 'video-tall', label: 'Short 9:16', width: 1080, height: 1920, fps: 30 },
  { id: 'video-square', label: 'Square 1:1', width: 1080, height: 1080, fps: 30 },
];
export const VIDEO_RATES: readonly number[] = [24, 30, 60];
export const MIN_FORMAT_SIZE = 128;
export const MAX_FORMAT_SIZE = 4096;
/** Longest side of a live frame. */
export const PREVIEW_LONG_SIDE = 1280;
/** Older steps are dropped from the record (and their frames deleted) beyond this. */
export const MAX_STEPS = 200;

/* Assets a brief or a note can @mention --------------------------------------------------------------------- */

export type CreativeAssetKind = 'model' | 'image' | 'audio' | 'video' | 'animation';

export interface CreativeAsset {
  /** What is typed after the @: the path inside the project with forward slashes. */
  path: string;
  name: string;
  kind: CreativeAssetKind;
}

/* Screen to engine ------------------------------------------------------------------------------------------ */

export interface CreativeDraft {
  kind: CreativeKind;
  brief: string;
  /** Empty for no style. */
  processId: string;
  format: CreativeFormat;
  project?: CreativeProject;
}

/** Every request carries a `requestId` and is answered by one CreativeReply. */
export type CreativeRequest =
  /** Loads everything and starts sending CreativePush messages. */
  | { type: 'creativesOpen' }
  | { type: 'creativeStart'; draft: CreativeDraft }
  /** While the agent works a note waits for its next step; `now` ends the step it is in and hands the note over at once. */
  | { type: 'creativeNote'; id: string; text: string; area?: FrameArea; moment?: number; files?: CreativeUpload[]; mode?: 'now' }
  | { type: 'creativePause'; id: string }
  | { type: 'creativeResume'; id: string }
  /** Writes a suggested change to the style, or sets it aside. Fails when the style no longer has what it changes. */
  | { type: 'creativeStyleChange'; id: string; changeId: string; accept: boolean }
  | { type: 'creativeRename'; id: string; name: string }
  | { type: 'creativeDelete'; id: string }
  /** `longSide` asks for a copy no larger than that; for layers, so the screen never loads full size pictures. */
  | { type: 'creativeImage'; id: string; file: string; longSide?: number }
  /**
   * The user's own changes, already shown on the screen. One request is one undo step: send it when a drag ends, not
   * during it. New text layers and new words go through creativeText, new pictures through creativeAddImage.
   */
  | { type: 'creativeEdit'; id: string; label: string; changes: PictureChange[] }
  | { type: 'creativeUndo'; id: string }
  | { type: 'creativeRedo'; id: string }
  /**
   * Asks for a file and adds it on top, or puts it in place of the pixels of `layer`. In a video the file may also be a
   * recording or a sound, and the new clip starts at `at` seconds on a free track.
   */
  | { type: 'creativeAddImage'; id: string; layer?: string; at?: number }
  /** Draws the words again with these values. Without `layer` it adds a text layer on top, in a video from `at` seconds. */
  | { type: 'creativeText'; id: string; layer?: string; text: TextValues; at?: number }
  /** `file` is the content file of a video or sound clip. */
  | { type: 'creativeMedia'; id: string; file: string }
  | { type: 'creativeAssets'; project?: string; query: string }
  /** Deletes the style's folder. */
  | { type: 'creativeRemoveProcess'; id: string }
  /** Reads the styles again. Changes arrive as `creativeProcesses`. */
  | { type: 'creativeRefreshProcesses' }
  | { type: 'creativeProcessCover'; id: string }
  /** For a video this is answered when the whole file is written; creativeExporting tells how far it is. */
  | { type: 'creativeExport'; id: string }
  | { type: 'creativeStopExport'; id: string }
  /** Downloads the video tools. Answered when they work. */
  | { type: 'creativeInstallVideo' }
  | { type: 'creativeChooseBlender' };

/** What is left out stays as it is, or gets a default in a new layer. */
export type TextValues = Partial<Pick<TextContent, 'text' | 'font' | 'bold' | 'size' | 'color'>>;

export interface CreativesState {
  blender: BlenderState;
  video: VideoState;
  /**
   * What `<creative id>/<file>` is added to for the address of a file in media/ or layers/. Recordings are played from
   * there, in parts (range requests) and readable by a canvas.
   */
  mediaBase: string;
  processes: CreativeProcess[];
  brokenProcesses: BrokenProcess[];
  /** Newest first. */
  creatives: Creative[];
}

export interface BlenderState {
  /** Missing when Blender was not found. */
  path?: string;
}

/** Without the video tools a video cannot use recordings or be exported; still pictures and words work. */
export interface VideoState {
  ready: boolean;
  /** They can be downloaded with creativeInstallVideo. */
  canInstall: boolean;
}

/** What `data` is for each request. Requests not listed answer with no data. */
export interface CreativeReplyData {
  creativesOpen: CreativesState;
  creativeStart: Creative;
  /** A data URL. */
  creativeImage: string;
  creativeAssets: CreativeAsset[];
  /** A data URL. */
  creativeProcessCover: string;
  /** The folder it was exported to, or undefined when the user cancelled the picker. */
  creativeExport: string | undefined;
  creativeMedia: MediaInfo;
  creativeInstallVideo: VideoState;
  /** The id of the layer, or undefined when the user cancelled the picker. */
  creativeAddImage: string | undefined;
  creativeText: string;
  creativeChooseBlender: BlenderState;
}

export type CreativeReply =
  | { type: 'creativeReply'; requestId?: string; ok: true; data?: unknown }
  | { type: 'creativeReply'; requestId?: string; ok: false; message: string };

/** Sent without a request once the screen was opened. */
export type CreativePush =
  | { type: 'creativeChanged'; creative: Creative }
  /**
   * What the agent just did to the picture, sent right before the creativeChanged that holds the result. The screen acts
   * it out: it selects the layer, opens the effect and moves the slider. The agent knows nothing of this.
   */
  | { type: 'creativeEdited'; id: string; label: string; changes: PictureChange[] }
  /** The 3D scene on its way from the last shot to the next one, sent right before the creativeChanged. JPEG data URLs. */
  | { type: 'creativeSceneMotion'; id: string; frames: string[]; changed: string[] }
  /** Everything being made now, often. Not saved; the creativeChanged with the finished clip comes before its entry goes. */
  | { type: 'creativeMaking'; id: string; clips: ClipInMaking[] }
  /** `done` is 0..1; missing when the export ended, failed or was stopped. */
  | { type: 'creativeExporting'; id: string; done?: number }
  | { type: 'creativeRemoved'; id: string }
  | { type: 'creativeProcesses'; processes: CreativeProcess[]; brokenProcesses: BrokenProcess[] };

/* Engine to the Blender scene server (one JSON object per line; replies are prefixed with SCENE_REPLY_PREFIX) ----- */

export const SCENE_REPLY_PREFIX = '@@unify ';

export type CaptureView = 'camera' | 'front' | 'back' | 'left' | 'right' | 'top';

export type SceneCommand =
  /** Opens a .blend, or starts an empty scene with a camera when `blend` is missing. Always sent first. */
  | { op: 'open'; blend?: string; width: number; height: number; fps?: number }
  /** Runs Python. Names defined by one script are still there in the next one. */
  /**
   * `motion` asks for up to `frames` small pictures (00.jpg, 01.jpg...) in `folder` of everything gliding from where it
   * was to where the script put it, within about a second and a half of work. A problem with them never fails the script.
   */
  | { op: 'run'; code: string; motion?: { folder: string; frames: number; longSide: number } }
  /** `subject` frames one subject instead of the whole view; `longSide` is the picture's longest side in pixels. */
  /** `frame` is the frame of the scene's animation to look at. */
  | { op: 'capture'; file: string; view: CaptureView; subject?: string; longSide: number; frame?: number }
  | { op: 'save'; blend: string }
  /**
   * The camera's view at the format size. With `subjects` only those are seen, on a transparent background, while the
   * rest of the scene still lights and shadows them.
   */
  | { op: 'render'; file: string; samples?: number; subjects?: string[] }
  /**
   * Renders `count` frames of the animation from frame `first` into `folder` as 000000.jpg, 000001.jpg... Each is written
   * under another name and then renamed, so a file that is there is complete. `scale` is the share of the format size.
   */
  | { op: 'frames'; folder: string; first: number; count: number; samples?: number; scale: number };

/** Fields are present when they apply to the command. */
export interface SceneReply {
  id: number;
  ok: boolean;
  /** One short paragraph for the agent: the error and the script line it came from. */
  error?: string;
  /** What the script printed, bounded. */
  output?: string;
  /** Sent after every command, also a failed one, because a script can change the scene before it fails. */
  subjects?: SceneSubject[];
  checks?: CreativeCheck[];
  /** After run: the subjects that were added, moved or changed, and the motion pictures written, in order. */
  changed?: string[];
  motion?: string[];
  /** The picture written by capture or render. */
  width?: number;
  height?: number;
}

/** A running Blender with one scene in it. Commands run one at a time, in order. */
export interface SceneSession {
  send(command: SceneCommand, timeoutMs?: number): Promise<SceneReply>;
  /** True until the process exits for any reason. */
  readonly alive: boolean;
  close(): Promise<void>;
}
