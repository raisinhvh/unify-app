/** Toolpack access for chats: bridging pack tools into agents, enabling packs, running pack tools and file summaries. */
import type { Host as ExtensionHost } from '../extension';
import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import { DelegateResult, DelegateToolInfo } from '../delegate/host';
import { SEND_MEDIA_TOOL } from '../runtime/media';
import { BROWSER_TOOL_INFO } from '../browser/tool';
import { GENERATE_IMAGE_TOOL } from '../runtime/imageGen';
import { SOUND_TOOLS } from '../runtime/soundGen';
import { skipToolListChanged } from '../runtime/promptPrefix';
import { SUMMARY_TOOL } from '../summaries/store';
import { listToolpacks } from '../toolpacks/sync-state';
import { installedHubPacks } from '../unify/requests/toolpacks';
import { describePackTools, LOAD_TOOLPACK, loadToolpackTool, packCommands, RUN_TOOLPACK_TOOL, runToolpackTool } from '../toolpacks/access';
import { SidebarToolEvent } from '../sidebar/view';
import { requestPaths } from '../unify/requests/state';
import type { Chat } from './types';
import { WAIT_WORKFLOWS } from '../workflows/types';
import { featureOn, toolOff } from '../unify/optionalFeatures';
import { INTERFACES_HINT, TUNING_TOOLS } from '../unify/tuning';
import { INTERFACE_TOOLS } from '../unify/interfaces';
import { TODO_TOOLS } from '../unify/todo';
import { CHECK_TOOLS } from '../checks/tool';
import { CREATIVE_TOOLS } from '../creatives/tools';
import { appTools } from './apps';
import { agentIdForOwner } from '../delegate/messaging';
import { agentBus } from '../unify/agentBusImpl';
import type { ToolpackCaller } from '../toolpacks/types';

/**
 * Tools every agent's bridge offers, subagents included: file summaries, media, image and sound generation when a ChatGPT (Codex) account
 * is connected, and toolpacks listed one line per pack. Tools of packs turned on in the owner's chat are offered directly.
 * Tools of a feature the user turned off are left out.
 */
export function bridgeTools(this: ExtensionHost, owner?: string): DelegateToolInfo[] {
  const builtIn: DelegateToolInfo[] = this.summariesOn() ? [SUMMARY_TOOL, SEND_MEDIA_TOOL, BROWSER_TOOL_INFO] : [SEND_MEDIA_TOOL, BROWSER_TOOL_INFO];
  // Agents of a creative, subagents included, only make that creative: no tools for the project's screens, board or checks.
  const creative = !!(owner && this.chatForOwner(owner)?.record.creative);
  if (!creative) builtIn.push(...TUNING_TOOLS as unknown as DelegateToolInfo[], ...INTERFACE_TOOLS as unknown as DelegateToolInfo[]);
  // Only a chat's own agent writes on the To-do board; subagents report to it.
  if (!creative && owner && [...this.chats.values()].some(chat => chat.ownerId === owner && !chat.record.noFolder)) builtIn.push(...TODO_TOOLS as unknown as DelegateToolInfo[]);
  if (!creative && !(owner && this.chatForOwner(owner)?.record.noFolder)) builtIn.push(...CHECK_TOOLS as unknown as DelegateToolInfo[]);
  // Only a creative's own agent can publish to it.
  const own = owner ? [...this.chats.values()].find(chat => chat.ownerId === owner) : undefined;
  if (own?.record.creative) builtIn.push(...CREATIVE_TOOLS);
  // A creative's agent starts nothing in turn, and a subagent's work shows in its parent's chat.
  else if (own) builtIn.push(...appTools());
  builtIn.push({ name: 'run_workflow', description: 'Run an existing workflow folder. Provide path and optional inputs; background returns a run id immediately and delivers the finished result later.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Absolute workflow folder or path relative to the project.' }, inputs: { type: 'object', description: 'Workflow input values.' }, background: { type: 'boolean', description: 'Return immediately while the workflow runs.' } }, required: ['path'] } });
  builtIn.push({ name: 'cancel_workflow', description: 'Cancel a running workflow by runId, killing its process tree.', inputSchema: { type: 'object', properties: { runId: { type: 'string', description: 'ID returned by run_workflow.' } }, required: ['runId'] } });
  builtIn.push({ name: WAIT_WORKFLOWS, description: 'Wait for background workflow runs and return their results. A run that already finished returns at once. Send it in a message of its own: shell commands sent along with it cannot start until it returns.', annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }, inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, description: 'Run ids from run_workflow. Default: every unfinished background run you started.' }, any: { type: 'boolean', description: 'Return when the first finishes.' }, timeout_seconds: { type: 'integer', minimum: 0, maximum: 3000, description: 'Default 1800; 0 only checks status.' } } } });
  if (this.oauthAccounts.list('codex-cli').length) builtIn.push(GENERATE_IMAGE_TOOL, ...SOUND_TOOLS);
  const tools = builtIn.filter(tool => !toolOff(tool.name))
    .map(tool => featureOn('features.interfaces') ? tool : { ...tool, description: tool.description.replace(INTERFACES_HINT, '') });
  const packs = this.toolpacks.running();
  if (packs.length) {
    const chat = owner ? this.chatForOwner(owner) : undefined;
    let descriptors = this.toolpacks.packDescriptors(new Set(chat?.record.toolpacks || []));
    if (chat && owner === chat.ownerId && skipToolListChanged(chat.record.provider, chat.record.initTools)) {
      descriptors = descriptors.filter(tool => chat.record.initTools?.some(name => name === tool.name || name.endsWith(`__${tool.name}`)));
    }
    tools.push(loadToolpackTool(packs), runToolpackTool, ...descriptors);
  }
  return tools;
}

