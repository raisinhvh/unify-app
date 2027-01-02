/** What the cards of all apps share, so they read as one family: the status line and the button into the app. */
import { Show, type JSX } from 'solid-js';
import type { AppCard } from '@engine/apps/types';
import { Button, Loader, actionLoader } from '../../components';
import { LiveWords } from '../creatives/LiveWords';
import './app-card.css';

export function CardStatus(props: { card: AppCard }): JSX.Element {
  return (
    <div class={`app-card-status app-card-status-${props.card.state} type-label`} title={props.card.status}>
      <Show when={props.card.state === 'running'}>
        <span class="app-card-loader">
          <Loader id={actionLoader.other} size={12} />
        </span>
      </Show>
      <LiveWords text={props.card.status} class="app-card-words" />
    </div>
  );
}

/** Nothing where the app cannot be opened. */
export function OpenAppButton(props: {
  card: AppCard;
  appName: string;
  onOpen?: () => void;
}): JSX.Element {
  return (
    <Show when={props.onOpen}>
      <Button
        variant={props.card.state === 'waiting' ? 'primary' : 'secondary'}
        class="app-card-open"
        onClick={() => props.onOpen?.()}
      >
        Open in {props.appName}
      </Button>
    </Show>
  );
}