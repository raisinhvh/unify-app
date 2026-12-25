/**
 * A block drawn by an html file from the project, in a sandbox without network and without access to the app.
 * It gets the page's data and may change controls and pending cells; charts/blockFrame.ts holds the connection.
 * A block that leaves its page, floods the app or does not start is closed, with a button to load it again.
 */
import { createEffect, createMemo, createSignal, Match, on, onCleanup, onMount, Show, Switch, type JSX } from 'solid-js';
import type { CustomBlock as CustomBlockData } from '../../../../protocol';
import { BlockNotice } from '../BlockNotice';
import { connectBlockFrame, type StopReason } from '../charts/blockFrame';
import type { PageModel } from '../model';
import type { BlockProps } from './types';
import './customBlock.css';

const stopTexts: Record<StopReason, string> = {
  left: 'This block tried to open another page, so it was closed.',
  flooded: 'This block sent too many messages, so it was stopped.',
  silent: 'This block did not start.',
};

function BlockFrame(props: {
  model: PageModel;
  html: string;
  title: string;
  onStop: (reason: StopReason) => void;
}): JSX.Element {
  let host: HTMLDivElement | undefined;
  onMount(() => {
    const frame = document.createElement('iframe');
    frame.className = 'page-custom';
    frame.title = props.title;
    // Never allow-same-origin: the frame could then reach the app itself.
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.src = './block-frame.html';
    // Listens before the frame loads, so its first message is not missed.
    onCleanup(connectBlockFrame(frame, {
      model: props.model,
      html: props.html,
      onStop: props.onStop,
    }));
    host?.append(frame);
  });
  return <div ref={host} class="page-custom-host" />;
}

export function CustomBlock(props: BlockProps<CustomBlockData>): JSX.Element {
  const [stopped, setStopped] = createSignal<StopReason>();
  const state = createMemo(() => props.model.blockHtml(props.block.id));
  const html = createMemo(() => state()?.html);
  createEffect(on(html, () => setStopped(undefined)));

  return (
    <Switch>
      <Match when={state()?.error}>{error => <BlockNotice text={error()} tone="error" />}</Match>
      <Match when={stopped()}>
        {reason => (
          <BlockNotice
            text={stopTexts[reason()]}
            tone="error"
            action={{ label: 'Load again', run: () => setStopped(undefined) }}
          />
        )}
      </Match>
      <Match when={html() !== undefined && !html()?.trim()}>
        <BlockNotice text={`${props.block.file} is empty.`} />
      </Match>
      <Match when={html()}>
        <Show keyed when={html()}>
          {text => (
            <BlockFrame
              model={props.model}
              html={text}
              title={props.block.title ?? props.block.file}
              onStop={setStopped}
            />
          )}
        </Show>
      </Match>
    </Switch>
  );
}
