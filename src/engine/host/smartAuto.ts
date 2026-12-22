/** Smart Auto model picking: the user's complexity ranges, the local complexity model and its training. */
import type { Host as ExtensionHost } from '../extension';
import * as vscode from 'vscode';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { ModelEntry } from '../accounts';
import { SidebarSmartAutoModel, SidebarSmartAutoRank } from '../sidebar/view';
import { ChatSample, ComplexityModel, MAX_RANKS, normalizeRanks, parseComplexityModel, pickRank, rankLabel, readTimeline, samplesFromTimeline, scoreComplexity, SMART_AUTO, SmartAutoRank, rateWords, trainComplexity } from '../runtime/smartAuto';
import type { Chat } from './types';
import { SELECTED_MODEL_KEY } from './constants';

const MODEL_FILE = 'smart-auto-model.json';

/** The trained model, read from disk once per file. */
let cached: { file: string; model: ComplexityModel | undefined } | undefined;
let training: Promise<ComplexityModel> | undefined;

function modelFile(host: ExtensionHost): string {
  return join(host.context.globalStorageUri.fsPath, MODEL_FILE);
}

/** This window's chat folder plus its sibling per-project chat folders (`<hash>-chats`), so training sees every project. */
async function chatFolders(host: ExtensionHost): Promise<string[]> {
  const own = (host.context.workspaceState as { chatsFolder?: string }).chatsFolder ?? join(host.context.globalStorageUri.fsPath, 'chats');
  const parent = dirname(own);
  const siblings = basename(own).endsWith('-chats')
    ? (await readdir(parent, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && entry.name.endsWith('-chats')).map(entry => join(parent, entry.name))
    : [];
  return [...new Set([own, ...siblings])];
}

async function readSamples(host: ExtensionHost): Promise<ChatSample[]> {
  const samples: ChatSample[] = [];
  for (const folder of await chatFolders(host)) {
    const names = await readdir(folder).catch(() => [] as string[]);
    const present = new Set(names);
    for (const name of names) {
      const kind = /\.timeline\.(jsonl|json)$/.exec(name)?.[1];
      if (!kind) continue;
      // A chat with both files is mid-migration; the .jsonl log is the current one.
      if (kind === 'json' && present.has(`${name}l`)) continue;
      try { samples.push(...samplesFromTimeline(readTimeline(await readFile(join(folder, name), 'utf8'), kind === 'jsonl'))); } catch { /* an unreadable chat is skipped */ }
    }
  }
  return samples;
}

export async function loadSmartAutoModel(this: ExtensionHost): Promise<ComplexityModel | undefined> {
  const file = modelFile(this);
  if (cached?.file !== file) {
    let model: ComplexityModel | undefined;
    try { model = parseComplexityModel(JSON.parse(await readFile(file, 'utf8'))); } catch { model = undefined; }
    cached = { file, model };
  }
  return cached.model;
}

/** Trains the complexity model on every saved chat and saves it. Concurrent calls share one run. */
export function trainSmartAuto(this: ExtensionHost): Promise<ComplexityModel> {
  training ??= (async () => {
    const model = trainComplexity(await readSamples(this));
    const file = modelFile(this);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(model));
    cached = { file, model };
    return model;
  })().finally(() => { training = undefined; });
  return training;
}

/** Retrains from the Customize page, then pushes the new state. */
export async function retrainSmartAuto(this: ExtensionHost): Promise<void> {
  try { await this.trainSmartAuto(); } finally { this.refreshCustomize(); }
}

/** What the Customize page shows about the trained model. Before the first read it loads the file and refreshes the page. */
export function smartAutoModelInfo(this: ExtensionHost): SidebarSmartAutoModel | undefined {
  if (cached?.file !== modelFile(this)) {
    void this.loadSmartAutoModel().then(model => { if (model) this.refreshCustomize(); });
    return undefined;
  }
  const model = cached.model;
  return model ? { samples: model.samples, trainedAt: model.trainedAt, error: model.error, baselineError: model.baselineError } : undefined;
}

