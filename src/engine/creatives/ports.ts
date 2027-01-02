/** What the creatives manager needs from the rest of Unify, so it can be tested without an app or Blender. */
import type { ToolpackResult } from '../toolpacks/types';
import type { Pixels } from './compose';
import type { AudioContent, Picture, TextContent, VideoContent } from './picture';
import type {
  BlenderState, BrokenProcess, Creative, CreativeDraft, CreativeFormat, CreativeProcess, CreativeProject, CreativePush, CreativeReplyData,
  CreativeRequest, CreativeUpload, MediaInfo, SceneSession, VideoState,
} from './types';

export interface CreativesHost {
  /** Makes the background chat a creative's agent works in and returns its id. Throws a readable error when no model is set up. */
  createChat(options: { name: string; project?: CreativeProject }): Promise<string>;
  /**
   * Starts a turn, or queues it behind the running one; with `now` the running one is ended for it. `shown` is what the
   * chat displays for it.
   * Rejects when the turn could not start. How a turn goes is reported through CreativesApi.setTurn.
   */
  prompt(chatId: string, text: string, shown: string, now?: boolean): Promise<void>;
  /** Stops the chat's turn. */
  stop(chatId: string): void;
  renameChat(chatId: string, name: string): void;
  /** The chat no longer belongs to a creative and becomes a normal chat in the chat list. */
  releaseChat(chatId: string): void;
  /** The chat's own folder for working files, which may not exist yet. Undefined when the chat is not loaded. */
  chatFolder(chatId: string): string | undefined;
  /**
   * Copies any readable picture to `target` as an upright PNG with its transparency, no larger than `longSide`.
   * Returns the size of the PNG. Throws a readable error when the file is not a picture.
   */
  importPicture(source: string, target: string, longSide: number): Promise<{ width: number; height: number }>;
  /** Draws words to a PNG cropped to the letters, on a transparent background. Lines break only at \n. */
  drawText(text: Pick<TextContent, 'text' | 'font' | 'bold' | 'size' | 'color'>, target: string): Promise<{ width: number; height: number }>;
  /** The pixels of a picture, no larger than `longSide` when that is given. */
  readPixels(file: string, longSide?: number): Promise<Pixels>;
  /** Writes pixels to a file; its extension (.jpg or .png) picks the format. */
  writePixels(pixels: Pixels, target: string): Promise<void>;
  /** Sends a message to every open window. */
  push(message: CreativePush): void;
  /**
   * A creative that the agent of another chat started has changed, also while the Creatives screen was never opened. Its
   * record is the live one: read it at once and keep nothing of it. True when that agent has now been told how it ended.
   */
  agentWorkChanged?(work: AgentWork): boolean;
  agentWorkRemoved?(work: AgentWork): void;
  /** Lets the user pick a folder or a file; undefined when they cancel. */
  pick(options: { kind: 'folder' | 'file'; title: string }): Promise<string | undefined>;
  log(line: string): void;
}

export interface BlenderLauncher {
  /** The Blender that would be used now. */
  find(): Promise<BlenderState>;
  /** Remembers a program the user picked. Throws a readable error when it is not a working Blender. */
  choose(path: string): Promise<BlenderState>;
  /** Starts a headless Blender in the creative's folder. Throws a readable error when there is none. */
  start(folder: string): Promise<SceneSession>;
}

/** What a recording the agent asks about looks and sounds like, without bringing it in. */
export interface Footage {
  info: Omit<MediaInfo, 'strip' | 'peaks' | 'peaksPerSecond'>;
  /** Small pictures in rows, each with its time written on it. Missing for sound alone. */
  sheet?: { data: Buffer; times: number[] };
  /** Seconds where the picture changes at once. */
  cuts: number[];
  /** One number per part of `loudnessStep` seconds, 0 (silence) to 1. */
  loudness: number[];
  loudnessStep: number;
}

/**
 * ffmpeg and the worker that draws frames. Files named "media" are absolute paths into a creative's media folder. Every
 * problem is a readable error; an aborted `signal` ends the work, removes what was half written and throws.
 */
