/** Starting a creative. The same draft as the form on the PC, with everything that form asks for. */
import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from 'solid-js';
import {
  CREATIVE_FORMATS,
  MAX_FORMAT_SIZE,
  MIN_FORMAT_SIZE,
  VIDEO_FORMATS,
  VIDEO_RATES,
  type CreativeFormat,
  type CreativeKind,
  type CreativeProcess,
  type CreativeProject,
} from '@engine/creatives/types';
import { Button, Icon, IconButton } from '../../../../renderer/components';
import { Collapse } from '../../../../renderer/motion';
import { knownProjects, selectedProject } from '../../../../renderer/screens/chats/projects';
import { coverSource, createImage } from '../../../../renderer/screens/creatives/images';
import {
  creativesStore,
  newDraft,
  refreshProcesses,
  startCreative,
  updateDraft,
} from '../../../../renderer/screens/creatives/state';
import { isOnline } from '../../../bridge/connection';
import { ConnectionBanner } from '../../../ui/ConnectionBanner';
import { Sheet } from '../../../ui/Sheet';
import { PhoneNotice } from './PhoneNotice';

const kinds: readonly { kind: CreativeKind; name: string; about: string }[] = [
  {
    kind: 'thumbnail',
    name: 'Thumbnail',
    about: 'One picture',
  },
  {
    kind: 'video',
    name: 'Video',
    about: 'Clips, words, sound',
  },
];
/** Longest side of the small format drawings. */
const shapeSize = 26;
const tallestBrief = 260;

function sizeProblem(value: string): string | undefined {
  const size = Number(value);
  if (!Number.isInteger(size) || size < MIN_FORMAT_SIZE || size > MAX_FORMAT_SIZE) {
    return `Use whole numbers from ${MIN_FORMAT_SIZE} to ${MAX_FORMAT_SIZE}.`;
  }
  return size % 2 ? 'Use even numbers.' : undefined;
}

function Choice(props: {
  chosen: boolean;
  class?: string;
  onChoose: () => void;
  children: JSX.Element;
}): JSX.Element {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.chosen}
      class={`phone-creative-choice${props.class ? ` ${props.class}` : ''}`}
      onClick={() => props.onChoose()}
    >
      {props.children}
    </button>
  );
}

function Shape(props: { width: number; height: number }): JSX.Element {
  const scale = () => shapeSize / Math.max(props.width, props.height);
  return (
    <span class="phone-creative-shape" aria-hidden="true">
      <span
        style={{
          width: `${Math.max(6, Math.round(props.width * scale()))}px`,
          height: `${Math.max(6, Math.round(props.height * scale()))}px`,
        }}
      />
    </span>
  );
}

function StyleChoice(props: {
  style: CreativeProcess;
  chosen: boolean;
  onChoose: () => void;
}): JSX.Element {
  const cover = createImage(() => coverSource(props.style));
  return (
    <Choice class="style" chosen={props.chosen} onChoose={props.onChoose}>
      <span class="phone-creative-cover">
        <Show when={cover()} fallback={<span class="phone-creative-excerpt">{props.style.excerpt}</span>}>
          {url => <img src={url()} alt="" draggable={false} />}
        </Show>
      </span>
      <span class="creative-ellipsis">{props.style.name}</span>
    </Choice>
  );
}

