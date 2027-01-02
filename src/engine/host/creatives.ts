/**
 * Creatives (docs/contracts/creatives.md): connects the manager in engine/creatives/ to chats, tools and windows.
 * The manager and its Blender code load on first use, so an unopened Creatives screen costs nothing.
 * Creatives is an app the user enables (`apps.creatives`): while it is off nothing here loads or runs.
 */
import type { Host as ExtensionHost } from '../extension';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import * as vscode from 'vscode';
import type { CreativesApi, CreativesHost } from '../creatives/ports';
import { creativeStylesFolder, setActiveStylesFolder } from '../creatives/stylesFolder';
import type { CreativeReply, CreativeRequest, CreativesState } from '../creatives/types';
import type { DelegateResult } from '../delegate/host';
import { chatStoragePath } from '../runtime/chatStorage';
import { recklessReason } from '../runtime/reckless';
import type { SidebarHostMessage } from '../sidebar/view';
import { loadSharp } from '../unify/media/store';
import { getUnifyFeature, onUnifyFeatureChange, unifyHome } from '../unify/settings';
import { agentWorkChanged, agentWorkRemoved } from './creativesApp';
import type { Chat } from './types';

/** Why a request or a chat of a creative is refused while the app is off. */
export const CREATIVES_OFF = 'Creatives is turned off. Enable it in Apps.';

export const creativesEnabled = (): boolean => getUnifyFeature('apps.creatives');

interface HostCreatives {
  loading?: Promise<CreativesApi>;
  /** The last manager being closed: the next one waits, so two never write the same files. */
  closing?: Promise<void>;
  /** Prompts whose turn has not begun yet, by chat: called when it does. */
  starting: Map<string, () => void>;
}

const hosts = new WeakMap<ExtensionHost, HostCreatives>();

function hostCreatives(host: ExtensionHost): HostCreatives {
  let state = hosts.get(host);
  if (!state) hosts.set(host, state = { starting: new Map() });
  return state;
}

/** Lets agents write styles. The folder has to be there first: sandboxes cannot open one that is missing. */
export function prepareStylesFolder(host: ExtensionHost): void {
  if (!creativesEnabled()) return setActiveStylesFolder(undefined);
  const folder = creativeStylesFolder(unifyHome());
  try {
    mkdirSync(folder, { recursive: true });
    setActiveStylesFolder(folder);
  } catch (error) {
    host.output.appendLine(`Creatives: could not make the styles folder: ${String(error)}`);
  }
}

/** The manager, loaded and started on the first call. A failed start is tried again on the next one. */
export function creativesManager(this: ExtensionHost): Promise<CreativesApi> {
  if (!creativesEnabled()) return Promise.reject(new Error(CREATIVES_OFF));
  const state = hostCreatives(this);
  if (state.loading) return state.loading;
  const closing = state.closing;
  const loading: Promise<CreativesApi> = (async () => {
    await closing;
    const [{ createCreatives }, { createBlenderLauncher }, { createVideoTools }] = await Promise.all([
      import('../creatives/manager'), import('../creatives/blender'), import('../creatives/videoTools'),
    ]);
    const root = join(unifyHome(), 'creatives');
    const log = (line: string): void => this.output.appendLine(`Creatives: ${line}`);
    const manager = createCreatives({
      root,
      host: managerHost(this, log),
      blender: createBlenderLauncher({ dataFolder: root, log }),
      video: createVideoTools({ dataFolder: root, log, workerPath: join(this.context.extensionPath, 'dist', 'creatives-frame-worker.js') }),
      mediaBase: 'unify-creative://files/',
    });
    // A creative that is gone (its folder was removed, say) must not keep its chat hidden.
    for (const { id, creative } of this.sessions()) if (creative && !manager.ownsChat(id)) release(this, id, log);
    return manager;
  })().catch(error => {
    if (state.loading === loading) state.loading = undefined;
    throw error;
  });
  return state.loading = loading;
}

/** Puts every creative at work on pause, so it does not come back later as one that Unify was closed on. */
async function pauseAll(manager: CreativesApi): Promise<void> {
  const { creatives } = await manager.request({ type: 'creativesOpen' }) as CreativesState;
  for (const { id, status } of creatives) {
    if (status === 'starting' || status === 'working' || status === 'waiting') await manager.request({ type: 'creativePause', id });
  }
}

