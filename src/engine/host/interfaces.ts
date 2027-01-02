/** Durable data-only project interfaces and their generated value files. */
import type { Host as ExtensionHost } from '../extension';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DelegateResult } from '../delegate/host';
import { queueUnifyNote } from '../delegate/messaging';
import type { InterfaceIssue, ProjectInterface, SidebarWebviewMessage, TuningValue } from '../sidebar/view';
import type { Chat } from './types';
import { checkInterfaceId, interfaceValues } from '../unify/interfaces';
import { INTERFACE_FORMAT_HELP, interfaceTypesSource, parseInterfaceSource, patchInterfaceValues, patchInterfaceLayout, type ParsedInterface } from '../unify/interfaceSource';
import { checkPage } from '../unify/pageScope';
import { outlineData, outlineRows } from '../unify/dataOutline';
import { filterValues, type PageSourceState } from '../unify/interfacePage';
import { featureOn } from '../unify/optionalFeatures';
import { LatestWinsApplier, normaliseValue, substituteArguments } from '../unify/tuning';
import { checkValueFileType, renderValueFile } from '../unify/valueFiles';

const appliers = new Map<string, LatestWinsApplier<Record<string, TuningValue>>>();
const applyStates = new Map<string, NonNullable<ProjectInterface['applyState']>>();
const preferredChats = new Map<string, string>();
const lastGood = new Map<string, ProjectInterface>();
const lastIssues = new Map<string, boolean>();
const editorByFile = new Map<string, string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const watchers = new Map<string, { watcher?: FSWatcher; poll: ReturnType<typeof setInterval>; timer?: ReturnType<typeof setTimeout>; signature: string }>();
const key = (project: string, id: string): string => `${project}\n${id}`;
const folder = (project: string): string => join(project, '.unify', 'interfaces');
const definitionPath = (project: string, id: string): string => join(folder(project), `${id}.ts`);
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const relativePath = (project: string, file: string): string => relative(project, file).split(sep).join('/');

export function valuePath(project: string, file: string): string {
  if (!file || isAbsolute(file)) throw new Error('Value file must be relative to the project.');
  const full = resolve(project, file);
  const rel = relative(project, full);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Value file must be inside the project.');
  checkValueFileType(full);
  return full;
}

function storagePath(host: ExtensionHost, project: string, id: string): string {
  const hash = createHash('sha256').update(resolve(project)).digest('hex');
  return join(host.context.globalStorageUri.fsPath, 'interfaces', hash, `${id}.json`);
}

export async function atomicWrite(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, content, 'utf8');
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

function lastWorking(host: ExtensionHost | undefined, project: string, id: string): ProjectInterface | undefined {
  const cacheKey = key(project, id);
  if (lastGood.has(cacheKey)) return lastGood.get(cacheKey);
  if (!host) return undefined;
  try {
    const item = JSON.parse(readFileSync(storagePath(host, project, id), 'utf8')) as ProjectInterface;
    if (item.project !== project || item.interfaceId !== id) return undefined;
    lastGood.set(cacheKey, item);
    return item;
  } catch {
    return undefined;
  }
}

/** Broken controls retain their last working key, while absent controls really are removed. */
export function retainedValues(parsed: ParsedInterface, previous?: ProjectInterface): Record<string, TuningValue> {
  const values: Record<string, TuningValue> = Object.fromEntries(parsed.controls.map(({ control }) => [control.id, control.value]));
  for (const id of parsed.brokenControlIds) {
    const old = previous?.controls.find(control => control.id === id);
    if (old && !Object.hasOwn(values, id)) values[id] = old.value;
  }
  return values;
}

async function syncValueFile(item: ProjectInterface, values: Record<string, TuningValue>): Promise<boolean> {
  if (!item.apply.file) return false;
  const content = renderValueFile(item.apply.file, item.title, values);
  if (await readFile(item.apply.file, 'utf8').catch(() => undefined) === content) return false;
  await atomicWrite(item.apply.file, content);
  return true;
}

/** A broken definition shows its last working version read-only, plus what is wrong now. */
function staleInterface(
  project: string,
  id: string,
  previous: ProjectInterface | undefined,
  issues: InterfaceIssue[],
  problem?: string,
  parsedTitle?: string,
): ProjectInterface {
  return {
    ...previous,
    interfaceId: id,
    project,
    definitionFile: definitionPath(project, id),
    title: previous?.title ?? parsedTitle ?? id,
    controls: previous?.controls ?? [],
    apply: previous?.apply ?? { file: '' },
    issues,
    stale: true,
    problem: problem ?? issues.find(issue => issue.severity === 'error')?.message,
    updatedAt: Date.now(),
  };
}

