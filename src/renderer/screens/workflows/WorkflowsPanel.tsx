/**
 * The Workflows side panel (Figma 28 · Workflows 353:7852, left column). Built like the Knowledge panel: same
 * header, search, scope switch, tree rows, classes and organic row motion.
 *
 *   header     "Workflows" + search + New (popover: topic path, name, runtime; created in the current scope)
 *   search     folds open under the header; filters by name, description, topic and file
 *   scope      Global | Project
 *   tree       the scope's topic folders → workflow folders → their files
 *
 * Clicking a workflow row opens its page and expands it; clicking it again while open folds it. Files open in the
 * editor view on the right.
 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import type { WorkflowRuntime, WorkflowScope, WorkflowSummary } from '@engine/workflows/types';
import { Button, Icon, IconButton, Popover, Select, TreeFolder, TreeItem } from '../../components';
import { AnimatedList, Collapse } from '../../motion';
import { OrganicList, RetypeText, type OrganicRow } from '../../motion/organic';
import { Segmented } from '../knowledge/Segmented';
import { ProjectSwitch } from '../chats/ProjectSwitch';
import {
  createWorkflow,
  refreshWorkflows,
  setWorkflowsProject,
  workflowItems,
  workflowProject,
  workflowsLoaded,
  workflowsPickedProject,
} from './adapter';
import {
  openFolders,
  scope,
  selectWorkflow,
  setFolderOpen,
  setScope,
  workflowName,
  workflowSelection,
} from './state';
import '../knowledge/knowledge.css';
import './workflows.css';

// ---------------------------------------------------------------------------------------------------------------
// Tree model

interface TopicNode {
  name: string;
  /** Full topic path ("blender/rigs"); also part of its open-state key. */
  path: string;
  topics: TopicNode[];
  workflows: WorkflowSummary[];
  /** Workflows in this topic and every topic under it. */
  count: number;
}

/** Workflows as nested topic folders, matching the folders on disk. Workflows at the root sit directly under it. */
function topicTree(items: WorkflowSummary[]): TopicNode {
  const root: TopicNode = {
    name: '',
    path: '',
    topics: [],
    workflows: [],
    count: 0,
  };
  for (const item of items) {
    let node = root;
    root.count++;
    for (const part of item.topic) {
      let child = node.topics.find(topic => topic.name === part);
      if (!child) {
        child = {
          name: part,
          path: node.path ? `${node.path}/${part}` : part,
          topics: [],
          workflows: [],
          count: 0,
        };
        node.topics.push(child);
      }
      child.count++;
      node = child;
    }
    node.workflows.push(item);
  }
  const sort = (node: TopicNode) => {
    node.topics.sort((first, second) => first.name.localeCompare(second.name));
    node.workflows.sort((first, second) => workflowName(first).localeCompare(workflowName(second)));
    node.topics.forEach(sort);
  };
  sort(root);
  return root;
}

/** workflow.json first, then the entry script, then the rest by path. */
function orderedFiles(item: WorkflowSummary): string[] {
  const rank = (file: string) => {
    if (file === 'workflow.json') return 0;
    if (file === item.manifest?.entry) return 1;
    if (/^readme\.md$/i.test(file)) return 3;
    return 2;
  };
  return [...item.files].sort((first, second) => rank(first) - rank(second) || first.localeCompare(second));
}

// ---------------------------------------------------------------------------------------------------------------
// Rows

/** Rows mounted before the first workflows arrive are placed; later ones type their names in. */
const [workflowsPrimed, setWorkflowsPrimed] = createSignal(false);

/** How a workflow's row animates: created (type in) and leaving (sweep) from its OrganicList. */
interface WorkflowMotion {
  row: OrganicRow;
  typeIn: boolean;
}

function workflowMotion(row: OrganicRow): WorkflowMotion {
  return { row, typeIn: row.created && untrack(workflowsPrimed) };
}

/**
 * The workflow's name in the tree. Only a real removal sweeps: a row that leaves because of the search or the scope
 * hands straight off to the collapse.
 */
function WorkflowName(props: { item: WorkflowSummary; motion: WorkflowMotion }): JSX.Element {
  const removed = () => !workflowItems().some(item => item.id === props.item.id);
  createEffect(() => {
    if (props.motion.row.leaving() && !removed()) props.motion.row.swept();
  });
  // A refreshed list hands over new item objects; only a real rename may retype (each retype claims an organic slot).
  const name = createMemo(() => workflowName(props.item));
  return (
    <RetypeText
      value={name()}
      typeOnMount={props.motion.typeIn}
      deleting={props.motion.row.leaving() && removed()}
      onDeleted={props.motion.row.swept}
      data-motion="knowledge-name"
    />
  );
}

