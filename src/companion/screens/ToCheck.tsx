/**
 * The Inbox's "To check" part: every project's open To-do items, one card per chat, with the desktop pane's own rows.
 * Tapping a row ticks it. The user's own items have a remove button; an agent's item has "Not working", whose sheet
 * also removes it. Finished items move to a folded "Done" list, where they can be unticked or cleared.
 * Everything here also works while the PC is off (bridge/offlineCore.ts keeps the changes).
 */
import { createEffect, createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { Button, Icon } from '../../renderer/components';
import { AnimatedList, Collapse, createSpring } from '../../renderer/motion';
import type { SidebarProject } from '../../renderer/protocol';
import { knownProjects, projectName, shortPath } from '../../renderer/screens/chats/projects';
import { projectKey } from '../../renderer/screens/todo/items';
import { ReportForm } from '../../renderer/screens/todo/ReportForm';
import {
  addTodo,
  allBoards,
  clearDone,
  doneItems,
  openCountFor,
  openSections,
  ownSectionId,
  removeTodo,
  reportTodo,
  tickTodo,
} from '../../renderer/screens/todo/state';
import { TodoRow, TodoRows } from '../../renderer/screens/todo/TodoRows';
import { viewState } from '../../renderer/store';
import { feature } from '../../renderer/store/features';
import { openChat } from '../nav';
import { Sheet } from '../ui/Sheet';

const maxItemLength = 400;

interface ReportTarget {
  project: string;
  sectionId: string;
  itemId: string;
  title: string;
  text: string;
}

/** Whether any project has something on its list, open or done. Never while the board is turned off. */
export function hasTodo(): boolean {
  return feature('features.todo') && allBoards().some(board => board.sections.some(section => section.items.length));
}

export function ToCheckSection(): JSX.Element {
  const groups = createMemo(() => allBoards().flatMap(board => (
    openSections(board.project).map(section => ({ project: board.project, section }))
  )));
  const left = () => allBoards().reduce((total, board) => total + openCountFor(board.project), 0);

  // The target outlives `reporting`, so the sheet keeps its words while it slides away.
  const [target, setTarget] = createSignal<ReportTarget>();
  const [reporting, setReporting] = createSignal(false);

  return (
    <section class="list-section to-check">
      <div class="section-head">
        <span>To check</span>
        <span class="section-meta">{left() || ''}</span>
      </div>
      <AnimatedList
        each={groups()}
        key={group => `${group.project}|${group.section.id}`}
        itemClass="to-check-group"
      >
        {group => {
          const chatId = () => group().section.id;
          const own = () => chatId() === ownSectionId;
          const hasChat = () => viewState.sessions.some(session => session.id === chatId());
          return (
            <>
              <div class="to-check-head">
                <Show
                  when={hasChat()}
                  fallback={<span class="to-check-title">{own() ? 'Your own' : group().section.title}</span>}
                >
                  <button
                    type="button"
                    class="to-check-title to-check-link"
                    onClick={() => openChat(chatId())}
                  >
                    {group().section.title}
                  </button>
                </Show>
                <span class="section-meta">{projectName(group().project)}</span>
              </div>
              <div class="group-card to-check-card">
                <TodoRows
                  items={group().section.items}
                  onTick={(item, ticked) => tickTodo(group().project, chatId(), item.id, ticked)}
                  onRemove={own() ? item => removeTodo(group().project, chatId(), item.id) : undefined}
                  onReport={own() ? undefined : item => {
                    setTarget({
                      project: group().project,
                      sectionId: chatId(),
                      itemId: item.id,
                      title: group().section.title,
                      text: item.text,
                    });
                    setReporting(true);
                  }}
                />
              </div>
            </>
          );
        }}
      </AnimatedList>
      <DoneList />

      <Sheet open={reporting()} onClose={() => setReporting(false)} title="Not working">
        <Show when={target()} keyed>
          {current => (
            <div class="report-sheet">
              <p class="report-sheet-item">{current.text}</p>
              <ReportForm
                onSend={(note, images) => {
                  reportTodo(current.project, current.sectionId, current.itemId, current.title, note, images);
                  setReporting(false);
                }}
              />
              <Button
                variant="text"
                class="wide-button"
                onClick={() => {
                  removeTodo(current.project, current.sectionId, current.itemId);
                  setReporting(false);
                }}
              >
                Remove from the list
              </Button>
            </div>
          )}
        </Show>
      </Sheet>
    </section>
  );
}

function DoneList(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const items = createMemo(() => allBoards().flatMap(board => (
    doneItems(board.project).map(entry => ({ ...entry, project: board.project }))
  )));
  const turn = createSpring(() => (open() ? 90 : 0), 'control');
  const clear = () => {
    for (const project of new Set(items().map(entry => entry.project))) clearDone(project);
  };
  return (
    <Collapse open={items().length > 0}>
      <div class="to-check-head">
        <button
          type="button"
          class="to-check-title to-check-link to-check-done-toggle"
          aria-expanded={open()}
          onClick={() => setOpen(!open())}
        >
          <span class="todo-done-chevron" style={{ transform: `rotate(${turn()}deg)` }}>
            <Icon name="chevronRight" size={12} />
          </span>
          <span>Done</span>
          <span class="section-meta">{items().length || ''}</span>
        </button>
        <Button variant="text" class="to-check-clear" onClick={clear}>
          Clear
        </Button>
      </div>
      <Collapse open={open()}>
        <div class="group-card to-check-card">
          <AnimatedList each={items()} key={entry => `${entry.project}|${entry.item.id}`}>
            {entry => (
              <TodoRow
                item={entry().item}
                onTick={(item, ticked) => tickTodo(entry().project, entry().sectionId, item.id, ticked)}
              />
            )}
          </AnimatedList>
        </div>
      </Collapse>
    </Collapse>
  );
}

/** One line for the user's own list of a project. */
export function AddTodoSheet(props: { open: boolean; onClose: () => void }): JSX.Element {
  const [text, setText] = createSignal('');
  const [picked, setPicked] = createSignal<string>();
  /** Recent projects first, then any that only have a list. */
  const projects = createMemo<SidebarProject[]>(() => {
    const known: SidebarProject[] = knownProjects().slice(0, 6);
    const seen = new Set(known.map(project => projectKey(project.path)));
    return [
      ...known,
      ...allBoards()
        .filter(board => !seen.has(projectKey(board.project)))
        .map(board => ({ name: projectName(board.project), path: board.project })),
    ];
  });
  const selected = () => picked() ?? projects()[0]?.path;

  createEffect(() => {
    if (!props.open) return;
    setText('');
    setPicked(undefined);
  });

  return (
    <Sheet open={props.open} onClose={props.onClose} title="Add a to-do">
      <form
        class="sheet-form"
        onSubmit={event => {
          event.preventDefault();
          const project = selected();
          if (!project || !text().trim()) return;
          addTodo(project, text());
          props.onClose();
        }}
      >
        <input
          class="text-field"
          placeholder="What needs checking?"
          aria-label="To-do"
          enterkeyhint="done"
          maxLength={maxItemLength}
          value={text()}
          onInput={event => setText(event.currentTarget.value)}
        />
        <div class="group-card">
          <For each={projects()}>
            {project => {
              const active = () => selected() === project.path;
              return (
                <button
                  type="button"
                  class="group-row"
                  classList={{ selected: active() }}
                  onClick={() => setPicked(project.path)}
                >
                  <Icon name="folder" size={16} />
                  <span class="row-text">
                    <span class="row-title">{project.name}</span>
                    <span class="row-subtitle">{shortPath(project.path)}</span>
                  </span>
                  <Icon name="check" size={16} class="row-check" style={{ opacity: active() ? 1 : 0 }} />
                </button>
              );
            }}
          </For>
        </div>
        <Button variant="primary" class="wide-button" type="submit" disabled={!text().trim() || !selected()}>
          Add
        </Button>
      </form>
    </Sheet>
  );
}
