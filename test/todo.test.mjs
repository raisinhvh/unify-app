import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { countOpen, currentSections, mergeTodoItems, openTodos, parseTodoItems, removeTodo, tickTodo, todoMarkdown } from '../dist/unify/todo.mjs';

const find = (items, text) => {
  for (const item of items) {
    const found = item.text === text ? item : find(item.children, text);
    if (found) return found;
  }
  return undefined;
};

test('reads bullets, numbers, checkboxes, headings and wrapped lines as a nested list', () => {
  const items = parseTodoItems('## Turrets\n- [ ] Place two\n  - They no longer flicker\n    where they overlap\n1. Start a match\n\nJust a line');
  assert.equal(todoMarkdown(items), [
    '- [ ] Turrets',
    '  - [ ] Place two',
    '    - [ ] They no longer flicker where they overlap',
    '  - [ ] Start a match',
    '  - [ ] Just a line',
  ].join('\n'));
  assert.equal(countOpen(items), 3);
  assert.throws(() => parseTodoItems('- x\n'.repeat(61)), /Too many items/);
});

test('ticking a parent ticks its children, and a parent follows its last child', () => {
  const items = parseTodoItems('- Match\n  - Turrets\n  - Tanks');
  const all = tickTodo(items, items[0].id, true);
  assert.equal(countOpen(all), 0);
  const one = tickTodo(items, find(items, 'Turrets').id, true);
  assert.equal(one[0].done, false);
  assert.equal(tickTodo(one, find(items, 'Tanks').id, true)[0].done, true);
  assert.equal(tickTodo(all, find(items, 'Tanks').id, false)[0].done, false);
});

test('a new list keeps ticks and ids, drops open items left out, and rechecks what changed', () => {
  const first = parseTodoItems('- Turrets\n- Tanks\n- Sounds');
  const ticked = tickTodo(first, first[0].id, true);
  const next = mergeTodoItems(ticked, parseTodoItems('- **tanks**.\n- Lighting'));
  assert.deepEqual(next.map(item => [item.text, item.done]), [['**tanks**.', false], ['Lighting', false], ['Turrets', true]]);
  assert.equal(next[0].id, first[1].id);
  assert.equal(mergeTodoItems(ticked, parseTodoItems('- Turrets'))[0].done, true);
  assert.equal(mergeTodoItems(ticked, parseTodoItems('- Turrets'), ['turrets'])[0].done, false);
  assert.equal(mergeTodoItems(ticked, [], ['Turrets'])[0].done, false);
  assert.deepEqual(mergeTodoItems(first, []), []);
});

test('a new child reopens a finished parent', () => {
  const done = tickTodo(parseTodoItems('- Match\n  - Turrets'), '', true).map(item => tickTodo([item], item.id, true)[0]);
  const next = mergeTodoItems(done, parseTodoItems('- Match\n  - Turrets\n  - Tanks'));
  assert.equal(next[0].done, false);
  assert.equal(find(next, 'Turrets').done, true);
  assert.equal(countOpen(next), 1);
});

test('removing the last child removes its parent; clearing leaves only open items', () => {
  const items = parseTodoItems('- Match\n  - Turrets\n- Sounds');
  assert.deepEqual(removeTodo(items, find(items, 'Turrets').id).map(item => item.text), ['Sounds']);
  assert.deepEqual(openTodos(tickTodo(items, items[0].id, true)).map(item => item.text), ['Sounds']);
});

test('finished sections disappear after a week, open ones stay', () => {
  const open = parseTodoItems('- Turrets');
  const day = 24 * 60 * 60_000;
  const section = (items, age) => ({ id: 'chat', title: 'Chat', updatedAt: 100 * day - age, items });
  const done = tickTodo(open, open[0].id, true);
  assert.equal(currentSections([section(open, 30 * day), section(done, day), section(done, 8 * day), section([], 0)], 100 * day).length, 2);
});
