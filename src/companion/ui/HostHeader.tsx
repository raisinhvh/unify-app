/**
 * The Chats tab title: the paired PC's name over its connection state ("Connected", "Reconnecting…",
 * "PC offline"), with an optional action on the right.
 */
import { Match, Switch, type JSX } from 'solid-js';
import { Icon, Loader } from '../../renderer/components';
import { hostInfo, pairedHostName, status } from '../bridge/connection';

export function ConnectionLabel(): JSX.Element {
  return (
    <span class="connection-label" data-status={status()}>
      <Switch>
        <Match when={status() === 'online'}>
          <Icon name="check" size={12} />
          <span>Connected</span>
        </Match>
        <Match when={status() === 'connecting' || status() === 'reconnecting'}>
          <Loader id="relay" size={10} />
          <span>{status() === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</span>
        </Match>
        <Match when={status() === 'offline'}>
          <span class="status-dot" />
          <span>PC offline</span>
        </Match>
        <Match when={status() === 'denied'}>
          <span class="status-dot" />
          <span>Not connected</span>
        </Match>
      </Switch>
    </span>
  );
}

export function HostHeader(props: { action?: JSX.Element }): JSX.Element {
  return (
    <header class="host-header">
      <div class="host-header-text">
        <h1 class="host-name">{hostInfo()?.name || pairedHostName() || 'Unify'}</h1>
        <ConnectionLabel />
      </div>
      {props.action}
    </header>
  );
}
