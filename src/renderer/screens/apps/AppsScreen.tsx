/** Apps: the list of apps, or the one that is open. An app fills the whole screen. Each is enabled here first. */
import { For, Show, Suspense, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { Button, Icon, Toggle } from '../../components';
import { Arrive } from '../../motion';
import { appEnabled, apps, setAppEnabled, type AppDefinition } from './registry';
import { closeApp, openApp, openAppId } from './state';
import './apps.css';

function AppText(props: { app: AppDefinition }): JSX.Element {
  return (
    <>
      <Icon name={props.app.icon} size={28} class="apps-entry-icon" />
      <span class="apps-entry-text">
        <span class="type-heading">{props.app.name}</span>
        <span class="apps-entry-about type-body">{props.app.description}</span>
      </span>
    </>
  );
}

function AppCard(props: { app: AppDefinition }): JSX.Element {
  // An app left open before it was turned off must not spring open again when it is enabled.
  const enable = () => {
    closeApp();
    setAppEnabled(props.app.id, true);
  };
  return (
    <Show
      when={appEnabled(props.app.id)}
      fallback={
        <div class="apps-entry">
          <div class="apps-entry-body">
            <AppText app={props.app} />
          </div>
          <Button variant="secondary" aria-label={`Enable ${props.app.name}`} onClick={enable}>Enable</Button>
        </div>
      }
    >
      <div class="apps-entry apps-entry-enabled">
        <button type="button" class="apps-entry-body apps-entry-open" onClick={() => openApp(props.app.id)}>
          <AppText app={props.app} />
        </button>
        <Toggle checked label={`${props.app.name} enabled`} onChange={on => setAppEnabled(props.app.id, on)} />
      </div>
    </Show>
  );
}

function AppList(): JSX.Element {
  return (
    <Arrive class="apps" fromY={4}>
      <header class="apps-header">
        <h1 class="type-title">Apps</h1>
      </header>
      <div class="apps-list">
        <For each={apps}>
          {app => <AppCard app={app} />}
        </For>
      </div>
    </Arrive>
  );
}

export function AppsScreen(): JSX.Element {
  const openedApp = () => apps.find(app => app.id === openAppId() && appEnabled(app.id));
  return (
    <Show when={openedApp()} fallback={<AppList />}>
      {app => (
        <Suspense>
          <Dynamic component={app().screen} />
        </Suspense>
      )}
    </Show>
  );
}
