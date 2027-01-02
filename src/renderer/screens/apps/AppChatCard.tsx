/**
 * Work of an app in a chat. The app draws its own card (`chatCard` in registry.ts); this keeps room for it while its
 * code loads and shows the plain card when the app has none, is unknown, or its card breaks.
 */
import { createMemo, ErrorBoundary, Show, Suspense, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { AppCard } from '@engine/apps/types';
import { Icon } from '../../components';
import { CardStatus, OpenAppButton } from './cardParts';
import { findApp, type AppChatCardProps, type AppDefinition } from './registry';
import { canOpenApp, openAppAt } from './state';
import './app-card.css';

function PlainCard(props: AppChatCardProps & { app?: AppDefinition }): JSX.Element {
  return (
    <div class="app-card app-card-plain" classList={{ waiting: props.card.state === 'waiting' }}>
      <span class="app-card-icon">
        <Icon name={props.app?.icon ?? 'apps'} size={16} />
      </span>
      <div class="app-card-text">
        <div class="app-card-title type-body" title={props.card.title}>{props.card.title}</div>
        <CardStatus card={props.card} />
      </div>
      <OpenAppButton card={props.card} appName={props.app?.name ?? 'Apps'} onOpen={props.onOpen} />
    </div>
  );
}

/** An empty card of the size the real one will have. */
function CardRoom(props: { app: AppDefinition; card: AppCard }): JSX.Element {
  const size = props.app.chatCardSize?.(props.card);
  return (
    <div
      class="app-card"
      style={size && { width: `${size.width}px`, height: `${size.height}px` }}
    />
  );
}

export function AppChatCard(props: { card: AppCard; sessionId: string }): JSX.Element {
  const app = createMemo(() => findApp(props.card.app));
  const open = () => (canOpenApp(props.card.app)
    ? () => void openAppAt(props.card.app, props.card.id)
    : undefined);
  const plain = () => (
    <PlainCard
      app={app()}
      card={props.card}
      sessionId={props.sessionId}
      onOpen={open()}
    />
  );

  return (
    <Show when={app()?.chatCard && app()} fallback={plain()} keyed>
      {definition => (
        <ErrorBoundary
          fallback={error => {
            console.error(`The chat card of ${definition.id} failed`, error);
            return plain();
          }}
        >
          <Suspense fallback={<CardRoom app={definition} card={props.card} />}>
            <Dynamic
              component={definition.chatCard}
              card={props.card}
              sessionId={props.sessionId}
              onOpen={open()}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </Show>
  );
}