/** The chat a bridge owner belongs to; a subagent's is its parent chat. */  export function chatForOwner(this: ExtensionHost, owner: string): Chat | undefined {
  return [...this.childRuns].find(item => item.owner === owner)?.parent ?? [...this.chats.values()].find(item => item.ownerId === owner);
}

/** Turns on packs in a chat and returns the ones that were newly turned on. */
export function enablePacks(this: ExtensionHost, chat: Chat, ids: string[]): string[] {
  const on = chat.record.toolpacks || [];
  const added = ids.filter(id => !on.includes(id));
  if (added.length) { chat.record.toolpacks = [...on, ...added]; void this.saveSession(chat.record); }
  return added;
}

/** Packs the user named as "/pack" in a message, turned on for the rest of the chat. */
export function turnOnPacks(this: ExtensionHost, chat: Chat, prompt: string): string[] {
  return this.enablePacks(chat, packCommands(prompt, this.toolpacks.running().map(pack => pack.id)));
}

export function loadToolpacks(this: ExtensionHost, chat: Chat, args: Record<string, unknown>, stable = false): DelegateResult {
  const asked = (Array.isArray(args.packs) ? args.packs : [args.packs ?? args.pack]).filter((item): item is string => typeof item === 'string').map(item => item.trim().toLowerCase());
  const running = new Set(this.toolpacks.running().map(pack => pack.id));
  const found = asked.filter(id => running.has(id));
  const missing = asked.filter(id => !running.has(id));
  if (!found.length) return { text: `No such running toolpack: ${missing.join(', ') || '(none given)'}. Available: ${[...running].join(', ') || '(none)'}.`, isError: true };
  this.enablePacks(chat, found);
  const tools = describePackTools(this.toolpacks.packDescriptors(new Set(found)));
  const skipListChanged = stable && skipToolListChanged(chat.record.provider, chat.record.initTools);
  return { text: `${missing.length ? `Not available: ${missing.join(', ')}.\n\n` : ''}Loaded ${found.join(', ')} for this chat. ${skipListChanged ? `Call these tools through ${RUN_TOOLPACK_TOOL}. ` : ''}Tools:\n\n${tools}`, skipListChanged };
}

/** Who is calling, so a pack can reserve things for one agent. Undefined for calls the user's own controls make. */
function packCaller(owner: string | undefined): ToolpackCaller | undefined {
  const id = owner && agentIdForOwner(owner);
  const agent = id ? agentBus.infoOf(id) : undefined;
  return agent && { id: agent.id, name: agent.name, chatId: agent.chatId, busy: agentBus.busy() };
}

