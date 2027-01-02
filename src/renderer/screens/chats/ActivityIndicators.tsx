/**
 * The composer's activity indicators, right of the effort picker: what the chat has running besides its own turn.
 * They replace the background card the chat feed used to end with.
 *
 *   <SubagentIndicator chatId={id} />     bot icon + count while any subagent of the chat runs (explorers excluded)
 *   <BackgroundIndicator chatId={id} />   terminal icon + running count while the chat has a background shell or task
 *   <BrowserIndicator chatId={id} />      globe while the chat's built-in browser is open (tab count when over one)
 *   <AppIndicators chatId={id} />         one per app that works for the chat or waits for the user, with the app's icon
 *
 * Closed: a compact line like ModelPicker's (icon, count, chevron), no words; hover title and aria-label say it in
 * full. Open: a Popover with the same anchor, placement and motion as the model menu, one row per item:
 *
 *   subagent    loader, title, model, chevron; click opens its feed in the timeline (subagentView.ts)
 *   background  status glyph, kind icon, title (monospace for shell commands), elapsed time ticking every second,
 *               and Stop while the engine can stop it. Ended ones stay (dimmed) until the engine drops them.
 *   browser     globe (loader while loading), page title, host; click expands the browser, Close shuts it
 *   app         small picture (or the app's icon), title, status; click opens it in the app
 *
 * Background subagents are listed with the subagents, not twice. Each line pops in and out with Presence; rows join,
 * leave and reorder through AnimatedList, and ended background rows dim on the Control spring.
 */
