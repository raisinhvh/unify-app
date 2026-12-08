/**
 * The right-hand side of Workflows: a workflow's page (Figma 28 · Workflows 353:7852) or one of its files
 * (28b · File open 353:8930). Laid out like the Knowledge document (kd-* classes from knowledge.css).
 *
 *   top bar    breadcrumb (scope / topics / name [/ file]), "Last run 2h ago" (or the file's language and size),
 *              Run, open externally, more (Reveal, Remove)
 *   page       name, description, meta row (Runtime, Entry, Toolpack, Version), Inputs table, Steps, README
 *   Details    Type, Scope, Topic, Runtime, Files, Created, Edited, Runs in 30 days; Recent runs
 *   file       the Monaco editor the Files pane uses; saves through saveWorkflowFile (Ctrl/⌘ S or shortly after typing)
 *
 * Run hands the workflow to an agent: the focused (or active) chat, else a new one, then switches to that chat.
 */
import { createEffect, createMemo, createResource, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, type JSX } from 'solid-js';
import type { WorkflowInput, WorkflowRunRecord, WorkflowSummary } from '@engine/workflows/types';
import type * as MonacoTypes from 'monaco-editor';
import { Button, Icon, IconButton, Menu, type MenuEntry } from '../../components';
import { navigate } from '../../router';
import { focusedChatId, openChat } from '../../shell/layout';
import { onHostMessage, setEngineError, viewState } from '../../store';
import { handleMarkdownClick, renderMarkdown } from '../chats/markdown';
import { languageFor } from '../files/adapter';
import { ConfirmBar } from '../toolpacks/ConfirmBar';
import {
  askAgentToRunWorkflow,
  canRevealWorkflow,
  openWorkflowExternally,
  readWorkflowFile,
  removeWorkflow,
  revealWorkflow,
  saveWorkflowFile,
  workflowRevision,
  workflowRuns,
} from './adapter';
import { scopeLabels, selectedWorkflow, selectWorkflow, workflowName, workflowSelection } from './state';
import { WorkflowIcon } from './WorkflowIcon';

// ---------------------------------------------------------------------------------------------------------------
// Formatting

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

function relative(at: number | undefined): string {
  if (!at) return '';
  const elapsed = Date.now() - at;
  if (elapsed < minute) return 'just now';
  if (elapsed < hour) return `${Math.floor(elapsed / minute)}m ago`;
  if (elapsed < day) return `${Math.floor(elapsed / hour)}h ago`;
  const days = Math.floor(elapsed / day);
  if (days < 7) return `${days}d ago`;
  return shortDate(at);
}