/** Disposes the manager, if one was loaded or is loading, and lets the next call load a fresh one. */
function closeManager(host: ExtensionHost, pause: boolean): Promise<void> {
  const state = hosts.get(host);
  const loading = state?.loading;
  if (!state || !loading) return state?.closing ?? Promise.resolve();
  state.loading = undefined;
  const before = state.closing;
  const log = (error: unknown): void => host.output.appendLine(`Creatives: ${String(error)}`);
  return state.closing = (async () => {
    await before;
    const manager = await loading.catch(() => undefined);
    if (!manager) return;
    // Closing goes on even when pausing fails: Blender must not stay open.
    if (pause) await pauseAll(manager).catch(log);
    await manager.dispose();
  })().catch(log);
}

/** Stops everything the app is running. Chats of creatives stay flagged, so they stay out of the chat list. */
function turnOff(host: ExtensionHost): void {
  setActiveStylesFolder(undefined);
  const { starting } = hostCreatives(host);
  for (const [chatId, chat] of host.chats) {
    if (chat.record.creative && (chat.running || chat.queue.length || starting.has(chatId))) host.cancel(true, chatId);
  }
  void closeManager(host, true);
}

/** Follows the app being enabled and turned off while Unify runs. Returns the unsubscribe function. */
export function watchCreativesApp(host: ExtensionHost): () => void {
  return onUnifyFeatureChange(id => {
    if (id !== 'apps.creatives') return;
    if (creativesEnabled()) prepareStylesFolder(host);
    else turnOff(host);
  });
}

/** The parts of sharp the picture work uses, more than the media store declares. */
interface Sharp {
  metadata(): Promise<{ width?: number; height?: number }>;
  rotate(): Sharp;
  resize(options: { width: number; height: number; fit: 'inside'; withoutEnlargement: boolean }): Sharp;
  toColourspace(space: 'srgb'): Sharp;
  ensureAlpha(): Sharp;
  flatten(options: { background: string }): Sharp;
  raw(): Sharp;
  png(): Sharp;
  jpeg(options: { quality: number }): Sharp;
  toBuffer(): Promise<Buffer>;
  toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }>;
}
type SharpInput =
  | string
  | Buffer
  | { text: { text: string; font: string; rgba: boolean; dpi: number } };
type SharpFactory = (input: SharpInput, options?: { raw: { width: number; height: number; channels: 4 } }) => Sharp;

const MAX_TEXT_SIDE = 8192;
const MAX_TEXT_PIXELS = 24_000_000;

function sharpImages(): SharpFactory {
  const sharp = loadSharp() as unknown as SharpFactory | undefined;
  if (!sharp) throw new Error('This copy of Unify cannot read pictures.');
  return sharp;
}

async function writeTo(target: string, data: Buffer): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data);
}

/** File system errors stay as they are; anything else means the picture itself is the problem. */
async function reading<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).syscall) throw error;
    throw new Error('That file is not a picture Unify can read. Use a PNG, JPG or WebP file.');
  }
}

const inside = (longSide: number) => ({ width: longSide, height: longSide, fit: 'inside' as const, withoutEnlargement: true });

const importPicture: CreativesHost['importPicture'] = async (source, target, longSide) => {
  const sharp = sharpImages();
  const { data, info } = await reading(() => sharp(source).rotate().resize(inside(longSide)).toColourspace('srgb').png()
    .toBuffer({ resolveWithObject: true }));
  await writeTo(target, data);
  return { width: info.width, height: info.height };
};

