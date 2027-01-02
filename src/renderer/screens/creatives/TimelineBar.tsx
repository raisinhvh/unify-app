/** The line of buttons over the timeline: playing, what can be done with the chosen clip, adding, and the view. */
import { createSignal, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { canDuplicate, splitAtPlayhead, splitTarget, selectedClip } from './timelineActions';
import { addImage, addText, duplicateLayer, removeLayer } from './editor';
import { Glyph, GlyphButton } from './glyphs';
import { fps, frame, length, playing, toggle } from './player';
import { QuietMenu, type QuietMenuItem } from './QuietMenu';
import { isRunning } from './state';
import { chosenZoom, clock, setSnapping, snapping } from './timelineView';
import { currentView, showView } from './view';

export function TimelineBar(props: {
  creative: Creative;
  onZoom: (by: number) => void;
  onFit: () => void;
}): JSX.Element {
  const [stagesAt, setStagesAt] = createSignal<HTMLElement>();
  const clip = () => selectedClip();
  const stages = (): QuietMenuItem[] => [
    {
      label: isRunning(props.creative) ? 'Live' : 'Latest',
      checked: currentView(props.creative) === 'live',
      run: () => showView(props.creative, 'live'),
    },
    ...[...props.creative.milestones].reverse().map(stage => ({
      label: stage.name,
      checked: currentView(props.creative) === stage.id,
      run: () => showView(props.creative, stage.id),
    })),
  ];

  return (
    <div class="timeline-bar" role="toolbar" aria-label="Timeline">
      <GlyphButton
        name={playing() ? 'pause' : 'play'}
        label={playing() ? 'Pause (Space)' : 'Play (Space)'}
        disabled={!length()}
        onClick={toggle}
      />
      <span class="timeline-time type-body" aria-label="Time">
        <span class="timeline-now">{clock(frame() / fps())}</span>
        <span class="timeline-total">{clock(length() / fps())}</span>
      </span>
      <span class="timeline-bar-break" />
      <GlyphButton name="split" label="Split at the playhead (S)" disabled={!splitTarget()} onClick={splitAtPlayhead} />
      <GlyphButton
        name="duplicate"
        label="Duplicate (Ctrl+D)"
        disabled={!canDuplicate()}
        onClick={() => duplicateLayer(clip()!.id)}
      />
      <GlyphButton name="trash" label="Delete (Del)" disabled={!clip()} onClick={() => removeLayer(clip()!.id)} />
      <span class="timeline-bar-break" />
      <button type="button" class="timeline-add type-body" title="Add text at the playhead" onClick={addText}>
        <Glyph name="text" />
        <span>Text</span>
      </button>
      <button
        type="button"
        class="timeline-add type-body"
        title="Add a picture, recording or sound at the playhead"
        onClick={() => addImage()}
      >
        <Glyph name="addFile" />
        <span>File</span>
      </button>
      <span class="timeline-bar-space" />
      <Show when={props.creative.milestones.length}>
        <button
          type="button"
          class="timeline-add type-body"
          aria-haspopup="menu"
          title="Look at an earlier stage"
          onClick={event => setStagesAt(event.currentTarget)}
        >
          <Glyph name="stages" />
          <span>Stages</span>
        </button>
      </Show>
      <GlyphButton
        name="magnet"
        label={snapping() ? 'Snapping is on' : 'Snapping is off'}
        active={snapping()}
        onClick={() => setSnapping(!snapping())}
      />
      <GlyphButton name="zoomOut" class="timeline-zoom" label="Zoom out" onClick={() => props.onZoom(1 / 1.5)} />
      <GlyphButton name="zoomIn" class="timeline-zoom" label="Zoom in" onClick={() => props.onZoom(1.5)} />
      <GlyphButton name="fit" label="Show the whole video" disabled={chosenZoom() === undefined} onClick={props.onFit} />
      <QuietMenu anchor={stagesAt()} open={!!stagesAt()} items={stages()} choices onClose={() => setStagesAt(undefined)} />
    </div>
  );
}
