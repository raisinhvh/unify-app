/** Slash commands typed at the start of a chat message. Add an entry here to offer a new command in the composer menu. */
export interface SlashCommand { name: string; description: string; usage: string; aliases?: string[] }

/** Usage text shared by the command menu and the `/schedule` parse errors. */
export const SCHEDULE_USAGE = '/schedule <in 2h | at 15:30 | 9am tomorrow> <prompt>';

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'clearcontext', aliases: ['mib'], description: "Clear this chat's agent context and feed, and start a fresh session", usage: '/clearcontext [prompt]' },
  { name: 'job', description: 'Plan a checklist from your spec, then work and review until it passes', usage: '/job <spec>' },
  { name: 'noquestions', description: 'Agents stop asking you questions and state their assumptions instead (toggle)', usage: '/noquestions [on | off]' },
  { name: 'permissions', description: 'Show or change the approval mode for this workspace', usage: '/permissions [ask | auto | most | full]' },
  { name: 'resetresume', description: "Continue this chat once its account's usage limit resets", usage: '/resetresume [prompt]' },
  { name: 'schedule', description: 'Send a prompt later, at a time or after a delay', usage: SCHEDULE_USAGE },
  { name: 'shutdown', description: 'Shut the PC down once every chat and subagent finishes', usage: '/shutdown' },
  { name: 'summary', description: 'Compact this chat now: the Summary model condenses it and the next message starts a fresh session', usage: '/summary [focus]' },
];

/** Tool result an agent gets when it asks a question while `agents.noQuestions` is on. */
export const NO_QUESTIONS_MESSAGE = 'The user is not open to questions right now. Use best judgement, and [IMPORTANT]: state any assumptions you made at the end of your message.';

/** `/noquestions` with no argument flips the current value; `on`/`off` set it. */
export function parseNoQuestionsArg(args: string, current: boolean): boolean {
  const value = args.trim().toLowerCase();
  if (['on', 'true', 'yes', '1'].includes(value)) return true;
  if (['off', 'false', 'no', '0'].includes(value)) return false;
  return !current;
}

export const APPROVAL_MODES = {
  ask: { label: 'Ask approval', description: 'Ask before running tools' },
  auto: { label: 'Approve for me', description: 'Routine actions run automatically; risky ones still ask' },
  most: { label: 'Most access', description: 'No approval prompts, but reckless commands (wiping folders, force-push, publishing, disk or system changes) are blocked' },
  full: { label: 'Full access', description: 'No approval prompts; unrestricted file and network access' },
} as const;

export type ApprovalMode = keyof typeof APPROVAL_MODES;

/** Only recognized modes are allowed through to the approval setting. */
export function parseApprovalMode(value: string): ApprovalMode | undefined {
  const mode = value.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(APPROVAL_MODES, mode) ? mode as ApprovalMode : undefined;
}

/** Splits a message that starts with a known `/name` (or an alias, returned as the command's name). Unknown commands return undefined so they are sent as ordinary text. */
export function parseSlash(text: string): { name: string; args: string } | undefined {
  const match = /^\s*\/([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!match) return undefined;
  const typed = match[1].toLowerCase();
  const command = SLASH_COMMANDS.find(item => item.name === typed || item.aliases?.includes(typed));
  if (!command) return undefined;
  return { name: command.name, args: (match[2] || '').trim() };
}