function shortDate(at: number | undefined): string {
  if (!at) return '';
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "Today 14:02", "Yesterday 18:20", "Dec 5 09:12". */
function runTime(at: number): string {
  const date = new Date(at);
  const clock = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (at >= startOfToday.getTime()) return `Today ${clock}`;
  if (at >= startOfToday.getTime() - day) return `Yesterday ${clock}`;
  return `${shortDate(at)} ${clock}`;
}

/** "2:41" (m:ss), or "1:02:41" past an hour. */
function duration(run: WorkflowRunRecord): string {
  if (!run.endedAt) return '';
  const seconds = Math.max(0, Math.round((run.endedAt - run.startedAt) / 1000));
  const two = (value: number) => String(value).padStart(2, '0');
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}:${two(Math.floor((seconds % 3600) / 60))}:${two(seconds % 60)}`;
  return `${Math.floor(seconds / 60)}:${two(seconds % 60)}`;
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function inputDefault(input: WorkflowInput): string {
  if (input.default === undefined || input.required) return 'required';
  return String(input.default);
}

/** Short type labels for the narrow Type column (Figma shows "int", "bool"). */
const inputTypeLabels: Partial<Record<WorkflowInput['type'], string>> = {
  integer: 'int',
  boolean: 'bool',
};

function inputTypeLabel(input: WorkflowInput): string {
  return inputTypeLabels[input.type] ?? input.type;
}

function inputDescription(input: WorkflowInput): string {
  if (input.description) return input.description;
  if (input.type === 'enum' && input.options?.length) return input.options.join(', ');
  return '';
}

// ---------------------------------------------------------------------------------------------------------------
// Run

/** Sends the workflow to the focused or active chat (or a new one) and shows that chat. */
export function runWorkflow(item: WorkflowSummary): void {
  const chatId = focusedChatId() ?? viewState.activeSessionId;
  askAgentToRunWorkflow(item.id, chatId || undefined);
  navigate('chats');
  if (chatId) {
    openChat(chatId);
    return;
  }
  // No chat yet: the engine opens one; follow it once the session list names it.
  const before = viewState.sessions.map(session => session.id);
  const stop = onHostMessage(message => {
    if (message.type !== 'sessionState' || !message.activeSessionId || before.includes(message.activeSessionId)) return;
    window.clearTimeout(timer);
    stop();
    openChat(message.activeSessionId);
  });
  const timer = window.setTimeout(stop, 5000);
}

// ---------------------------------------------------------------------------------------------------------------
// Shared pieces

function DetailRow(props: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <div class="kd-detail">
      <span class="kd-detail-label">{props.label}</span>
      <div class="kd-detail-value">{props.children}</div>
    </div>
  );
}

function crumbsFor(item: WorkflowSummary, file?: string): string[] {
  const parts = [scopeLabels[item.scope] === 'This project' ? 'Project' : scopeLabels[item.scope], ...item.topic, workflowName(item)];
  if (file) parts.push(file);
  return parts;
}

function TopBar(props: { item: WorkflowSummary; file?: string; caption: JSX.Element; captionTitle?: string; captionError?: boolean }): JSX.Element {
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [menuAnchor, setMenuAnchor] = createSignal<HTMLButtonElement>();
  const [confirmRemove, setConfirmRemove] = createSignal(false);
  const crumbs = () => crumbsFor(props.item, props.file);
  const moreItems = (): MenuEntry[] => [
    ...(canRevealWorkflow() ? ([{ id: 'reveal', label: 'Reveal in file manager', icon: 'folder' }] as MenuEntry[]) : []),
    { id: 'open', label: props.file ? 'Open file externally' : 'Open folder externally', icon: 'pop' },
    { kind: 'separator' },
    { id: 'remove', label: 'Remove workflow…', danger: true },
  ];
  return (
    <>
      <header class="kd-topbar wd-topbar">
        <nav class="kd-crumbs type-label" aria-label="Location">
          <For each={crumbs()}>
            {(crumb, index) => (
              <>
                <Show when={index() > 0}>
                  <span class="kd-crumb-sep">/</span>
                </Show>
                <Show
                  when={index() === crumbs().length - 1 || !props.file || index() !== crumbs().length - 2}
                  fallback={
                    <button type="button" class="kd-crumb wd-crumb-link" title={crumb} onClick={() => selectWorkflow({ id: props.item.id })}>
                      {crumb}
                    </button>
                  }
                >
                  <span class="kd-crumb" classList={{ current: index() === crumbs().length - 1 }} title={crumb}>{crumb}</span>
                </Show>
              </>
            )}
          </For>
        </nav>
        <span class="wd-caption type-label" classList={{ error: !!props.captionError }} title={props.captionTitle}>
          {props.caption}
        </span>
        <Button variant="primary" class="wd-run" disabled={!!props.item.error} onClick={() => runWorkflow(props.item)}>
          Run
        </Button>
        <IconButton
          icon="pop"
          label={props.file ? 'Open file externally' : 'Open folder externally'}
          onClick={() => openWorkflowExternally(props.item, props.file)}
        />
        <IconButton ref={setMenuAnchor} icon="more" label="More" active={menuOpen()} onClick={() => setMenuOpen(!menuOpen())} />
        <Menu
          anchor={menuAnchor()}
          open={menuOpen()}
          onClose={() => setMenuOpen(false)}
          placement="bottom-end"
          items={moreItems()}
          onSelect={id => {
            if (id === 'reveal') revealWorkflow(props.item, props.file);
            if (id === 'open') openWorkflowExternally(props.item, props.file);
            if (id === 'remove') setConfirmRemove(true);
          }}
        />
      </header>
      <ConfirmBar
        open={confirmRemove()}
        message={<>Remove <strong>{workflowName(props.item)}</strong> and its files? Agents can no longer run it.</>}
        action="Remove"
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          removeWorkflow(props.item.id).catch(error => setEngineError(`Could not remove ${workflowName(props.item)}: ${error instanceof Error ? error.message : String(error)}`));
          selectWorkflow(undefined);
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Workflow page

function RunRow(props: { run: WorkflowRunRecord }): JSX.Element {
  const failed = () => props.run.state === 'failed';
  const right = () => {
    if (props.run.state === 'failed') return 'failed';
    if (props.run.state === 'running') return 'running';
    if (props.run.state === 'cancelled') return 'cancelled';
    return duration(props.run);
  };
  return (
    <li
      class="wd-run-row"
      classList={{
        failed: failed(),
        running: props.run.state === 'running',
      }}
      title={props.run.summary ? `${runTime(props.run.startedAt)} · ${props.run.summary}` : runTime(props.run.startedAt)}
    >
      <span class="wd-run-glyph">
        <Switch fallback={<Icon name="check" size={12} />}>
          <Match when={props.run.state === 'failed' || props.run.state === 'cancelled'}>
            <Icon name="close" size={12} />
          </Match>
          <Match when={props.run.state === 'running'}>
            <span class="wd-run-dot" />
          </Match>
        </Switch>
      </span>
      <span class="wd-run-time">{runTime(props.run.startedAt)}</span>
      <span class="wd-run-right">{right()}</span>
      <Show when={props.run.summary}>
        <span class="wd-run-summary">{props.run.summary}</span>
      </Show>
    </li>
  );
}

function WorkflowPage(props: { item: WorkflowSummary }): JSX.Element {
  // Runs and the README refetch whenever the engine pushes a fresh list (a run finished, a file changed).
  const [runs] = createResource(
    () => ({ id: props.item.id, revision: workflowRevision() }),
    source => workflowRuns(source.id, 50).catch(() => [] as WorkflowRunRecord[]),
  );
  const readmeFile = () => props.item.files.find(file => /^readme\.md$/i.test(file));
  const [readme] = createResource(
    () => {
      const file = readmeFile();
      return file ? { id: props.item.id, file, revision: workflowRevision() } : undefined;
    },
    // The page already shows the name as its title, so a leading "# name" heading is dropped.
    source => readWorkflowFile(source.id, source.file)
      .then(text => text.replace(/^\s*#\s[^\n]*\n+/, ''))
      .catch(() => ''),
  );

  const manifest = () => props.item.manifest;
  const inputs = createMemo(() => Object.entries(manifest()?.inputs ?? {}));
  const recentRuns = () => (runs.latest ?? []).slice(0, 5);
  const lastRun = () => runs.latest?.[0];
  const runsThisMonth = () => (runs.latest ?? []).filter(run => Date.now() - run.startedAt < 30 * day).length;
  const metaItems = () => {
    const current = manifest();
    if (!current) return [];
    const items: { label: string; value: string }[] = [
      { label: 'Runtime', value: current.runtime },
      { label: 'Entry', value: current.entry },
    ];
    if (current.toolpack) items.push({ label: 'Toolpack', value: current.toolpack });
    if (current.version !== undefined) items.push({ label: 'Version', value: `v${current.version}` });
    return items;
  };

  return (
    <div class="kd-document wd-document">
      <TopBar
        item={props.item}
        caption={lastRun() ? `Last run ${relative(lastRun()!.startedAt)}` : runs.loading ? '' : 'Never run'}
      />
      <div class="kd-scroll">
        <article class="kd-article wd-article">
          <h1 class="kd-title">{workflowName(props.item)}</h1>
          <Show when={manifest()?.description}>
            <p class="kd-description">{manifest()!.description}</p>
          </Show>
          <Show when={metaItems().length}>
            <div class="wd-meta type-label">
              <For each={metaItems()}>
                {meta => (
                  <span class="wd-meta-item">
                    <span class="wd-meta-label">{meta.label}</span>
                    <span class="wd-meta-value">{meta.value}</span>
                  </span>
                )}
              </For>
            </div>
          </Show>
          <hr class="kd-rule" />

          <Show when={props.item.error}>
            <div class="wd-manifest-error" role="alert">
              <h2 class="wd-section-title">workflow.json is not valid</h2>
              <p class="wd-manifest-error-text type-mono">{props.item.error}</p>
              <p class="kd-muted wd-manifest-error-hint">Fix it in workflow.json; agents can run the workflow again once it reads.</p>
              <ul class="wd-file-list">
                <For each={props.item.files}>
                  {file => (
                    <li>
                      <button type="button" class="wd-file-link" onClick={() => selectWorkflow({ id: props.item.id, file })}>
                        <Icon name="file" size={14} />
                        <span>{file}</span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </div>
          </Show>

          <Show when={inputs().length}>
            <section class="wd-section">
              <h2 class="wd-section-title">Inputs</h2>
              <table class="wd-inputs">
                <colgroup>
                  <col class="wd-col-name" />
                  <col class="wd-col-type" />
                  <col class="wd-col-default" />
                  <col />
                </colgroup>
                <thead>
                  <tr class="type-label">
                    <th>Name</th>
                    <th>Type</th>
                    <th>Default</th>
                    <th>Description</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={inputs()}>
                    {([name, input]) => (
                      <tr>
                        <td class="wd-input-name" title={name}>{name}</td>
                        <td class="wd-input-muted" title={input.type}>{inputTypeLabel(input)}</td>
                        <td class="wd-input-muted" classList={{ required: inputDefault(input) === 'required' }} title={inputDefault(input)}>
                          {inputDefault(input)}
                        </td>
                        <td class="wd-input-description" title={inputDescription(input)}>{inputDescription(input)}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </section>
          </Show>

          <Show when={manifest()?.steps?.length}>
            <section class="wd-section">
              <h2 class="wd-section-title">Steps</h2>
              <ol class="wd-steps">
                <For each={manifest()!.steps}>
                  {(step, index) => (
                    <li>
                      <span class="wd-step-number">{index() + 1}</span>
                      <span class="wd-step-label">{step}</span>
                    </li>
                  )}
                </For>
              </ol>
            </section>
          </Show>

          <Show when={readme.latest}>
            <section class="wd-section">
              <h2 class="wd-section-title">README</h2>
              <div class="wd-readme" innerHTML={renderMarkdown(readme.latest!)} onClick={handleMarkdownClick} />
            </section>
          </Show>
        </article>

        <aside class="kd-details wd-details" aria-label="Details">
          <h2 class="kd-details-title">Details</h2>
          <DetailRow label="Type">Workflow</DetailRow>
          <DetailRow label="Scope">{scopeLabels[props.item.scope]}</DetailRow>
          <Show when={props.item.topic.length}>
            <DetailRow label="Topic">{props.item.topic.join(' / ')}</DetailRow>
          </Show>
          <Show when={manifest()?.runtime}>
            <DetailRow label="Runtime">{manifest()!.runtime}</DetailRow>
          </Show>
          <DetailRow label="Files">{props.item.files.length}</DetailRow>
          <Show when={props.item.createdAt}>
            <DetailRow label="Created">{shortDate(props.item.createdAt)}</DetailRow>
          </Show>
          <Show when={props.item.updatedAt}>
            <DetailRow label="Edited">{relative(props.item.updatedAt)}</DetailRow>
          </Show>
          <DetailRow label="Runs">{runsThisMonth() ? `${runsThisMonth()} in 30 days` : 'None in 30 days'}</DetailRow>

          <h2 class="kd-details-title wd-runs-title">Recent runs</h2>
          <Show when={recentRuns().length} fallback={<p class="wd-runs-empty kd-muted">{runs.loading ? 'Loading…' : 'No runs yet'}</p>}>
            <ul class="wd-runs">
              <For each={recentRuns()}>{run => <RunRow run={run} />}</For>
            </ul>
          </Show>
        </aside>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// File editor (frame 28b)

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

function WorkflowFile(props: { item: WorkflowSummary; file: string }): JSX.Element {
  const [content, { refetch }] = createResource(() => readWorkflowFile(props.item.id, props.file));
  const [saveState, setSaveState] = createSignal<SaveState>('saved');
  const [error, setError] = createSignal<string>();
  const [size, setSize] = createSignal(0);
  const language = () => languageFor(props.file);
  let host!: HTMLDivElement;
  let editor: MonacoTypes.editor.IStandaloneCodeEditor | undefined;
  let disposed = false;
  let timer: number | undefined;

  const save = async () => {
    window.clearTimeout(timer);
    if (!editor) return;
    const text = editor.getValue();
    setSaveState('saving');
    try {
      await saveWorkflowFile(props.item.id, props.file, text);
      setSaveState(editor && editor.getValue() !== text ? 'dirty' : 'saved');
      setError(undefined);
    } catch (failure) {
      setSaveState('error');
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  onMount(async () => {
    const module = await import('../files/monaco');
    if (disposed) return;
    const monaco = module.prepareMonaco();
    editor = monaco.editor.create(host, {
      ...module.editorFont(),
      theme: 'unify',
      language: language(),
      value: content.latest ?? '',
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      lineNumbersMinChars: 4,
      lineDecorationsWidth: 16,
      glyphMargin: false,
      folding: false,
      renderLineHighlight: 'line',
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      stickyScroll: { enabled: false },
      padding: { top: 12, bottom: 12 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      guides: { indentation: false },
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'on',
      cursorBlinking: 'smooth',
      fixedOverflowWidgets: true,
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
    editor.onDidChangeModelContent(event => {
      setSize(new Blob([editor!.getValue()]).size);
      if (event.isFlush) return;
      setSaveState('dirty');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void save(), 900);
    });
    setSize(new Blob([editor.getValue()]).size);
  });

  // The content arrives (or the engine reports a change on disk): show it unless there are unsaved edits.
  createEffect(() => {
    const text = content.latest;
    if (text === undefined || !editor || saveState() !== 'saved') return;
    if (editor.getValue() !== text) editor.setValue(text);
  });
  createEffect(on(workflowRevision, () => {
    if (saveState() === 'saved') void refetch();
  }, { defer: true }));

  onCleanup(() => {
    disposed = true;
    if (saveState() === 'dirty' && editor) void saveWorkflowFile(props.item.id, props.file, editor.getValue()).catch(() => undefined);
    window.clearTimeout(timer);
    editor?.dispose();
  });

  const caption = () => {
    if (saveState() === 'dirty') return 'Edited';
    if (saveState() === 'saving') return 'Saving…';
    if (saveState() === 'error') return 'Not saved';
    if (content.loading && !content.latest) return '';
    return (
      <>
        <span>{language() === 'plaintext' ? 'text' : language()}</span>
        <span>{fileSize(size())}</span>
      </>
    );
  };

  return (
    <div class="kd-document wd-document">
      <TopBar
        item={props.item}
        file={props.file}
        caption={caption()}
        captionTitle={error()}
        captionError={saveState() === 'error'}
      />
      <Show when={content.error}>
        <p class="kd-error wd-file-error">{String(content.error?.message ?? content.error)}</p>
      </Show>
      <div ref={host} class="wd-editor" hidden={!!content.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Entry

/** The right-hand side of Workflows: the selected workflow page or file, or a short empty state. */
export function WorkflowDocument(): JSX.Element {
  return (
    <Show
      when={selectedWorkflow()}
      fallback={
        <div class="kd-empty">
          <WorkflowIcon size={16} />
          <h1 class="type-title">Nothing open</h1>
          <p class="kd-description">Pick a workflow on the left, or press + to start one. Agents write and run them; you can read and edit them here.</p>
        </div>
      }
    >
      {item => (
        // Keyed by id and file: another workflow or file starts fresh; updates to the same one flow in.
        <Show when={`${item().id}::${workflowSelection()?.file ?? ''}`} keyed>
          {(_key: string) => (
            <Show when={workflowSelection()?.file} fallback={<WorkflowPage item={item()} />}>
              {file => <WorkflowFile item={item()} file={file()} />}
            </Show>
          )}
        </Show>
      )}
    </Show>
  );
}
