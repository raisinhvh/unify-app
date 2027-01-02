/**
 * A creative in the chat whose agent started it: a small window with the picture in its true shape, what happens now,
 * and the way into Creatives. `ChatThumb` is the same picture in the composer's list.
 *
 * Works when the Creatives screen was never opened: the card brings its own facts, and only the picture is asked for.
 */
import { createEffect, createMemo, createSignal, on, onCleanup, Show, type Accessor, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { AppCard } from '@engine/apps/types';
import type { CreativeCardData } from '@engine/creatives/card';
import { Loader } from '../../components';
import { thumbSource } from '../../components/media';
import { Presence } from '../../motion';
import { CardStatus, OpenAppButton } from '../apps/cardParts';
import type { AppChatCardProps } from '../apps/registry';
import { appsReachable } from '../apps/state';
import { cardShape, creativeCardSize } from './cardShape';
import { cachedImage, loadImage, type ImageSource } from './images';
import { Picture } from './Picture';
import './chat-card.css';

/** Twice the widest card, for sharp screens. The list asks for the same size, so it finds the card's picture. */
const pictureLongSide = 640;

const dataOf = (card: AppCard): CreativeCardData => card.data as CreativeCardData;

/**
 * The newest picture of the creative. One request at a time: an agent can change the picture faster than it travels,
 * and only the newest one matters then. Without an answer the chat's own copy is shown, when there is one.
 */
function createCardPicture(card: Accessor<AppCard>): Accessor<string | undefined> {
  const [url, setUrl] = createSignal<string>();
  const [failed, setFailed] = createSignal(!appsReachable());
  let wanted: ImageSource | undefined;
  let busy = false;
  let gone = false;
  onCleanup(() => {
    gone = true;
  });

  const load = async () => {
    if (busy) return;
    busy = true;
    while (wanted && !gone) {
      const source = wanted;
      wanted = undefined;
      try {
        const next = await loadImage(source);
        if (gone) return;
        setUrl(next);
        setFailed(false);
      } catch {
        // A newer picture may have replaced the file. The one on screen stays.
        setFailed(true);
      }
    }
    busy = false;
  };

  const version = createMemo(() => {
    const { frame, revision, steps } = dataOf(card());
    // Before its first step a creative can already have a frame, but it is only a blank one.
    return frame && (steps || card().state !== 'running') ? `${frame}/${revision}` : '';
  });
  createEffect(on(version, next => {
    const { frame, revision } = dataOf(card());
    if (!next || !frame || !appsReachable()) return;
    wanted = {
      id: card().id,
      file: frame,
      version: revision,
      longSide: pictureLongSide,
    };
    const cached = cachedImage(wanted);
    if (cached === undefined) {
      void load();
      return;
    }
    wanted = undefined;
    setUrl(cached);
  }));

  return () => {
    const { preview } = dataOf(card());
    return url() ?? (preview && (failed() || !version()) ? thumbSource(preview) : undefined);
  };
}

export default function ChatCard(props: AppChatCardProps): JSX.Element {
  const data = () => dataOf(props.card);
  const shape = createMemo(() => cardShape(data()));
  const url = createCardPicture(() => props.card);
  const isVideo = () => data().kind === 'video';
  const emptyWords = () => {
    if (props.card.state === 'running') return isVideo() ? 'The first clips appear here' : 'The first picture appears here';
    // On the phone the picture itself may be missing.
    if (props.card.state === 'done') return isVideo() ? 'The video is in Creatives' : 'The picture is in Creatives';
    return isVideo() ? 'No video yet' : 'No picture yet';
  };

  return (
    <div
      class="app-card creative-card"
      classList={{
        beside: shape().beside,
        waiting: props.card.state === 'waiting',
      }}
      style={{ width: `${creativeCardSize(props.card).width}px` }}
    >
      <Dynamic
        component={props.onOpen ? 'button' : 'div'}
        type={props.onOpen ? 'button' : undefined}
        class="creative-card-picture"
        aria-label={props.onOpen ? `Open ${props.card.title} in Creatives` : undefined}
        onClick={() => props.onOpen?.()}
      >
        <span
          class="creative-card-frame"
          style={{
            width: shape().beside ? `${shape().width}px` : '100%',
            'aspect-ratio': `${data().width} / ${data().height}`,
          }}
        >
          {/* Fades away under the first picture, which melts in over it. */}
          <Presence when={!url()} from={1}>
            <span class="creative-card-empty type-caption">
              <Show when={props.card.state === 'running'}>
                <Loader id="trace" size={24} />
              </Show>
              <span>{emptyWords()}</span>
            </span>
          </Presence>
          <Picture url={url()} alt={props.card.title} />
        </span>
      </Dynamic>
      <div class="creative-card-body">
        <div class="creative-card-text">
          <div class="app-card-title type-body" title={props.card.title}>{props.card.title}</div>
          <CardStatus card={props.card} />
        </div>
        <div class="creative-card-foot">
          <span class="creative-card-style type-caption" title={data().style ?? data().format}>
            {data().style ?? data().format}
          </span>
          <OpenAppButton card={props.card} appName="Creatives" onOpen={props.onOpen} />
        </div>
      </div>
    </div>
  );
}

export function ChatThumb(props: { card: AppCard }): JSX.Element {
  const url = createCardPicture(() => props.card);
  return (
    <span class="creative-card-thumb">
      <Show when={!url()}>
        <Loader id="trace" size={14} />
      </Show>
      <Picture url={url()} alt="" />
    </span>
  );
}