function FileRow(props: { item: WorkflowSummary; file: string }): JSX.Element {
  const selected = () => workflowSelection()?.id === props.item.id && workflowSelection()?.file === props.file;
  return (
    <TreeItem
      class="knowledge-file"
      leading={<Icon name="file" size={14} />}
      label={props.file}
      selected={selected()}
      title={props.file}
      onClick={() => selectWorkflow({ id: props.item.id, file: props.file })}
    />
  );
}

/** A workflow folder, like a Knowledge skill folder; clicking it also opens the workflow page. */
function WorkflowRow(props: { item: WorkflowSummary; forceOpen: boolean; motion: WorkflowMotion }): JSX.Element {
  const key = () => `workflow:${props.item.id}`;
  const pageSelected = () => workflowSelection()?.id === props.item.id && !workflowSelection()?.file;
  const name = () => workflowName(props.item);
  return (
    <TreeFolder
      class="knowledge-folder"
      rowClass={pageSelected() ? 'selected' : undefined}
      icon="folder"
      label={
        <span class="workflows-workflow-label">
          <span class="workflows-workflow-name">
            <WorkflowName item={props.item} motion={props.motion} />
          </span>
          <Show when={props.item.error}>
            <span class="workflows-workflow-error" aria-label="workflow.json is not valid" />
          </Show>
        </span>
      }
      title={props.item.error ? `${name()}: ${props.item.error}` : props.item.manifest?.description ?? name()}
      open={props.forceOpen || openFolders().includes(key())}
      onToggle={open => {
        // The first click opens the page (and the files); a click on the open page folds it.
        if (!pageSelected()) {
          selectWorkflow({ id: props.item.id });
          setFolderOpen(key(), true);
          return;
        }
        setFolderOpen(key(), open);
      }}
    >
      <For each={orderedFiles(props.item)}>
        {file => <FileRow item={props.item} file={file} />}
      </For>
    </TreeFolder>
  );
}

function TopicFolder(props: { scope: WorkflowScope; node: TopicNode; forceOpen: boolean }): JSX.Element {
  const key = () => `topic:${props.scope}:${props.node.path}`;
  return (
    <TreeFolder
      class="knowledge-folder"
      icon="folder"
      label={props.node.name}
      trailing={String(props.node.count)}
      open={props.forceOpen || openFolders().includes(key())}
      onToggle={open => setFolderOpen(key(), open)}
    >
      <TopicChildren scope={props.scope} node={props.node} forceOpen={props.forceOpen} />
    </TreeFolder>
  );
}

