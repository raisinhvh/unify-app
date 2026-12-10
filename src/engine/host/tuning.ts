/** Live tuning panels, persisted in chat timelines and per-chat JSON files. */
import type { Host as ExtensionHost } from '../extension';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { checkValueFileType, writeValueFile } from '../unify/valueFiles';
import { chatStoragePath } from '../runtime/chatStorage';
import type { DelegateResult } from '../delegate/host';
import type { SidebarWebviewMessage, TuningPanel, TuningValue } from '../sidebar/view';
import type { Chat, ChildRun } from './types';
import { keepPrompt, LatestWinsApplier, normalisePanel, normaliseValue, panelValues, substituteArguments } from '../unify/tuning';

type PanelEntry = { chatId: string; panel: TuningPanel; applier?: LatestWinsApplier<Record<string, TuningValue>>; timer?: ReturnType<typeof setTimeout> };

export function tuningEntry(this: ExtensionHost, panelId: string): PanelEntry | undefined {
  const cached = this.tuningPanels.get(panelId);
  if (cached) return cached;
  for (const [chatId, saved] of Object.entries(this.timelines)) {
    const item = saved.timeline.find(entry => entry.kind === 'tuning' && entry.panel.panelId === panelId);
    if (item?.kind === 'tuning') {
      const entry = { chatId, panel: item.panel };
      this.tuningPanels.set(panelId, entry);
      return entry;
    }
  }
  return undefined;
}

export function postTuning(this: ExtensionHost, entry: PanelEntry, immediate = false): void {
  const emit = (): void => { entry.timer = undefined; if (!this.deletedSessions.has(entry.chatId)) this.sidebar.postMessage({ type: 'tuningEvent', sessionId: entry.chatId, panel: entry.panel }); };
  if (immediate) { if (entry.timer) clearTimeout(entry.timer); emit(); }
  else if (!entry.timer) entry.timer = setTimeout(emit, 100);
}

export function applyTuning(this: ExtensionHost, entry: PanelEntry): void {
  const { panel } = entry;
  if (!panel.apply.tool) return;
  entry.applier ??= new LatestWinsApplier(async values => {
    if (panel.status !== 'live') return;
    panel.applyState = { state: 'applying' };
    this.postTuning(entry, true);
    try {
      const chat = this.chats.get(entry.chatId) ?? await (async () => {
        const record = this.sessions().find(item => item.id === entry.chatId);
        return record ? this.loadChat(record) : undefined;
      })();
      if (!chat) throw new Error('Chat unavailable');
      const args = substituteArguments(panel.apply.arguments ?? {}, values) as Record<string, unknown>;
      const result = await this.packCall(chat, panel.apply.tool!, args);
      if (!result || result.isError) throw new Error(result?.text || `Unknown toolpack tool ${panel.apply.tool}`);
      panel.applyState = { state: 'idle', appliedAt: Date.now() };
    } catch (error) {
      panel.applyState = { state: 'error', error: String(error instanceof Error ? error.message : error).slice(0, 300) };
    }
    this.postTuning(entry, true);
  });
  entry.applier.push(panelValues(panel));
}

async function persist(panel: TuningPanel): Promise<void> {
  await writeValueFile(panel.apply.file, panel.title, panelValues(panel));
}

