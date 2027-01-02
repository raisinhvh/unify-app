/**
 * Beside the picture: the chat with the agent, or the layers. While the 3D scene takes the main area, the things in it
 * and its checks stand in the place of the layers.
 */
import { createMemo, For, Match, Show, Switch, type JSX } from 'solid-js';
import type { Creative, SceneSubject } from '@engine/creatives/types';
import { Button } from '../../components';
import { Arrive } from '../../motion';
import { liveNow } from './activity';
import { CreativeChat } from './CreativeChat';
import { Crop, visibleArea } from './Crop';
import { createGlide } from './glide';
import { createImage } from './images';
import { LayerPanel } from './LayerPanel';
import { NoteComposer } from './NoteComposer';
import { shotFile } from './sceneMotion';
import { isRunning } from './state';
import { hasLayers, hoveredSubject, isOlderView, markArea, sceneIsMain, setHoveredSubject } from './view';

/** The agent cannot go on by itself: why, and the way to the chat, unless that is open already. */
export function NeedsYou(props: { creative: Creative; chatOpen?: boolean; onOpenChat: () => void }): JSX.Element {
  const waiting = () => props.creative.status === 'waiting';
  return (
    <Show when={waiting() || props.creative.status === 'error'}>
      <Arrive class="creative-needs" role="status">
        <h3 class="type-heading">{waiting() ? 'Needs you' : 'It stopped'}</h3>
        <p class="type-body">
          {props.creative.problem ?? (waiting() ? 'The AI has a question for you.' : 'Something went wrong.')}
        </p>
        <Show when={!props.chatOpen}>
          <Button
            variant="primary"
            onClick={() => props.onOpenChat()}
          >
            {waiting() ? 'Answer' : 'Open the chat'}
          </Button>
        </Show>
      </Arrive>
    </Show>
  );
}

/** Always in sight while the agent works. */
export function Now(props: { creative: Creative }): JSX.Element {
  const text = () => (isRunning(props.creative) ? liveNow(props.creative) : undefined);
  return (
    <Show when={!!text()}>
      <div class="creative-now type-body" aria-live="polite">
        <span class="creative-now-word type-label">Now</span>
        <Show when={text()} keyed>
          {now => <Arrive class="creative-now-text" title={now}>{now}</Arrive>}
        </Show>
      </div>
    </Show>
  );
}

function Subjects(props: { creative: Creative; frameUrl: string | undefined; onMarked: () => void }): JSX.Element {
  const rows = new Map<string, HTMLElement>();
  const shown = (subject: SceneSubject) => subject.box && visibleArea(subject.box);
  const names = createMemo(() => props.creative.subjects.map(subject => subject.name));
  const glide = createGlide(() => {
    const name = hoveredSubject();
    return name && names().includes(name) ? rows.get(name) : undefined;
  });

  return (
    <section class="creative-section">
      <h3 class="type-heading">In this scene</h3>
      <div class="creative-subjects" onPointerLeave={() => setHoveredSubject(undefined)}>
        <div ref={glide.ref} class="creative-subject-hover creative-glide" aria-hidden="true" />
        <For each={names()}>
          {name => {
            const subject = () => props.creative.subjects.find(item => item.name === name);
            const area = () => {
              const current = subject();
              return current && shown(current);
            };
            return (
              <button
                ref={element => rows.set(name, element)}
                type="button"
                class="creative-subject type-body"
                disabled={!area()}
                title={area() ? name : `${name} is not in the picture`}
                onPointerEnter={() => setHoveredSubject(area() ? name : undefined)}
                onFocus={() => setHoveredSubject(name)}
                onBlur={() => setHoveredSubject(undefined)}
                onClick={() => {
                  const box = area();
                  // Notes mark the picture. Here the scene only lies over it.
                  if (!box || hasLayers(props.creative)) return;
                  markArea(props.creative, box);
                  setHoveredSubject(undefined);
                  props.onMarked();
                }}
              >
                <Crop
                  url={props.frameUrl}
                  area={subject()?.box}
                  format={props.creative.format}
                  size={34}
                />
                <span class="creative-ellipsis">{name}</span>
              </button>
            );
          }}
        </For>
      </div>
    </section>
  );
}

