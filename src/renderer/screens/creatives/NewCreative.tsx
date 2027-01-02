/**
 * Starting a creative: a thumbnail or a video, the project, the style, the format and what the user wants. One calm page;
 * what was filled in is kept as a draft until it is started.
 */
import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import {
  CREATIVE_FORMATS,
  MAX_FORMAT_SIZE,
  MIN_FORMAT_SIZE,
  VIDEO_FORMATS,
  VIDEO_RATES,
  type CreativeAssetKind,
  type CreativeFormat,
  type CreativeKind,
  type CreativeProject,
} from '@engine/creatives/types';
import { bridge } from '../../bridge';
import { Button } from '../../components';
import { Arrive, Collapse } from '../../motion';
import { knownProjects, selectedProject } from '../chats/projects';
import { createGlide } from './glide';
import { KindGlyph } from './KindGlyph';
import { MentionBox } from './MentionBox';
import { ProcessPicker } from './ProcessPicker';
import { chooseBlender, creativesStore, installVideoTools, newDraft, startCreative, updateDraft } from './state';
import './new-creative.css';

const kinds: readonly { kind: CreativeKind; glyph: CreativeAssetKind; name: string; about: string }[] = [
  {
    kind: 'thumbnail',
    glyph: 'image',
    name: 'Thumbnail',
    about: 'One picture',
  },
  {
    kind: 'video',
    glyph: 'video',
    name: 'Video',
    about: 'Clips, words and sound',
  },
];
const blenderPage = 'https://www.blender.org/download/';
/** Projects shown before "Show more". */
const firstProjects = 6;
/** Longest side of the small format drawings. */
const shapeSize = 34;

function sizeProblem(value: string): string | undefined {
  const size = Number(value);
  if (!Number.isInteger(size) || size < MIN_FORMAT_SIZE || size > MAX_FORMAT_SIZE) {
    return `Use whole numbers from ${MIN_FORMAT_SIZE} to ${MAX_FORMAT_SIZE}.`;
  }
  return size % 2 ? 'Use even numbers.' : undefined;
}

/** A row of choices with one outline that glides to the chosen one. */
function Choices(props: {
  label: string;
  selected: string;
  class: string;
  children: (register: (key: string) => (element: HTMLElement) => void) => JSX.Element;
}): JSX.Element {
  const elements = new Map<string, HTMLElement>();
  const glide = createGlide(() => elements.get(props.selected));
  return (
    <div
      class={`creative-choices ${props.class}`}
      role="radiogroup"
      aria-label={props.label}
    >
      <div ref={glide.ref} class="creative-choice-selected" aria-hidden="true" />
      {props.children(key => element => elements.set(key, element))}
    </div>
  );
}

function ProjectChoices(): JSX.Element {
  const [expanded, setExpanded] = createSignal(false);
  const all = createMemo<CreativeProject[]>(() => {
    const projects = knownProjects().map(({ name, path }) => ({ name, path }));
    const current = selectedProject();
    return current?.path && !projects.some(project => project.path === current.path)
      ? [{ name: current.name, path: current.path }, ...projects]
      : projects;
  });
  const shown = createMemo(() => {
    if (expanded()) return all();
    const first = all().slice(0, firstProjects);
    const chosen = all().find(project => project.path === chosenProjectPath());
    return chosen && !first.includes(chosen) ? [...first.slice(0, -1), chosen] : first;
  });

  return (
    <Choices label="Project" class="projects" selected={chosenProjectPath()}>
      {register => (
        <>
          <For each={shown()}>
            {project => (
              <button
                ref={register(project.path)}
                type="button"
                role="radio"
                aria-checked={chosenProjectPath() === project.path}
                class="creative-choice type-body"
                title={project.path}
                onClick={() => updateDraft({ projectPath: project.path })}
              >
                <span class="creative-ellipsis">{project.name}</span>
              </button>
            )}
          </For>
          <button
            ref={register('')}
            type="button"
            role="radio"
            aria-checked={chosenProjectPath() === ''}
            class="creative-choice type-body"
            onClick={() => updateDraft({ projectPath: '' })}
          >
            No project
          </button>
          <Show when={all().length > firstProjects}>
            <Button class="creative-more" onClick={() => setExpanded(!expanded())}>
              {expanded() ? 'Show fewer' : `Show ${all().length - firstProjects} more`}
            </Button>
          </Show>
        </>
      )}
    </Choices>
  );
}

/** The project of the draft: the chosen one while it still exists, else the one the user is in. */
function chosenProjectPath(): string {
  const chosen = newDraft.projectPath;
  if (chosen === '') return '';
  const current = selectedProject();
  const exists = (path: string) => path === current?.path || knownProjects().some(project => project.path === path);
  if (chosen && exists(chosen)) return chosen;
  return current?.path ?? '';
}