import { createEffect, createMemo, createSignal, ErrorBoundary, For, Match, onCleanup, onMount, Show, Suspense, Switch, type Accessor, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { isActiveCard, type AppCard } from '@engine/apps/types';
import { Button, Icon, Loader, Popover, actionLoader, type IconName } from '../../components';
import { post } from '../../bridge';
import { AnimatedList, Presence, createSpring } from '../../motion';
import type { SidebarBackgroundProcess, SidebarSubagent } from '../../protocol';
import { backgroundProcesses, viewState } from '../../store';
import { findApp } from '../apps/registry';
import { canOpenApp, openAppAt } from '../apps/state';
import { explorerProfile, openSubagent } from './subagentView';
import type { BrowserState } from '@engine/browser/contract';
import { GlobeGlyph } from './browser/BrowserCard';
import { browserCommand, browserState, hostOf, requestBrowserOpen } from './browser/browserStore';
import '../../components/modelPicker.css';
import './activity-indicators.css';

type ProcessState = SidebarBackgroundProcess['state'];

/** "42s", "3m 12s", "1h 5m": the whole seconds a process has run, in the two largest units. */
function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * The shared closed line and popover: an icon and the running count, no words (the title says it in full).
 * `visible` false pops the line away and closes the popover; a count of 0 shows the icon alone.
 */
function ActivityIndicator(props: {
  visible: boolean;
  /** An icon from the set, or a glyph of its own (the browser's globe). */
  icon: IconName | (() => JSX.Element);
  count: number;
  title: string;
  listLabel: string;
  children: JSX.Element;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();

  createEffect(() => {
    if (!props.visible) setOpen(false);
  });

  return (
    <>
      <Presence when={props.visible} origin="left center">
        <Button
          ref={setAnchor}
          variant="text"
          trailingIcon="chevron"
          class={`model-picker model-picker-compact composer-choice activity-indicator${open() ? ' open' : ''}`}
          title={props.title}
          aria-label={props.title}
          aria-haspopup="dialog"
          aria-expanded={open()}
          onClick={() => setOpen(!open())}
        >
          {(() => {
            const icon = props.icon;
            return typeof icon === 'function'
              ? <span class="activity-indicator-icon activity-indicator-glyph">{icon()}</span>
              : <Icon name={icon} size={14} class="activity-indicator-icon" />;
          })()}
          <Show when={props.count > 0}>
            <span class="model-picker-name activity-indicator-count">{props.count}</span>
          </Show>
        </Button>
      </Presence>
      <Popover
        anchor={anchor()}
        open={open()}
        onClose={() => setOpen(false)}
        placement="top-start"
        class="model-picker-popover activity-popover"
      >
        {/* A row that navigates (a subagent, the browser) closes the popover; background rows stay open for Stop. */}
        <div
          class="activity-list"
          role="group"
          aria-label={props.listLabel}
          onClick={event => {
            if ((event.target as HTMLElement).closest('.activity-subagent-row, .activity-app-open, .activity-browser-open, .activity-browser-close')) setOpen(false);
          }}
        >
          {props.children}
        </div>
      </Popover>
    </>
  );
}

export function SubagentIndicator(props: { chatId: string }): JSX.Element {
  const running = createMemo(() =>
    Object.values(viewState.subagents[props.chatId] ?? {}).filter(
      (agent): agent is SidebarSubagent => !!agent && agent.state === 'running' && agent.profile !== explorerProfile,
    ),
  );
  // Keeps the last list while the line pops away after the last subagent finishes.
  const shown = createMemo<SidebarSubagent[]>(previous => (running().length ? running() : previous ?? []));

  return (
    <ActivityIndicator
      visible={running().length > 0}
      icon="bot"
      count={shown().length}
      title={`${plural(shown().length, 'subagent')} running`}
      listLabel="Running subagents"
    >
      <AnimatedList each={shown()} key={agent => agent.id}>
        {agent => (
          <button
            type="button"
            class="model-picker-row activity-row activity-subagent-row"
            onClick={() => openSubagent(props.chatId, agent().id)}
          >
            <span class="activity-status">
              <Loader id={actionLoader[agent().delegated ? 'delegating' : 'spawning']} size={12} />
            </span>
            <span class="model-picker-row-label">{agent().title}</span>
            <span class="model-picker-row-hint">View subagent chat</span>
            <Icon name="chevronRight" size={12} class="activity-row-chevron" />
          </button>
        )}
      </AnimatedList>
    </ActivityIndicator>
  );
}

/**
 * Globe while the chat's built-in browser is open (browserStore). One row: the page's title and host; clicking it
 * expands the browser over the pane (the timeline mounts the card if needed), Close shuts the browser.
 */
export function BrowserIndicator(props: { chatId: string }): JSX.Element {
  const state = () => browserState(props.chatId);
  const open = () => !!state()?.open;
  // Keeps the last page while the line pops away after the browser closes.
  const shown = createMemo<BrowserState | undefined>(previous => (open() ? state() : previous));
  const host = () => hostOf(shown()?.url);
  const title = () => shown()?.title || host() || 'Browser';
  const tabs = () => shown()?.tabCount ?? 1;

  return (
    <ActivityIndicator
      visible={open()}
      icon={() => <GlobeGlyph size={14} />}
      count={tabs() > 1 ? tabs() : 0}
      title={host() ? `Browser open on ${host()}` : 'Browser open'}
      listLabel="Browser"
    >
      <div class="model-picker-row activity-row activity-browser-row">
        <span class="activity-status">
          <Show when={shown()?.loading} fallback={<GlobeGlyph size={12} />}>
            <Loader id={actionLoader.other} size={12} />
          </Show>
        </span>
        <button
          type="button"
          class="activity-browser-open"
          title={shown()?.url}
          onClick={() => {
            openSubagent(props.chatId, '');
            requestBrowserOpen(props.chatId);
          }}
        >
          <span class="model-picker-row-label">{title()}</span>
          <Show when={host() && host() !== title()}>
            <span class="model-picker-row-hint">{host()}</span>
          </Show>
        </button>
        <Button
          variant="text"
          class="activity-stop activity-browser-close"
          aria-label="Close the browser"
          onClick={() => browserCommand(props.chatId, { type: 'close' })}
        >
          Close
        </Button>
      </div>
    </ActivityIndicator>
  );
}

/** What the apps do for this chat now, in the order it was started. */
function activeCards(chatId: string): AppCard[] {
  const cards: AppCard[] = [];
  for (const item of viewState.timeline[chatId] ?? []) {
    if (item.kind === 'app' && isActiveCard(item.card)) cards.push(item.card);
  }
  return cards;
}

/** An app of a newer engine that this window does not know still says how much it does. */
function countOf(appId: string, count: number): string {
  return findApp(appId)?.countLabel?.(count) ?? `${plural(count, 'task')} in ${findApp(appId)?.name ?? 'an app'}`;
}

function activeTitle(appId: string, cards: readonly AppCard[]): string {
  const waiting = cards.filter(card => card.state === 'waiting').length;
  const needsUser = waiting ? `, ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : '';
  return `${countOf(appId, cards.length)} in progress${needsUser}`;
}

function AppRow(props: { card: AppCard }): JSX.Element {
  const app = () => findApp(props.card.app);
  const opens = () => canOpenApp(props.card.app);
  const icon = () => <Icon name={app()?.icon ?? 'apps'} size={14} />;
  return (
    <Dynamic
      component={opens() ? 'button' : 'div'}
      type={opens() ? 'button' : undefined}
      class="model-picker-row activity-row activity-app-row"
      classList={{ 'activity-app-open': opens() }}
      onClick={() => {
        if (opens()) void openAppAt(props.card.app, props.card.id);
      }}
    >
      <span class="activity-app-picture">
        <Show when={app()?.chatThumb} fallback={icon()}>
          {thumb => (
            <ErrorBoundary fallback={icon()}>
              <Suspense fallback={icon()}>
                <Dynamic component={thumb()} card={props.card} />
              </Suspense>
            </ErrorBoundary>
          )}
        </Show>
      </span>
      <span class="activity-app-text">
        <span class="activity-app-title">{props.card.title}</span>
        <span class="activity-app-status" classList={{ waiting: props.card.state === 'waiting' }} title={props.card.status}>
          {props.card.status}
        </span>
      </span>
      <Show when={opens()}>
        <Icon name="chevronRight" size={12} class="activity-row-chevron" />
      </Show>
    </Dynamic>
  );
}

function AppIndicator(props: { appId: string; cards: AppCard[] }): JSX.Element {
  // Keeps the last list while the line pops away after the last one is done.
  const shown = createMemo<AppCard[]>(previous => (props.cards.length ? props.cards : previous ?? []));
  return (
    <ActivityIndicator
      visible={props.cards.length > 0}
      icon={findApp(props.appId)?.icon ?? 'apps'}
      count={shown().length}
      title={activeTitle(props.appId, shown())}
      listLabel={findApp(props.appId)?.name ?? 'Apps'}
    >
      <AnimatedList each={shown()} key={card => card.id}>
        {card => <AppRow card={card()} />}
      </AnimatedList>
    </ActivityIndicator>
  );
}

export function AppIndicators(props: { chatId: string }): JSX.Element {
  const active = createMemo(() => activeCards(props.chatId));
  // An app stays in the list once it did something, so its indicator can pop away when it is done.
  const appIds = createMemo<string[]>(previous => {
    const added = [...new Set(active().map(card => card.app))].filter(id => !previous.includes(id));
    return added.length ? [...previous, ...added] : previous;
  }, []);
  return (
    <For each={appIds()}>
      {appId => <AppIndicator appId={appId} cards={active().filter(card => card.app === appId)} />}
    </For>
  );
}

/** The status cell: the running loader, or the mark an ended process left (check, cross, stop). */
function StatusGlyph(props: { state: ProcessState }): JSX.Element {
  return (
    <span class="activity-status">
      <Switch fallback={<Loader id={actionLoader.other} size={12} />}>
        <Match when={props.state === 'done'}>
          <Icon name="check" size={12} />
        </Match>
        <Match when={props.state === 'error'}>
          <Icon name="close" size={12} />
        </Match>
        <Match when={props.state === 'stopped'}>
          <Icon name="stop" size={12} />
        </Match>
      </Switch>
    </span>
  );
}

/** A terminal prompt (drawn in the Figma stroke style) for shell commands, the clock for a provider's own task. */
function KindIcon(props: { kind: SidebarBackgroundProcess['kind'] }): JSX.Element {
  return (
    <Show when={props.kind === 'shell'} fallback={<Icon name="clock" size={12} />}>
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M3.33333 4.66667L6.66667 8L3.33333 11.3333M8.66667 11.3333H12.6667"
          fill="none"
          stroke="currentColor"
          stroke-width="1.33333"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </Show>
  );
}

function ProcessRow(props: {
  chatId: string;
  process: Accessor<SidebarBackgroundProcess>;
  now: Accessor<number>;
}): JSX.Element {
  const running = () => props.process().state === 'running';
  // An ended process freezes at its end time; a running one ticks with the shared clock.
  const elapsed = () => {
    const current = props.process();
    const end = running() ? props.now() : (current.endedAt ?? props.now());
    return formatElapsed(end - current.startedAt);
  };
  const dim = createSpring(() => (running() ? 1 : 0.55), 'control', { fadeOnly: true });
  const tooltip = () => (props.process().detail ? `${props.process().title}\n${props.process().detail}` : props.process().title);
  return (
    <div
      class={`model-picker-row activity-row activity-process-row activity-process-${props.process().state}`}
      style={{ opacity: String(Math.max(0, Math.min(1, dim()))) }}
    >
      <StatusGlyph state={props.process().state} />
      <span class="activity-kind">
        <KindIcon kind={props.process().kind} />
      </span>
      <span
        class="model-picker-row-label"
        classList={{ 'activity-command': props.process().kind === 'shell' }}
        title={tooltip()}
      >
        {props.process().title}
      </span>
      <span class="activity-elapsed">{elapsed()}</span>
      <Show when={running() && props.process().stoppable}>
        <Button
          variant="text"
          class="activity-stop"
          aria-label={`Stop ${props.process().title}`}
          onClick={() => post({ type: 'stopBackgroundProcess', sessionId: props.chatId, id: props.process().id })}
        >
          Stop
        </Button>
      </Show>
    </div>
  );
}

/**
 * The faint line a hidden composer leaves at the bottom of the pane (Composer `autoHide`): a short handle while
 * nothing else runs, or the running subagent and background counts (icon + number, no words) in its place.
 */
export function ActivityPeek(props: { chatId: string }): JSX.Element {
  const subagents = () =>
    Object.values(viewState.subagents[props.chatId] ?? {}).filter(
      agent => !!agent && agent.state === 'running' && agent.profile !== explorerProfile,
    ).length;
  const background = () =>
    backgroundProcesses(props.chatId).filter(process => process.kind !== 'subagent' && process.state === 'running').length;
  const browser = () => !!browserState(props.chatId)?.open;
  const cards = createMemo(() => activeCards(props.chatId));
  const appIds = createMemo(() => [...new Set(cards().map(card => card.app))]);
  const cardsOf = (appId: string) => cards().filter(card => card.app === appId);
  const busy = () => subagents() > 0 || background() > 0 || browser() || cards().length > 0;
  const label = () => {
    const parts: string[] = [];
    if (subagents()) parts.push(`${plural(subagents(), 'subagent')} running`);
    if (background()) parts.push(`${plural(background(), 'background task')} running`);
    if (browser()) parts.push('browser open');
    for (const appId of appIds()) parts.push(activeTitle(appId, cardsOf(appId)));
    return parts.join(', ') || 'Hover to reply';
  };
  return (
    <div class="activity-peek" aria-label={label()} title={label()}>
      <Show when={busy()} fallback={<span class="activity-peek-handle" />}>
        <Show when={subagents() > 0}>
          <span class="activity-peek-item">
            <Icon name="bot" size={12} />
            <span class="activity-indicator-count">{subagents()}</span>
          </span>
        </Show>
        <Show when={background() > 0}>
          <span class="activity-peek-item">
            <Icon name="terminal" size={12} />
            <span class="activity-indicator-count">{background()}</span>
          </span>
        </Show>
        <Show when={browser()}>
          <span class="activity-peek-item">
            <GlobeGlyph size={12} />
          </span>
        </Show>
        <For each={appIds()}>
          {appId => (
            <span class="activity-peek-item">
              <Icon name={findApp(appId)?.icon ?? 'apps'} size={12} />
              <span class="activity-indicator-count">{cardsOf(appId).length}</span>
            </span>
          )}
        </For>
      </Show>
    </div>
  );
}

export function BackgroundIndicator(props: { chatId: string }): JSX.Element {
  const live = createMemo(() => backgroundProcesses(props.chatId).filter(process => process.kind !== 'subagent'));
  // Keeps the last list while the line pops away after the engine drops the last process.
  const shown = createMemo<SidebarBackgroundProcess[]>(previous => (live().length ? live() : previous ?? []));
  const runningCount = () => shown().filter(process => process.state === 'running').length;

  const [now, setNow] = createSignal(Date.now());
  onMount(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => window.clearInterval(timer));
  });

  return (
    <ActivityIndicator
      visible={live().length > 0}
      icon="terminal"
      count={runningCount()}
      title={runningCount() > 0 ? `${plural(runningCount(), 'background task')} running` : 'Finished in background'}
      listLabel="Background tasks"
    >
      <AnimatedList each={shown()} key={process => process.id}>
        {process => <ProcessRow chatId={props.chatId} process={process} now={now} />}
      </AnimatedList>
    </ActivityIndicator>
  );
}
