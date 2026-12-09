/**
 * The expanded browser's page area on a remote host (the phone companion), where there is no native view to touch.
 * Shown by BrowserCard only when `browserApi().input` exists; the desktop never mounts it.
 *
 * - An input layer covers `.bc-page`. Points are mapped through the frame image as it is actually drawn
 *   (object-fit: cover, top center) into FRACTIONS of the page viewport (contract.ts BrowserUserInput).
 * - Tap: little movement and a short press sends `tap`, with a small fading dot where the finger landed so the tap
 *   reads at once while the next frame is on its way.
 * - Drag: one finger scrolls. Deltas are summed and sent at most ~30 times a second; the page follows the finger
 *   (finger up, content up). On release the measured velocity keeps scrolling and decays, like iOS momentum.
 *   A finger landing during momentum only stops it.
 * - Typing: a visually hidden textarea holds one sentinel character, so Backspace still fires on Android keyboards.
 *   insertText sends `text`, delete backward `key Backspace`, Enter `key Enter`; Tab and arrows go on keydown; IME
 *   composition is sent whole on compositionend. A `focus` answer of editable raises it, not editable lowers it.
 *   iOS will not raise the keyboard outside a user gesture (the answer arrives after the tap), and a home-screen app
 *   may even focus the field with no keyboard. So on iOS the answer never focuses: unless a tap already raised the
 *   keyboard, a "Tap to type" button appears over the page, and its tap (or the toolbar's keyboard button) blurs and
 *   refocuses inside the gesture. The textarea needs user-select: text or iOS will not focus it.
 */
import { createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { BrowserUserInput } from '@engine/browser/contract';
import { Spring, prefersReducedMotion } from '../../../motion';
import { browserApi } from './browserStore';

/** Kept in the textarea so a Backspace always has something to delete (Android fires nothing on an empty field). */
const sentinel = '​';
/** Finger travel (px) under which a press is still a tap. */
const tapSlop = 8;
/** Longer presses are not taps (no long-press menu to offer). */
const tapMaxMs = 500;
/** Scroll sends at most this often (~30/s). */
const scrollSendMs = 33;
/** Momentum: velocity decays with this time constant (ms), close to iOS's normal deceleration. */
const momentumTimeConstantMs = 325;
/** Momentum stops below this speed (px/ms) or after this long. */
const momentumMinSpeed = 0.02;
const momentumMaxMs = 2000;
/** Release velocity is measured over the last this many ms of the drag. */
const velocityWindowMs = 100;
const tapDotSize = 28;
/** iPhone and iPad (iPadOS reports itself as a Mac, but with touch). */
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export interface RemotePageControls {
  /** Raises or lowers the keyboard. Call from a click handler: iOS only opens it inside a user gesture. */
  toggleKeyboard(): void;
}

interface Point {
  x: number;
  y: number;
}

interface Sample {
  time: number;
  x: number;
  y: number;
}

/** Where the frame image is drawn inside the page area, in page-area pixels. */
interface DrawnFrame {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function RemotePage(props: {
  chatId: string;
  onControls?: (controls: RemotePageControls) => void;
  onKeyboardChange?: (open: boolean) => void;
}): JSX.Element {
  let layer: HTMLDivElement | undefined;
  let keyboard: HTMLTextAreaElement | undefined;
  const [keyboardOpen, setKeyboardOpen] = createSignal(false);

  const send = (input: BrowserUserInput) => {
    browserApi()?.input?.(props.chatId, input);
  };

  /* Geometry */

  /** The frame as drawn: cover-scaled, centred horizontally, pinned to the top. Falls back to the whole area. */
  const drawnFrame = (): DrawnFrame => {
    const area = layer?.getBoundingClientRect();
    const width = area?.width ?? 1;
    const height = area?.height ?? 1;
    const image = layer?.parentElement?.querySelector<HTMLImageElement>('img.bc-frame');
    if (!image || !image.naturalWidth || !image.naturalHeight) {
      return {
        left: 0,
        top: 0,
        width,
        height,
      };
    }
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const drawnWidth = image.naturalWidth * scale;
    const drawnHeight = image.naturalHeight * scale;
    return {
      left: (width - drawnWidth) / 2,
      top: 0,
      width: drawnWidth,
      height: drawnHeight,
    };
  };

  /** A point in the page area (client px) as fractions of the page viewport. */
  const toFraction = (clientX: number, clientY: number, frame: DrawnFrame): Point => {
    const area = layer!.getBoundingClientRect();
    const x = (clientX - area.left - frame.left) / frame.width;
    const y = (clientY - area.top - frame.top) / frame.height;
    return {
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
    };
  };

  /* Scrolling: deltas in page-area px are summed, then sent as fractions at most every scrollSendMs. */

  let pendingX = 0;
  let pendingY = 0;
  /** Where the wheel is applied (fractions), the finger's latest point. */
  let scrollAt: Point = { x: 0.5, y: 0.5 };
  let lastScrollSend = 0;
  let flushHandle = 0;

  const flushScroll = (now: number) => {
    flushHandle = 0;
    if (!pendingX && !pendingY) return;
    if (now - lastScrollSend < scrollSendMs) {
      flushHandle = requestAnimationFrame(flushScroll);
      return;
    }
    const frame = drawnFrame();
    lastScrollSend = now;
    send({
      type: 'scroll',
      x: scrollAt.x,
      y: scrollAt.y,
      // Finger up (negative px) scrolls the content up: a positive wheel delta.
      deltaX: -pendingX / frame.width,
      deltaY: -pendingY / frame.height,
    });
    pendingX = 0;
    pendingY = 0;
  };

  const queueScroll = (deltaX: number, deltaY: number) => {
    pendingX += deltaX;
    pendingY += deltaY;
    if (!flushHandle) flushHandle = requestAnimationFrame(flushScroll);
  };

  /* Momentum */

  let momentumHandle = 0;
  let momentumVelocity: Point = { x: 0, y: 0 };
  let momentumStarted = 0;
  let momentumLast = 0;

  const stopMomentum = (): boolean => {
    if (!momentumHandle) return false;
    cancelAnimationFrame(momentumHandle);
    momentumHandle = 0;
    return true;
  };

  const momentumStep = (now: number) => {
    const elapsed = Math.min(64, now - momentumLast);
    momentumLast = now;
    const decay = Math.exp(-elapsed / momentumTimeConstantMs);
    momentumVelocity = {
      x: momentumVelocity.x * decay,
      y: momentumVelocity.y * decay,
    };
    const speed = Math.hypot(momentumVelocity.x, momentumVelocity.y);
    if (speed < momentumMinSpeed || now - momentumStarted > momentumMaxMs) {
      momentumHandle = 0;
      return;
    }
    queueScroll(momentumVelocity.x * elapsed, momentumVelocity.y * elapsed);
    momentumHandle = requestAnimationFrame(momentumStep);
  };

  const startMomentum = (velocity: Point) => {
    stopMomentum();
    if (prefersReducedMotion() || Math.hypot(velocity.x, velocity.y) < momentumMinSpeed * 4) return;
    momentumVelocity = velocity;
    momentumStarted = performance.now();
    momentumLast = momentumStarted;
    momentumHandle = requestAnimationFrame(momentumStep);
  };

  /* Pointer gestures */

  let pointerId: number | undefined;
  let start: Sample | undefined;
  let last: Sample | undefined;
  let samples: Sample[] = [];
  let dragging = false;
  /** The press only caught a momentum scroll: it is not a tap. */
  let caught = false;

  const releaseVelocity = (): Point => {
    if (!last) return { x: 0, y: 0 };
    const recent = samples.filter(sample => last!.time - sample.time <= velocityWindowMs);
    const first = recent[0];
    if (!first || first === last || last.time - first.time < 8) return { x: 0, y: 0 };
    // A finger that paused before lifting has no fling left.
    if (performance.now() - last.time > 60) return { x: 0, y: 0 };
    const span = last.time - first.time;
    return {
      x: (last.x - first.x) / span,
      y: (last.y - first.y) / span,
    };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (pointerId !== undefined || !event.isPrimary || event.button > 0) return;
    // Keeps focus where it is (the hidden textarea stays focused while the user taps between page fields).
    event.preventDefault();
    pointerId = event.pointerId;
    setTypeHint(false);
    layer?.setPointerCapture(event.pointerId);
    caught = stopMomentum();
    start = {
      time: performance.now(),
      x: event.clientX,
      y: event.clientY,
    };
    last = start;
    samples = [start];
    dragging = false;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId || !start || !last) return;
    const now = performance.now();
    if (!dragging && Math.hypot(event.clientX - start.x, event.clientY - start.y) > tapSlop) {
      dragging = true;
      // The page follows from the finger's own start, so the slop is not lost.
      queueScroll(event.clientX - start.x, event.clientY - start.y);
    } else if (dragging) {
      queueScroll(event.clientX - last.x, event.clientY - last.y);
    }
    if (dragging) scrollAt = toFraction(event.clientX, event.clientY, drawnFrame());
    last = {
      time: now,
      x: event.clientX,
      y: event.clientY,
    };
    samples.push(last);
    if (samples.length > 20) samples = samples.slice(-10);
  };

  const finishPointer = (event: PointerEvent, cancelled: boolean) => {
    if (event.pointerId !== pointerId || !start) return;
    pointerId = undefined;
    if (layer?.hasPointerCapture(event.pointerId)) layer.releasePointerCapture(event.pointerId);
    const pressMs = performance.now() - start.time;
    if (dragging) {
      if (!cancelled) startMomentum(releaseVelocity());
    } else if (!cancelled && !caught && pressMs <= tapMaxMs) {
      const point = toFraction(start.x, start.y, drawnFrame());
      send({
        type: 'tap',
        x: point.x,
        y: point.y,
      });
      showTapDot(start.x, start.y);
    }
    start = undefined;
    last = undefined;
    samples = [];
    dragging = false;
  };

  /** Trackpads and mice (the companion in a desktop browser, previews). */
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    stopMomentum();
    const frame = drawnFrame();
    const lineScale = event.deltaMode === 1 ? 16 : 1;
    const point = toFraction(event.clientX, event.clientY, frame);
    send({
      type: 'scroll',
      x: point.x,
      y: point.y,
      deltaX: (event.deltaX * lineScale) / frame.width,
      deltaY: (event.deltaY * lineScale) / frame.height,
    });
  };

  /* Tap feedback: a soft dot that swells a little and fades in ~250 ms (Control spring, no bounce). */

  const showTapDot = (clientX: number, clientY: number) => {
    if (!layer) return;
    const area = layer.getBoundingClientRect();
    const dot = document.createElement('span');
    dot.className = 'bc-tap-dot';
    dot.style.left = `${clientX - area.left - tapDotSize / 2}px`;
    dot.style.top = `${clientY - area.top - tapDotSize / 2}px`;
    layer.appendChild(dot);
    const still = prefersReducedMotion();
    const fade = new Spring(0, 'control');
    const paint = (value: number) => {
      dot.style.opacity = String(0.9 * (1 - value));
      dot.style.transform = still ? '' : `scale(${0.6 + 0.4 * value})`;
    };
    paint(0);
    const stopChange = fade.onChange(paint);
    const stopRest = fade.onRest(() => {
      stopChange();
      stopRest();
      dot.remove();
    });
    fade.set(1);
  };

  /* Keyboard */

  /** iOS raises the keyboard only inside a user gesture, and the PC's "a field has focus" answer arrives after the tap. */
  const [typeHint, setTypeHint] = createSignal(false);

  /** The hint rises 8px and fades in (Control spring, no bounce). */
  const riseIn = (element: HTMLElement) => {
    if (prefersReducedMotion()) return;
    const rise = new Spring(0, 'control');
    const paint = (value: number) => {
      element.style.opacity = String(value);
      element.style.transform = `translateX(-50%) translateY(${(1 - value) * 8}px)`;
    };
    paint(0);
    const stopChange = rise.onChange(paint);
    const stopRest = rise.onRest(() => {
      stopChange();
      stopRest();
    });
    rise.set(1);
  };

  /** The textarea was focused inside a tap, so the keyboard is really up (iOS can focus it without one). */
  let raisedByTap = false;

  const reportKeyboard = (open: boolean) => {
    if (open) setTypeHint(false);
    else raisedByTap = false;
    if (keyboardOpen() === open) return;
    setKeyboardOpen(open);
    props.onKeyboardChange?.(open);
  };

  const resetKeyboard = () => {
    if (!keyboard) return;
    keyboard.value = sentinel;
    keyboard.setSelectionRange(sentinel.length, sentinel.length);
  };

  /** `fromGesture`: called inside a tap's click handler, where iOS will actually raise the keyboard. */
  const openKeyboard = (fromGesture = false) => {
    if (!keyboard) return;
    // iOS can leave the field focused with no keyboard; focusing it again does nothing, so start from blurred.
    if (fromGesture && document.activeElement === keyboard) keyboard.blur();
    keyboard.focus({ preventScroll: true });
    if (fromGesture) raisedByTap = document.activeElement === keyboard;
    resetKeyboard();
    // A window without system focus moves activeElement but fires no focus event: report it anyway.
    if (document.activeElement === keyboard) reportKeyboard(true);
  };

  const closeKeyboard = () => {
    keyboard?.blur();
    reportKeyboard(false);
  };

  let composing = false;

  const onBeforeInput = (event: InputEvent) => {
    if (composing || event.isComposing) return;
    switch (event.inputType) {
      case 'insertText':
        event.preventDefault();
        if (event.data) send({ type: 'text', text: event.data });
        break;
      case 'insertLineBreak':
      case 'insertParagraph':
        event.preventDefault();
        send({ type: 'key', key: 'Enter' });
        break;
      case 'deleteContentBackward':
      case 'deleteWordBackward':
        event.preventDefault();
        send({ type: 'key', key: 'Backspace' });
        break;
      case 'deleteContentForward':
        event.preventDefault();
        send({ type: 'key', key: 'Delete' });
        break;
    }
  };

  /** Whatever beforeinput could not stop (some Android keyboards): diff against the sentinel and send that. */
  const onInput = () => {
    if (!keyboard || composing) return;
    const value = keyboard.value;
    if (value === sentinel) return;
    if (!value.includes(sentinel)) {
      send({ type: 'key', key: 'Backspace' });
    } else {
      const added = value.split(sentinel).join('');
      if (added) send({ type: 'text', text: added.replace(/\n/g, '') });
      if (added.includes('\n')) send({ type: 'key', key: 'Enter' });
    }
    resetKeyboard();
  };

  const onCompositionEnd = (event: CompositionEvent) => {
    composing = false;
    if (event.data) send({ type: 'text', text: event.data });
    resetKeyboard();
  };

  const forwardedKeys = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape']);

  const onKeyDown = (event: KeyboardEvent) => {
    if (composing || event.isComposing || !forwardedKeys.has(event.key)) return;
    if (event.key === 'Escape') {
      // Escape lowers the keyboard; the card's own Escape handling minimizes on the next one.
      event.preventDefault();
      event.stopPropagation();
      closeKeyboard();
      return;
    }
    event.preventDefault();
    send({ type: 'key', key: event.key });
  };

  onMount(() => {
    if (!layer || !keyboard) return;
    // Non-passive, so the page area never scrolls or zooms the phone's own view.
    layer.addEventListener('wheel', onWheel, { passive: false });
    resetKeyboard();
    const stopFocus = browserApi()?.onFocus?.((chatId, editable) => {
      if (chatId !== props.chatId) return;
      if (!editable) {
        setTypeHint(false);
        closeKeyboard();
      } else if (!isIOS) {
        openKeyboard();
        // The phone ignored a focus outside a gesture: offer a button, whose tap is one.
        setTypeHint(document.activeElement !== keyboard);
      } else {
        // iOS (home-screen apps especially) may focus the field yet show no keyboard, so a late focus can't be
        // trusted. Keep a keyboard a tap already raised; otherwise offer the button.
        setTypeHint(!(raisedByTap && document.activeElement === keyboard));
      }
    });
    props.onControls?.({
      toggleKeyboard: () => {
        if (keyboardOpen() && raisedByTap) closeKeyboard();
        else openKeyboard(true);
      },
    });
    onCleanup(() => {
      layer?.removeEventListener('wheel', onWheel);
      stopFocus?.();
      stopMomentum();
      if (flushHandle) cancelAnimationFrame(flushHandle);
      props.onKeyboardChange?.(false);
    });
  });

  return (
    <div
      class="bc-remote-layer"
      ref={layer}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={event => finishPointer(event, false)}
      onPointerCancel={event => finishPointer(event, true)}
      onContextMenu={event => event.preventDefault()}
    >
      <textarea
        ref={keyboard}
        class="bc-remote-keyboard"
        aria-label="Type into the page"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck={false}
        enterkeyhint="enter"
        rows={1}
        onFocus={() => {
          reportKeyboard(true);
          resetKeyboard();
        }}
        onBlur={() => reportKeyboard(false)}
        onBeforeInput={onBeforeInput}
        onInput={onInput}
        onCompositionStart={() => {
          composing = true;
        }}
        onCompositionEnd={onCompositionEnd}
        onKeyDown={onKeyDown}
      />
      <Show when={typeHint()}>
        <button
          type="button"
          class="bc-type-hint"
          ref={element => riseIn(element)}
          // The layer would capture this press as a page tap.
          onPointerDown={event => event.stopPropagation()}
          onClick={() => openKeyboard(true)}
        >
          Tap to type
        </button>
      </Show>
    </div>
  );
}
