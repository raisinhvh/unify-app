/** The use_app tool: one tool for every app, so an app more costs an agent a few lines of context and not a set of tools. */
import type { AgentApp, AppResult } from './types';

export const USE_APP = 'use_app';

export interface AppToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const describeApp = <Caller>({ id, description, actions }: AgentApp<Caller>): string =>
  [`${id}: ${description}`, ...actions.map(action => `- ${action.usage}`)].join('\n');

export function appTool<Caller>(apps: readonly AgentApp<Caller>[]): AppToolInfo {
  return {
    name: USE_APP,
    description: `Use one of Unify's apps. Its work shows as a card in this chat.\n${apps.map(describeApp).join('\n')}`,
    inputSchema: {
      type: 'object',
      properties: {
        app: { type: 'string', enum: apps.map(app => app.id) },
        action: { type: 'string', description: 'An action of that app.' },
        input: { type: 'object', description: 'The fields listed for the action.' },
      },
      required: ['app', 'action'],
    },
  };
}

const failed = (text: string): AppResult => ({ text, isError: true });

/** Runs one call. Never throws: what went wrong is the answer. */
export async function callApp<Caller>(
  apps: readonly AgentApp<Caller>[],
  caller: Caller,
  args: Record<string, unknown>,
): Promise<AppResult> {
  const app = apps.find(item => item.id === args.app);
  if (!app) return failed(`There is no app "${String(args.app ?? '')}". Available: ${apps.map(item => item.id).join(', ')}.`);
  const action = app.actions.find(item => item.name === args.action);
  if (!action) {
    return failed(`${app.name} has no action "${String(args.action ?? '')}". It has:\n${app.actions.map(item => `- ${item.usage}`).join('\n')}`);
  }
  const { input } = args;
  if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input))) {
    return failed(`"input" must be an object. ${action.usage}`);
  }
  try {
    return await action.run(caller, (input ?? {}) as Record<string, unknown>);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