function fromSource(host: ExtensionHost | undefined, project: string, id: string): { item: ProjectInterface; parsed: ParsedInterface } {
  const path = definitionPath(project, id);
  const parsed = parseInterfaceSource(readFileSync(path, 'utf8'));
  const previous = lastWorking(host, project, id);
  let problem: string | undefined;
  let file = '';
  if (!parsed.fatal && parsed.file) {
    try {
      file = valuePath(project, parsed.file);
      if (file === path) throw new Error('Value file must differ from the definition file.');
    } catch (error) {
      problem = errorText(error);
    }
  }
  if (parsed.fatal || problem) {
    const issues: InterfaceIssue[] = [...parsed.issues];
    if (problem) issues.push({ severity: 'error', line: 1, message: problem });
    return {
      parsed,
      item: staleInterface(project, id, previous, issues, problem, parsed.title),
    };
  }
  const item: ProjectInterface = {
    interfaceId: id, project, definitionFile: path, title: parsed.title!, description: parsed.description,
    controls: parsed.controls.map(({ control, hasDefault }) => ({ ...control, initial: hasDefault ? control.initial : control.value })),
    ...(parsed.page ? { page: parsed.page } : {}),
    apply: { file, tool: parsed.tool, arguments: parsed.arguments }, issues: parsed.issues,
    updatedAt: Date.now(), applyState: applyStates.get(key(project, id)),
  };
  return { item, parsed };
}

export function projectInterfaces(project: string, host?: ExtensionHost): ProjectInterface[] {
  if (!existsSync(folder(project))) return [];
  return readdirSync(folder(project))
    .filter(name => /^[a-z0-9][a-z0-9-]{0,63}\.ts$/.test(name))
    .map(name => {
      const id = name.slice(0, -3);
      try {
        return fromSource(host, project, id).item;
      } catch (error) {
        const issues: InterfaceIssue[] = [{ severity: 'error', line: 1, message: errorText(error) }];
        return staleInterface(project, id, lastWorking(host, project, id), issues, errorText(error));
      }
    }).sort((a, b) => a.title.localeCompare(b.title));
}

/** Empty while the user has interfaces turned off. */
export function interfaceInstructions(project: string): string {
  if (!featureOn('features.interfaces')) return '';
  const tuning = featureOn('features.tuning') ? ' Use add_tuning_panel only for temporary feel-tuning.' : '';
  const prefix = `Project interfaces (switches, live statistics, balance sheets) live in .unify/interfaces/<id>.ts (data-only TS; read_interfaces { format: true } shows how). Build one for a persistent user-facing page; edit the file to change it.${tuning}`;
  const items = projectInterfaces(project);
  const current = items.map(item => item.apply.file
    ? `${item.title} (${relativePath(project, item.apply.file)}): ${Object.entries(interfaceValues(item)).map(([id, value]) => `${id}=${JSON.stringify(value)}`).join(', ')}`
    : item.title).join('; ');
  const line = current ? `${prefix} Current: ${current}` : prefix;
  return line.length > 600 ? `${line.slice(0, 599)}…` : line;
}

export function postInterfaces(this: ExtensionHost, project: string, immediate = true): void {
  const post = (): void => {
    timers.delete(project);
    this.sidebar.postMessage({ type: 'interfacesEvent', project, interfaces: projectInterfaces(project, this) });
    this.interfacePagesChanged(project);
  };
  if (immediate) {
    const timer = timers.get(project);
    if (timer) clearTimeout(timer);
    post();
  } else if (!timers.has(project)) {
    timers.set(project, setTimeout(post, 100));
  }
}

async function apply(this: ExtensionHost, item: ProjectInterface, values: Record<string, TuningValue>): Promise<void> {
  if (!item.apply.tool) return;
  const id = key(item.project, item.interfaceId);
  applyStates.set(id, { state: 'applying' });
  this.postInterfaces(item.project);
  try {
    const chatId = preferredChats.get(id);
    const chat = (chatId && this.chats.get(chatId)) || [...this.chats.values()].find(candidate => candidate.mirror.cwd === item.project);
    if (!chat) throw new Error('Open a chat in this project to apply live.');
    const result = await this.packCall(chat, item.apply.tool, substituteArguments(item.apply.arguments ?? {}, values) as Record<string, unknown>);
    if (!result || result.isError) throw new Error(result?.text ?? `Unknown toolpack tool ${item.apply.tool}`);
    applyStates.set(id, { state: 'idle', appliedAt: Date.now() });
  } catch (error) {
    applyStates.set(id, { state: 'error', error: errorText(error).slice(0, 300) });
  } finally {
    this.postInterfaces(item.project);
  }
}

function queueApply(this: ExtensionHost, item: ProjectInterface): void {
  if (!item.apply.tool) return;
  const id = key(item.project, item.interfaceId);
  let applier = appliers.get(id);
  if (!applier) {
    applier = new LatestWinsApplier(async values => {
      const current = projectInterfaces(item.project, this).find(candidate => candidate.interfaceId === item.interfaceId && !candidate.stale);
      if (current) await apply.call(this, current, values);
    });
    appliers.set(id, applier);
  }
  applier.push(interfaceValues(item));
}

