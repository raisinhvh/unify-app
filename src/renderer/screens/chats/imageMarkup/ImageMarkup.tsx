/**
 * openImageMarkup({ source, name, mimeType, … }) lets the user scribble on an attached image before sending it.
 *
 * One overlay over the whole window, rendered on the body like the image viewer (components/media/MediaViewer),
 * so nothing it handles bubbles into the composer; the app underneath is inert while it is open. The image lifts
 * out of its thumbnail on the Sheet spring and returns there. The image is a plain <img>; only strokes are on
 * canvases (finished ones on one, the one being drawn on another), so drawing stays smooth on a 4K screenshot.
 *
 * Keys: Ctrl+Z undo, Ctrl+Shift+Z / Ctrl+Y redo, Enter or Ctrl+Enter done, Escape cancel. Cancelling a drawing asks
 * first, in the toolbar; Escape there goes back to it.
 */
import { createEffect, createSignal, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { Button, Icon, tooltip } from '../../../components';
import { Presence, prefersReducedMotion, pressable, Spring } from '../../../motion';
import { flattenImage, type FlattenedImage } from './flatten';
import { ArrowIcon, LineSizeIcon, RectangleIcon, RedoIcon, UndoIcon } from './MarkupIcons';
import {
  addStroke,
  clearStrokes,
  emptyHistory,
  extendStroke,
  inkColors,
  inkSizes,
  isVisibleStroke,
  paintStrokes,
  redo,
  undo,
  type MarkupHistory,
  type MarkupTool,
  type Point,
  type Stroke,
} from './strokes';
import './imageMarkup.css';

export interface ImageMarkupRequest {
  /** Image URL (a data URL for attachments). */
  source: string;
  name: string;
  mimeType: string;
  /** The thumbnail image on screen now; asked again on closing, since saving replaces it. */
  origin: () => HTMLImageElement | undefined;
  /** The most the saved picture may weigh, read when saving. */
  maxBytes: () => number;
  /** Takes the new picture. Not called when nothing was drawn. */
  onSave: (result: FlattenedImage) => Promise<void>;
  /** The picture could not be saved; the editor stays open and shows the returned message. */
  onTooLarge: () => string;
  /** Closing has begun: the place to move focus. */
  onClose: (saved: boolean) => void;
}

/** Picked once, kept until the app closes. */
const [tool, setTool] = createSignal<MarkupTool>('pen');
const [color, setColor] = createSignal(inkColors[0].value);
const [size, setSize] = createSignal(inkSizes[1]);

/** Tiny images are enlarged until their longer side reaches this many pixels, at most `largestEnlargement` times. */
const comfortableSide = 480;
const largestEnlargement = 3;

const commandKey = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl';

/** Opens the editor; the returned function removes it at once (its owner is gone). */
export function openImageMarkup(request: ImageMarkupRequest): () => void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  let dispose: (() => void) | undefined;
  const remove = () => {
    dispose?.();
    dispose = undefined;
    host.remove();
  };
  dispose = render(
    () => (
      <ImageMarkup
        request={request}
        onGone={remove}
      />
    ),
    host,
  );
  return remove;
}

/** Enter closes the editor and focus moves on; while it is still held, its repeats must not press anything else. */
function ignoreHeldEnter(): void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat && event.key === 'Enter') {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    stop();
  };
  const stop = () => {
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', stop, true);
  };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', stop, true);
}

interface Fit {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Screen pixels per image pixel. */
  scale: number;
}

interface ToolButtonProps {
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: JSX.Element;
}

function ToolButton(props: ToolButtonProps): JSX.Element {
  return (
    <button
      type="button"
      class="icon-button image-markup-tool"
      classList={{ active: props.active }}
      aria-label={props.label}
      aria-pressed={props.active}
      disabled={props.disabled}
      ref={element => {
        pressable(element);
        tooltip(element, props.shortcut ? `${props.label} (${props.shortcut})` : props.label, { placement: 'top-start' });
      }}
      onClick={() => props.onClick()}
    >
      {props.children}
    </button>
  );
}

