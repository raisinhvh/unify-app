/**
 * The middle of the work view: a quiet header, the picture as large as the space allows at the format's exact shape,
 * and the strip of stages under it. From back to front:
 *
 *   Picture         the flat frame: older stages, the final one, and creatives without layers
 *   PictureCanvas   the layers, composed here
 *   SceneLarge      the 3D scene, when it takes the main area
 *   AreaLayer       marks for notes
 *   EditLayer       the user's selection and handles
 *   DirectorMark    where the agent is working
 *   SceneWindow     the small 3D scene
 */
import { createMemo, createSignal, onCleanup, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Button, Loader } from '../../components';
import { Presence } from '../../motion';
import { liveNow } from './activity';
import { AreaLayer } from './AreaLayer';
import { DirectorMark } from './DirectorMark';
import { EditLayer } from './EditLayer';
import { createImage } from './images';
import { editorKeys } from './keys';
import { LiveWords } from './LiveWords';
import { Picture } from './Picture';
import { PictureCanvas } from './PictureCanvas';
import { SceneLarge, SceneWindow } from './SceneWindow';
import { isRunning, pauseCreative, resumeCreative } from './state';
import { Strip } from './Strip';
import { Timeline } from './Timeline';
import {
  canEdit,
  currentView,
  defaultView,
  hasLayers,
  isOlderView,
  sceneIsMain,
  setSmallPreview,
  showView,
  smallPreview,
  startMarking,
  stopMarking,
  tool,
  viewSource,
} from './view';

const previewLongSide = 256;

/** The largest box of the format's shape inside the space, in whole px so the picture's edge stays sharp. */
function fit(format: { width: number; height: number }, width: number, height: number): { width: number; height: number } {
  const scale = Math.min(width / format.width, height / format.height);
  return {
    width: Math.max(1, Math.floor(format.width * scale)),
    height: Math.max(1, Math.floor(format.height * scale)),
  };
}