function noteIssues(project: string, item: ProjectInterface): void {
  const path = item.definitionFile;
  const hasErrors = item.stale || item.issues.some(issue => issue.severity === 'error');
  const prior = lastIssues.get(path) ?? false;
  lastIssues.set(path, hasErrors);
  const agentId = editorByFile.get(path);
  if (!agentId || (!hasErrors && !prior)) return;
  const rel = relativePath(project, path);
  const errors = item.issues.filter(issue => issue.severity === 'error');
  const detail = item.issues.map(issue => `line ${issue.line}: ${issue.message}`).join('; ');
  queueUnifyNote(agentId, path, hasErrors
    ? `Unify: ${rel} has ${errors.length} error${errors.length === 1 ? '' : 's'}: ${detail}. The rest of the interface still works.`
    : `Unify: ${rel} is valid again.`);
  editorByFile.delete(path);
}

export function noteInterfaceEdit(project: string, path: string, agentId: string, chatId: string): void {
  const full = resolve(project, path);
  if (dirname(full) !== resolve(folder(project)) || !/^[a-z0-9][a-z0-9-]{0,63}\.ts$/.test(full.split(sep).pop() ?? '')) return;
  editorByFile.set(full, agentId);
  preferredChats.set(key(project, full.split(sep).pop()!.slice(0, -3)), chatId);
}

async function scan(this: ExtensionHost, project: string): Promise<void> {
  if (existsSync(folder(project))) {
    const types = join(folder(project), 'unify.d.ts');
    const content = interfaceTypesSource();
    if (await readFile(types, 'utf8').catch(() => undefined) !== content) await atomicWrite(types, content);
  }
  for (const item of projectInterfaces(project, this)) {
    noteIssues(project, item);
    if (item.stale) continue;
    try {
      const parsed = parseInterfaceSource(readFileSync(item.definitionFile, 'utf8'));
      const previous = lastWorking(this, project, item.interfaceId);
      const changed = await syncValueFile(item, retainedValues(parsed, previous));
      // Preserve broken controls for future scans and restarts without showing them as usable now.
      const remembered = { ...item, controls: [
        ...item.controls,
        ...(previous?.controls ?? []).filter(control => parsed.brokenControlIds.includes(control.id)
          && !item.controls.some(current => current.id === control.id)),
      ] };
      lastGood.set(key(project, item.interfaceId), remembered);
      const snapshot = JSON.stringify(remembered);
      const saved = storagePath(this, project, item.interfaceId);
      if (await readFile(saved, 'utf8').catch(() => undefined) !== snapshot) await atomicWrite(saved, snapshot);
      if (changed) queueApply.call(this, item);
    } catch (error) {
      this.output.appendLine(`Interface ${item.interfaceId}: ${errorText(error)}`);
    }
  }
  this.postInterfaces(project, false);
}

/** Polling catches missed fs.watch events and a folder created after watching its parent. */
export function watchInterfaces(this: ExtensionHost, project: string): void {
  if (watchers.has(project)) return;
  const entry = { watcher: undefined as FSWatcher | undefined, poll: undefined as unknown as ReturnType<typeof setInterval>, timer: undefined as ReturnType<typeof setTimeout> | undefined, signature: '' };
  const schedule = (): void => {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { void scan.call(this, project); }, 150);
  };
  const attach = (): void => {
    const target = existsSync(folder(project)) ? folder(project)
      : existsSync(dirname(folder(project))) ? dirname(folder(project)) : project;
    entry.watcher?.close();
    try { entry.watcher = watch(target, schedule); } catch { entry.watcher = undefined; }
  };
  attach();
  entry.poll = setInterval(() => {
    const target = folder(project);
    const signature = existsSync(target) ? readdirSync(target).filter(name => name.endsWith('.ts')).map(name => {
      try { const stat = statSync(join(target, name)); return `${name}:${stat.mtimeMs}:${stat.size}`; } catch { return name; }
    }).join('|') : 'missing';
    if (signature !== entry.signature) { entry.signature = signature; attach(); schedule(); }
  }, 2000);
  entry.poll.unref?.();
  watchers.set(project, entry);
  void scan.call(this, project);
}

export function disposeInterfaceWatchers(): void {
  for (const entry of watchers.values()) {
    entry.watcher?.close();
    clearInterval(entry.poll);
    if (entry.timer) clearTimeout(entry.timer);
  }
  watchers.clear();
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}

