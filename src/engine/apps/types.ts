/**
 * Apps agents can use (docs/contracts/apps.md). An agent calls one tool, use_app; each app answers it with its own
 * actions and shows its work as a card in the chat. Nothing here may import engine or renderer code.
 */

/**
 * running   the app is working
 * waiting   it needs the user (an approval or a question)
 * stopped   the user stopped or deleted it, or Unify was closed
 */
export type AppCardState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

/**
 * One piece of work an agent started in an app, as the chat shows it. It is saved with the chat, so it holds a summary
 * and never the work itself.
 */
export interface AppCard {
  /** The app's own id of the work. */
  id: string;
  /** AppDefinition.id, the same in the engine and on the screen. */
  app: string;
  state: AppCardState;
  title: string;
  /** What is happening, or how it ended, in one plain line. */
  status: string;
  startedAt: number;
  endedAt?: number;
  /** Whatever the app's own part of the chat draws. Only the app knows its shape. */
  data?: unknown;
}

export const appEntryId = (card: Pick<AppCard, 'app' | 'id'>): string => `app:${card.app}:${card.id}`;

export const isActiveCard = (card: Pick<AppCard, 'state'>): boolean => card.state === 'running' || card.state === 'waiting';

export interface AppResult {
  text: string;
  isError?: boolean;
}

/** One thing an agent can do in an app. */
export interface AppAction<Caller> {
  name: string;
  /** One line for the agent, with the input fields it takes: "start {brief, kind}: what it does". */
  usage: string;
  /** Throws a readable error when it cannot be done. */
  run(caller: Caller, input: Record<string, unknown>): Promise<AppResult>;
}

/** An app as agents know it. `Caller` is the chat that asks and the host it runs in. */
export interface AgentApp<Caller> {
  id: string;
  name: string;
  /** What it is for and how its results come back. */
  description: string;
  actions: readonly AppAction<Caller>[];
}
