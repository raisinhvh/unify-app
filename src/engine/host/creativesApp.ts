/** Creatives as agents of normal chats use it, and as those chats show it. */
import type { Host as ExtensionHost } from '../extension';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { AgentApp, AppResult } from '../apps/types';
import { creativeCard } from '../creatives/card';
import type { AgentWork, CreativesForAgent } from '../creatives/ports';
import { CREATIVE_FORMATS, VIDEO_FORMATS, type Creative, type CreativeFormat, type CreativeKind, type CreativeProcess } from '../creatives/types';
import type { SidebarMedia } from '../sidebar/view';
import type { AppCaller } from './apps';

/* Actions -------------------------------------------------------------------------------------------------- */

const textOf = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

function needed(input: Record<string, unknown>, field: string): string {
  const value = textOf(input[field]);
  if (!value) throw new Error(`"${field}" is missing.`);
  return value;
}

/** "wide", "video-wide" or "1280x720". */
function formatFrom(value: string, kind: CreativeKind): CreativeFormat {
  const presets = kind === 'video' ? VIDEO_FORMATS : CREATIVE_FORMATS;
  const wanted = value.toLowerCase().replace(/^video-/, '') || 'wide';
  const preset = presets.find(item => item.id.replace(/^video-/, '') === wanted);
  if (preset) return preset;
  const size = /^(\d+)\s*x\s*(\d+)$/.exec(wanted);
  if (!size) throw new Error(`There is no format "${value}". Use wide, tall, square or a size like 1280x720.`);
  return { id: 'custom', label: '', width: Number(size[1]), height: Number(size[2]) };
}

const describeStyles = (styles: readonly CreativeProcess[]): string =>
  styles.map(({ name, kind, description }) => `- ${name} (${kind})${description ? `: ${description}` : ''}`).join('\n');

async function styleFrom(creatives: CreativesForAgent, wanted: string, kind: CreativeKind | undefined): Promise<CreativeProcess> {
  const { usable, broken } = await creatives.styles();
  const isIt = ({ id, name }: { id: string; name: string }): boolean => [id, name].some(text => text.toLowerCase() === wanted.toLowerCase());
  const found = usable.filter(isIt);
  const style = found.find(item => item.kind === kind) ?? found[0];
  if (style && (!kind || style.kind === kind)) return style;
  if (style) throw new Error(`The style "${style.name}" is for a ${style.kind}, not a ${kind}.`);
  const wrong = broken.find(isIt);
  if (wrong) throw new Error(`The style "${wrong.name}" cannot be used. ${wrong.problem}`);
  throw new Error(usable.length ? `There is no style "${wanted}". There are:\n${describeStyles(usable)}` : 'There are no styles yet. Start without one.');
}

/** The newest flat picture of it: the finished one at full size, otherwise the small one of the work so far. */
function pictureFile({ creative, folder }: AgentWork): string | undefined {
  const name = creative.status === 'done' && creative.final ? creative.final.file : creative.frame;
  const file = name && join(folder, name);
  return file && existsSync(file) ? file : undefined;
}

function describeWork(work: AgentWork): string {
  const { creative } = work;
  const card = creativeCard(creative);
  const file = pictureFile(work);
  return [
    `${creative.name} (id ${creative.id}, ${creative.kind}, ${creative.format.width} x ${creative.format.height}): ${card.state}. ${card.status}`,
    file ? `${creative.status === 'done' && creative.kind === 'thumbnail' ? 'Picture' : 'How it looks now'}: ${file}` : '',
  ].filter(Boolean).join('\n');
}

const creativesOf = async ({ host, chat }: AppCaller): Promise<CreativesForAgent> => (await host.creativesManager()).forAgent(chat.record.id);

export const creativesApp: AgentApp<AppCaller> = {
  id: 'creatives',
  name: 'Creatives',
  description: 'an agent of its own makes a thumbnail or a video in front of the user, in editable layers. Use it when the user asks for one; '
    + 'for a plain image file use your image tool. It works in the background and you are told when it ends, so do not poll: go on with other work or end your turn.',
  actions: [
    {
      name: 'start',
      usage: 'start {brief, kind?: "thumbnail" (default) or "video", format?: "wide" (default), "tall", "square" or a size like "1280x720", style?}: '
        + 'the brief is all its agent knows, so say what it is for, what to show, exact words, and the files to use (@path in the project, or absolute). Give a style only when the user names one or one clearly fits',
      async run(caller, input): Promise<AppResult> {
        if (caller.host.jobReadOnly(caller.chat)) throw new Error('This step of the job is read only, so nothing can be started now.');
        const brief = needed(input, 'brief');
        const given = textOf(input.kind).toLowerCase();
        if (given && given !== 'thumbnail' && given !== 'video') throw new Error('"kind" is "thumbnail" or "video".');
        const creatives = await creativesOf(caller);
        const wanted = textOf(input.style);
        const style = wanted ? await styleFrom(creatives, wanted, given as CreativeKind || undefined) : undefined;
        const kind = given as CreativeKind || style?.kind || 'thumbnail';
        const { project, noFolder } = caller.chat.record;
        const { creative } = await creatives.start({
          kind,
          brief,
          processId: style?.id ?? '',
          format: formatFrom(textOf(input.format), kind),
          ...(project && !noFolder ? { project: { name: project.name, path: project.path } } : {}),
        });
        return { text: `Started "${creative.name}" (id ${creative.id}). The user sees it in this chat and can open it. You are told when it ends.` };
      },
    },
    {
      name: 'status',
      usage: 'status {id?}: how yours are doing, each with its picture file',
      async run(caller, input): Promise<AppResult> {
        const id = textOf(input.id);
        const works = (await creativesOf(caller)).list().filter(work => !id || work.creative.id === id);
        if (!works.length) return { text: id ? `You started no creative with the id "${id}".` : 'You have started no creatives.', ...(id ? { isError: true } : {}) };
        return { text: works.map(describeWork).join('\n\n') };
      },
    },
    {
      name: 'note',
      usage: 'note {id, text}: tell its agent what to change, also after it ended',
      async run(caller, input): Promise<AppResult> {
        const { creative } = await (await creativesOf(caller)).note(needed(input, 'id'), needed(input, 'text'));
        return { text: `Sent to "${creative.name}". You are told when it ends.` };
      },
    },
    {
      name: 'stop',
      usage: 'stop {id}: stop its work and keep what is there',
      async run(caller, input): Promise<AppResult> {
        const { creative } = (await creativesOf(caller)).pause(needed(input, 'id'));
        return { text: `"${creative.name}" is stopped. A note gets it going again.` };
      },
    },
    {
      name: 'styles',
      usage: 'styles {}: the looks the user has made',
      async run(caller): Promise<AppResult> {
        const { usable, broken } = await (await creativesOf(caller)).styles();
        const unusable = broken.map(({ name, problem }) => `- ${name} cannot be used: ${problem}`);
        return { text: [describeStyles(usable), ...unusable].filter(Boolean).join('\n') || 'There are no styles yet.' };
      },
    },
  ],
};