/** A source for agents: how it is doing and what its data looks like, never the data itself. */
function describeState(state: PageSourceState): Record<string, unknown> {
  let shape = featureOn('features.workflows')
    ? 'No data yet. Run the workflow with run_workflow to see its outputs, or ask the user to press Refresh.'
    : 'No data yet. Ask the user to press Refresh.';
  if (state.rows) {
    shape = outlineRows(state.rows);
  } else if (state.data !== undefined) {
    shape = outlineData(state.data);
  }
  return {
    id: state.sourceId,
    state: state.state,
    ...(state.fetchedAt ? { updated: new Date(state.fetchedAt).toISOString() } : {}),
    ...(state.error ? { error: state.error } : { shape }),
  };
}

export async function readInterfaces(this: ExtensionHost, chat: Chat, args: Record<string, unknown>): Promise<DelegateResult> {
  const project = chat.mirror.cwd;
  watchInterfaces.call(this, project);
  const items = projectInterfaces(project, this);
  const selected = args.interface_id === undefined ? items : items.filter(item => item.interfaceId === args.interface_id);
  if (!selected.length) return { text: `${args.interface_id === undefined ? 'No interfaces yet.' : `Unknown interface id: ${String(args.interface_id)}.`}\n\n${INTERFACE_FORMAT_HELP}`, isError: args.interface_id !== undefined };
  const details = await Promise.all(selected.map(async item => {
    const states = item.page ? await this.readPageStates(project, item.interfaceId, item.page) : [];
    return {
      interfaceId: item.interfaceId,
      title: item.title,
      definitionFile: relativePath(project, item.definitionFile),
      ...(item.apply.file ? { valueFile: relativePath(project, item.apply.file) } : {}),
      values: interfaceValues(item),
      issues: item.issues,
      ...(item.page ? {
        blocks: item.page.blocks,
        sources: states.map(describeState),
        problems: checkPage(item.page, states, filterValues(item.page.filters), interfaceValues(item)),
      } : {}),
      ...(item.stale ? { stale: true } : {}),
    };
  }));
  return { text: JSON.stringify(details) + (args.format === true ? `\n\n${INTERFACE_FORMAT_HELP}` : '') };
}

export function handleInterfacesWatch(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'interfacesWatch' }>): void {
  watchInterfaces.call(this, message.project);
  this.postInterfaces(message.project);
}

async function changeValues(this: ExtensionHost, project: string, id: string, inputs: Record<string, TuningValue>, reset = false): Promise<void> {
  const path = definitionPath(project, id);
  for (let attempt = 0; attempt < 3; attempt++) {
    let source: string;
    try { source = await readFile(path, 'utf8'); } catch { return; }
    const parsed = parseInterfaceSource(source);
    if (parsed.fatal) return;
    const values: Record<string, TuningValue> = {};
    for (const { control, hasDefault } of parsed.controls) {
      if (reset && hasDefault && control.value !== control.initial) values[control.id] = control.initial;
      if (!reset && Object.hasOwn(inputs, control.id)) {
        try { values[control.id] = normaliseValue(control, inputs[control.id]); } catch { /* Ignore invalid renderer input. */ }
      }
    }
    if (!Object.keys(values).length) return;
    let updated: string;
    try { updated = patchInterfaceValues(source, values); }
    catch (error) { this.output.appendLine(`Could not patch interface ${id}: ${errorText(error)}`); return; }
    if (updated === source) return;
    if (await readFile(path, 'utf8').catch(() => undefined) !== source) continue;
    await atomicWrite(path, updated);
    await scan.call(this, project);
    return;
  }
}

export async function handleInterfaceChange(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'interfaceChange' }>): Promise<void> {
  await changeValues.call(this, message.project, message.interfaceId, message.values);
}

/** Patch layout in the freshly read definition, then restart if another edit overtook it. */
export async function handleInterfaceLayout(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'interfaceLayout' }>): Promise<void> {
  try { checkInterfaceId(message.interfaceId); } catch { return; }
  const path = definitionPath(message.project, message.interfaceId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const source = await readFile(path, 'utf8').catch(() => undefined);
    if (!source) return;
    let updated: string;
    try { updated = patchInterfaceLayout(source, message.layouts); }
    catch (error) { this.output.appendLine(`Could not patch layout of ${message.interfaceId}: ${errorText(error)}`); return; }
    if (updated === source) return;
    if (await readFile(path, 'utf8').catch(() => undefined) !== source) continue;
    await atomicWrite(path, updated);
    await scan.call(this, message.project);
    return;
  }
}

export async function handleInterfaceAction(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'interfaceAction' }>): Promise<void> {
  try { checkInterfaceId(message.interfaceId); } catch { return; }
  if (message.action === 'delete') {
    await unlink(definitionPath(message.project, message.interfaceId)).catch(() => undefined);
    appliers.delete(key(message.project, message.interfaceId));
    this.postInterfaces(message.project);
  } else {
    await changeValues.call(this, message.project, message.interfaceId, {}, true);
  }
}
