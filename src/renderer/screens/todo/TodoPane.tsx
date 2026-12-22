/**
 * The body of the To-do pane: one project's list of things only the user can check, ticked off one by one.
 * shell/PaneContent.tsx draws the pane frame, the open count and the project row around it.
 *
 *   <TodoView project={folder()} />
 *
 *   - "Add an item" on top; Enter adds to the user's own section, which comes first so it shows up right below.
 *   - One group per chat under its title. Clicking the title opens the chat, while that chat still exists.
 *   - A finished item stays in place for a beat (state.ts), then moves to the "Done" group at the bottom of the
 *     list: folded, with Clear. Ticked children stay under their parent until the parent is finished.
 *   - Items an agent added have "Not working" on hover or focus: a note with photos, sent back to that chat.
 *   - Items and groups have a remove button on hover or focus. Removing a group asks once more in place, since it
 *     takes everything under it along.
 * Styles: todo.css.
 */
import { createMemo, createSignal, Show, type JSX } from 'solid-js';
import type { TodoSection } from '@engine/sidebar/view';
import { Button, Icon, IconButton } from '../../components';
import { AnimatedList, Collapse, createSpring } from '../../motion';
import { viewState } from '../../store';
import { openChatFromList } from '../chats/ChatsPanel';
import {
  addTodo,
  clearDone,
  doneItems,
  openSections,
  ownSectionId,
  removeSection,
  removeTodo,
  reportTodo,
  sectionsFor,
  tickTodo,
} from './state';
import { ReportForm } from './ReportForm';
import { TodoRow, TodoRows } from './TodoRows';
import './todo.css';

export const emptyTodoText = 'Nothing to check. Agents put things here when they need your eyes on something.';
const maxItemLength = 400;

export function TodoView(props: { project: string | undefined }): JSX.Element {
  return (
    <div class="todo-view">
      {/* Keyed: another project's list replaces this one instead of its rows gliding into each other. */}
      <Show
        when={props.project}
        keyed
        fallback={<p class="todo-note">Pick a project folder to see its list.</p>}
      >
        {project => <TodoBoardView project={project} />}
      </Show>
    </div>
  );
}

function TodoBoardView(props: { project: string }): JSX.Element {
  const sections = createMemo(() => openSections(props.project));
  const note = () => {
    if (!sectionsFor(props.project) || sections().length) return undefined;
    return doneItems(props.project).length ? 'All checked.' : emptyTodoText;
  };
  return (
    <div class="todo-scroll">
      <div class="todo-column">
        <AddItem project={props.project} />
        <AnimatedList
          each={sections()}
          key={section => section.id}
          class="todo-sections"
        >
          {section => <Section project={props.project} section={section()} />}
        </AnimatedList>
        <Collapse open={!!note()}>
          <p class="todo-note">{note()}</p>
        </Collapse>
        <DoneGroup project={props.project} />
      </div>
    </div>
  );
}

function AddItem(props: { project: string }): JSX.Element {
  const [text, setText] = createSignal('');
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    addTodo(props.project, text());
    setText('');
  };
  return (
    <form class="todo-add" onSubmit={submit}>
      <Icon name="plus" size={14} />
      <input
        class="todo-add-input"
        type="text"
        placeholder="Add an item"
        aria-label="Add an item"
        maxLength={maxItemLength}
        value={text()}
        onInput={event => setText(event.currentTarget.value)}
      />
    </form>
  );
}

/** The "Not working" form under a list's rows, one open at a time. */
function createReport(target: () => { project: string; sectionId: string; title: string }) {
  const [reporting, setReporting] = createSignal<string>();
  return {
    toggle: (item: { id: string }) => setReporting(current => (current === item.id ? undefined : item.id)),
    below: (itemId: string) => (
      <Collapse open={reporting() === itemId}>
        <ReportForm
          autofocus
          onCancel={() => setReporting(undefined)}
          onSend={(note, images) => {
            const { project, sectionId, title } = target();
            reportTodo(project, sectionId, itemId, title, note, images);
            setReporting(undefined);
          }}
        />
      </Collapse>
    ),
  };
}

function Section(props: { project: string; section: TodoSection }): JSX.Element {
  const [confirming, setConfirming] = createSignal(false);
  const isOwn = () => props.section.id === ownSectionId;
  const hasChat = () => !isOwn() && viewState.sessions.some(session => session.id === props.section.id);
  const title = () => (isOwn() ? 'Your own' : props.section.title);
  const report = createReport(() => ({ project: props.project, sectionId: props.section.id, title: title() }));

  return (
    <section class="todo-section" aria-label={title()}>
      <div class="todo-section-head" onPointerLeave={() => setConfirming(false)}>
        <Show
          when={hasChat()}
          fallback={<h4 class="todo-section-title">{title()}</h4>}
        >
          <h4 class="todo-section-title">
            <button
              type="button"
              class="todo-section-link"
              title="Open this chat"
              onClick={() => openChatFromList(props.section.id, true)}
            >
              {title()}
            </button>
          </h4>
        </Show>
        <span class="todo-section-remove" classList={{ confirming: confirming() }}>
          <Show
            when={confirming()}
            fallback={
              <IconButton
                icon="close"
                label="Remove this list"
                size="small"
                onClick={() => setConfirming(true)}
              />
            }
          >
            <span onFocusOut={() => setConfirming(false)}>
              <Button
                variant="text"
                ref={(element: HTMLButtonElement) => queueMicrotask(() => element.focus())}
                onClick={() => removeSection(props.project, props.section.id)}
              >
                Remove list
              </Button>
            </span>
          </Show>
        </span>
      </div>
      <TodoRows
        items={props.section.items}
        onTick={(item, done) => tickTodo(props.project, props.section.id, item.id, done)}
        onRemove={item => removeTodo(props.project, props.section.id, item.id)}
        onReport={isOwn() ? undefined : report.toggle}
        below={isOwn() ? undefined : report.below}
      />
    </section>
  );
}

function DoneGroup(props: { project: string }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const items = createMemo(() => doneItems(props.project));
  const turn = createSpring(() => (open() ? 90 : 0), 'control');
  return (
    <Collapse open={items().length > 0} appear>
      <section class="todo-done" aria-label="Done">
        <div class="todo-done-head">
          <button
            type="button"
            class="todo-done-toggle"
            aria-expanded={open()}
            onClick={() => setOpen(!open())}
          >
            <span class="todo-done-chevron" style={{ transform: `rotate(${turn()}deg)` }}>
              <Icon name="chevronRight" size={12} />
            </span>
            <span>Done</span>
            <span class="todo-done-count">{items().length || ''}</span>
          </button>
          <Button variant="text" onClick={() => clearDone(props.project)}>
            Clear
          </Button>
        </div>
        <Collapse open={open()}>
          <AnimatedList
            each={items()}
            key={entry => entry.item.id}
            class="todo-list"
          >
            {entry => {
              const own = entry().sectionId === ownSectionId;
              const report = createReport(() => ({
                project: props.project,
                sectionId: entry().sectionId,
                title: sectionsFor(props.project)?.find(section => section.id === entry().sectionId)?.title ?? 'The agent',
              }));
              return (
                <TodoRow
                  item={entry().item}
                  onTick={(item, done) => tickTodo(props.project, entry().sectionId, item.id, done)}
                  onRemove={item => removeTodo(props.project, entry().sectionId, item.id)}
                  onReport={own ? undefined : report.toggle}
                  below={own ? undefined : report.below}
                />
              );
            }}
          </AnimatedList>
        </Collapse>
      </section>
    </Collapse>
  );
}
