/** Saves the finished picture, or renders the video to a file: then the button gives way to quiet progress with a stop. */
import { createSignal, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { videoFrames } from '@engine/creatives/timeline';
import { Button } from '../../components';
import { GlyphButton } from './glyphs';
import { exportProgress } from './making';
import { creativesStore, exportCreative, stopExport } from './state';

const fallbackRate = 30;

export function ExportButton(props: { creative: Creative }): JSX.Element {
  const [asking, setAsking] = createSignal(false);
  const video = () => props.creative.kind === 'video';
  const ready = () => {
    if (!video()) return !!props.creative.final;
    const { picture, format } = props.creative;
    return !!picture && videoFrames(picture, format.fps ?? fallbackRate) > 0;
  };
  const missing = () => video() && !creativesStore.video.ready;
  const progress = () => (video() ? exportProgress(props.creative.id) : undefined);
  const percent = () => Math.round((progress() ?? 0) * 100);

  const run = async () => {
    setAsking(true);
    await exportCreative(props.creative.id);
    setAsking(false);
  };

  return (
    <Show when={ready()}>
      <Show
        when={progress() !== undefined}
        fallback={(
          <Button
            variant="secondary"
            disabled={asking() || missing()}
            title={missing() ? 'The video tools are missing' : undefined}
            onClick={() => void run()}
          >
            Export
          </Button>
        )}
      >
        <div
          class="creative-export"
          role="progressbar"
          aria-label="Exporting"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent()}
        >
          <span class="creative-export-words type-body">
            Exporting
            <span class="creative-export-percent">{percent()}%</span>
          </span>
          <span class="creative-export-track">
            <span style={{ transform: `translateX(${percent() - 100}%)` }} />
          </span>
          <GlyphButton name="stop" label="Stop the export" onClick={() => void stopExport(props.creative.id)} />
        </div>
      </Show>
    </Show>
  );
}
