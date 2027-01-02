/**
 * One creative: the picture on top, then what the agent does and says, and a note box at the bottom. Approvals,
 * questions and style changes are answered in the chat.
 */
import { createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { IconButton, Loader } from '../../../../renderer/components';
import { CreativeChat } from '../../../../renderer/screens/creatives/CreativeChat';
import { Glyph } from '../../../../renderer/screens/creatives/glyphs';
import { isRunning, pauseCreative, resumeCreative } from '../../../../renderer/screens/creatives/state';
import { isOnline } from '../../../bridge/connection';
import { ConnectionBanner } from '../../../ui/ConnectionBanner';
import { NoteBox } from './NoteBox';
import { PhoneNotice } from './PhoneNotice';
import { Stage } from './Stage';

function shortStatus(creative: Creative): string {
  switch (creative.status) {
    case 'starting':
    case 'working':
      return 'Working';
    case 'waiting':
      return 'Needs you';
    case 'paused':
      return 'Paused';
    case 'done':
      return 'Finished';
    case 'error':
      return 'Stopped';
  }
}

/** Pause while the agent works, Resume once it stopped early. */
function PauseButton(props: { creative: Creative }): JSX.Element {
  const [sending, setSending] = createSignal(false);
  const canPause = () => isRunning(props.creative) || props.creative.status === 'waiting';
  const canResume = () => props.creative.status === 'paused' || props.creative.status === 'error';
  const press = async () => {
    setSending(true);
    await (canPause() ? pauseCreative : resumeCreative)(props.creative.id);
    setSending(false);
  };
  return (
    <Show when={canPause() || canResume()}>
      <button
        type="button"
        class="button button-text phone-creative-pause"
        disabled={!isOnline() || sending()}
        onClick={() => void press()}
      >
        <Glyph name={canPause() ? 'pause' : 'play'} size={16} />
        {canPause() ? 'Pause' : 'Resume'}
      </button>
    </Show>
  );
}

export function CreativeDetail(props: {
  creative: Creative;
  onClose: () => void;
  onActions: () => void;
}): JSX.Element {
  let page!: HTMLDivElement;
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  const needsUser = () => props.creative.status === 'waiting' || props.creative.status === 'error';
  onMount(() => {
    const observer = new ResizeObserver(() => setSize({ width: page.clientWidth, height: page.clientHeight }));
    observer.observe(page);
    onCleanup(() => observer.disconnect());
  });
  return (
    <div ref={page} class="chat-screen phone-creatives" classList={{ readonly: !isOnline() }}>
      <header class="chat-header">
        <IconButton icon="chevron" label="Back" class="chat-back phone-creative-tap" onClick={() => props.onClose()} />
        <div class="chat-header-text">
          <h1 class="chat-title">{props.creative.name}</h1>
          <div class="chat-subtitle">
            <Show when={isRunning(props.creative)}>
              <Loader id="relay" size={10} />
            </Show>
            <span classList={{ 'phone-creative-needs': needsUser() }}>{shortStatus(props.creative)}</span>
          </div>
        </div>
        <PauseButton creative={props.creative} />
        <IconButton icon="more" label="More" class="phone-creative-tap" onClick={() => props.onActions()} />
      </header>
      <ConnectionBanner compact />
      <PhoneNotice />
      <Stage creative={props.creative} room={size()} />
      <div class="chat-body phone-creative-talk">
        <Show when={props.creative.status === 'error' && props.creative.problem}>
          {problem => <p class="phone-creative-problem">{problem()}</p>}
        </Show>
        <CreativeChat creative={props.creative} />
      </div>
      <NoteBox creative={props.creative} />
    </div>
  );
}
