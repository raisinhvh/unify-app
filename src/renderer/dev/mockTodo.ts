/**
 * DEV ONLY. The To-do board for mockBridge.ts:
 *
 *   send()          the whole board as `todoState` (the engine sends it on `ready`)
 *   handle(message) todoTick / todoAdd / todoRemove / todoClearDone change it and send it again
 *   sendNote(id)    a "things for you to check" note in that chat, which opens the pane
 *
 * `?todo=empty` starts with nothing on the board. The sample belongs to the `home` fixture's Unify project; its
 * path is written with backslashes, as the engine sends it, while the fixture uses forward slashes.
 */
import type { TodoBoard, TodoItem, TodoSection } from '@engine/sidebar/view';
import type { SidebarHostMessage } from '../protocol';
import { openItems, removeItem, tickItem } from '../screens/todo/items';

export type MockTodoMode = 'empty' | undefined;

type TodoMessage =
  | { type: 'todoTick'; project: string; sectionId: string; itemId: string; done: boolean }
  | { type: 'todoAdd'; project: string; text: string }
  | { type: 'todoRemove'; project: string; sectionId: string; itemId?: string }
  | { type: 'todoClearDone'; project: string };

const answerMs = 60;
const sampleProject = 'C:\\Users\\User\\Documents\\Projects\\Programs\\Unify';
let nextId = 1;

function item(text: string, children: TodoItem[] = [], done = false): TodoItem {
  const id = `todo-${nextId}`;
  nextId += 1;
  return {
    id,
    text,
    done: children.length ? children.every(child => child.done) : done,
    children,
  };
}

function sampleBoards(): TodoBoard[] {
  const minute = 60_000;
  return [
    {
      project: sampleProject,
      sections: [
        {
          id: 's-acp',
          title: 'Fix ACP init timeout',
          updatedAt: Date.now() - 6 * minute,
          items: [
            item('Start a match and place two turrets', [
              item('They no longer flicker where their ranges overlap'),
              item('The second one costs **150**, not 100', [], true),
              item('Selling one gives back half'),
            ]),
            item('Open a chat with `agy` after a cold start. It should be ready within a few seconds, and if it is not, the message should name the step it is stuck on instead of only saying that it timed out'),
            item('Close the laptop lid for a minute and check that the chat picks up where it was'),
          ],
        },
        {
          id: 's-release',
          title: 'Release notes 1.1.5',
          updatedAt: Date.now() - 95 * minute,
          items: [
            item('Read the notes once and check the tone'),
            item('The download button on the website points to 1.1.5', [], true),
          ],
        },
        {
          id: 'user',
          title: 'Your own',
          updatedAt: Date.now() - 200 * minute,
          items: [
            item('Try the new pane next to a running game'),
            item('Ask Mira about the icon', [], true),
          ],
        },
      ],
    },
  ];
}

export interface MockTodo {
  send: () => void;
  sendNote: (sessionId: string) => void;
  handle: (raw: { type: string }) => boolean;
}

export function createMockTodo(emit: (message: SidebarHostMessage) => void, mode: MockTodoMode): MockTodo {
  let boards = mode === 'empty' ? [] : sampleBoards();
  const pathKey = (path: string) => path.replace(/\\/g, '/').toLowerCase();

  const send = () => emit({ type: 'todoState', boards: structuredClone(boards) });

  const update = (project: string, change: (sections: TodoSection[]) => TodoSection[]) => {
    const board = boards.find(candidate => pathKey(candidate.project) === pathKey(project)) ?? { project, sections: [] };
    const sections = change(board.sections).filter(section => section.items.length);
    boards = [...boards.filter(candidate => candidate !== board), { ...board, sections }]
      .filter(candidate => candidate.sections.length);
    window.setTimeout(send, answerMs);
  };

  const updateSection = (project: string, sectionId: string, edit: (items: TodoItem[]) => TodoItem[]) => {
    update(project, sections => sections.map(section => (
      section.id === sectionId ? { ...section, items: edit(section.items) } : section
    )));
  };

  const add = (project: string, text: string) => {
    update(project, sections => {
      const added = item(text);
      if (sections.some(section => section.id === 'user')) {
        return sections.map(section => (section.id === 'user' ? { ...section, items: [...section.items, added] } : section));
      }
      return [
        {
          id: 'user',
          title: 'Your own',
          updatedAt: Date.now(),
          items: [added],
        },
        ...sections,
      ];
    });
  };

  return {
    send,
    sendNote: sessionId => emit({
      type: 'noteMessage',
      sessionId,
      entryId: 'todo:mock-turn',
      icon: 'checklist',
      text: '4 things for you to check',
    }),
    handle: raw => {
      const message = raw as TodoMessage;
      switch (message.type) {
        case 'todoTick':
          updateSection(message.project, message.sectionId, items => tickItem(items, message.itemId, message.done));
          return true;
        case 'todoAdd':
          add(message.project, message.text);
          return true;
        case 'todoRemove': {
          const { itemId } = message;
          updateSection(message.project, message.sectionId, items => (itemId ? removeItem(items, itemId) : []));
          return true;
        }
        case 'todoClearDone':
          update(message.project, sections => sections.map(section => ({ ...section, items: openItems(section.items) })));
          return true;
        default:
          return false;
      }
    },
  };
}
