/**
 * iOS-style surfaces on the renderer's spring engine.
 *
 *   <Sheet open onClose title>   bottom sheet: slides up on the Sheet spring, the backdrop dims with it; drag the
 *                                grabber or header down to dismiss (a fling or past a quarter of its height)
 *   <PushPage open onClose>      full-screen page that slides in from the right like a navigation push, with
 *                                an edge-swipe back gesture
 *
 * Both stay mounted until their exit settles. Reduced motion: they appear and leave with a short fade only.
 */
import { createEffect, createSignal, onCleanup, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { IconButton } from '../../renderer/components';
import { prefersReducedMotion, Spring } from '../../renderer/motion';

/** A 0..1 presence spring: mounted while open or still leaving. */
function usePresence(open: () => boolean, onFrame: (progress: number) => void): { mounted: () => boolean; spring: Spring } {
  const [mounted, setMounted] = createSignal(false);
  const spring = new Spring(0, 'sheet');
  const stopChange = spring.onChange(value => onFrame(value));
  const stopRest = spring.onRest(value => {
    if (value <= 0.001 && !open()) setMounted(false);
  });
  onCleanup(() => {
    stopChange();
    stopRest();
    spring.stop();
  });
  createEffect(() => {
    if (open()) {
      setMounted(true);
      // Wait one frame so the element exists and starts from its closed position.
      requestAnimationFrame(() => {
        if (prefersReducedMotion()) spring.jump(1);
        else spring.set(1, 'sheet');
      });
    } else if (mounted()) {
      if (prefersReducedMotion()) {
        spring.jump(0);
        setMounted(false);
      } else {
        spring.set(0, 'sheet');
      }
    }
  });
  return { mounted, spring };
}

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** Right side of the header (defaults to a close button). */
  action?: JSX.Element;
  /** Plain action sheet: no header, rows only. */
  bare?: boolean;
  class?: string;
  children: JSX.Element;
}

export function Sheet(props: SheetProps): JSX.Element {
  let panel: HTMLDivElement | undefined;
  let backdrop: HTMLDivElement | undefined;
  const reduced = () => prefersReducedMotion();
  const apply = (progress: number) => {
    if (backdrop) backdrop.style.opacity = String(Math.max(0, Math.min(1, progress)));
    if (!panel) return;
    if (reduced()) {
      panel.style.transform = '';
      panel.style.opacity = String(progress);
      return;
    }
    const height = panel.offsetHeight || window.innerHeight;
    panel.style.transform = `translate3d(0, ${(1 - progress) * height}px, 0)`;
  };
  const { mounted, spring } = usePresence(() => props.open, apply);

  // Drag down to dismiss, from the grabber or header.
  let dragStart: { y: number; progress: number; time: number; lastY: number; lastTime: number } | undefined;
  const onPointerDown = (event: PointerEvent) => {
    if ((event.target as Element).closest('button')) return;
    dragStart = { y: event.clientY, progress: spring.value, time: event.timeStamp, lastY: event.clientY, lastTime: event.timeStamp };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!dragStart || !panel) return;
    const height = panel.offsetHeight || 1;
    const delta = Math.max(0, event.clientY - dragStart.y);
    spring.jump(Math.max(0, dragStart.progress - delta / height));
    dragStart.lastY = event.clientY;
    dragStart.lastTime = event.timeStamp;
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!dragStart || !panel) return;
    const height = panel.offsetHeight || 1;
    const elapsed = Math.max(1, event.timeStamp - dragStart.time) / 1000;
    const velocity = (event.clientY - dragStart.y) / elapsed;
    const dragged = (event.clientY - dragStart.y) / height;
    dragStart = undefined;
    if (dragged > 0.25 || velocity > 900) {
      spring.impulse(-velocity / height);
      props.onClose();
    } else {
      spring.set(1, 'sheet');
    }
  };

  return (
    <Show when={mounted()}>
      <Portal>
        <div class="sheet-layer" classList={{ [props.class || '']: !!props.class }}>
          <div ref={backdrop} class="sheet-backdrop" style={{ opacity: 0 }} onClick={() => props.onClose()} />
          <div
            ref={element => {
              panel = element;
              apply(spring.value);
            }}
            class="sheet"
            classList={{ bare: !!props.bare }}
            role="dialog"
            aria-modal="true"
            aria-label={props.title}
          >
            <div
              class="sheet-grab-area"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <div class="sheet-grabber" />
              <Show when={!props.bare && props.title}>
                <header class="sheet-header">
                  <h2 class="sheet-title">{props.title}</h2>
                  {props.action ?? <IconButton icon="close" label="Close" size="medium" onClick={() => props.onClose()} />}
                </header>
              </Show>
            </div>
            <div class="sheet-body">{props.children}</div>
          </div>
        </div>
      </Portal>
    </Show>
  );
}

export interface PushPageProps {
  open: boolean;
  onClose: () => void;
  class?: string;
  children: JSX.Element;
}

/** A page pushed over the tabs. Edge-swipe from the left 24px goes back. */
export function PushPage(props: PushPageProps): JSX.Element {
  let page: HTMLDivElement | undefined;
  let shade: HTMLDivElement | undefined;
  const apply = (progress: number) => {
    if (shade) shade.style.opacity = String(Math.max(0, Math.min(1, progress)) * 0.5);
    if (!page) return;
    if (prefersReducedMotion()) {
      page.style.transform = '';
      page.style.opacity = String(progress);
      return;
    }
    page.style.transform = `translate3d(${(1 - progress) * window.innerWidth}px, 0, 0)`;
  };
  const { mounted, spring } = usePresence(() => props.open, apply);

  let swipe: { x: number; y: number; time: number; active: boolean } | undefined;
  const onPointerDown = (event: PointerEvent) => {
    if (event.clientX > 24 || event.pointerType === 'mouse') return;
    swipe = { x: event.clientX, y: event.clientY, time: event.timeStamp, active: false };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!swipe) return;
    const dx = event.clientX - swipe.x;
    if (!swipe.active) {
      if (Math.abs(event.clientY - swipe.y) > 12) {
        swipe = undefined;
        return;
      }
      if (dx < 8) return;
      swipe.active = true;
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    }
    spring.jump(Math.max(0, 1 - dx / window.innerWidth));
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!swipe?.active) {
      swipe = undefined;
      return;
    }
    const dx = event.clientX - swipe.x;
    const velocity = dx / (Math.max(1, event.timeStamp - swipe.time) / 1000);
    swipe = undefined;
    if (dx > window.innerWidth * 0.35 || velocity > 700) props.onClose();
    else spring.set(1, 'sheet');
  };

  return (
    <Show when={mounted()}>
      <div ref={shade} class="push-shade" style={{ opacity: 0 }} />
      <div
        ref={element => {
          page = element;
          apply(spring.value);
        }}
        class={`push-page${props.class ? ' ' + props.class : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {props.children}
      </div>
    </Show>
  );
}
