/**
 * The body of the Interfaces pane (docs/contracts/interfaces.md › Renderer): every interface of one project as a
 * card. shell/PaneContent.tsx draws the pane frame and the project row around it, like the Source Control pane.
 *
 *   <InterfacesView project={folder()} />
 *
 *   - Posts `interfacesWatch` when it mounts and whenever the project changes; shows the latest `interfacesEvent`.
 *   - Card: title, description, `problem` / apply error inline, the controls (TuningControlInput.tsx, the same
 *     optimistic, throttled editing as tuning panels, posting `interfaceChange`), Reset (disabled when every
 *     control is at its default), a More menu with Open file and Delete (Delete asks to confirm in place), and the
 *     definition file → value file, relative to the project, as a caption that ellipsizes at the start.
 *   - Issues from the definition file read `line N: message` (errors red, warnings amber). One with the `controlId`
 *     of a usable control sits under that control; the rest are listed under the controls. Clicking one opens the
 *     definition file at that line (`openFile`).
 *   - `stale`: a one-line notice above the controls; controls and Reset are disabled (the last working version).
 *   - Cards reveal and collapse their height as interfaces come and go and glide when the order changes
 *     (AnimatedList: Collapse + flipList). Issue rows, the stale notice and the delete confirmation open and
 *     close with the same Collapse.
 * Styles: interfaces.css.
 */
import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from 'solid-js';
import { post } from '../../bridge';
import { Button, IconButton, Menu } from '../../components';
import { AnimatedList, Collapse } from '../../motion';
import type { InterfaceIssue, ProjectInterface, TuningControl } from '../../protocol';
import { createControlEditor, TuningControlInput, type ControlEditor } from '../chats/TuningControlInput';
import { changeInterface, interfaceAction, interfacesFor, relativeToProject, watchInterfaces } from './state';
import './interfaces.css';

export const emptyInterfacesText = 'No interfaces yet. Ask an agent to make one, e.g. "add a test mode switch".';
export const staleInterfaceText = 'The file has errors; showing the last working version.';

export function InterfacesView(props: { project: string | undefined }): JSX.Element {
  // Deduped, so a store update that hands back the same path does not post another watch.
  const project = createMemo(() => props.project || undefined);
  createEffect(on(project, current => {
    if (current) watchInterfaces(current);
  }));

  const list = () => {
    const current = project();
    return current ? interfacesFor(current) : undefined;
  };

  return (
    <div class="interfaces-view">
      <Show
        when={project()}
        fallback={<p class="interfaces-note">Pick a project folder to see its interfaces.</p>}
      >
        {current => (
          <div class="interfaces-scroll">
            <Show when={list()?.length === 0}>
              <p class="interfaces-note">{emptyInterfacesText}</p>
            </Show>
            <AnimatedList
              each={list() ?? []}
              key={item => item.interfaceId}
              class="interfaces-list"
              itemClass="interfaces-item"
            >
              {item => <InterfaceCard project={current()} item={item()} />}
            </AnimatedList>
          </div>
        )}
      </Show>
    </div>
  );
}

function issueKey(issue: InterfaceIssue): string {
  return `${issue.severity}:${issue.line}:${issue.controlId ?? ''}:${issue.message}`;
}

/**
 * Issue rows that reveal and collapse as the file's problems come and go; the whole block (with its top `space`)
 * collapses when the last one leaves. Each row opens the file at its line.
 */
function IssueList(props: { issues: InterfaceIssue[]; open: (line: number) => void; space: string }): JSX.Element {
  return (
    <Collapse open={props.issues.length > 0}>
      <div class={props.space}>
        <AnimatedList
          each={props.issues}
          key={issueKey}
          class="interface-issues"
          itemClass="interface-issue-item"
        >
          {issue => (
            <button
              type="button"
              class="interface-issue type-caption"
              classList={{
                error: issue().severity === 'error',
                warning: issue().severity === 'warning',
              }}
              title={`Open the file at line ${issue().line}`}
              onClick={() => props.open(issue().line)}
            >
              {`line ${issue().line}: ${issue().message}`}
            </button>
          )}
        </AnimatedList>
      </div>
    </Collapse>
  );
}

interface ControlGroup {
  name: string | undefined;
  controls: TuningControl[];
}

/**
 * TuningControlList's rows (same classes, so tuning-panel.css lays them out), with each control's own issues
 * right under its input.
 */
function InterfaceControlList(props: {
  editor: ControlEditor;
  issuesFor: (controlId: string) => InterfaceIssue[];
  open: (line: number) => void;
}): JSX.Element {
  const groups = createMemo<ControlGroup[]>(() => {
    const result: ControlGroup[] = [];
    for (const control of props.editor.controls()) {
      const existing = result.find(group => group.name === control.group);
      if (existing) existing.controls.push(control);
      else result.push({ name: control.group, controls: [control] });
    }
    return result;
  });

  return (
    <div class="interface-controls">
      <For each={groups()}>
        {group => (
          <section class="tuning-group">
            <Show when={group.name}>
              <div class="tuning-group-name type-caption">{group.name}</div>
            </Show>
            <For each={group.controls}>
              {control => (
                <div class="interface-control">
                  <div
                    class="tuning-control"
                    classList={{ changed: props.editor.valueOf(control) !== control.initial }}
                  >
                    <div class="tuning-label">
                      <span class="tuning-label-text">{control.label}</span>
                      <Show when={control.description}>
                        <span class="tuning-control-description">{control.description}</span>
                      </Show>
                    </div>
                    <div class="tuning-input">
                      <TuningControlInput control={control} editor={props.editor} />
                    </div>
                  </div>
                  <IssueList
                    issues={props.issuesFor(control.id)}
                    open={props.open}
                    space="interface-control-issues"
                  />
                </div>
              )}
            </For>
          </section>
        )}
      </For>
    </div>
  );
}