const escapeMarkup = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const drawText: CreativesHost['drawText'] = async ({ text, font, bold, size, color }, target) => {
  const sharp = sharpImages();
  const lines = text.split('\n');
  // Refused before drawing: a huge request would hold gigabytes.
  const width = Math.max(...lines.map(line => line.length)) * size * 0.7;
  const height = lines.length * size * 1.4;
  const tooLarge = 'That text is too large. Use a smaller size or shorter lines.';
  if (width > MAX_TEXT_SIDE * 1.5 || height > MAX_TEXT_SIDE || width * height > MAX_TEXT_PIXELS * 1.5) throw new Error(tooLarge);
  const markup = `<span foreground="${color}">${escapeMarkup(text)}</span>`;
  // A comma would end the family name in a font description.
  const description = `${font.replace(/,/g, ' ')},${bold ? ' Bold' : ''} ${size}`;
  const { data, info } = await sharp({ text: { text: markup, font: description, rgba: true, dpi: 72 } }).png()
    .toBuffer({ resolveWithObject: true });
  if (info.width > MAX_TEXT_SIDE || info.height > MAX_TEXT_SIDE || info.width * info.height > MAX_TEXT_PIXELS) throw new Error(tooLarge);
  await writeTo(target, data);
  return { width: info.width, height: info.height };
};

const readPixels: CreativesHost['readPixels'] = async (file, longSide) => {
  const sharp = sharpImages();
  const { data, info } = await reading(() => {
    const picture = sharp(file).rotate();
    return (longSide ? picture.resize(inside(longSide)) : picture).toColourspace('srgb').ensureAlpha().raw()
      .toBuffer({ resolveWithObject: true });
  });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
};

const writePixels: CreativesHost['writePixels'] = async ({ width, height, data }, target) => {
  const picture = sharpImages()(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } });
  const encoded = extname(target) === '.jpg' ? picture.flatten({ background: '#ffffff' }).jpeg({ quality: 88 }) : picture.png();
  await writeTo(target, await encoded.toBuffer());
};

/** Makes the chat of a creative a normal one, so it shows in the chat list. */
function release(host: ExtensionHost, chatId: string, log: (line: string) => void): void {
  const record = host.chats.get(chatId)?.record ?? host.sessions().find(item => item.id === chatId);
  if (!record?.creative) return;
  record.creative = undefined;
  void host.saveSession(record, false).catch(error => log(String(error)));
}

function managerHost(host: ExtensionHost, log: (line: string) => void): CreativesHost {
  const recordOf = (chatId: string) => host.chats.get(chatId)?.record ?? host.sessions().find(item => item.id === chatId);
  const name = async (chatId: string, title: string): Promise<void> => {
    const record = recordOf(chatId);
    if (!record) return;
    record.name = title.trim().slice(0, 100) || record.name;
    record.renamed = true;
    record.renameNext = undefined;
    await host.saveSession(record, false);
  };
  return {
    async createChat(options) {
      const id = randomUUID();
      // Without an open project folder the chat works in its own scratch folder; asset paths in the prompt are absolute.
      const noFolder = !options.project || !vscode.workspace.workspaceFolders?.length;
      await host.newChat(noFolder ? undefined : options.project, noFolder, { id, background: true, creative: true });
      const record = recordOf(id);
      if (!record) throw new Error('Unify could not make a chat for this creative.');
      await name(id, options.name);
      return id;
    },
    async prompt(chatId, text, shown, now) {
      if (!recordOf(chatId)) throw new Error('The chat of this creative was deleted.');
      const { starting } = hostCreatives(host);
      // sendPrompt settles when the whole turn is over; the manager only waits for the turn to begin (or be queued).
      await new Promise<void>((resolve, reject) => {
        starting.set(chatId, resolve);
        host.sendPrompt(text, undefined, undefined, undefined, now ? 'interrupt' : 'queue', { chatId, shown }).then(resolve, error => {
          log(`The turn of chat ${chatId} failed: ${error instanceof Error ? error.message : String(error)}`);
          reject(error);
        });
      }).finally(() => starting.delete(chatId));
    },
    stop: chatId => host.cancel(true, chatId),
    releaseChat: chatId => release(host, chatId, log),
    renameChat: (chatId, title) => { void name(chatId, title).catch(error => log(String(error))); },
    chatFolder: chatId => {
      const chat = host.chats.get(chatId);
      return chat?.mirror && chatStoragePath(chat.mirror.cwd, chat.record.id);
    },
    importPicture,
    drawText,
    readPixels,
    writePixels,
    push: message => { void host.sidebar.postMessage(message as unknown as SidebarHostMessage); },
    async pick({ kind, title }) {
      const picked = await vscode.window.showOpenDialog({ title, openLabel: 'Choose', canSelectMany: false, canSelectFolders: kind === 'folder', canSelectFiles: kind === 'file' });
      return picked?.[0]?.fsPath;
    },
    agentWorkChanged: work => agentWorkChanged(host, work),
    agentWorkRemoved: work => agentWorkRemoved(host, work),
    log,
  };
}