export interface VideoTools {
  find(): Promise<VideoState>;
  install(): Promise<VideoState>;
  /**
   * Brings a video or sound file into `folder` (<creative>/media) under a new id: the copy the screen plays, the strip and
   * the sidecar. A small original is copied too, a large one is only remembered by its path.
   */
  importMedia(source: string, folder: string, options?: VideoWork): Promise<VideoContent | AudioContent>;
  /** The same from finished frames 000000.jpg, 000001.jpg... in `frames`, which are the original. */
  importFrames(frames: string, fps: number, folder: string, options?: VideoWork): Promise<VideoContent>;
  /** Reads a sidecar. */
  info(media: string): Promise<MediaInfo>;
  /**
   * Looks at any video or sound file: `count` pictures spread over `from`..`to` (seconds, default all of it), so the agent
   * can go closer and closer.
   */
  look(source: string, options: { count: number; from?: number; to?: number; signal?: AbortSignal }): Promise<Footage>;
  /** What the video shows at these frames, no larger than `longSide`. Works without ffmpeg when no recording is shown. */
  stills(job: VideoJob, frames: readonly number[], longSide: number, signal?: AbortSignal): Promise<Pixels[]>;
  /** Writes the finished video, with its sound, to `target` (.mp4). */
  export(job: VideoJob, target: string, options?: VideoWork): Promise<void>;
  /** Stops everything still running. */
  dispose(): void;
}

export interface VideoWork {
  /** 0..1 */
  onProgress?(done: number): void;
  signal?: AbortSignal;
}

export interface VideoJob {
  picture: Picture;
  /** With `fps`. */
  format: CreativeFormat;
  /** The creative's folder, which the files of the layers are in. */
  folder: string;
}

export interface CreativeMessage {
  text: string;
  files?: CreativeUpload[];
}

/** A creative the agent of another chat started, and the folder its files are in. */
export interface AgentWork {
  creative: Creative;
  folder: string;
}

/** What the agent of a normal chat can do here. It reaches only what it started itself. */
export interface CreativesForAgent {
  start(draft: CreativeDraft): Promise<AgentWork>;
  /** Oldest first. */
  list(): AgentWork[];
  /** Sends a note to the creative's own agent, which also gets a finished one going again. */
  note(id: string, text: string): Promise<AgentWork>;
  pause(id: string): AgentWork;
  styles(): Promise<{ usable: CreativeProcess[]; broken: BrokenProcess[] }>;
}

/** The manager's public face, used by host/creatives.ts. */
export interface CreativesApi {
  request<T extends CreativeRequest['type']>(message: Extract<CreativeRequest, { type: T }>): Promise<T extends keyof CreativeReplyData ? CreativeReplyData[T] : void>;
  /** For the agent of this chat, which is not a creative's own. */
  forAgent(chatId: string): CreativesForAgent;
  /** The creative a chat belongs to, by the chat's id. */
  ownsChat(chatId: string): boolean;
  /** Runs one creative_* tool for a chat. Never throws: problems come back as isError results. */
  callTool(chatId: string, tool: string, args: Record<string, unknown>): Promise<ToolpackResult>;
  /** Reads the styles again after an agent may have written one. Does nothing until the screen was opened. */
  refreshStyles(): Promise<void>;
  /**
   * Every change of the chat's turn, whoever started it: the manager, a message typed in the chat, or Unify itself.
   * `stopped` is an end the user asked for, `ended` any other end. Either can be followed by `running` at once (a queued
   * message, a fresh session after a checkpoint), so the manager waits a moment before it believes an end.
   */
  setTurn(chatId: string, state: 'running' | 'stopped' | 'ended'): void;
  /** The chat is blocked on an approval or a question (its text), or no longer blocked (undefined). */
  setWaiting(chatId: string, reason: string | undefined): void;
  /**
   * The user clears the agent's context. Stops its work, runs `clear`, and has the fresh agent told everything again: at
   * once when it was working or `note` has something, otherwise with the next note or resume. A chat without a creative is
   * just cleared. Rejects when `clear` does.
   */
  clearContext(chatId: string, clear: () => Promise<void>, note?: CreativeMessage): Promise<void>;
  /** A message typed in the chat itself. True when it was taken as a note, because the agent first has to get the brief. */
  message(chatId: string, note: CreativeMessage): Promise<boolean>;
  /** The user deleted the chat in the chat list: the creative stays, paused with a problem. */
  chatDeleted(chatId: string): void;
  /** Saves everything and closes every Blender. */
  dispose(): Promise<void>;
}
