/**
 * The list of a project's interfaces: one row each with its title, what it is for, what is in it and its problems.
 * Rows reveal, collapse and glide as interfaces come and go (AnimatedList). Styles: interfaces.css.
 *
 * "Updated 5 min ago" only shows for pages that were opened since the app started: the engine sends a page's data
 * when the page opens, not with the list.
 */
import { createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import { Icon } from '../../components';
import { AnimatedList } from '../../motion';
import type { PageBlock, ProjectInterface, TuningControl } from '../../protocol';
import { formatAge } from './page/format';
import { sourceStates } from './page/store';

export const emptyInterfacesText = 'No interfaces yet. Ask an agent for one, for example "make a page with our daily players" or "add a test mode switch".';

/** Kinds of content named in a row; the rest is summed up. */
const namedKinds = 3;

type Names = [one: string, many: string];

const controlNames: Record<TuningControl['type'], Names> = {
  checkbox: ['switch', 'switches'],
  slider: ['slider', 'sliders'],
  number: ['number', 'numbers'],
  dropdown: ['choice', 'choices'],
  color: ['colour', 'colours'],
  text: ['text field', 'text fields'],
};

const blockNames: Partial<Record<PageBlock['type'], Names>> = {
  chart: ['chart', 'charts'],
  grid: ['editable table', 'editable tables'],
  table: ['table', 'tables'],
  custom: ['custom view', 'custom views'],
};

/** "3 switches, 1 slider" or "2 charts, 1 table, 4 key numbers". */
function describeContents(item: ProjectInterface): string {
  const counts = new Map<string, { names: Names; count: number }>();
  const add = (names: Names, count = 1) => {
    const before = counts.get(names[0])?.count ?? 0;
    counts.set(names[0], { names, count: before + count });
  };
  for (const block of item.page?.blocks ?? []) {
    const names = blockNames[block.type];
    if (names) {
      add(names);
    }
    if (block.type === 'stats') {
      add(['key number', 'key numbers'], block.items.length);
    }
  }
  if (!item.page) {
    item.controls.forEach(control => add(controlNames[control.type]));
  } else if (item.controls.length) {
    add(['control', 'controls'], item.controls.length);
  }
  const parts = [...counts.values()].map(({ names, count }) => `${count} ${count === 1 ? names[0] : names[1]}`);
  const more = parts.length - namedKinds;
  return more > 0 ? `${parts.slice(0, namedKinds).join(', ')} and ${more} more` : parts.join(', ');
}

function problemText(item: ProjectInterface): string | undefined {
  if (item.problem) {
    return item.problem;
  }
  const count = item.issues?.length ?? 0;
  if (!count) {
    return undefined;
  }
  return count === 1 ? '1 problem in its file' : `${count} problems in its file`;
}

function InterfaceRow(props: {
  project: string;
  item: ProjectInterface;
  now: number;
  onOpen: () => void;
}): JSX.Element {
  const age = () => {
    const workflows = new Set(
      props.item.page?.sources.filter(source => source.type === 'workflow').map(source => source.id),
    );
    const times = (sourceStates(props.project, props.item.interfaceId) ?? [])
      .filter(state => workflows.has(state.sourceId))
      .map(state => state.fetchedAt)
      .filter((time): time is number => time !== undefined);
    return times.length ? `Updated ${formatAge(Math.min(...times), props.now)}` : '';
  };
  const facts = () => [describeContents(props.item), age()].filter(Boolean);
  const failed = () => !!props.item.problem || !!props.item.issues?.some(issue => issue.severity === 'error');
  return (
    <button type="button" class="interface-row" data-interface={props.item.interfaceId} onClick={() => props.onOpen()}>
      <span class="interface-row-text">
        <span class="interface-row-title type-heading">{props.item.title}</span>
        <Show when={props.item.description}>
          <span class="interface-row-description type-body">{props.item.description}</span>
        </Show>
        <Show when={facts().length}>
          <span class="interface-row-facts type-caption">
            <For each={facts()}>{fact => <span>{fact}</span>}</For>
          </span>
        </Show>
        <Show when={problemText(props.item)}>
          {text => <span class="interface-row-problem type-caption" classList={{ error: failed() }}>{text()}</span>}
        </Show>
      </span>
      <Icon name="chevronRight" size={14} class="interface-row-chevron" />
    </button>
  );
}

export function InterfaceList(props: {
  project: string;
  items: ProjectInterface[];
  onOpen: (interfaceId: string) => void;
}): JSX.Element {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => clearInterval(timer));
  const sorted = () => [...props.items].sort((first, second) => first.title.localeCompare(second.title));
  return (
    <div class="interfaces-scroll">
      <Show when={!props.items.length}>
        <p class="interfaces-note type-body">{emptyInterfacesText}</p>
      </Show>
      <AnimatedList
        each={sorted()}
        key={item => item.interfaceId}
        class="interfaces-list"
        itemClass="interfaces-item"
      >
        {item => (
          <InterfaceRow
            project={props.project}
            item={item()}
            now={now()}
            onOpen={() => props.onOpen(item().interfaceId)}
          />
        )}
      </AnimatedList>
    </div>
  );
}
