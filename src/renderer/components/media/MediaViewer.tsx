/**
 * openMediaViewer({ items, index, origin }) shows one image of a group full size over the whole app.
 *
 * One shared overlay, mounted lazily on the body (theme variables live on the root element, so it is themed).
 * The image scales up out of its thumbnail (shared-element FLIP on the Sheet spring) while a dark scrim fades in;
 * closing (Esc, a click anywhere) returns it into the thumbnail it came from, which stays hidden while the image
 * is lifted out of it. Left / Right step through the group by crossfade. Interruptible: every motion is a spring
 * retargeted from where it is. Reduced motion: the image and scrim crossfade, nothing travels.
 *
 * Images without a thumbnail on screen (the "+K" ones of a strip) open and close with a soft scale and fade.
 *
 * Zoom: pinch (touch, or a trackpad's ctrl+wheel) zooms around the fingers up to 5x; one finger pans while zoomed.
 * Letting go below 1x or past the edges springs back. While zoomed a tap zooms back out instead of closing.
 */
import { createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { prefersReducedMotion, Spring } from '../../motion';
import { aspectOf, thumbSource, type MediaItem } from './media';
import './media.css';

export interface MediaViewerRequest {
  items: MediaItem[];
  index: number;
  /** Who sent the images, shown muted after the name ("Researcher"). */
  sender?: string | ((media: MediaItem) => string | undefined);
  /** The element showing image `index` now (a thumbnail or an expanded image), if any. */
  origin: (index: number) => HTMLElement | undefined;
}

const [request, setRequest] = createSignal<MediaViewerRequest>();
let hostMounted = false;

export function openMediaViewer(next: MediaViewerRequest): void {
  if (!next.items.length) {
    return;
  }
  if (!hostMounted) {
    hostMounted = true;
    const host = document.createElement('div');
    host.className = 'media-viewer-host';
    document.body.appendChild(host);
    render(() => <ViewerHost />, host);
  }
  setRequest({
    ...next,
    index: Math.max(0, Math.min(next.items.length - 1, next.index)),
  });
}

export function isMediaViewerOpen(): boolean {
  return request() !== undefined;
}

function ViewerHost(): JSX.Element {
  return (
    <Show
      when={request()}
      keyed
    >
      {current => (
        <Viewer
          request={current}
          onGone={() => {
            if (request() === current) {
              setRequest(undefined);
            }
          }}
        />
      )}
    </Show>
  );
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Offset {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
}

interface ViewerLayer {
  id: number;
  index: number;
}

interface LayerState {
  element: HTMLDivElement;
  fade: Spring;
  fit: Rect;
  /** Where its thumbnail is, relative to the fitted rect; undefined = no travel (scale and fade instead). */
  from: Offset | undefined;
}

/** Room kept free around the image: sides, top, and the caption underneath. */
const sideMargin = 48;
const topMargin = 40;
const bottomMargin = 64;

let nextLayerId = 1;

/** Zoom limits: below 1x only while pinching (it springs back), never past maxZoom. */
const maxZoom = 5;
const minPinchZoom = 0.6;
/** A pointer that travels less than this (px) is a tap. */
const tapSlop = 8;

interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

interface Pointer {
  startX: number;
  startY: number;
  x: number;
  y: number;
}

function Viewer(props: { request: MediaViewerRequest; onGone: () => void }): JSX.Element {
  let overlay!: HTMLDivElement;
  let scrim!: HTMLDivElement;
  let caption!: HTMLDivElement;
  const items = props.request.items;
  const [index, setIndex] = createSignal(props.request.index);
  const [closing, setClosing] = createSignal(false);
  const [layers, setLayers] = createSignal<ViewerLayer[]>([{ id: nextLayerId++, index: props.request.index }]);
  const progress = new Spring(0, 'sheet', 1);
  const states = new Map<number, LayerState>();
  let activeLayerId = layers()[0].id;
  let hiddenOrigin: HTMLElement | undefined;
  const previousFocus = document.activeElement as HTMLElement | null;

  const senderOf = (media: MediaItem) => {
    const sender = props.request.sender;
    return typeof sender === 'function' ? sender(media) : sender;
  };

  const originImage = (origin: HTMLElement | undefined) => {
    if (!origin) {
      return null;
    }
    return origin instanceof HTMLImageElement ? origin : origin.querySelector('img');
  };

  const fitFor = (itemIndex: number, image?: HTMLImageElement | null): Rect => {
    const media = items[itemIndex];
    const aspect = aspectOf(media, image ?? originImage(props.request.origin(itemIndex)));
    const maxWidth = Math.max(80, window.innerWidth - sideMargin * 2);
    const maxHeight = Math.max(80, window.innerHeight - topMargin - bottomMargin);
    let width = maxWidth;
    let height = width / aspect;
    if (height > maxHeight) {
      height = maxHeight;
      width = height * aspect;
    }
    // Never blow a small original up past its real size.
    if (media.width && media.height && width > media.width) {
      width = media.width;
      height = media.height;
    }
    return {
      left: Math.round((window.innerWidth - width) / 2),
      top: Math.round(topMargin + (window.innerHeight - topMargin - bottomMargin - height) / 2),
      width: Math.round(width),
      height: Math.round(height),
    };
  };

  const measureFrom = (itemIndex: number, fit: Rect): Offset | undefined => {
    if (prefersReducedMotion()) {
      return undefined;
    }
    const origin = props.request.origin(itemIndex);
    if (!origin || !origin.isConnected) {
      return undefined;
    }
    const rect = origin.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return undefined;
    }
    return {
      x: rect.left - fit.left,
      y: rect.top - fit.top,
      scaleX: rect.width / fit.width,
      scaleY: rect.height / fit.height,
    };
  };

  const hideOrigin = (itemIndex: number) => {
    restoreOrigin();
    const origin = props.request.origin(itemIndex);
    if (origin) {
      origin.style.visibility = 'hidden';
      hiddenOrigin = origin;
    }
  };

  const restoreOrigin = () => {
    if (hiddenOrigin) {
      hiddenOrigin.style.visibility = '';
      hiddenOrigin = undefined;
    }
  };

  const placeLayer = (state: LayerState) => {
    state.element.style.left = `${state.fit.left}px`;
    state.element.style.top = `${state.fit.top}px`;
    state.element.style.width = `${state.fit.width}px`;
    state.element.style.height = `${state.fit.height}px`;
  };

  const paintLayer = (state: LayerState) => {
    const amount = progress.value;
    const rest = 1 - amount;
    const fade = Math.max(0, Math.min(1, state.fade.value));
    const element = state.element;
    if (state.from) {
      const from = state.from;
      const scaleX = from.scaleX + (1 - from.scaleX) * amount;
      const scaleY = from.scaleY + (1 - from.scaleY) * amount;
      const moved = Math.abs(rest) > 0.0005;
      element.style.transformOrigin = 'top left';
      element.style.transform = moved ? `translate(${from.x * rest}px, ${from.y * rest}px) scale(${scaleX}, ${scaleY})` : '';
      element.style.borderRadius = moved ? `calc(var(--radius-small) / ${Math.max(0.02, scaleX)}) / calc(var(--radius-small) / ${Math.max(0.02, scaleY)})` : '';
      element.style.opacity = String(fade);
      return;
    }
    const reduced = prefersReducedMotion();
    const scale = reduced ? 1 : 0.96 + 0.04 * amount;
    element.style.transformOrigin = 'center';
    element.style.transform = scale === 1 ? '' : `scale(${scale})`;
    element.style.borderRadius = '';
    element.style.opacity = String(fade * Math.max(0, Math.min(1, amount)));
  };

  const paint = () => {
    const amount = Math.max(0, Math.min(1, progress.value));
    scrim.style.opacity = String(amount);
    caption.style.opacity = String(amount * amount);
    for (const state of states.values()) {
      paintLayer(state);
    }
  };

  const removeLayer = (id: number) => {
    const state = states.get(id);
    state?.fade.stop();
    states.delete(id);
    setLayers(layers().filter(layer => layer.id !== id));
  };

  /* Zoom and pan of the active image (a transform on its inner wrapper, so the open/close FLIP is untouched). */

  let zoom: ZoomState = { scale: 1, x: 0, y: 0 };
  let settleFrom: ZoomState = zoom;
  let settleTo: ZoomState = zoom;
  const settle = new Spring(1, 'sheet', 1);
  const pointers = new Map<number, Pointer>();
  let pinchStart: { distance: number; zoom: ZoomState; anchorX: number; anchorY: number } | undefined;
  let panStart: { x: number; y: number; zoom: ZoomState } | undefined;
  /** The current gesture moved or pinched, so its click must not close the viewer. */
  let gestured = false;

  const zoomTarget = () => states.get(activeLayerId)?.element.querySelector<HTMLDivElement>('.media-viewer-zoom');

  const applyZoom = (next: ZoomState) => {
    zoom = next;
    const target = zoomTarget();
    const layer = states.get(activeLayerId)?.element;
    if (!target || !layer) {
      return;
    }
    const identity = Math.abs(next.scale - 1) < 0.001 && Math.abs(next.x) < 0.5 && Math.abs(next.y) < 0.5;
    target.style.transform = identity ? '' : `translate(${next.x}px, ${next.y}px) scale(${next.scale})`;
    layer.classList.toggle('zoomed', !identity);
  };

  settle.onChange(value => {
    applyZoom({
      scale: settleFrom.scale + (settleTo.scale - settleFrom.scale) * value,
      x: settleFrom.x + (settleTo.x - settleFrom.x) * value,
      y: settleFrom.y + (settleTo.y - settleFrom.y) * value,
    });
  });

  /** The nearest allowed state: 1x..maxZoom, and the image never pulled further than its own edges. */
  const clampZoom = (next: ZoomState): ZoomState => {
    const fit = states.get(activeLayerId)?.fit;
    const scale = Math.max(1, Math.min(maxZoom, next.scale));
    if (!fit) {
      return { scale, x: 0, y: 0 };
    }
    // Pan until an edge of the zoomed image meets the screen's edge; a side smaller than the screen stays centred.
    const boundX = Math.max(0, (fit.width * scale - window.innerWidth) / 2);
    const boundY = Math.max(0, (fit.height * scale - window.innerHeight) / 2);
    return {
      scale,
      x: Math.max(-boundX, Math.min(boundX, next.x)),
      y: Math.max(-boundY, Math.min(boundY, next.y)),
    };
  };

  const springZoomTo = (next: ZoomState) => {
    settleFrom = zoom;
    settleTo = next;
    if (prefersReducedMotion()) {
      settle.jump(1);
      applyZoom(next);
      return;
    }
    settle.jump(0);
    settle.set(1, 'sheet');
  };

  const resetZoomNow = () => {
    settle.stop();
    pointers.clear();
    pinchStart = undefined;
    panStart = undefined;
    applyZoom({ scale: 1, x: 0, y: 0 });
  };

  /** Keeps the image point under screen point (px, py) there while the scale changes. Points are from the fit's centre. */
  const zoomAround = (base: ZoomState, scale: number, anchorX: number, anchorY: number, toX: number, toY: number): ZoomState => {
    const imageX = (anchorX - base.x) / base.scale;
    const imageY = (anchorY - base.y) / base.scale;
    return { scale, x: toX - imageX * scale, y: toY - imageY * scale };
  };

  const fromCentre = (clientX: number, clientY: number) => {
    const fit = states.get(activeLayerId)?.fit;
    if (!fit) {
      return { x: 0, y: 0 };
    }
    return { x: clientX - (fit.left + fit.width / 2), y: clientY - (fit.top + fit.height / 2) };
  };

  const beginGesture = () => {
    settle.stop();
    const list = [...pointers.values()];
    pinchStart = undefined;
    panStart = undefined;
    if (list.length >= 2) {
      const [first, second] = list;
      const mid = fromCentre((first.x + second.x) / 2, (first.y + second.y) / 2);
      pinchStart = {
        distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        zoom,
        anchorX: mid.x,
        anchorY: mid.y,
      };
    } else if (list.length === 1 && zoom.scale > 1.001) {
      panStart = { x: list[0].x, y: list[0].y, zoom };
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (closing() || (event.pointerType === 'mouse' && event.button !== 0)) {
      return;
    }
    if (pointers.size === 0) {
      gestured = false;
    }
    pointers.set(event.pointerId, { startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY });
    beginGesture();
    try {
      overlay.setPointerCapture(event.pointerId);
    } catch {
      // Not an active pointer (synthetic events); touch is captured implicitly anyway.
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer || closing()) {
      return;
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) > tapSlop) {
      gestured = true;
    }
    if (pinchStart) {
      gestured = true;
      const [first, second] = [...pointers.values()];
      const distance = Math.hypot(second.x - first.x, second.y - first.y);
      const scale = Math.max(minPinchZoom, Math.min(maxZoom * 1.15, pinchStart.zoom.scale * (distance / pinchStart.distance)));
      const mid = fromCentre((first.x + second.x) / 2, (first.y + second.y) / 2);
      applyZoom(zoomAround(pinchStart.zoom, scale, pinchStart.anchorX, pinchStart.anchorY, mid.x, mid.y));
    } else if (panStart) {
      applyZoom({ scale: panStart.zoom.scale, x: panStart.zoom.x + pointer.x - panStart.x, y: panStart.zoom.y + pointer.y - panStart.y });
    }
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) {
      return;
    }
    if (pointers.size) {
      beginGesture();
      return;
    }
    pinchStart = undefined;
    panStart = undefined;
    const clamped = clampZoom(zoom);
    if (clamped.scale !== zoom.scale || clamped.x !== zoom.x || clamped.y !== zoom.y) {
      springZoomTo(clamped);
    }
  };

  const onClick = () => {
    if (gestured) {
      gestured = false;
      return;
    }
    if (zoom.scale > 1.001) {
      springZoomTo({ scale: 1, x: 0, y: 0 });
      return;
    }
    close();
  };

  const onDoubleClick = (event: MouseEvent) => {
    // Desktop: the first click of a double-click has already closed at 1x; this only zooms back out.
    if (zoom.scale > 1.001) {
      event.preventDefault();
      springZoomTo({ scale: 1, x: 0, y: 0 });
    }
  };

  const onWheel = (event: WheelEvent) => {
    // Trackpad pinch arrives as ctrl+wheel; a plain wheel keeps its old meaning (nothing).
    if (!event.ctrlKey || closing()) {
      return;
    }
    event.preventDefault();
    settle.stop();
    const point = fromCentre(event.clientX, event.clientY);
    const scale = Math.max(1, Math.min(maxZoom, zoom.scale * Math.exp(-event.deltaY * 0.01)));
    applyZoom(clampZoom(zoomAround(zoom, scale, point.x, point.y, point.x, point.y)));
  };

  const step = (delta: number) => {
    if (closing()) {
      return;
    }
    resetZoomNow();
    const next = Math.max(0, Math.min(items.length - 1, index() + delta));
    if (next === index()) {
      return;
    }
    const previous = states.get(activeLayerId);
    previous?.fade.set(0, 'exit');
    const id = nextLayerId++;
    activeLayerId = id;
    hideOrigin(next);
    setIndex(next);
    setLayers([...layers(), { id, index: next }]);
  };

  const close = () => {
    if (closing()) {
      return;
    }
    setClosing(true);
    overlay.style.pointerEvents = 'none';
    pointers.clear();
    if (zoom.scale !== 1 || zoom.x !== 0 || zoom.y !== 0) {
      springZoomTo({ scale: 1, x: 0, y: 0 });
    }
    const state = states.get(activeLayerId);
    if (state) {
      // At rest (amount 1) the offset has no effect, so re-aiming at the current thumbnail never jumps.
      const from = measureFrom(index(), state.fit);
      if (from || progress.value >= 0.999) {
        state.from = from;
      }
    }
    for (const [id, other] of states) {
      if (id !== activeLayerId) {
        other.fade.set(0, 'exit');
      }
    }
    progress.set(0, prefersReducedMotion() ? 'control' : 'sheet');
  };

  progress.onChange(paint);
  progress.onRest(value => {
    if (value === 0 && closing()) {
      restoreOrigin();
      previousFocus?.focus?.({ preventScroll: true });
      props.onGone();
    }
  });

  const onKey = (event: KeyboardEvent) => {
    if (closing()) {
      return;
    }
    if (event.key === 'Escape') {
      close();
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      step(1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      step(-1);
    } else {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onResize = () => {
    for (const [id, state] of states) {
      const layer = layers().find(entry => entry.id === id);
      if (!layer) {
        continue;
      }
      state.fit = fitFor(layer.index, state.element.querySelector<HTMLImageElement>('.media-viewer-full'));
      placeLayer(state);
    }
    paint();
  };

  onMount(() => {
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    hideOrigin(props.request.index);
    overlay.focus({ preventScroll: true });
    progress.set(1, prefersReducedMotion() ? 'control' : 'sheet');
  });

  onCleanup(() => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    progress.stop();
    settle.stop();
    for (const state of states.values()) {
      state.fade.stop();
    }
    restoreOrigin();
  });

  const registerLayer = (layer: ViewerLayer, element: HTMLDivElement) => {
    const first = layer.id === layers()[0].id && states.size === 0;
    const fit = fitFor(layer.index);
    const fade = new Spring(first ? 1 : 0, 'control', 1);
    const state: LayerState = {
      element,
      fade,
      fit,
      from: first ? measureFrom(layer.index, fit) : undefined,
    };
    states.set(layer.id, state);
    fade.onChange(() => paintLayer(state));
    fade.onRest(value => {
      if (value === 0 && layer.id !== activeLayerId) {
        removeLayer(layer.id);
      }
    });
    placeLayer(state);
    paintLayer(state);
    if (!first) {
      fade.set(1, 'control');
    }
  };

  const current = () => items[index()];

  return (
    <div
      class="media-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={current().name}
      tabindex="-1"
      ref={element => {
        overlay = element;
        element.addEventListener('wheel', onWheel, { passive: false });
        // iOS Safari ignores touch-action for pinches: it starts its own page zoom and cancels our pointers.
        // Blocking the native touch moves and gesture events keeps the pointer stream ours. Taps still click.
        const blockNative = (event: Event) => {
          if (event.cancelable) {
            event.preventDefault();
          }
        };
        const blockMultiTouchStart = (event: TouchEvent) => {
          if (event.touches.length > 1 && event.cancelable) {
            event.preventDefault();
          }
        };
        element.addEventListener('touchstart', blockMultiTouchStart, { passive: false });
        element.addEventListener('touchmove', blockNative, { passive: false });
        for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
          element.addEventListener(type, blockNative, { passive: false });
        }
        onCleanup(() => {
          element.removeEventListener('wheel', onWheel);
          element.removeEventListener('touchstart', blockMultiTouchStart);
          element.removeEventListener('touchmove', blockNative);
          for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
            element.removeEventListener(type, blockNative);
          }
        });
      }}
      onClick={onClick}
      onDblClick={onDoubleClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      <div
        class="media-viewer-scrim"
        ref={scrim}
      />
      <For each={layers()}>
        {layer => {
          const media = items[layer.index];
          return (
            <div
              class="media-viewer-image"
              ref={element => registerLayer(layer, element)}
            >
              <div class="media-viewer-zoom">
                <img
                  src={thumbSource(media)}
                  alt=""
                  draggable={false}
                />
                <img
                  class="media-viewer-full"
                  src={media.file}
                  alt={media.name}
                  draggable={false}
                  onLoad={event => {
                    const state = states.get(layer.id);
                    if (!state || closing()) {
                      return;
                    }
                    const fit = fitFor(layer.index, event.currentTarget);
                    if (fit.width !== state.fit.width || fit.height !== state.fit.height) {
                      state.fit = fit;
                      placeLayer(state);
                      paintLayer(state);
                    }
                  }}
                />
              </div>
            </div>
          );
        }}
      </For>
      <div
        class="media-viewer-caption"
        ref={caption}
      >
        <span class="media-viewer-name">{current().name}</span>
        <Show when={senderOf(current())}>
          {sender => <span class="media-viewer-sender">{sender()}</span>}
        </Show>
        <Show when={items.length > 1}>
          <span class="media-viewer-count">{`${index() + 1} of ${items.length}`}</span>
        </Show>
      </div>
    </div>
  );
}
