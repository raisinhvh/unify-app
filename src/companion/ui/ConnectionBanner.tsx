/**
 * The connection card under a header (C12a, C12b). Reconnecting is a quiet one-liner; once the PC counts as offline
 * the card explains what is paused, since when, and offers Try again. Everything stays readable underneath.
 */
import { Match, Switch, type JSX } from 'solid-js';
import { Button, Icon, Loader } from '../../renderer/components';
import { Collapse } from '../../renderer/motion';
import { lastOnlineAt, pairedHostName, reconnectNow, status } from '../bridge/connection';

const timeOf = (at: number | undefined) => (at ? new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : undefined);

/**
 * `compact` (the chat page): one line with an inline Retry, so the timeline keeps nearly all of its height.
 */
export function ConnectionBanner(props: { compact?: boolean }): JSX.Element {
  const shown = () => status() === 'reconnecting' || status() === 'offline';
  return (
    <Collapse open={shown()}>
      <div class="connection-banner" classList={{ compact: !!props.compact }} data-status={status()}>
        <Switch>
          <Match when={status() === 'reconnecting'}>
            <div class="banner-line">
              <Loader id="relay" size={12} />
              <span>Reconnecting to {pairedHostName() || 'your PC'}…</span>
            </div>
          </Match>
          <Match when={status() === 'offline' && props.compact}>
            <div class="banner-line">
              <Icon name="cloud" size={14} />
              <span class="banner-line-text">{pairedHostName() || 'Your PC'} is offline · paused</span>
              <Button variant="text" icon="refresh" class="banner-retry" onClick={reconnectNow}>
                Retry
              </Button>
            </div>
          </Match>
          <Match when={status() === 'offline'}>
            <div class="banner-title">
              <Icon name="cloud" size={14} />
              <span>{pairedHostName() || 'Your PC'} is offline</span>
            </div>
            <p class="banner-text">
              Check that the PC is awake and Unify is open.
              {timeOf(lastOnlineAt()) ? ` Showing chats from ${timeOf(lastOnlineAt())}.` : ''} Approvals and new messages are paused.
            </p>
            <Button variant="secondary" class="wide-button" icon="refresh" onClick={reconnectNow}>
              Try again
            </Button>
          </Match>
        </Switch>
      </div>
    </Collapse>
  );
}