function chosenProject(): CreativeProject | undefined {
  const path = chosenProjectPath();
  if (!path) return undefined;
  const project = knownProjects().find(item => item.path === path) ?? selectedProject();
  return project && { name: project.name, path: project.path };
}

function Shape(props: { width: number; height: number }): JSX.Element {
  const scale = () => shapeSize / Math.max(props.width, props.height);
  return (
    <span class="creative-shape" aria-hidden="true">
      <span
        style={{
          width: `${Math.max(6, Math.round(props.width * scale()))}px`,
          height: `${Math.max(6, Math.round(props.height * scale()))}px`,
        }}
      />
    </span>
  );
}

export function NewCreative(): JSX.Element {
  const [starting, setStarting] = createSignal(false);
  const [choosing, setChoosing] = createSignal(false);
  const [installing, setInstalling] = createSignal(false);

  const video = () => newDraft.kind === 'video';
  const formats = () => (video() ? VIDEO_FORMATS : CREATIVE_FORMATS);
  const formatId = () => (video() ? newDraft.videoFormatId : newDraft.formatId);
  const width = () => (video() ? newDraft.videoWidth : newDraft.customWidth);
  const height = () => (video() ? newDraft.videoHeight : newDraft.customHeight);
  const chooseFormat = (id: string) => updateDraft(video() ? { videoFormatId: id } : { formatId: id });
  const chooseStyle = (id: string) => updateDraft(video() ? { videoProcessId: id } : { processId: id });

  /** Missing for no style, also when the chosen one was removed. */
  const style = () => {
    const id = video() ? newDraft.videoProcessId : newDraft.processId;
    return creativesStore.processes.find(process => process.id === id && process.kind === newDraft.kind);
  };
  const processId = () => style()?.id ?? '';
  const noTools = () => video() && creativesStore.opened && !creativesStore.video.ready;
  const noBlender = () => creativesStore.opened && !creativesStore.blender.path;
  const styleUsesBlender = () => style()?.usesBlender ?? false;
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
  const ready = () => !noTools() && !!format() && !!newDraft.brief.trim();

  const start = async () => {
    const chosenFormat = format();
    if (!ready() || !chosenFormat || starting()) return;
    setStarting(true);
    const project = chosenProject();
    const started = await startCreative({
      kind: newDraft.kind,
      brief: newDraft.brief.trim(),
      processId: processId(),
      format: chosenFormat,
      ...(project ? { project } : {}),
    });
    if (started) updateDraft({ brief: '' });
    setStarting(false);
  };

  const pickBlender = async () => {
    setChoosing(true);
    await chooseBlender();
    setChoosing(false);
  };

  const install = async () => {
    setInstalling(true);
    await installVideoTools();
    setInstalling(false);
  };

  return (
    <div class="creative-new">
      <Arrive class="creative-new-column">
        <section class="creative-field">
          <h3 class="type-heading">What to make</h3>
          <Choices label="What to make" class="kinds" selected={newDraft.kind}>
            {register => (
              <For each={kinds}>
                {item => (
                  <button
                    ref={register(item.kind)}
                    type="button"
                    role="radio"
                    aria-checked={newDraft.kind === item.kind}
                    class="creative-choice format"
                    onClick={() => updateDraft({ kind: item.kind })}
                  >
                    <KindGlyph kind={item.glyph} />
                    <span class="creative-format-text">
                      <span class="type-body">{item.name}</span>
                      <span class="creative-quiet type-label">{item.about}</span>
                    </span>
                  </button>
                )}
              </For>
            )}
          </Choices>
          <Collapse open={noTools()}>
            <div class="creative-blender-space">
              <div class="creative-blender">
                <div>
                  <h4 class="type-heading">The video tools are missing</h4>
                  <p class="type-body">
                    {creativesStore.video.canInstall
                      ? 'Videos need them to read recordings and to export.'
                      : 'Videos need them, and they cannot be installed on this computer.'}
                  </p>
                </div>
                <Show when={creativesStore.video.canInstall}>
                  <div class="creative-blender-actions">
                    <Button
                      variant="secondary"
                      disabled={installing()}
                      onClick={() => void install()}
                    >
                      {installing() ? 'Installing' : 'Install'}
                    </Button>
                  </div>
                </Show>
              </div>
            </div>
          </Collapse>
        </section>

        <section class="creative-field">
          <h3 class="type-heading">Project</h3>
          <ProjectChoices />
        </section>

        <section class="creative-field">
          <h3 class="type-heading">Style</h3>
          <Show when={newDraft.kind} keyed>
            {kind => <ProcessPicker kind={kind} selected={processId()} onSelect={chooseStyle} />}
          </Show>
          <Collapse open={noBlender() && styleUsesBlender()}>
            <div class="creative-blender-space">
              <div class="creative-blender">
                <div>
                  <h4 class="type-heading">Blender was not found</h4>
                  <p class="type-body">This style uses Blender. It is free. If you already have it, show Unify where it is.</p>
                </div>
                <div class="creative-blender-actions">
                  <Button onClick={() => bridge().openExternal(blenderPage)}>Get Blender</Button>
                  <Button
                    variant="secondary"
                    disabled={choosing()}
                    onClick={() => void pickBlender()}
                  >
                    Choose Blender
                  </Button>
                </div>
              </div>
            </div>
          </Collapse>
        </section>

        <section class="creative-field">
          <h3 class="type-heading">Format</h3>
          <Show when={newDraft.kind} keyed>
            {_kind => (
              <Choices label="Format" class="formats" selected={formatId()}>
                {register => (
                  <>
                    <For each={formats()}>
                      {item => (
                        <button
                          ref={register(item.id)}
                          type="button"
                          role="radio"
                          aria-checked={formatId() === item.id}
                          class="creative-choice format"
                          onClick={() => chooseFormat(item.id)}
                        >
                          <Shape width={item.width} height={item.height} />
                          <span class="creative-format-text">
                            <span class="type-body">{item.label}</span>
                            <span class="creative-quiet type-label">{`${item.width} x ${item.height}`}</span>
                          </span>
                        </button>
                      )}
                    </For>
                    <button
                      ref={register('custom')}
                      type="button"
                      role="radio"
                      aria-checked={formatId() === 'custom'}
                      class="creative-choice format type-body"
                      onClick={() => chooseFormat('custom')}
                    >
                      <Show when={formatId() === 'custom' && !customProblem()}>
                        <Shape width={Number(width())} height={Number(height())} />
                      </Show>
                      Custom size
                    </button>
                  </>
                )}
              </Choices>
            )}
          </Show>
          <Collapse open={formatId() === 'custom'}>
            <div class="creative-custom">
              <label class="type-label">
                Width
                <input
                  class="creative-input"
                  type="number"
                  inputmode="numeric"
                  min={MIN_FORMAT_SIZE}
                  max={MAX_FORMAT_SIZE}
                  step={2}
                  value={width()}
                  onInput={event => updateDraft({ [video() ? 'videoWidth' : 'customWidth']: event.currentTarget.value })}
                />
              </label>
              <label class="type-label">
                Height
                <input
                  class="creative-input"
                  type="number"
                  inputmode="numeric"
                  min={MIN_FORMAT_SIZE}
                  max={MAX_FORMAT_SIZE}
                  step={2}
                  value={height()}
                  onInput={event => updateDraft({ [video() ? 'videoHeight' : 'customHeight']: event.currentTarget.value })}
                />
              </label>
              <span
                class="creative-custom-note type-label"
                classList={{ problem: !!customProblem() }}
                role="status"
              >
                {customProblem() ?? 'In pixels'}
              </span>
            </div>
          </Collapse>
        </section>

        <Show when={video()}>
          <section class="creative-field">
            <h3 class="type-heading">Frames per second</h3>
            <Choices label="Frames per second" class="rates" selected={String(newDraft.fps)}>
              {register => (
                <For each={VIDEO_RATES}>
                  {rate => (
                    <button
                      ref={register(String(rate))}
                      type="button"
                      role="radio"
                      aria-checked={newDraft.fps === rate}
                      class="creative-choice type-body"
                      onClick={() => updateDraft({ fps: rate })}
                    >
                      {rate}
                    </button>
                  )}
                </For>
              )}
            </Choices>
          </section>
        </Show>

        <section class="creative-field">
          <h3 class="type-heading">What do you want?</h3>
          <MentionBox
            class="creative-brief"
            value={newDraft.brief}
            onInput={brief => updateDraft({ brief })}
            label="What do you want?"
            placeholder={video()
              ? 'Describe the video: what happens, how long it is, and how it should feel. Type @ to name a file from the project.'
              : 'Describe the picture: who is in it, what happens, and how it should feel. Type @ to name a file from the project.'}
            project={chosenProject()?.path}
            placement="bottom-start"
          />
        </section>

        <footer class="creative-start">
          <p class="creative-quiet type-label">
            The AI can run its own scripts on this computer.
          </p>
          <Button
            variant="primary"
            disabled={!ready() || starting()}
            onClick={() => void start()}
          >
            {starting() ? 'Starting' : 'Start'}
          </Button>
        </footer>
      </Arrive>
    </div>
  );
}