function ImageMarkup(props: { request: ImageMarkupRequest; onGone: () => void }): JSX.Element {
  const request = props.request;
  let overlay!: HTMLDivElement;
  let scrim!: HTMLDivElement;
  let stage!: HTMLDivElement;
  let frame!: HTMLDivElement;
  let image!: HTMLImageElement;
  let finishedCanvas!: HTMLCanvasElement;
  let liveCanvas!: HTMLCanvasElement;
  let bar!: HTMLDivElement;
  let discardButton: HTMLButtonElement | undefined;

  const [history, setHistory] = createSignal<MarkupHistory>(emptyHistory);
  const [fit, setFit] = createSignal<Fit>();
  const [asking, setAsking] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [broken, setBroken] = createSignal(false);
  const [error, setError] = createSignal<string>();
  let closing = false;

  const app = document.getElementById('root');
  const progress = new Spring(0, 'sheet', 1);
  let hiddenOrigin: HTMLImageElement | undefined;
  /** Where the thumbnail is relative to the fitted image; undefined = scale and fade in place instead. */
  let travel: { x: number; y: number; scale: number } | undefined;

  /* ---------- Fit and motion ---------- */

  const measureFit = (): Fit | undefined => {
    const { naturalWidth, naturalHeight } = image;
    if (!naturalWidth || !naturalHeight) {
      return undefined;
    }
    const enlargement = Math.max(1, Math.min(largestEnlargement, comfortableSide / Math.max(naturalWidth, naturalHeight)));
    const scale = Math.min(stage.clientWidth / naturalWidth, stage.clientHeight / naturalHeight, enlargement);
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    return {
      left: Math.round((stage.clientWidth - width) / 2),
      top: Math.round((stage.clientHeight - height) / 2),
      width,
      height,
      scale: width / naturalWidth,
    };
  };

  const measureTravel = () => {
    const place = fit();
    const origin = request.origin();
    if (!place || !origin?.isConnected || prefersReducedMotion()) {
      return undefined;
    }
    const from = origin.getBoundingClientRect();
    const area = stage.getBoundingClientRect();
    if (!from.width || !from.height) {
      return undefined;
    }
    return {
      x: from.left + from.width / 2 - (area.left + place.left + place.width / 2),
      y: from.top + from.height / 2 - (area.top + place.top + place.height / 2),
      scale: from.height / place.height,
    };
  };

  const hideOrigin = () => {
    showOrigin();
    hiddenOrigin = request.origin();
    if (hiddenOrigin) {
      hiddenOrigin.style.visibility = 'hidden';
    }
  };

  const showOrigin = () => {
    if (hiddenOrigin) {
      hiddenOrigin.style.visibility = '';
    }
    hiddenOrigin = undefined;
  };

  const paint = () => {
    const amount = progress.value;
    const visible = Math.max(0, Math.min(1, amount));
    const still = prefersReducedMotion() || amount === 1;
    scrim.style.opacity = String(visible);
    bar.style.opacity = String(visible);
    bar.style.transform = still ? '' : `translateY(${(1 - amount) * 12}px)`;
    if (travel) {
      const scale = travel.scale + (1 - travel.scale) * amount;
      frame.style.opacity = '1';
      frame.style.transform = still ? '' : `translate(${travel.x * (1 - amount)}px, ${travel.y * (1 - amount)}px) scale(${scale})`;
    } else {
      frame.style.opacity = String(visible);
      frame.style.transform = still ? '' : `scale(${0.96 + 0.04 * amount})`;
    }
  };

  progress.onChange(paint);
  progress.onRest(value => {
    if (value === 0 && closing) {
      props.onGone();
    }
  });

  /** Fits the image to the room there is, and gives the canvases one pixel per screen pixel. */
  const place = () => {
    const next = measureFit();
    if (!next) {
      return;
    }
    const density = window.devicePixelRatio || 1;
    for (const canvas of [finishedCanvas, liveCanvas]) {
      canvas.width = Math.round(next.width * density);
      canvas.height = Math.round(next.height * density);
    }
    frame.style.left = `${next.left}px`;
    frame.style.top = `${next.top}px`;
    frame.style.width = `${next.width}px`;
    frame.style.height = `${next.height}px`;
    setFit(next);
    paintLive();
  };

  const canvasScale = () => finishedCanvas.width / image.naturalWidth;

  const onImageLoad = () => {
    place();
    travel = measureTravel();
    if (travel) {
      hideOrigin();
    }
    paint();
    progress.set(1, prefersReducedMotion() ? 'control' : 'sheet');
  };

  createEffect(() => {
    const strokes = history().strokes;
    if (fit()) {
      paintStrokes(finishedCanvas, strokes, canvasScale());
    }
  });

  /* ---------- Drawing ---------- */

  let live: Stroke | undefined;
  let livePointer: number | undefined;
  let liveFrame = 0;

  const paintLive = () => {
    cancelAnimationFrame(liveFrame);
    liveFrame = 0;
    if (image.naturalWidth) {
      paintStrokes(liveCanvas, live ? [live] : [], canvasScale());
    }
  };

  const imagePoint = (event: PointerEvent, area: DOMRect): Point => ({
    x: ((event.clientX - area.left) / area.width) * image.naturalWidth,
    y: ((event.clientY - area.top) / area.height) * image.naturalHeight,
  });

  const locked = () => closing || saving() || asking();

  const onPointerDown = (event: PointerEvent) => {
    const placed = fit();
    if (!placed || live || locked() || event.button !== 0) {
      return;
    }
    event.preventDefault();
    setError(undefined);
    livePointer = event.pointerId;
    live = {
      tool: tool(),
      color: color(),
      width: size().screenWidth / placed.scale,
      points: [imagePoint(event, frame.getBoundingClientRect())],
    };
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // Not an active pointer (synthetic events).
    }
    paintLive();
  };

  const onPointerMove = (event: PointerEvent) => {
    const placed = fit();
    if (!live || !placed || event.pointerId !== livePointer) {
      return;
    }
    const area = frame.getBoundingClientRect();
    const samples = event.getCoalescedEvents?.() ?? [];
    for (const sample of samples.length ? samples : [event]) {
      extendStroke(live, imagePoint(sample, area), 1 / placed.scale);
    }
    if (!liveFrame) {
      liveFrame = requestAnimationFrame(paintLive);
    }
  };

  const endStroke = (keep: boolean) => {
    const stroke = live;
    live = undefined;
    livePointer = undefined;
    // The finished canvas takes the stroke over in the same frame, so it never blinks.
    if (stroke && keep && isVisibleStroke(stroke, image.naturalWidth, image.naturalHeight)) {
      setHistory(addStroke(history(), stroke));
    }
    paintLive();
  };

  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerId === livePointer) {
      onPointerMove(event);
      endStroke(true);
    }
  };

  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId === livePointer) {
      endStroke(false);
    }
  };

  /* ---------- Finishing ---------- */

  const edit = (change: (history: MarkupHistory) => MarkupHistory) => {
    if (!live && !locked()) {
      setHistory(change(history()));
    }
  };

  const close = (saved: boolean) => {
    if (closing) {
      return;
    }
    closing = true;
    overlay.style.pointerEvents = 'none';
    app?.removeAttribute('inert');
    travel = measureTravel();
    if (travel) {
      hideOrigin();
    }
    request.onClose(saved);
    progress.set(0, prefersReducedMotion() ? 'control' : 'sheet');
    if (progress.value === 0) {
      props.onGone();
    }
  };

  const cancel = () => {
    if (closing || saving()) {
      return;
    }
    endStroke(false);
    if (history().strokes.length) {
      setAsking(true);
    } else {
      close(false);
    }
  };

  const keepDrawing = () => {
    setAsking(false);
    overlay.focus({ preventScroll: true });
  };

  const done = async () => {
    if (live || locked()) {
      return;
    }
    const strokes = history().strokes;
    if (!strokes.length) {
      close(false);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const result = await flattenImage({
        image,
        strokes,
        name: request.name,
        mimeType: request.mimeType,
        maxBytes: request.maxBytes(),
      });
      if (result) {
        await request.onSave(result);
        close(true);
      } else {
        setError(request.onTooLarge());
      }
    } catch {
      setError('Could not save the drawing. Try again.');
    } finally {
      setSaving(false);
    }
  };

  createEffect(on(asking, open => {
    if (open) {
      queueMicrotask(() => discardButton?.focus({ preventScroll: true }));
    }
  }, { defer: true }));

  /* ---------- Keys ---------- */

  const onKey = (event: KeyboardEvent) => {
    if (closing) {
      return;
    }
    // Nothing typed here may reach the app's own shortcuts; focused buttons still get Enter and Space natively.
    event.stopImmediatePropagation();
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (key === 'escape') {
      event.preventDefault();
      if (asking()) {
        keepDrawing();
      } else {
        cancel();
      }
    } else if (command && (key === 'z' || key === 'y')) {
      event.preventDefault();
      edit(key === 'y' || event.shiftKey ? redo : undo);
    } else if (key === 'enter') {
      const button = document.activeElement instanceof HTMLButtonElement && overlay.contains(document.activeElement);
      if (event.repeat) {
        event.preventDefault();
      } else if (command || !button) {
        event.preventDefault();
        ignoreHeldEnter();
        void done();
      } else {
        ignoreHeldEnter();
      }
    }
  };

  onMount(() => {
    window.addEventListener('keydown', onKey, true);
    app?.setAttribute('inert', '');
    overlay.focus({ preventScroll: true });
    const observer = new ResizeObserver(() => {
      if (!closing) {
        place();
      }
    });
    observer.observe(stage);
    onCleanup(() => observer.disconnect());

    // iOS ignores touch-action for pinches and would take the pointer away mid-stroke.
    const blockNative = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
      }
    };
    overlay.addEventListener('touchmove', blockNative, { passive: false });
    overlay.addEventListener('gesturestart', blockNative, { passive: false });
  });

  onCleanup(() => {
    window.removeEventListener('keydown', onKey, true);
    cancelAnimationFrame(liveFrame);
    progress.stop();
    showOrigin();
    if (!closing) {
      app?.removeAttribute('inert');
    }
  });

  const tools: { id: MarkupTool; label: string; icon: () => JSX.Element }[] = [
    { id: 'pen', label: 'Pen', icon: () => <Icon name="edit" /> },
    { id: 'arrow', label: 'Arrow', icon: () => <ArrowIcon /> },
    { id: 'rectangle', label: 'Rectangle', icon: () => <RectangleIcon /> },
  ];

  /** Files dropped on the editor belong to nothing here; unhandled, the window would open them. */
  const ignoreDrop = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      class="image-markup"
      role="dialog"
      aria-modal="true"
      aria-label={`Draw on ${request.name}`}
      tabindex="-1"
      ref={overlay}
      on:dragover={ignoreDrop}
      on:drop={ignoreDrop}
      onContextMenu={event => event.preventDefault()}
    >
      <div
        class="image-markup-scrim"
        ref={scrim}
      />
      <div
        class="image-markup-stage"
        ref={stage}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <div
          class="image-markup-frame"
          ref={frame}
          style={{ opacity: 0 }}
        >
          <img
            ref={image}
            src={request.source}
            alt={request.name}
            decoding="sync"
            draggable={false}
            onLoad={onImageLoad}
            onError={() => {
              setBroken(true);
              progress.set(1, 'control');
            }}
          />
          <canvas ref={finishedCanvas} />
          <canvas ref={liveCanvas} />
        </div>
        <Show when={broken()}>
          <div class="image-markup-message">This image could not be opened.</div>
        </Show>
      </div>
      <div
        class="image-markup-bar"
        ref={bar}
        // Mouse clicks leave focus on the overlay, so Enter still means Done after picking a colour.
        onMouseDown={event => event.preventDefault()}
      >
        <Show when={error()}>
          <div
            class="image-markup-error"
            role="alert"
          >
            {error()}
          </div>
        </Show>
        <div
          class="image-markup-controls"
          inert={asking()}
        >
          <div
            class="image-markup-group"
            role="group"
            aria-label="Tool"
          >
            <For each={tools}>
              {entry => (
                <ToolButton
                  label={entry.label}
                  active={tool() === entry.id}
                  onClick={() => setTool(entry.id)}
                >
                  {entry.icon()}
                </ToolButton>
              )}
            </For>
          </div>
          <div
            class="image-markup-group image-markup-colors"
            role="group"
            aria-label="Colour"
          >
            <For each={inkColors}>
              {ink => (
                <ToolButton
                  label={ink.name}
                  active={color() === ink.value}
                  onClick={() => setColor(ink.value)}
                >
                  <span
                    class="image-markup-swatch"
                    style={{ background: ink.value }}
                  />
                </ToolButton>
              )}
            </For>
          </div>
          <div
            class="image-markup-group image-markup-sizes"
            role="group"
            aria-label="Line size"
          >
            <For each={inkSizes}>
              {(entry, index) => (
                <ToolButton
                  label={entry.name}
                  active={size() === entry}
                  onClick={() => setSize(entry)}
                >
                  <LineSizeIcon width={1.33333 + index() * 1.6} />
                </ToolButton>
              )}
            </For>
          </div>
          <div
            class="image-markup-group image-markup-history"
            role="group"
            aria-label="History"
          >
            <ToolButton
              label="Undo"
              shortcut={`${commandKey}+Z`}
              disabled={!history().past.length}
              onClick={() => edit(undo)}
            >
              <UndoIcon />
            </ToolButton>
            <ToolButton
              label="Redo"
              shortcut={`${commandKey}+Shift+Z`}
              disabled={!history().future.length}
              onClick={() => edit(redo)}
            >
              <RedoIcon />
            </ToolButton>
            <ToolButton
              label="Clear"
              disabled={!history().strokes.length}
              onClick={() => edit(clearStrokes)}
            >
              <Icon name="trash" />
            </ToolButton>
          </div>
          <div class="image-markup-group image-markup-finish">
            <Button
              variant="secondary"
              onClick={cancel}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={saving() || broken()}
              onClick={() => void done()}
            >
              Done
            </Button>
          </div>
        </div>
        <Presence
          when={asking()}
          from={1}
          enter="control"
        >
          <div
            class="image-markup-ask"
            role="alertdialog"
            aria-label="Discard drawing?"
          >
            <span>Discard drawing?</span>
            <div class="image-markup-group image-markup-finish">
              <Button
                variant="secondary"
                onClick={keepDrawing}
              >
                Keep drawing
              </Button>
              <Button
                variant="primary"
                ref={element => {
                  discardButton = element;
                }}
                onClick={() => close(false)}
              >
                Discard
              </Button>
            </div>
          </div>
        </Presence>
      </div>
    </div>
  );
}