function Checks(props: { creative: Creative }): JSX.Element {
  return (
    <section class="creative-section">
      <h3 class="type-heading">Checks</h3>
      <ul class="creative-checks type-body">
        <For each={props.creative.checks}>
          {check => <li classList={{ warn: check.level === 'warn' }}>{check.text}</li>}
        </For>
      </ul>
    </section>
  );
}

/** What the scene holds and what is wrong with it. */
export function Scene(props: { creative: Creative; frameUrl: string | undefined; onMarked: () => void }): JSX.Element {
  const shot = createImage(() => {
    const file = shotFile(props.creative);
    return file ? { id: props.creative.id, file } : undefined;
  });
  return (
    <>
      <Show when={props.creative.subjects.length}>
        <Subjects creative={props.creative} frameUrl={shot() ?? props.frameUrl} onMarked={props.onMarked} />
      </Show>
      <Show when={props.creative.checks.length}>
        <Checks creative={props.creative} />
      </Show>
      <Show when={!props.creative.subjects.length && !props.creative.checks.length}>
        <p class="creative-quiet type-body">Nothing in the scene yet</p>
      </Show>
    </>
  );
}

/** What there is to see beside the chat. Creatives made before there were layers only have that, and maybe a scene. */
export function sideWork(creative: Creative): 'scene' | 'layers' | undefined {
  // Looking back at an older stage: the layers are those of the picture as it is now, so they stay out of reach.
  if (isOlderView(creative)) return undefined;
  if (sceneIsMain(creative)) return 'scene';
  if (hasLayers(creative)) return 'layers';
  return creative.subjects.length || creative.checks.length ? 'scene' : undefined;
}

/** What the tab with that work is called. */
export function workName(creative: Creative): string {
  if (sideWork(creative) === 'scene') return 'Scene';
  return creative.kind === 'video' ? 'Clips' : 'Layers';
}

/** The chat with the agent, and under it the box to write to it. */
export function Talk(props: {
  creative: Creative;
  frameUrl: string | undefined;
  ref?: (input: HTMLTextAreaElement) => void;
}): JSX.Element {
  return (
    <div class="creative-talk">
      <CreativeChat creative={props.creative} />
      <NoteComposer creative={props.creative} frameUrl={props.frameUrl} ref={input => props.ref?.(input)} />
    </div>
  );
}

export type SideTab = 'chat' | 'work';

export function SidePanel(props: {
  creative: Creative;
  frameUrl: string | undefined;
  tab: SideTab;
  onTab: (tab: SideTab) => void;
  onMarked: () => void;
  noteRef: (input: HTMLTextAreaElement) => void;
}): JSX.Element {
  const work = () => sideWork(props.creative);
  const shown = (): SideTab => (work() ? props.tab : 'chat');
  const tabButton = (key: SideTab, name: string): JSX.Element => (
    <button
      type="button"
      role="tab"
      class="creative-tab type-heading"
      aria-selected={shown() === key}
      onClick={() => props.onTab(key)}
    >
      {name}
    </button>
  );
  return (
    <>
      <div class="creative-tabs" role="tablist">
        {tabButton('chat', 'Chat')}
        <Show when={work()}>
          {tabButton('work', workName(props.creative))}
        </Show>
      </div>
      {/* The chat says it itself, at its end. */}
      <Show when={shown() !== 'chat'}>
        <Now creative={props.creative} />
      </Show>
      <div class="creative-side-body" role="tabpanel">
        <Switch>
          <Match when={shown() === 'chat'}>
            <Talk creative={props.creative} frameUrl={props.frameUrl} ref={props.noteRef} />
          </Match>
          <Match when={work() === 'layers'}>
            <LayerPanel creative={props.creative} />
          </Match>
          <Match when={work() === 'scene'}>
            <div class="creative-scene-facts">
              <Scene creative={props.creative} frameUrl={props.frameUrl} onMarked={props.onMarked} />
            </div>
          </Match>
        </Switch>
      </div>
    </>
  );
}