export function NewCreativePage(props: {
  onClose: () => void;
  /** It was started and is now the selected one. */
  onStarted: () => void;
}): JSX.Element {
  let brief!: HTMLTextAreaElement;
  const [starting, setStarting] = createSignal(false);
  const [choosingProject, setChoosingProject] = createSignal(false);
  void refreshProcesses();

  const video = () => newDraft.kind === 'video';
  const formats = () => (video() ? VIDEO_FORMATS : CREATIVE_FORMATS);
  const formatId = () => (video() ? newDraft.videoFormatId : newDraft.formatId);
  const width = () => (video() ? newDraft.videoWidth : newDraft.customWidth);
  const height = () => (video() ? newDraft.videoHeight : newDraft.customHeight);
  const chooseFormat = (id: string) => updateDraft(video() ? { videoFormatId: id } : { formatId: id });
  const chooseStyle = (id: string) => updateDraft(video() ? { videoProcessId: id } : { processId: id });

  const styles = () => creativesStore.processes.filter(process => process.kind === newDraft.kind);
  const broken = () => creativesStore.brokenProcesses.filter(process => !process.kind || process.kind === newDraft.kind);
  /** Missing for no style, also when the chosen one was removed. */
  const style = () => styles().find(process => process.id === (video() ? newDraft.videoProcessId : newDraft.processId));

  const projects = createMemo<CreativeProject[]>(() => {
    const known = knownProjects().map(({ name, path }) => ({ name, path }));
    const current = selectedProject();
    return current?.path && !known.some(project => project.path === current.path)
      ? [{ name: current.name, path: current.path }, ...known]
      : known;
  });
  /** The chosen one while it still exists, else the one the user is in. */
  const project = () => {
    if (newDraft.projectPath === '') return undefined;
    return projects().find(item => item.path === newDraft.projectPath)
      ?? projects().find(item => item.path === selectedProject()?.path);
  };
  const chooseProject = (path: string) => {
    updateDraft({ projectPath: path });
    setChoosingProject(false);
  };

  const noTools = () => video() && creativesStore.opened && !creativesStore.video.ready;
  const noBlender = () => creativesStore.opened && !creativesStore.blender.path && !!style()?.usesBlender;
  const customProblem = () => sizeProblem(width()) ?? sizeProblem(height());
  const format = (): CreativeFormat | undefined => {
    const rate = video() ? { fps: newDraft.fps } : {};
    if (formatId() !== 'custom') {
      return { ...(formats().find(item => item.id === formatId()) ?? formats()[0]), ...rate };
    }
    if (customProblem()) return undefined;
    return {
      id: 'custom',
      label: 'Custom size',
      width: Number(width()),
      height: Number(height()),
      ...rate,
    };
  };
  const ready = () => isOnline() && !starting() && !noTools() && !!format() && !!newDraft.brief.trim();

  const start = async () => {
    const chosenFormat = format();
    if (!ready() || !chosenFormat) return;
    const chosenProject = project();
    setStarting(true);
    const started = await startCreative({
      kind: newDraft.kind,
      brief: newDraft.brief.trim(),
      processId: style()?.id ?? '',
      format: chosenFormat,
      ...(chosenProject ? { project: { ...chosenProject } } : {}),
    });
    setStarting(false);
    if (!started) return;
    updateDraft({ brief: '' });
    props.onStarted();
  };

  createEffect(on(() => newDraft.brief, () => requestAnimationFrame(() => {
    brief.style.height = 'auto';
    brief.style.height = `${Math.min(tallestBrief, brief.scrollHeight + 2)}px`;
  })));

  return (
    <div class="chat-screen phone-creatives">
      <header class="chat-header">
        <IconButton icon="chevron" label="Back" class="chat-back phone-creative-tap" onClick={() => props.onClose()} />
        <div class="chat-header-text">
          <h1 class="chat-title">New creative</h1>
        </div>
      </header>
      <ConnectionBanner compact />
      <PhoneNotice />
      <div class="chat-body phone-creative-scroll phone-creative-form">
        <section>
          <div class="phone-creative-choices two" role="radiogroup" aria-label="What to make">
            <For each={kinds}>
              {item => (
                <Choice
                  class="stacked"
                  chosen={newDraft.kind === item.kind}
                  onChoose={() => updateDraft({ kind: item.kind })}
                >
                  <span>{item.name}</span>
                  <span class="phone-creative-quiet">{item.about}</span>
                </Choice>
              )}
            </For>
          </div>
          <Collapse open={noTools()}>
            <p class="phone-creative-warning">
              {creativesStore.video.canInstall
                ? 'Videos need the video tools. Install them in Creatives on your PC first.'
                : 'Videos need the video tools, and they cannot be installed on your PC.'}
            </p>
          </Collapse>
        </section>

        <section>
          <h2>What should it show?</h2>
          <textarea
            ref={brief}
            class="text-field text-area phone-creative-brief"
            rows={4}
            value={newDraft.brief}
            placeholder={video()
              ? 'A hero runs from a giant golem, then the title appears'
              : 'A hero charging at a giant golem, seen from low down'}
            aria-label="What should it show?"
            onInput={event => updateDraft({ brief: event.currentTarget.value })}
          />
        </section>

        <section>
          <h2>Style</h2>
          <div class="phone-creative-choices two" role="radiogroup" aria-label="Style">
            <Choice class="style" chosen={!style()} onChoose={() => chooseStyle('')}>
              <span class="phone-creative-cover">
                <span class="phone-creative-excerpt">The agent decides how it looks.</span>
              </span>
              <span>No style</span>
            </Choice>
            <For each={styles()}>
              {item => (
                <StyleChoice
                  style={item}
                  chosen={style()?.id === item.id}
                  onChoose={() => chooseStyle(item.id)}
                />
              )}
            </For>
          </div>
          <Show when={style()?.description}>
            {description => <p class="phone-creative-quiet">{description()}</p>}
          </Show>
          <For each={broken()}>
            {item => <p class="phone-creative-quiet">{`${item.name} cannot be used. ${item.problem}`}</p>}
          </For>
          <Collapse open={noBlender()}>
            <p class="phone-creative-warning">
              This style uses Blender, which was not found. Set it up in Creatives on your PC.
            </p>
          </Collapse>
        </section>

        <section>
          <h2>Format</h2>
          <div class="phone-creative-choices two" role="radiogroup" aria-label="Format">
            <For each={formats()}>
              {item => (
                <Choice chosen={formatId() === item.id} onChoose={() => chooseFormat(item.id)}>
                  <Shape width={item.width} height={item.height} />
                  <span class="phone-creative-format">{item.label}</span>
                </Choice>
              )}
            </For>
            <Choice chosen={formatId() === 'custom'} onChoose={() => chooseFormat('custom')}>
              <span class="phone-creative-shape" aria-hidden="true">
                <Icon name="edit" size={16} />
              </span>
              <span class="phone-creative-format">Custom size</span>
            </Choice>
          </div>
          <Collapse open={formatId() === 'custom'}>
            <div class="phone-creative-sizes">
              <label>
                Width
                <input
                  class="text-field"
                  inputmode="numeric"
                  value={width()}
                  onInput={event => updateDraft({ [video() ? 'videoWidth' : 'customWidth']: event.currentTarget.value })}
                />
              </label>
              <label>
                Height
                <input
                  class="text-field"
                  inputmode="numeric"
                  value={height()}
                  onInput={event => updateDraft({ [video() ? 'videoHeight' : 'customHeight']: event.currentTarget.value })}
                />
              </label>
            </div>
            <p class={customProblem() ? 'phone-creative-warning' : 'phone-creative-quiet'} role="status">
              {customProblem() ?? 'In pixels'}
            </p>
          </Collapse>
        </section>

        <Collapse open={video()}>
          <section>
            <h2>Frames per second</h2>
            <div class="phone-creative-choices three" role="radiogroup" aria-label="Frames per second">
              <For each={VIDEO_RATES}>
                {rate => (
                  <Choice class="centered" chosen={newDraft.fps === rate} onChoose={() => updateDraft({ fps: rate })}>
                    {rate}
                  </Choice>
                )}
              </For>
            </div>
          </section>
        </Collapse>

        <section>
          <h2>Project</h2>
          <button type="button" class="phone-creative-choice" onClick={() => setChoosingProject(true)}>
            <Icon name="folder" size={16} />
            <span class="creative-ellipsis row-grow">{project()?.name ?? 'No project'}</span>
            <Icon name="chevronRight" size={12} />
          </button>
        </section>
      </div>
      <footer class="phone-creative-footer">
        <Button variant="primary" class="wide-button" disabled={!ready()} onClick={() => void start()}>
          {starting() ? 'Starting' : 'Start'}
        </Button>
      </footer>

      <Sheet open={choosingProject()} onClose={() => setChoosingProject(false)} title="Project">
        <div class="group-card">
          <For each={projects()}>
            {item => (
              <button
                type="button"
                class="group-row"
                classList={{ selected: project()?.path === item.path }}
                onClick={() => chooseProject(item.path)}
              >
                <span class="creative-ellipsis row-grow">{item.name}</span>
                <Show when={project()?.path === item.path}>
                  <Icon name="check" size={16} />
                </Show>
              </button>
            )}
          </For>
          <button type="button" class="group-row" classList={{ selected: !project() }} onClick={() => chooseProject('')}>
            <span class="row-grow">No project</span>
            <Show when={!project()}>
              <Icon name="check" size={16} />
            </Show>
          </button>
        </div>
      </Sheet>
    </div>
  );
}
