/**
 * The Checks list, built like the Workflows side panel: header (search, New), the project the "This project"
 * group reads from, one calm status line, then the checks grouped by where they run. Checks waiting on the user
 * come first in their group.
 */
import { createMemo, createSignal, onMount, Show, type Accessor, type JSX } from 'solid-js';
import type { CheckScope, CheckSummary } from '@engine/checks/types';
import { Icon, IconButton, Toggle } from '../../components';
import { AnimatedList, Collapse } from '../../motion';
import { ProjectSwitch } from '../chats/ProjectSwitch';
import { checkItems, checkProject, checksLoaded, pickedProject, refreshChecks, setCheckEnabled, setChecksProject } from './adapter';
import { checkName, compareChecks, summaryLine, whenText } from './format';
import { editing, openForm, scopeLabels, selectCheck, selectedId } from './state';
import { StateBadge } from './StateBadge';
import { StateIcon } from './StateIcon';

function CheckRow(props: { item: Accessor<CheckSummary> }): JSX.Element {
  const item = () => props.item();
  const definition = () => item().definition;
  const selected = () => selectedId() === item().id && !editing();
  return (
    <div class="ck-row" classList={{ selected: selected(), off: item().state === 'off' }}>
      <button type="button" class="ck-row-main" aria-current={selected() ? 'true' : undefined} onClick={() => selectCheck(item().id)}>
        <span class="ck-row-name" title={checkName(item())}>{checkName(item())}</span>
        <Show when={definition()?.description}>
          <span class="ck-row-description">{definition()!.description}</span>
        </Show>
        <Show when={definition()}>
          <span class="ck-row-when">{whenText(definition()!.when)}</span>
        </Show>
        <StateBadge item={item()} />
      </button>
      <Show when={definition()}>
        <span class="ck-row-switch">
          <Toggle
            checked={definition()!.enabled !== false}
            disabled={item().state === 'needsApproval'}
            onChange={enabled => setCheckEnabled(item().id, enabled)}
            label={`${checkName(item())} on`}
          />
        </span>
      </Show>
    </div>
  );
}

function Group(props: { scope: CheckScope; items: CheckSummary[] }): JSX.Element {
  return (
    <Collapse open={props.items.length > 0}>
      <section class="ck-group" aria-label={scopeLabels[props.scope]}>
        <h3 class="ck-group-title">{scopeLabels[props.scope]}</h3>
        <AnimatedList each={props.items} key={item => item.id}>
          {item => <CheckRow item={item} />}
        </AnimatedList>
      </section>
    </Collapse>
  );
}

export function ChecksPanel(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [searching, setSearching] = createSignal(false);
  let searchInput: HTMLInputElement | undefined;

  const searchText = () => query().trim().toLowerCase();
  const matching = createMemo(() => {
    const text = searchText();
    if (!text) return [...checkItems()];
    return checkItems().filter(item =>
      [checkName(item), item.definition?.description ?? '', item.definition?.command ?? '', ...(item.definition?.when ?? [])]
        .some(part => part.toLowerCase().includes(text)),
    );
  });
  const inScope = (scope: CheckScope) => matching().filter(item => item.scope === scope).sort(compareChecks);
  const project = createMemo(() => inScope('project'));
  const everywhere = createMemo(() => inScope('global'));
  const summary = createMemo(() => summaryLine(checkItems()));

  onMount(refreshChecks);

  const toggleSearch = () => {
    const next = !searching();
    setSearching(next);
    if (next) queueMicrotask(() => searchInput?.focus());
    else setQuery('');
  };

  return (
    <aside class="side-panel knowledge-panel checks-panel" aria-label="Checks">
      <header class="knowledge-panel-header">
        <h2 class="type-heading">Checks</h2>
        <div class="knowledge-panel-actions">
          <IconButton icon="search" label="Search checks" active={searching()} onClick={toggleSearch} />
          <IconButton icon="plus" label="New check" active={!!editing() && !editing()!.id} onClick={() => openForm()} />
        </div>
      </header>
      <Collapse open={searching()}>
        <label class="knowledge-search">
          <Icon name="search" size={14} />
          <input
            ref={searchInput}
            type="search"
            placeholder="Search checks"
            value={query()}
            onInput={event => setQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') toggleSearch();
            }}
          />
        </label>
      </Collapse>
      <ProjectSwitch
        class="ck-project"
        path={pickedProject()?.path ?? checkProject()}
        name={pickedProject()?.name}
        onSelect={setChecksProject}
      />
      <Show when={checkItems().length}>
        <p class="ck-summary" role="status">
          <StateIcon kind={summary().state} size={12} />
          <span>{summary().text}</span>
        </p>
      </Show>
      <div class="ck-list">
        <Group scope="project" items={project()} />
        <Group scope="global" items={everywhere()} />
        <Show when={checksLoaded() && !checkItems().length}>
          <p class="knowledge-empty type-caption">No checks yet</p>
        </Show>
        <Show when={searchText() && checkItems().length && !matching().length}>
          <p class="knowledge-empty type-caption">Nothing matches “{query().trim()}”</p>
        </Show>
      </div>
    </aside>
  );
}