function TopicChildren(props: { scope: WorkflowScope; node: TopicNode; forceOpen: boolean }): JSX.Element {
  return (
    <>
      <AnimatedList each={props.node.topics} key={topic => topic.path}>
        {topic => <TopicFolder scope={props.scope} node={topic()} forceOpen={props.forceOpen} />}
      </AnimatedList>
      <OrganicList each={props.node.workflows} key={item => item.id}>
        {(item, row) => <WorkflowRow item={item()} forceOpen={props.forceOpen} motion={workflowMotion(row)} />}
      </OrganicList>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// New workflow

const runtimeOptions: { value: WorkflowRuntime; label: string }[] = [
  { value: 'python', label: 'python' },
  { value: 'node', label: 'node' },
  { value: 'bash', label: 'bash' },
  { value: 'powershell', label: 'powershell' },
  { value: 'luau', label: 'luau' },
];

/** Kebab-case, like the folder names the engine writes. */
function kebab(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** New workflow in the panel's scope: topic path, name and runtime. */
function NewWorkflowForm(props: { onDone: () => void }): JSX.Element {
  const [topic, setTopic] = createSignal('');
  const [name, setName] = createSignal('');
  const [runtime, setRuntime] = createSignal<WorkflowRuntime>('python');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  let nameInput: HTMLInputElement | undefined;

  onMount(() => queueMicrotask(() => nameInput?.focus()));

  const topicParts = () => topic().split('/').map(kebab).filter(Boolean);
  const canCreate = () => !!kebab(name()) && !busy();

  const submit = async () => {
    if (!canCreate()) return;
    setBusy(true);
    setError(undefined);
    try {
      const item = await createWorkflow(scope(), topicParts(), kebab(name()), runtime());
      item.topic.forEach((_, index) => setFolderOpen(`topic:${item.scope}:${item.topic.slice(0, index + 1).join('/')}`, true));
      setFolderOpen(`workflow:${item.id}`, true);
      selectWorkflow({ id: item.id });
      props.onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      class="workflows-new"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') props.onDone();
      }}
    >
      <h3 class="workflows-new-title type-label">New {scope() === 'project' ? 'project' : 'global'} workflow</h3>
      <label class="workflows-new-field">
        <span class="workflows-new-label type-caption">Topic</span>
        <input
          class="workflows-new-input"
          value={topic()}
          placeholder="blender/rigs"
          spellcheck={false}
          onInput={event => setTopic(event.currentTarget.value)}
        />
      </label>
      <label class="workflows-new-field">
        <span class="workflows-new-label type-caption">Name</span>
        <input
          ref={nameInput}
          class="workflows-new-input"
          value={name()}
          placeholder="render-turntable"
          spellcheck={false}
          onInput={event => setName(event.currentTarget.value)}
        />
      </label>
      <div class="workflows-new-field">
        <span class="workflows-new-label type-caption">Runtime</span>
        <Select
          class="workflows-new-select"
          value={runtime()}
          options={runtimeOptions}
          onChange={value => setRuntime(value as WorkflowRuntime)}
        />
      </div>
      <Show when={error()}>
        <p class="workflows-new-error type-caption">{error()}</p>
      </Show>
      <div class="workflows-new-actions">
        <Button variant="text" onClick={() => props.onDone()}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={!canCreate()}>
          {busy() ? 'Creating…' : 'Create'}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Panel

export function WorkflowsPanel(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [searching, setSearching] = createSignal(false);
  const [newOpen, setNewOpen] = createSignal(false);
  const [newButton, setNewButton] = createSignal<HTMLButtonElement>();
  let searchInput: HTMLInputElement | undefined;

  const searchText = () => query().trim().toLowerCase();
  const inScope = createMemo(() =>
    workflowItems().filter(item => {
      if (item.scope !== scope()) return false;
      const text = searchText();
      if (!text) return true;
      return [workflowName(item), item.manifest?.description ?? '', item.topic.join('/'), ...item.files].some(part => part.toLowerCase().includes(text));
    }),
  );
  const tree = createMemo(() => topicTree(inScope()));
  const forceOpen = () => !!searchText();

  // Primed once the first workflows are in (or shortly after mount when there are none yet).
  onMount(() => {
    refreshWorkflows();
    const timer = window.setTimeout(() => setWorkflowsPrimed(true), 1500);
    onCleanup(() => window.clearTimeout(timer));
  });
  createEffect(() => {
    if (workflowItems().length && !untrack(workflowsPrimed)) queueMicrotask(() => setWorkflowsPrimed(true));
  });

  const toggleSearch = () => {
    const next = !searching();
    setSearching(next);
    if (next) queueMicrotask(() => searchInput?.focus());
    else setQuery('');
  };

  return (
    <aside class="side-panel knowledge-panel workflows-panel" aria-label="Workflows">
      <header class="knowledge-panel-header">
        <h2 class="type-heading">Workflows</h2>
        <div class="knowledge-panel-actions">
          <IconButton icon="search" label="Search workflows" active={searching()} onClick={toggleSearch} />
          <IconButton ref={setNewButton} icon="plus" label="New workflow" active={newOpen()} onClick={() => setNewOpen(!newOpen())} />
        </div>
      </header>
      <Popover
        anchor={newButton()}
        open={newOpen()}
        onClose={() => setNewOpen(false)}
        placement="bottom-end"
        class="workflows-new-popover"
      >
        <Show when={newOpen()}>
          <NewWorkflowForm onDone={() => setNewOpen(false)} />
        </Show>
      </Popover>
      <Collapse open={searching()}>
        <label class="knowledge-search">
          <Icon name="search" size={14} />
          <input
            ref={searchInput}
            type="search"
            placeholder="Search workflows"
            value={query()}
            onInput={event => setQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') toggleSearch();
            }}
          />
        </label>
      </Collapse>
      <Segmented
        class="knowledge-scope"
        label="Scope"
        value={scope()}
        onChange={setScope}
        options={[
          { value: 'global', label: 'Global' },
          { value: 'project', label: 'Project' },
        ]}
      />
      <Collapse open={scope() === 'project'}>
        <ProjectSwitch
          class="knowledge-project"
          path={workflowsPickedProject()?.path ?? workflowProject()}
          name={workflowsPickedProject()?.name}
          onSelect={setWorkflowsProject}
        />
      </Collapse>
      <div class="knowledge-tree">
        <TopicChildren scope={scope()} node={tree()} forceOpen={forceOpen()} />
        <Show when={!inScope().length && !searchText() && workflowsLoaded()}>
          <p class="knowledge-empty type-caption">
            {scope() === 'project' ? 'No workflows in this project yet' : 'No workflows yet'}
          </p>
        </Show>
        <Show when={searchText() && !inScope().length}>
          <p class="knowledge-empty type-caption">Nothing matches “{query().trim()}”</p>
        </Show>
      </div>
    </aside>
  );
}