export async function addTuningPanel(this: ExtensionHost, chat: Chat, args: Record<string, unknown>, _child?: ChildRun): Promise<DelegateResult> {
  try {
    const panelId = `tuning-${randomBytes(3).toString('hex')}`;
    const defaultFile = resolve(chatStoragePath(chat.mirror.cwd, chat.record.id), 'tuning', `${panelId}.json`);
    const file = args.file === undefined ? defaultFile : typeof args.file === 'string' && args.file.trim() ? resolve(chat.mirror.cwd, args.file) : (() => { throw new Error('Invalid file path'); })();
    checkValueFileType(file);
    const replaced = args.replaces === undefined ? undefined : typeof args.replaces === 'string' ? this.tuningEntry(args.replaces) : undefined;
    if (args.replaces !== undefined && (!replaced || replaced.chatId !== chat.record.id || replaced.panel.status !== 'live')) throw new Error('Unknown live tuning panel to replace in this chat.');
    const panel = normalisePanel(args, panelId, file);
    if (panel.apply.tool && !this.toolpacks.owns(panel.apply.tool) && !this.toolpacks.packOf(panel.apply.tool)) throw new Error(`Unknown toolpack tool ${panel.apply.tool}`);
    await persist(panel);
    const entry = { chatId: chat.record.id, panel };
    this.tuningPanels.set(panelId, entry);
    if (replaced) { replaced.panel.status = 'replaced'; replaced.applier = undefined; this.postTuning(replaced, true); }
    this.postTuning(entry, true);
    let failure: string | undefined;
    if (panel.apply.tool) {
      try {
        const result = await this.packCall(chat, panel.apply.tool, substituteArguments(panel.apply.arguments ?? {}, panelValues(panel)) as Record<string, unknown>);
        if (!result || result.isError) throw new Error(result?.text ?? `Unknown toolpack tool ${panel.apply.tool}`);
        panel.applyState = { state: 'idle', appliedAt: Date.now() };
      } catch (error) { failure = error instanceof Error ? error.message : String(error); panel.applyState = { state: 'error', error: failure.slice(0, 300) }; }
      this.postTuning(entry, true);
    }
    const text = `Panel ${panelId} is live. Values: ${file} (${JSON.stringify(panelValues(panel))}). Changes are written there${panel.apply.tool ? ` (and sent to ${panel.apply.tool})` : ''}. ${failure ? `The panel exists but its tool call failed: ${failure}. {{id}} inserts a ready literal (strings already quoted); never wrap it in quotes. Pass replaces: ${panelId} when you add the fixed panel.` : `First apply ${panel.apply.tool ? 'succeeded. ' : 'not configured. '}When the user presses Keep you get the final values as a new message.`}`;
    return { text, ...(failure ? { isError: true } : {}) };
  } catch (error) { return { text: error instanceof Error ? error.message : String(error), isError: true }; }
}

export function readTuningPanel(this: ExtensionHost, chat: Chat, args: Record<string, unknown>): DelegateResult {
  const entry = typeof args.panel_id === 'string' ? this.tuningEntry(args.panel_id) : undefined;
  if (!entry || entry.chatId !== chat.record.id) return { text: 'Unknown tuning panel id.', isError: true };
  return { text: JSON.stringify({ status: entry.panel.status, values: panelValues(entry.panel) }) };
}

export async function handleTuningChange(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'tuningChange' }>): Promise<void> {
  const entry = this.tuningEntry(message.panelId);
  if (!entry || entry.chatId !== message.sessionId || entry.panel.status !== 'live') return;
  let changed = false;
  for (const control of entry.panel.controls) {
    if (!Object.hasOwn(message.values, control.id)) continue;
    try {
      const value = normaliseValue(control, message.values[control.id]);
      if (control.value !== value) { control.value = value; changed = true; }
    } catch { /* Ignore invalid renderer values. */ }
  }
  if (!changed) return;
  await persist(entry.panel);
  this.postTuning(entry);
  this.applyTuning(entry);
}

export async function handleTuningAction(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'tuningAction' }>): Promise<void> {
  const entry = this.tuningEntry(message.panelId);
  if (!entry || entry.chatId !== message.sessionId || entry.panel.status !== 'live') return;
  if (message.action === 'keep') {
    const text = keepPrompt(entry.panel);
    entry.panel.status = 'kept';
    this.postTuning(entry, true);
    await this.sendPrompt(text, undefined, undefined, undefined, 'queue', { chatId: entry.chatId });
    return;
  }
  for (const control of entry.panel.controls) control.value = control.initial;
  await persist(entry.panel);
  if (message.action === 'discard') entry.panel.status = 'discarded';
  this.postTuning(entry, true);
  this.applyTuning(entry);
}
