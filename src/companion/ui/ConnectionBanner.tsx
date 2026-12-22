/**
 * The connection card under a header (C12a, C12b). Reconnecting is a quiet one-liner; once the PC counts as offline
 * the card says what is waiting to be sent, how old the shown copy is, and offers Try again. Everything stays usable
 * underneath, apart from what needs the PC.
 */
import { Match, Show, Switch, type JSX } from 'solid-js';
import { Button, Icon, Loader } from '../../renderer/components';
import { Collapse } from '../../renderer/motion';
import { lastOnlineAt, pairedHostName, reconnectNow, status } from '../bridge/connection';
import { mailboxState } from '../bridge/mailbox';
import { ops } from '../bridge/outbox';

function timeOf(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

function waitingLine(): string {
  const count = ops().length;
  if (!count) return 'Anything you change is sent when it’s back.';
  return `${count} ${count === 1 ? 'change' : 'changes'} will be sent when it’s back.`;
}

/** Why the waiting changes cannot reach a PC that comes on while this app is closed. */
function mailboxLine(): string | undefined {
  if (!ops().length) return undefined;
  switch (mailboxState()) {
    case 'too-big':
      return 'Too big to deliver while the PC is off. It will go when this app and your PC are both on.';
    case 'outdated':
      return 'They are sent when you open this app with the PC on. To send them without that, connect Cloudflare again in Unify’s settings on the PC.';
    case 'no-relay':
      return 'They are sent when you open this app with the PC on.';
    case 'no-internet':
      return 'No internet right now.';
    default:
      return undefined;
  }
}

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
              <span class="banner-line-text">
                Your PC is off{ops().length ? ` · ${ops().length} waiting` : ''}
              </span>
              <Button variant="text" icon="refresh" class="banner-retry" onClick={reconnectNow}>
                Retry
              </Button>
            </div>
          </Match>
          <Match when={status() === 'offline'}>
            <div class="banner-title">
              <Icon name="cloud" size={14} />
              <span>Your PC is off</span>
            </div>
            <p class="banner-text">{waitingLine()}</p>
            <Show when={mailboxLine()}>{line => <p class="banner-text">{line()}</p>}</Show>
            <div class="banner-foot">
              <span class="banner-updated">{lastOnlineAt() ? `Last updated ${timeOf(lastOnlineAt()!)}` : ''}</span>
              <Button variant="text" icon="refresh" class="banner-retry" onClick={reconnectNow}>
                Try again
              </Button>
            </div>
          </Match>
        </Switch>
      </div>
    </Collapse>
  );
}
