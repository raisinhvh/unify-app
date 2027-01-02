/**
 * Apps tab: the apps turned on at the PC. AppScreen is the page an app opens in: its phone view (apps/registry.ts), or a
 * plain reason why it cannot be shown here.
 */
import { For, Show, Suspense, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { Icon, IconButton } from '../../renderer/components';
import { appEnabled, apps } from '../../renderer/screens/apps/registry';
import { hostApps } from '../bridge/connection';
import { closeApp, openApp, type OpenedApp } from '../nav';
import { ConnectionBanner } from '../ui/ConnectionBanner';
import { rowPress } from '../ui/press';
import { phoneApps } from './apps/registry';

/** Why this app cannot be shown here; undefined when it can. */
function missing(id: string): string | undefined {
  if (!phoneApps[id]) return 'This app is only on your PC for now.';
  // Not known before the first connection.
  if (hostApps()?.includes(id) === false) return 'Update Unify on your PC and restart it to use this app here.';
  return undefined;
}

export function AppsScreen(): JSX.Element {
  const enabled = () => apps.filter(app => appEnabled(app.id));
  return (
    <div class="screen apps-screen">
      <header class="screen-header">
        <h1 class="screen-title">Apps</h1>
      </header>
      <ConnectionBanner />
      <Show
        when={enabled().length > 0}
        fallback={
          <div class="empty-state">
            <Icon name="apps" size={24} />
            <span>Turn on an app in the Apps screen on your PC and it shows up here.</span>
          </div>
        }
      >
        <section class="list-section">
          <For each={enabled()}>
            {app => (
              <button type="button" class="chat-list-row app-row" ref={element => rowPress(element, { onTap: () => openApp(app.id) })}>
                <span class="app-row-icon">
                  <Icon name={app.icon} size={20} />
                </span>
                <span class="row-text">
                  <span class="row-title">{app.name}</span>
                  <span class="row-subtitle app-row-about">{missing(app.id) ?? app.description}</span>
                </span>
                <Icon name="chevronRight" size={12} />
              </button>
            )}
          </For>
        </section>
      </Show>
    </div>
  );
}

export function AppScreen(props: { id: string; opened: OpenedApp }): JSX.Element {
  const name = () => apps.find(app => app.id === props.id)?.name ?? 'App';
  const plain = (text?: string) => (
    <div class="chat-screen">
      <header class="chat-header">
        <IconButton icon="chevron" label="Back" class="chat-back" onClick={closeApp} />
        <div class="chat-header-text">
          <h1 class="chat-title">{name()}</h1>
        </div>
      </header>
      <Show when={text}>
        <div class="empty-state">
          <Icon name="apps" size={24} />
          <span>{text}</span>
        </div>
      </Show>
    </div>
  );
  return (
    <Show when={!missing(props.id)} fallback={plain(missing(props.id))}>
      <Suspense fallback={plain()}>
        <Dynamic component={phoneApps[props.id]} opened={props.opened} />
      </Suspense>
    </Show>
  );
}
