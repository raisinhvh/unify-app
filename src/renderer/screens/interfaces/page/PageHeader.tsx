/**
 * The bar over an interface page: back to the list, the title (a menu of the project's other pages), how old the data
 * is, Refresh (Stop while it runs) and the More menu. It stays put while the page scrolls. Styles: page.css.
 */
import { createMemo, createSignal, Show, type JSX } from 'solid-js';
import { post } from '../../../bridge';
import { Icon, IconButton, Menu, tooltip, type IconName, type MenuEntry } from '../../../components';
import { pressable } from '../../../motion';
import type { ProjectInterface } from '../../../protocol';
import { formatAge } from './format';
import type { PageModel } from './model';

/** Another place a page can open in. */
export interface PagePlace {
  id: string;
  label: string;
  icon: IconName;
  run: (project: string, interfaceId: string) => void;
}

export interface PageHeaderProps {
  model: PageModel;
  /** Every interface of the project, for the title's menu. */
  all: ProjectInterface[];
  elsewhere: PagePlace[];
  onBack: () => void;
  onOpen: (interfaceId: string) => void;
  onReset: () => void;
  onDelete: () => void;
}

function TitleMenu(props: PageHeaderProps): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const [open, setOpen] = createSignal(false);
  const current = () => props.model.item();
  const pages = () => [...props.all].sort((first, second) => first.title.localeCompare(second.title));
  const select = (id: string) => {
    if (id !== current().interfaceId) {
      props.onOpen(id);
    }
  };
  return (
    <Show
      when={props.all.length > 1}
      fallback={<h2 class="page-title page-title-text type-heading">{current().title}</h2>}
    >
      <button
        ref={setAnchor}
        type="button"
        class="page-title page-title-button type-heading"
        classList={{ open: open() }}
        title={current().title}
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={() => setOpen(value => !value)}
      >
        <span class="page-title-text">{current().title}</span>
        <Icon name="chevron" size={14} class="page-title-chevron" />
      </button>
      <Menu
        anchor={anchor()}
        open={open()}
        onClose={() => setOpen(false)}
        onSelect={select}
        items={pages().map(item => ({
          id: item.interfaceId,
          label: item.title,
          checked: item.interfaceId === current().interfaceId,
        }))}
        placement="bottom-start"
      />
    </Show>
  );
}

/** How old the data is, or what a running refresh is doing, with the button that starts or stops it. */
function DataAge(props: { model: PageModel }): JSX.Element {
  const running = () => props.model.refreshing();
  const runningSources = () => props.model.page().sources.filter(source => props.model.source(source.id)?.state === 'running');
  const progress = () => {
    const texts = runningSources().map(source => props.model.source(source.id)?.progress);
    return texts.find(Boolean) ?? 'Updating…';
  };
  const age = () => {
    const time = props.model.updatedAt();
    return time === undefined ? undefined : formatAge(time, props.model.now());
  };
  const label = () => (running() ? 'Stop updating' : 'Refresh');
  const toggle = () => {
    if (running()) {
      runningSources().forEach(source => props.model.cancel(source.id));
    } else {
      props.model.refresh();
    }
  };
  // One button for both, so the focus stays on it when a refresh ends.
  const setButton = (element: HTMLButtonElement) => {
    pressable(element);
    tooltip(element, () => <>{label()}</>, { rich: false });
  };

  return (
    <Show when={props.model.ready()}>
      <span class="page-age type-caption" title={running() ? progress() : undefined}>
        <Show when={!running()} fallback={progress()}>
          <Show when={age()} fallback="No data yet">
            <span class="page-age-prefix">Updated </span>
            {age()}
          </Show>
        </Show>
      </span>
      <button
        ref={setButton}
        type="button"
        class="icon-button icon-button-medium page-refresh"
        aria-label={label()}
        onClick={toggle}
      >
        <Icon name={running() ? 'stop' : 'refresh'} />
      </button>
    </Show>
  );
}

export function PageHeader(props: PageHeaderProps): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const [open, setOpen] = createSignal(false);
  const item = () => props.model.item();
  const hasWorkflows = createMemo(() => props.model.page().sources.some(source => source.type === 'workflow'));

  const entries = (): MenuEntry[] => {
    const places = props.elsewhere.map(place => ({
      id: `place:${place.id}`,
      label: place.label,
      icon: place.icon,
    }));
    const reset: MenuEntry = {
      id: 'reset',
      label: 'Reset controls',
      disabled: !props.model.editable() || props.model.controls.changedCount() === 0,
    };
    return [
      ...places,
      { id: 'file', label: 'Open file', icon: 'file' },
      ...(item().controls.length ? [reset] : []),
      { kind: 'separator' },
      { id: 'delete', label: 'Delete…', icon: 'trash', danger: true },
    ];
  };

  const select = (id: string) => {
    const place = props.elsewhere.find(candidate => `place:${candidate.id}` === id);
    place?.run(props.model.project(), item().interfaceId);
    if (id === 'file') {
      post({ type: 'openFile', path: item().definitionFile });
    }
    if (id === 'reset') {
      props.onReset();
    }
    if (id === 'delete') {
      props.onDelete();
    }
  };

  return (
    <header class="page-header">
      <IconButton icon="chevronRight" label="All interfaces" class="page-back" onClick={() => props.onBack()} />
      <TitleMenu {...props} />
      <div class="page-header-actions">
        <Show when={hasWorkflows()}>
          <DataAge model={props.model} />
        </Show>
        <IconButton
          icon="more"
          label="More"
          tooltipPlacement="bottom-end"
          active={open()}
          ref={setAnchor}
          onClick={() => setOpen(value => !value)}
        />
        <Menu
          anchor={anchor()}
          open={open()}
          onClose={() => setOpen(false)}
          onSelect={select}
          items={entries()}
          placement="bottom-end"
        />
      </div>
    </header>
  );
}