export function runPackTool(this: ExtensionHost, chat: Chat, args: Record<string, unknown>, owner?: string): Promise<DelegateResult> | DelegateResult {
  const tool = typeof args.tool === 'string' ? args.tool.trim() : '';
  const pack = this.toolpacks.packOf(tool);
  if (!pack) return { text: `Unknown toolpack tool "${tool}". Call ${LOAD_TOOLPACK} first to see tool names.`, isError: true };
  if (!chat.record.toolpacks?.includes(pack)) return { text: `Toolpack "${pack}" is not loaded. Call ${LOAD_TOOLPACK} with it first.`, isError: true };
  const toolArgs = args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments) ? args.arguments as Record<string, unknown> : {};
  return this.toolpacks.call(tool, toolArgs, packCaller(owner));
}

/** Handles the toolpack tools shared by main agents and subagents, or returns undefined for other tools. */
export function packCall(this: ExtensionHost, chat: Chat, tool: string, args: Record<string, unknown>, stable = false, owner?: string): Promise<DelegateResult> | DelegateResult | undefined {
  if (tool === LOAD_TOOLPACK) return this.loadToolpacks(chat, args, stable);
  if (tool === RUN_TOOLPACK_TOOL) return this.runPackTool(chat, args, owner);
  if (this.toolpacks.owns(tool)) return this.toolpacks.call(tool, args, packCaller(owner));
  return undefined;
}

export function summariesOn(this: ExtensionHost): boolean { return this.feature('fileSummaries'); }

/** Queues a file an agent just read in `cwd` for a summary. */
export function noteRead(this: ExtensionHost, cwd: string, path: unknown): void {
  if (typeof path === 'string' && path && this.summariesOn()) this.summaries?.request(cwd, path);
}

export async function readSummaries(this: ExtensionHost, chat: Chat, args: Record<string, unknown>): Promise<DelegateResult> {
  if (!this.summariesOn() || !this.summaries) return { text: 'File summaries are turned off.', isError: true };
  const paths = (Array.isArray(args.paths) ? args.paths : []).filter((item): item is string => typeof item === 'string');
  if (!paths.length) return { text: '"paths" must list at least one file or folder.', isError: true };
  return { text: await this.summaries.lookup(chat.mirror.cwd, paths.slice(0, 50)) };
}

/** The progress bar for a shell call that builds, installs or tests; ends the timer when the call finishes. */
export function toolProgressFor(this: ExtensionHost, id: string, kind: SidebarToolEvent['kind'], command: string | undefined, state: SidebarToolEvent['state'], cwd: string): SidebarToolEvent['progress'] {
  if (state !== 'running') { this.toolProgress.end(id, state === 'complete'); return undefined; }
  if (kind !== 'shell' || !command) return undefined;
  return this.toolProgress.start(id, command, cwd);
}

export function postToolpacks(this: ExtensionHost, error?: string): void {
  const storage = this.context.globalStorageUri.fsPath;
  let packs = this.toolpacks.list();
  try {
    // Hub packs whose files are here but that do not load show as needing an install instead of as installed.
    packs = listToolpacks({ dir: join(storage, 'toolpacks'), installed: packs, hub: installedHubPacks(requestPaths({ workspaceRoot: undefined })) });
  } catch (listError) {
    this.output.appendLine(`Could not check toolpack install state: ${listError instanceof Error ? listError.message : String(listError)}`);
  }
  this.sidebar.postMessage({ type: 'toolpacksState', packs, error });
}

export async function addToolpack(this: ExtensionHost): Promise<void> {
  const picked = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, filters: { TypeScript: ['ts'] }, openLabel: 'Upload toolpack' });
  if (!picked?.[0]) return;
  try {
    await this.toolpacks.add(picked[0].fsPath);
    this.postToolpacks();
  } catch (error) {
    this.postToolpacks(`Could not add ${basename(picked[0].fsPath)}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
