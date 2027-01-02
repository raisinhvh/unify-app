/** A creative an agent started, as its chat shows it. Pure, so the screen and the tests can use it too. */
import type { AppCard, AppCardState } from '../apps/types';
import type { SidebarMedia } from '../sidebar/view';
import type { Creative, CreativeKind, CreativeStatus } from './types';

/** AppCard.data of a creative. */
export interface CreativeCardData {
  kind: CreativeKind;
  /** The format's size in pixels, for the shape of the picture. */
  width: number;
  height: number;
  /** "Thumbnail 16:9" */
  format: string;
  /** The style it is made in, when there is one. */
  style?: string;
  /** The newest small picture of it (see `creativeImage`); another `revision` means another picture. */
  frame?: string;
  revision: number;
  /** How many things the agent did. */
  steps: number;
  /** A copy of the finished picture that stays with the chat and can be shown on the phone. */
  preview?: SidebarMedia;
}

const STATES: Record<CreativeStatus, AppCardState> = {
  starting: 'running',
  working: 'running',
  waiting: 'waiting',
  paused: 'stopped',
  done: 'done',
  error: 'failed',
};

function statusLine({ status, problem, now, steps, kind }: Creative): string {
  switch (status) {
    case 'starting': return 'Starting';
    case 'working': return now || steps.at(-1)?.label || 'Working on the brief';
    case 'waiting': return problem || 'Waiting for you';
    case 'paused': return problem || 'Paused';
    case 'done': return kind === 'video' ? 'The video is ready' : 'The picture is ready';
    case 'error': return problem || 'It could not go on';
  }
}

export function creativeCard(creative: Creative, preview?: SidebarMedia): AppCard {
  const { id, kind, name, format, processName, frame, revision, steps, createdAt, updatedAt, status } = creative;
  const state = STATES[status];
  const data: CreativeCardData = {
    kind,
    width: format.width,
    height: format.height,
    format: format.label,
    ...(processName ? { style: processName } : {}),
    ...(frame ? { frame } : {}),
    revision,
    steps: steps.length,
    ...(preview ? { preview } : {}),
  };
  return {
    id,
    app: 'creatives',
    state,
    title: name,
    status: statusLine(creative),
    startedAt: createdAt,
    // The last step, because renaming it or moving a layer later is not work that went on.
    ...(state === 'running' || state === 'waiting' ? {} : { endedAt: steps.at(-1)?.at ?? updatedAt }),
    data,
  };
}
