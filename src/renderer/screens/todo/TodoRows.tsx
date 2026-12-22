/**
 * To-do items as a nested checklist, shared by the To-do pane and the phone's Inbox.
 *
 *   <TodoRows items={section.items} onTick={(item, done) => …} onRemove={item => …} />
 *
 * Each row is one checkbox button, box and text together, so a click anywhere on it ticks the item. Children sit
 * indented under their parent; a parent with only some of them ticked reads as "mixed". The box is the setup
 * checklist's: the check draws in and the box fills on a Control spring. Rows reveal, collapse and glide through
 * AnimatedList. `onRemove` adds a remove button that shows on hover and focus, `onReport` a "Not working" button
 * beside it, and `below` puts something under a row (the report form). Styles: todo.css.
 */
import { createMemo, Show, type JSX } from 'solid-js';
import type { TodoItem } from '@engine/sidebar/view';
import { IconButton } from '../../components';
import { AnimatedList, Collapse, createSpring } from '../../motion';
import { InlineText } from './InlineText';
import { partlyDone } from './items';
import { reportOf } from './state';
import './todo.css';

export interface TodoRowsProps {
  items: TodoItem[];
  onTick: (item: TodoItem, done: boolean) => void;
  onRemove?: (item: TodoItem) => void;
  onReport?: (item: TodoItem) => void;
  /** Read once per row, so what it returns keeps its state across board updates. */
  below?: (itemId: string) => JSX.Element;
  disabled?: boolean;
}

const checkLength = 12;

function TodoCheck(props: { done: boolean }): JSX.Element {
  const drawn = createSpring(() => (props.done ? 1 : 0), 'control');
  return (
    <svg
      class="todo-check"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <rect
        class="todo-check-box"
        x="2.5"
        y="2.5"
        width="11"
        height="11"
        rx="2"
        style={{ 'fill-opacity': String(Math.max(0, drawn()) * 0.12) }}
      />
      <path
        class="todo-check-mark"
        d="M5 8.25 L7.1 10.25 L11 5.75"
        pathLength={checkLength}
        style={{
          'stroke-dasharray': String(checkLength),
          'stroke-dashoffset': String((1 - drawn()) * checkLength),
          opacity: String(Math.max(0, Math.min(1, drawn() * 3))),
        }}
      />
    </svg>
  );
}

export function TodoRow(props: Omit<TodoRowsProps, 'items'> & { item: TodoItem }): JSX.Element {
  const checked = () => (partlyDone(props.item) ? 'mixed' : props.item.done);
  const reported = () => reportOf(props.item.id);
  // Holds the words while the line folds away.
  const reportLine = createMemo<string>(previous => reported() ?? previous, '');
  const extra = props.below?.(props.item.id);
  return (
    <>
      <div class="todo-row" classList={{ done: props.item.done }}>
        <button
          type="button"
          class="todo-tick"
          role="checkbox"
          aria-checked={checked()}
          disabled={props.disabled}
          onClick={() => props.onTick(props.item, !props.item.done)}
        >
          <TodoCheck done={props.item.done} />
          <span class="todo-text">
            <InlineText text={props.item.text} />
          </span>
        </button>
        <Show when={props.onReport && !reported()}>
          <button
            type="button"
            class="todo-report-button"
            aria-label="Not working"
            title="Not working"
            onClick={() => props.onReport!(props.item)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 14V2.5M4 3h8l-2 2.75L12 8.5H4" />
            </svg>
          </button>
        </Show>
        <Show when={props.onRemove}>
          {remove => (
            <span class="todo-remove">
              <IconButton
                icon="close"
                label="Remove item"
                size="small"
                onClick={() => remove()(props.item)}
              />
            </span>
          )}
        </Show>
      </div>
      <Collapse open={!!reported()}>
        <p class="todo-reported" role="status">{reportLine()}</p>
      </Collapse>
      {extra}
      <div class="todo-children">
        <TodoRows
          items={props.item.children}
          onTick={props.onTick}
          onRemove={props.onRemove}
          onReport={props.onReport}
          below={props.below}
          disabled={props.disabled}
        />
      </div>
    </>
  );
}

export function TodoRows(props: TodoRowsProps): JSX.Element {
  return (
    <AnimatedList
      each={props.items}
      key={item => item.id}
      class="todo-list"
    >
      {item => (
        <TodoRow
          item={item()}
          onTick={props.onTick}
          onRemove={props.onRemove}
          onReport={props.onReport}
          below={props.below}
          disabled={props.disabled}
        />
      )}
    </AnimatedList>
  );
}
