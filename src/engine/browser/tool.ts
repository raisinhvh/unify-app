import type { DelegateToolInfo } from '../delegate/host';
import { BROWSER_TOOL, type BrowserAction } from './contract';

const actions = [
  'open', 'navigate', 'snapshot', 'screenshot', 'click', 'type', 'press', 'scroll',
  'select', 'hover', 'back', 'forward', 'reload', 'wait', 'evaluate', 'tabs', 'dialog', 'sign_in', 'close',
] as const;
const fields = new Set([
  'action', 'url', 'ref', 'selector', 'x', 'y', 'text', 'clear', 'submit', 'key',
  'direction', 'amount', 'value', 'double', 'full_page', 'ms', 'tab_action', 'index',
  'accept', 'screenshot',
]);

const BROWSER_DESCRIPTION = [
  'A real browser embedded in Unify; the user watches your page live in the chat.',
  'Open or navigate, read the returned snapshot’s numbered element refs, then click/type using a ref. Each action returns a fresh snapshot.',
  'Request screenshot only when visuals matter; snapshots are faster and searchable. CSS selectors or viewport coordinates work when refs are unsuitable.',
  'Sessions and logins persist across chats.',
  'Sign-in: never type usernames or passwords. When a page needs a login, call sign_in (text = a short reason shown to the user); the user signs in on the live page, optionally from their encrypted saved logins, and the call returns when they click Done or Cancel. Password fields refuse your typing.',
  'Never enter payment details, send messages, make purchases or submit sensitive forms unless the user explicitly asked. The user may interact with the browser card too.',
].join(' ');

export const BROWSER_TOOL_INFO: DelegateToolInfo = {
  name: BROWSER_TOOL,
  description: BROWSER_DESCRIPTION,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: actions },
      url: { type: 'string' },
      ref: { type: 'integer', minimum: 1 },
      selector: { type: 'string' },
      x: { type: 'number' },
      y: { type: 'number' },
      text: { type: 'string' },
      clear: { type: 'boolean' },
      submit: { type: 'boolean' },
      key: { type: 'string' },
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
      amount: { type: 'number' },
      value: { type: 'string' },
      double: { type: 'boolean' },
      full_page: { type: 'boolean' },
      ms: { type: 'integer', minimum: 0, maximum: 30000 },
      tab_action: { type: 'string', enum: ['list', 'new', 'switch', 'close'] },
      index: { type: 'integer', minimum: 0 },
      accept: { type: 'boolean' },
      screenshot: { type: 'boolean' },
    },
    required: ['action'],
  },
};