/** Answers one request of the Creatives screen. */
export async function handleCreativeRequest(this: ExtensionHost, message: CreativeRequest & { requestId?: string }): Promise<void> {
  const answer = (reply: CreativeReply): void => { void this.sidebar.postMessage(reply as unknown as SidebarHostMessage); };
  const { requestId } = message;
  try {
    const manager = await this.creativesManager();
    answer({ type: 'creativeReply', requestId, ok: true, data: await manager.request(message) });
  } catch (error) {
    answer({ type: 'creativeReply', requestId, ok: false, message: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Runs a creative_* tool. Starting a creative is the user's consent to its scripts (the screen says so), so nothing asks
 * here; outside Full access the reckless-command guard still looks at each script.
 */
export async function creativeTool(this: ExtensionHost, chat: Chat, tool: string, args: Record<string, unknown>): Promise<DelegateResult> {
  if (!chat.record.creative) return { text: 'Only the agent of a creative can use this tool.', isError: true };
  if (!creativesEnabled()) return { text: CREATIVES_OFF, isError: true };
  const reason = this.approvalMode !== 'full' && typeof args.code === 'string' ? recklessReason(args.code) : undefined;
  if (reason) {
    this.output.appendLine(`Creatives: blocked a script of "${chat.record.name}": ${reason}`);
    return { text: `Blocked: this script looks like ${reason}. Do not retry it or work around it. Scripts may only build the scene.`, isError: true };
  }
  return (await this.creativesManager()).callTool(chat.record.id, tool, args);
}

/** Called on every change of a chat's turn. A turn that runs loads the manager, because its creative goes on. */
export function noteCreativeTurn(host: ExtensionHost, chatId: string, running: boolean): void {
  const chat = host.chats.get(chatId);
  if (!chat) return;
  const state = hostCreatives(host);
  if (!chat.record.creative) {
    // Agents of normal chats write the styles (the creative-styles skill).
    if (!running) void state.loading?.then(manager => manager.refreshStyles()).catch(error => host.output.appendLine(`Creatives: ${String(error)}`));
    return;
  }
  // A turn that is being stopped still reports ("Cancelling", a last scan for changes). That is no turn going on.
  if (running && chat.cancelRequested) return;
  if (!creativesEnabled()) {
    // A turn can still begin on its own (a scheduled prompt, say): nothing of an app that is off runs.
    if (running) host.cancel(true, chatId);
    return;
  }
  if (running) state.starting.get(chatId)?.();
  if (!running && !state.loading) return;
  const turn = running ? 'running' : chat.cancelRequested ? 'stopped' : 'ended';
  void host.creativesManager().then(manager => manager.setTurn(chatId, turn), error => host.output.appendLine(`Creatives: ${String(error)}`));
}

/** Called when a chat starts to wait for the user (`reason`), and when one of its requests is settled. */
export function noteCreativeWaiting(host: ExtensionHost, chatId: string, reason?: string): void {
  if (!host.chats.get(chatId)?.record.creative) return;
  const open = [...host.pendingApprovals.values(), ...host.pendingQuestions.values()].some(item => item.sessionId === chatId);
  if (!reason && open) return;
  void hostCreatives(host).loading?.then(manager => manager.setWaiting(chatId, reason?.replace(/\s+/g, ' ').slice(0, 200)), () => undefined);
}

/** After a chat was deleted. Without a loaded manager the creative finds out when it is opened. */
export function noteCreativeDeleted(host: ExtensionHost, chatId: string): void {
  void hostCreatives(host).loading?.then(manager => manager.chatDeleted(chatId), () => undefined);
}

/** Closes every Blender. */
export function disposeCreatives(host: ExtensionHost): Promise<void> {
  return closeManager(host, false);
}