function InterfaceCard(props: { project: string; item: ProjectInterface }): JSX.Element {
  const [menuAnchor, setMenuAnchor] = createSignal<HTMLElement>();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [confirming, setConfirming] = createSignal(false);

  const stale = () => props.item.stale === true;

  const editor = createControlEditor({
    controls: () => props.item.controls,
    editable: () => !stale(),
    send: values => changeInterface(props.project, props.item.interfaceId, values),
  });

  const openDefinition = (line?: number) => {
    post({ type: 'openFile', path: props.item.definitionFile, line });
  };

  const reset = () => {
    editor.flush();
    editor.clearLocal();
    interfaceAction(props.project, props.item.interfaceId, 'reset');
  };

  const remove = () => {
    editor.flush();
    setConfirming(false);
    interfaceAction(props.project, props.item.interfaceId, 'delete');
  };

  const selectMenu = (id: string) => {
    if (id === 'open') openDefinition();
    if (id === 'delete') setConfirming(true);
  };

  const controlIds = createMemo(() => new Set(props.item.controls.map(control => control.id)));
  const issues = () => props.item.issues ?? [];
  const issuesFor = (controlId: string) => issues().filter(issue => issue.controlId === controlId);
  const cardIssues = () => issues().filter(issue => !issue.controlId || !controlIds().has(issue.controlId));

  const applyError = () => (props.item.applyState?.state === 'error' ? props.item.applyState.error : undefined);

  const applyCaption = () => {
    const apply = props.item.applyState;
    const tool = props.item.apply.tool;
    if (!apply || !tool) return undefined;
    if (apply.state === 'applying') return `Applying via ${tool}…`;
    if (apply.state === 'idle' && apply.appliedAt) return `Live via ${tool}`;
    return undefined;
  };

  const definitionFile = () => relativeToProject(props.project, props.item.definitionFile);
  const valueFile = () => (props.item.apply.file ? relativeToProject(props.project, props.item.apply.file) : undefined);
  const filesTitle = () => {
    const value = props.item.apply.file;
    return value ? `${props.item.definitionFile}\n→ ${value}` : props.item.definitionFile;
  };

  return (
    <article class="interface-card" classList={{ stale: stale() }} data-interface={props.item.interfaceId}>
      <div class="interface-card-head">
        <div class="tuning-head">
          <div class="interface-card-title">{props.item.title}</div>
          <Show when={props.item.description}>
            <div class="tuning-description">{props.item.description}</div>
          </Show>
          <Show when={props.item.problem}>
            {problem => <div class="tuning-error">{problem()}</div>}
          </Show>
          <Show when={applyError()}>
            {error => <div class="tuning-error">{error()}</div>}
          </Show>
        </div>
        <IconButton
          icon="more"
          label="More"
          size="small"
          class="interface-card-more"
          active={menuOpen()}
          ref={element => setMenuAnchor(element)}
          onClick={() => setMenuOpen(open => !open)}
        />
        <Menu
          anchor={menuAnchor()}
          open={menuOpen()}
          onClose={() => setMenuOpen(false)}
          onSelect={selectMenu}
          items={[
            { id: 'open', label: 'Open file', icon: 'file' },
            { id: 'delete', label: 'Delete…', icon: 'trash', danger: true },
          ]}
          placement="bottom-end"
        />
      </div>
      {/* One flex child, so a closed notice or an empty issue list adds no gap. */}
      <Show when={stale() || props.item.controls.length > 0 || issues().length > 0}>
        <div class="interface-card-section">
          <Collapse open={stale()}>
            <div class="interface-stale-space">
              <div class="interface-stale type-caption">{staleInterfaceText}</div>
            </div>
          </Collapse>
          <Show when={props.item.controls.length}>
            <InterfaceControlList editor={editor} issuesFor={issuesFor} open={openDefinition} />
          </Show>
          <IssueList
            issues={cardIssues()}
            open={openDefinition}
            space={props.item.controls.length ? 'interface-card-issues spaced' : 'interface-card-issues'}
          />
        </div>
      </Show>
      {/* One flex child, so the closed confirm row adds no gap above the actions. */}
      <div class="interface-card-foot">
        <Collapse open={confirming()}>
          <div class="interface-confirm-space">
            <div class="interface-confirm">
              <span class="interface-confirm-text">Delete this interface? Its value file stays in the project.</span>
              <div class="interface-confirm-actions">
                <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
                <Button variant="secondary" class="interface-delete" onClick={remove}>Delete</Button>
              </div>
            </div>
          </div>
        </Collapse>
        <div class="interface-card-actions">
          <Button variant="secondary" disabled={stale() || editor.changedCount() === 0} onClick={reset}>Reset</Button>
          <Show when={applyCaption()}>
            {caption => <span class="tuning-apply type-caption">{caption()}</span>}
          </Show>
        </div>
      </div>
      <div class="interface-files type-caption" title={filesTitle()}>
        <span class="interface-path">
          <bdi class="interface-path-text">{definitionFile()}</bdi>
        </span>
        <Show when={valueFile()}>
          {file => (
            <>
              <span class="interface-files-arrow" aria-hidden="true">→</span>
              <span class="interface-path">
                <bdi class="interface-path-text">{file()}</bdi>
              </span>
            </>
          )}
        </Show>
      </div>
    </article>
  );
}