/* In the chat ---------------------------------------------------------------------------------------------- */

interface ShownWork {
  preview?: SidebarMedia;
  /** The creative's `revision` the preview shows, or is being made of. */
  revision?: number;
  timer?: NodeJS.Timeout;
  /** The agent knows that the user stopped it. */
  toldStopped?: boolean;
}

const PREVIEW_MS = 1500;
const shown = new WeakMap<ExtensionHost, Map<string, ShownWork>>();

function shownWork(host: ExtensionHost, id: string): ShownWork {
  let works = shown.get(host);
  if (!works) shown.set(host, works = new Map());
  let work = works.get(id);
  if (!work) works.set(id, work = {});
  return work;
}

/** Keeps a copy of a finished picture with the chat, for the phone and for when the creative is gone. */
function keepPreview(host: ExtensionHost, chatId: string, { creative, folder }: AgentWork, work: ShownWork): void {
  const { revision, frame, name } = creative;
  if (creative.status !== 'done' || !frame || work.revision === revision) return;
  work.revision = revision;
  const finished: Creative = structuredClone(creative);
  clearTimeout(work.timer);
  // The user may still be changing it; only the picture they end with is worth a copy.
  work.timer = setTimeout(() => {
    void host.media.putFile(join(folder, frame), chatId).then(record => {
      if (work.revision !== revision) return;
      work.preview = host.mediaItem(record, `${name}${extname(frame)}`);
      host.showAppCard(chatId, creativeCard(finished, work.preview));
    }).catch(error => {
      if (work.revision === revision) work.revision = undefined;
      host.output.appendLine(`Creatives: could not keep a picture for the chat: ${String(error)}`);
    });
  }, PREVIEW_MS).unref();
}

/** See CreativesHost.agentWorkChanged. */
export function agentWorkChanged(host: ExtensionHost, work: AgentWork): boolean {
  const { creative } = work;
  const chatId = creative.startedBy?.chatId;
  if (!chatId || !host.hasChat(chatId)) return false;
  const state = shownWork(host, creative.id);
  host.showAppCard(chatId, creativeCard(creative, state.preview));
  keepPreview(host, chatId, work, state);

  const { status, problem, kind, name, id } = creative;
  if (status !== 'paused') state.toldStopped = false;
  if (!creative.startedBy?.awaiting) return false;
  const tell = (text: string, aside = false): void => host.tellAppNews(chatId, `creatives:${id}`, `Creatives: the ${kind} "${name}" (id ${id}) ${text}`, aside);
  if (status === 'done') {
    const file = pictureFile(work);
    tell(kind === 'video'
      ? 'is finished. The user can play it and export it in Creatives.'
      : `is finished.${file ? ` The picture is ${file}` : ''}`);
    return true;
  }
  if (status === 'error' || (status === 'paused' && problem)) {
    tell(`stopped before it was finished: ${problem}`);
    return true;
  }
  // The user stopped it. That needs no answer, and its end is still news if they let it go on.
  if (status === 'paused' && !state.toldStopped) {
    state.toldStopped = true;
    tell('was stopped by the user.', true);
  }
  return false;
}

export function agentWorkRemoved(host: ExtensionHost, { creative }: AgentWork): void {
  const chatId = creative.startedBy?.chatId;
  const state = shownWork(host, creative.id);
  clearTimeout(state.timer);
  shown.get(host)?.delete(creative.id);
  if (!chatId || !host.hasChat(chatId)) return;
  const card = creativeCard(creative, state.preview);
  host.showAppCard(chatId, { ...card, state: 'stopped', status: 'Deleted', endedAt: card.endedAt ?? Date.now() });
  if (creative.startedBy?.awaiting) {
    host.tellAppNews(chatId, `creatives:${creative.id}`, `Creatives: the user deleted the ${creative.kind} "${creative.name}" (id ${creative.id}).`, true);
  }
}
