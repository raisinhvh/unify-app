/** Every creative with its picture, the ones that need the user first. */
import { For, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { videoFrames } from '@engine/creatives/timeline';
import { Button, Icon, IconButton, Loader } from '../../../../renderer/components';
import { flipList } from '../../../../renderer/motion';
import { relativeAge } from '../../../../renderer/screens/chats/projects';
import { createImage, finalSource, liveSource } from '../../../../renderer/screens/creatives/images';
import { Picture } from '../../../../renderer/screens/creatives/Picture';
import { creativesStore, isRunning, notice, statusLine } from '../../../../renderer/screens/creatives/state';
import { isOnline } from '../../../bridge/connection';
import { closeApp } from '../../../nav';
import { ConnectionBanner } from '../../../ui/ConnectionBanner';
import { rowPress } from '../../../ui/press';
import { PhoneNotice } from './PhoneNotice';

const needsUser = (creative: Creative): boolean => creative.status === 'waiting' || creative.status === 'error';

/** "0:12" for a video that has something in it. */
function videoLength(creative: Creative): string | undefined {
  if (creative.kind !== 'video' || !creative.picture) return undefined;
  const rate = creative.format.fps ?? 30;
  const seconds = Math.round(videoFrames(creative.picture, rate) / rate);
  return seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : undefined;
}

function CreativeCard(props: {
  creative: Creative;
  onOpen: () => void;
  onActions: () => void;
}): JSX.Element {
  const picture = createImage(() => {
    const { creative } = props;
    const scene = creative.sceneShot;
    return liveSource(creative) ?? finalSource(creative) ?? (scene && { id: creative.id, file: scene.frame });
  });
  const state = () => {
    const { creative } = props;
    if (creative.status === 'waiting') return creative.problem ?? 'Waiting for your answer';
    return statusLine(creative);
  };
  return (
    <button
      type="button"
      class="phone-creative-card"
      classList={{ needs: needsUser(props.creative) }}
      data-flip={props.creative.id}
      ref={element => rowPress(element, {
        onTap: () => props.onOpen(),
        onLongPress: () => props.onActions(),
      })}
    >
      <span class="phone-creative-card-picture">
        <Show when={picture()} fallback={<Icon name="creative" size={24} />}>
          <Picture url={picture()} alt="" />
        </Show>
      </span>
      <span class="phone-creative-card-text">
        <span class="phone-creative-card-line">
          <span class="row-title row-grow">{props.creative.name}</span>
          <span class="row-time">{videoLength(props.creative) ?? relativeAge(props.creative.updatedAt)}</span>
        </span>
        <span class="phone-creative-card-state">
          <Show when={isRunning(props.creative)}>
            <Loader id="relay" size={10} />
          </Show>
          <span class="creative-ellipsis">{state()}</span>
        </span>
      </span>
    </button>
  );
}

function Cards(props: {
  creatives: Creative[];
  onOpen: (id: string) => void;
  onActions: (id: string) => void;
}): JSX.Element {
  return (
    <div class="phone-creative-cards" ref={element => flipList(element)}>
      <For each={props.creatives}>
        {creative => (
          <CreativeCard
            creative={creative}
            onOpen={() => props.onOpen(creative.id)}
            onActions={() => props.onActions(creative.id)}
          />
        )}
      </For>
    </div>
  );
}

export function CreativeListPage(props: {
  loading: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
  onActions: (id: string) => void;
  onRetry: () => void;
}): JSX.Element {
  const waiting = () => creativesStore.creatives.filter(needsUser);
  const others = () => creativesStore.creatives.filter(creative => !needsUser(creative));
  const empty = () => creativesStore.creatives.length === 0;
  return (
    <div class="chat-screen phone-creatives">
      <header class="chat-header">
        <IconButton icon="chevron" label="Back" class="chat-back phone-creative-tap" onClick={closeApp} />
        <div class="chat-header-text">
          <h1 class="chat-title">Creatives</h1>
        </div>
        <Button
          variant="text"
          icon="plus"
          class="phone-creative-new-button"
          disabled={!isOnline()}
          onClick={() => props.onNew()}
        >
          New
        </Button>
      </header>
      <ConnectionBanner compact />
      <PhoneNotice />
      <div class="chat-body phone-creative-scroll">
        <Show when={waiting().length > 0}>
          <h2 class="phone-creative-heading">Needs you</h2>
          <Cards creatives={waiting()} onOpen={props.onOpen} onActions={props.onActions} />
        </Show>
        <Show when={others().length > 0}>
          <Show when={waiting().length > 0}>
            <h2 class="phone-creative-heading">Everything else</h2>
          </Show>
          <Cards creatives={others()} onOpen={props.onOpen} onActions={props.onActions} />
        </Show>
        <Show when={empty()}>
          <div class="empty-state phone-creative-empty">
            <Show
              when={creativesStore.opened}
              fallback={(
                <Show when={isOnline()} fallback={<span>Your creatives show up here when your PC is on.</span>}>
                  {/* A failed load says so in the notice above, which also offers to try again until it is dismissed. */}
                  <Show
                    when={props.loading}
                    fallback={(
                      <Show when={!notice()?.action}>
                        <span>Your creatives could not be loaded.</span>
                        <Button onClick={() => props.onRetry()}>Try again</Button>
                      </Show>
                    )}
                  >
                    <Loader id="trace" size={24} />
                    <span>Loading your creatives</span>
                  </Show>
                </Show>
              )}
            >
              <Icon name="creative" size={28} />
              <span>Describe a thumbnail or a video. An agent makes it while you watch.</span>
              <Button
                variant="primary"
                icon="plus"
                class="wide-button"
                disabled={!isOnline()}
                onClick={() => props.onNew()}
              >
                New creative
              </Button>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}