export function smartAutoRanks(this: ExtensionHost): SmartAutoRank[] {
  return normalizeRanks(vscode.workspace.getConfiguration('unify').get<unknown>('smartAutoRanks'));
}

/** Ranges whose model is still configured, enabled and runnable on this PC, simplest first. */
export function smartAutoCandidates(this: ExtensionHost): (SmartAutoRank & { entry: ModelEntry })[] {
  return this.smartAutoRanks().flatMap(rank => {
    const entry = this.availableModel(rank.model);
    return entry && this.isUsable(entry) ? [{ ...rank, entry }] : [];
  });
}

export function smartAutoReady(this: ExtensionHost): boolean {
  return this.feature('smartAuto') && this.smartAutoCandidates().length > 0;
}

/** Leaves Smart Auto for a real model once it is turned off or can no longer pick one. */
export async function dropSmartAuto(this: ExtensionHost): Promise<void> {
  if (this.selectedModel !== SMART_AUTO || this.smartAutoReady()) return;
  this.selectedModel = this.availableModels().find(model => this.isUsable(model))?.name || '';
  await this.context.workspaceState.update(SELECTED_MODEL_KEY, this.selectedModel);
  this.refreshModels(); await this.refreshAccount();
}

export async function saveSmartAutoRanks(this: ExtensionHost, value: SidebarSmartAutoRank[]): Promise<void> {
  if (!Array.isArray(value) || value.length > MAX_RANKS) throw new Error(`Smart Auto can have up to ${MAX_RANKS} ranges.`);
  const ranks = value.map(item => {
    const model = this.availableModel(String(item?.model || '').trim());
    if (!model) throw new Error(`Model "${item?.model}" is not available.`);
    const effort = item.effort || undefined;
    if (effort && !model.effortOptions?.includes(effort)) throw new Error(`Effort "${effort}" is not offered by ${model.name}.`);
    const upTo = Number(item.upTo);
    if (!Number.isFinite(upTo) || upTo < 0 || upTo > 1) throw new Error('Smart Auto ranges must be between 0 and 1.');
    return { model: model.name, effort, upTo };
  });
  await vscode.workspace.getConfiguration('unify').update('smartAutoRanks', ranks.length ? normalizeRanks(ranks) : undefined, vscode.ConfigurationTarget.Global);
  this.refreshCustomize();
}

/**
 * Scores the message's complexity with the local model (training it first if there is none), switches the chat to
 * the model for that range and notes the pick in the chat. Throws when there is nothing to pick or training fails.
 */
export async function smartAutoPick(this: ExtensionHost, chat: Chat, prompt: string, turnEntryId: string): Promise<void> {
  const record = chat.record;
  const candidates = this.smartAutoCandidates();
  if (!this.feature('smartAuto') || !candidates.length) throw new Error('Smart Auto needs at least one model range. Set them in Customize.');
  let model = await this.loadSmartAutoModel();
  if (!model) {
    this.postRun(record.id, 'thinking', 'Smart Auto is learning from your past chats…');
    try { model = await this.trainSmartAuto(); } catch (error) { throw new Error(`Smart Auto could not train: ${error instanceof Error ? error.message : String(error)}`); }
    this.refreshCustomize();
    if (chat.cancelRequested) return;
  }
  const first = !(this.transcripts.get(record.id) || []).some(item => !item.internal && item.role === 'user');
  const score = scoreComplexity(model, { text: prompt, first });
  const words = rateWords(prompt)?.words.join(', ');
  const pick = pickRank(candidates, score)!;
  const effort = pick.effort || '';
  if (record.modelName !== pick.entry.name || record.backend !== pick.entry.backend || (record.effort || '') !== effort) await this.switchModel(chat, pick.entry, effort);
  record.smartAuto = true;
  this.sidebar.postMessage({ type: 'noteMessage', sessionId: record.id, entryId: `note:${turnEntryId}`, icon: 'auto_awesome',
    text: `Smart Auto picked ${rankLabel(pick)} (complexity ${score.toFixed(2)}${words ? `: ${words}` : ''})` });
  this.postRun(record.id, 'thinking', 'Thinking…');
}