/** Validate flat agent arguments before crossing into the Electron-owned browser controller. */
export function parseBrowserArgs(args: Record<string, unknown>): { action: BrowserAction; screenshot: boolean } | { error: string } {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: 'Browser arguments must be an object.' };
  const type = args.action;
  if (typeof type !== 'string' || !actions.includes(type as typeof actions[number])) return { error: `Unknown browser action: ${String(type)}.` };
  const allowed: Record<string, string[]> = {
    open: ['url'],
    navigate: ['url'],
    snapshot: [],
    screenshot: ['full_page'],
    click: ['ref', 'selector', 'x', 'y', 'double'],
    type: ['ref', 'selector', 'x', 'y', 'text', 'clear', 'submit'],
    press: ['key'],
    scroll: ['ref', 'selector', 'x', 'y', 'direction', 'amount'],
    select: ['ref', 'selector', 'x', 'y', 'value'],
    hover: ['ref', 'selector', 'x', 'y'],
    back: [],
    forward: [],
    reload: [],
    wait: ['ms', 'text', 'selector'],
    evaluate: ['text'],
    tabs: ['tab_action', 'index', 'url'],
    dialog: ['accept', 'text'],
    sign_in: ['text'],
    close: [],
  };
  for (const [key, value] of Object.entries(args)) {
    if (!fields.has(key) || (key !== 'action' && key !== 'screenshot' && !allowed[type].includes(key))) return { error: `"${key}" is not valid for browser ${type}.` };
    if (key === 'action') continue;
    if (['url', 'selector', 'text', 'key', 'direction', 'value', 'tab_action'].includes(key) && typeof value !== 'string') return { error: `"${key}" must be a string.` };
    if (['clear', 'submit', 'double', 'full_page', 'accept', 'screenshot'].includes(key) && typeof value !== 'boolean') return { error: `"${key}" must be a boolean.` };
    if (['ref', 'x', 'y', 'amount', 'ms', 'index'].includes(key) && (typeof value !== 'number' || !Number.isFinite(value))) return { error: `"${key}" must be a finite number.` };
  }
  const nonEmptyString = (key: string): string | undefined =>
    typeof args[key] === 'string' && (args[key] as string).trim() ? args[key] as string : undefined;
  const missingField = (key: string): { error: string } | undefined =>
    nonEmptyString(key) ? undefined : { error: `Browser ${type} requires a nonempty "${key}".` };
  const target = (): { ref?: number; selector?: string; x?: number; y?: number } => ({
    ...(args.ref === undefined ? {} : { ref: args.ref as number }),
    ...(args.selector === undefined ? {} : { selector: args.selector as string }),
    ...(args.x === undefined ? {} : { x: args.x as number, y: args.y as number }),
  });
  const targetError = (): { error: string } | undefined => {
    if (args.ref !== undefined && (!Number.isSafeInteger(args.ref) || (args.ref as number) < 1)) return { error: '"ref" must be a positive integer.' };
    if (args.selector !== undefined && !nonEmptyString('selector')) return { error: '"selector" must not be empty.' };
    if ((args.x === undefined) !== (args.y === undefined)) return { error: 'Provide both x and y coordinates.' };
    if ([args.ref !== undefined, args.selector !== undefined, args.x !== undefined].filter(Boolean).length !== 1) return { error: `Browser ${type} requires exactly one target: ref, selector, or x and y.` };
  };
  if (args.ms !== undefined && (!Number.isInteger(args.ms) || (args.ms as number) < 0 || (args.ms as number) > 30000)) return { error: '"ms" must be an integer from 0 to 30000.' };
  if (args.index !== undefined && (!Number.isSafeInteger(args.index) || (args.index as number) < 0)) return { error: '"index" must be a nonnegative integer.' };
  if (args.amount !== undefined && (args.amount as number) <= 0) return { error: '"amount" must be positive.' };
  if (args.direction !== undefined && !['up', 'down', 'left', 'right'].includes(args.direction as string)) return { error: 'Invalid scroll direction.' };
  if (args.tab_action !== undefined && !['list', 'new', 'switch', 'close'].includes(args.tab_action as string)) return { error: 'Invalid tab_action.' };
  let action: BrowserAction;
  switch (type) {
    case 'open':
    case 'navigate': {
      if (type === 'navigate' && missingField('url')) return missingField('url')!;
      if (type === 'open') {
        action = { type, ...(args.url === undefined ? {} : { url: nonEmptyString('url')! }) };
      } else {
        action = { type, url: nonEmptyString('url')! };
      }
      if (args.url !== undefined && !nonEmptyString('url')) return { error: '"url" must not be empty.' };
      break;
    }
    case 'click':
    case 'type':
    case 'select':
    case 'hover': {
      const problem = targetError();
      if (problem) return problem;
      if ((type === 'type' && missingField('text')) || (type === 'select' && missingField('value'))) {
        return { error: `Browser ${type} requires a nonempty "${type === 'type' ? 'text' : 'value'}".` };
      }
      if (type === 'click') {
        action = {
          type,
          ...target(),
          double: args.double as boolean | undefined,
        };
      } else if (type === 'type') {
        action = {
          type,
          ...target(),
          text: nonEmptyString('text')!,
          clear: args.clear as boolean | undefined,
          submit: args.submit as boolean | undefined,
        };
      } else if (type === 'select') {
        action = { type, ...target(), value: nonEmptyString('value')! };
      } else {
        action = { type, ...target() };
      }
      break;
    }
    case 'scroll': {
      action = {
        type,
        ...(args.ref !== undefined || args.selector !== undefined || args.x !== undefined ? target() : {}),
        direction: args.direction as 'up' | 'down' | 'left' | 'right' | undefined,
        amount: args.amount as number | undefined,
      };
      if (args.ref !== undefined || args.selector !== undefined || args.x !== undefined || args.y !== undefined) {
        const problem = targetError();
        if (problem) return problem;
      }
      break;
    }
    case 'press': {
      if (missingField('key')) return missingField('key')!;
      action = { type, key: nonEmptyString('key')! };
      break;
    }
    case 'wait': {
      if (args.text !== undefined && !nonEmptyString('text') || args.selector !== undefined && !nonEmptyString('selector')) return { error: 'Wait text and selector must not be empty.' };
      action = {
        type,
        ms: args.ms as number | undefined,
        text: args.text as string | undefined,
        selector: args.selector as string | undefined,
      };
      break;
    }
    case 'evaluate': {
      if (missingField('text')) return missingField('text')!;
      action = { type, expression: nonEmptyString('text')! };
      break;
    }
    case 'tabs': {
      if (!args.tab_action) return { error: 'Browser tabs requires "tab_action".' };
      if (args.index !== undefined && !['switch', 'close'].includes(args.tab_action as string)) return { error: '"index" is only valid for switch or close.' };
      if (args.url !== undefined && (args.tab_action !== 'new' || !nonEmptyString('url'))) return { error: '"url" is only valid for new tabs and must not be empty.' };
      if (args.tab_action === 'switch' && args.index === undefined) return { error: 'Switch requires "index".' };
      action = {
        type,
        action: args.tab_action as 'list' | 'new' | 'switch' | 'close',
        index: args.index as number | undefined,
        url: args.url as string | undefined,
      };
      break;
    }
    case 'dialog': {
      if (args.accept === undefined) return { error: 'Browser dialog requires "accept".' };
      action = { type, accept: args.accept as boolean, text: args.text as string | undefined };
      break;
    }
    case 'sign_in': {
      // `text` carries the reason shown to the user; an empty one falls back to main's default message.
      action = { type, reason: nonEmptyString('text') };
      break;
    }
    case 'screenshot': {
      action = { type, fullPage: args.full_page as boolean | undefined };
      break;
    }
    default: {
      action = { type: type as 'snapshot' };
      break;
    }
  }
  return { action, screenshot: args.screenshot === true || type === 'screenshot' };
}