export function LiveView(props: { creative: Creative; onMarked: () => void }): JSX.Element {
  const [space, setSpace] = createSignal({ width: 0, height: 0 });
  const [busy, setBusy] = createSignal(false);
  const url = createImage(() => viewSource(props.creative));

  const size = createMemo(() => fit(
    props.creative.format,
    space().width,
    space().height,
  ));
  const previewSize = () => fit(props.creative.format, previewLongSide, previewLongSide);

  const observe = (element: HTMLDivElement) => {
    const observer = new ResizeObserver(() => setSpace({
      width: element.clientWidth,
      height: element.clientHeight,
    }));
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  };

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };

  /** Nothing was made yet. The engine may already have a frame then, but it is only a blank one. */
  const nothingYet = () => {
    const { final, milestones, sceneShot, steps } = props.creative;
    if (hasLayers(props.creative) || sceneShot || final) return false;
    return !url() || (!steps.length && !milestones.length);
  };

  const isVideo = () => props.creative.kind === 'video';
  const editing = () => canEdit(props.creative) && tool() === 'edit';
  editorKeys(editing, () => isVideo() && currentView(props.creative) === 'live');

  const canPause = () => isRunning(props.creative) || props.creative.status === 'waiting';
  const canResume = () => props.creative.status === 'paused' || props.creative.status === 'error';
  const title = () => {
    const { format, processName } = props.creative;
    return {
      size: `${format.width} x ${format.height}`,
      rate: isVideo() ? `${format.fps ?? 30} fps` : undefined,
      process: processName,
    };
  };

  return (
    <>
      <header class="creative-bar">
        <div class="creative-facts">
          <h2 class="type-heading" title={props.creative.name}>{props.creative.name}</h2>
          <span class="creative-fact type-label">{title().size}</span>
          <Show when={title().rate}>
            <span class="creative-fact type-label">{title().rate}</span>
          </Show>
          <Show when={title().process}>
            <span class="creative-fact creative-process type-label" title={title().process}>{title().process}</span>
          </Show>
        </div>
        <div class="creative-actions">
          <Show when={canEdit(props.creative)}>
            <div class="creative-tools" role="group" aria-label="Tool">
              <button
                type="button"
                class="type-body"
                aria-pressed={tool() === 'edit'}
                onClick={stopMarking}
              >
                Edit
              </button>
              <button
                type="button"
                class="type-body"
                aria-pressed={tool() === 'mark'}
                onClick={() => startMarking(props.creative)}
              >
                Mark for a note
              </button>
            </div>
          </Show>
          <Show when={!isVideo()}>
            <Button
              variant="secondary"
              class={smallPreview() ? 'active' : ''}
              aria-pressed={smallPreview()}
              disabled={!url()}
              onClick={() => {
                stopMarking();
                setSmallPreview(!smallPreview());
              }}
            >
              Small preview
            </Button>
          </Show>
          <Show when={canPause()}>
            <Button
              variant="secondary"
              disabled={busy()}
              onClick={() => void run(() => pauseCreative(props.creative.id))}
            >
              Pause
            </Button>
          </Show>
          <Show when={canResume()}>
            <Button
              variant="secondary"
              disabled={busy()}
              onClick={() => void run(() => resumeCreative(props.creative.id))}
            >
              Resume
            </Button>
          </Show>
        </div>
      </header>
      <div class="creative-canvas">
        <div ref={observe} class="creative-picture-area">
          <div
            class="creative-picture"
            classList={{ small: smallPreview() }}
            style={{
              width: `${size().width}px`,
              height: `${size().height}px`,
            }}
          >
            <div
              class="creative-picture-frame"
              style={smallPreview()
                ? {
                  width: `${previewSize().width}px`,
                  height: `${previewSize().height}px`,
                }
                : {}}
            >
              <Picture url={nothingYet() ? undefined : url()} alt={`${props.creative.name}, as it looks now`} />
              <Show when={hasLayers(props.creative) && space().width > 0}>
                <PictureCanvas
                  creative={props.creative}
                  width={size().width}
                  height={size().height}
                  shown={canEdit(props.creative)}
                />
              </Show>
              <SceneLarge creative={props.creative} />
              <Show when={nothingYet()}>
                <div class="creative-picture-empty type-body">
                  <Show when={isRunning(props.creative)} fallback={isVideo() ? 'No video yet' : 'No picture yet'}>
                    <div class="creative-picture-making">
                      <Loader id="trace" size={28} />
                      <LiveWords text={liveNow(props.creative)} class="creative-picture-now type-heading" />
                      <p>{isVideo() ? 'The first clips appear here' : 'The first picture appears here'}</p>
                    </div>
                  </Show>
                </div>
              </Show>
            </div>
            <Show when={smallPreview()}>
              <p class="creative-preview-caption type-label">As small as it looks in a list</p>
            </Show>
            <Show when={!smallPreview() && !nothingYet()}>
              <AreaLayer
                creative={props.creative}
                width={size().width}
                height={size().height}
                space={(space().width - size().width) / 2}
                enabled={!isOlderView(props.creative)}
                draws={!hasLayers(props.creative) || (tool() === 'mark' && !sceneIsMain(props.creative))}
                onMarked={props.onMarked}
              />
            </Show>
          </div>
          <Show when={editing()}>
            <EditLayer creative={props.creative} width={size().width} height={size().height} />
          </Show>
          <Show when={canEdit(props.creative)}>
            <DirectorMark creative={props.creative} width={size().width} height={size().height} />
          </Show>
          <Presence
            when={currentView(props.creative) !== defaultView(props.creative)}
            from={1}
            offsetY={4}
            enter="panel"
          >
            <div class="creative-back">
              <Button
                variant="primary"
                onClick={() => showView(props.creative, undefined)}
              >
                {defaultView(props.creative) === 'final' ? 'Back to final' : 'Back to live'}
              </Button>
            </div>
          </Presence>
          <SceneWindow creative={props.creative} area={space()} picture={size()} />
        </div>
        <Show when={isVideo()} fallback={<Strip creative={props.creative} />}>
          <Timeline creative={props.creative} />
        </Show>
      </div>
    </>
  );
}
