/**
 * The microphone in text boxes.
 *
 *   <VoiceHost />                         once per window: a small mic at the right edge of the focused text box,
 *                                         Ctrl+Shift+Space, and moving dictation when another box gets the focus
 *   <VoiceButton field={() => input} />   a mic with its own place (the composer). Put data-dictation="own" on that
 *   <VoiceHint field={() => input} />     input so the floating mic stays away; the hint is its status line
 *
 * `data-dictation="off"` on a box or a parent keeps the mic out. Put `data-text-mirror` on a sibling that redraws the
 * box's text, so both make the same room for the mic.
 */
import { createEffect, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { createSpring, Presence, prefersReducedMotion, pressable } from '../motion';
import { isTextField, type TextField } from './dictationField';
import { connectDictation, dictation } from './session';
import './voice.css';

const micSize = 22;
const micInset = 5;
/** Boxes narrower than this have no room for a mic. Ctrl+Shift+Space still works in them. */
const narrowestField = 140;
const followMs = 150;

const micTitle = (listening: boolean) => `${listening ? 'Stop voice input' : 'Voice input'} (Ctrl+Shift+Space)`;

/** The mic glyph over a soft disc that swells with the speaker's voice. */
function MicGlyph(props: { listening: boolean; size: number }): JSX.Element {
  // Speech sits around 0.02 to 0.2; the square root keeps a quiet voice visible.
  const swell = createSpring(() => (props.listening ? Math.min(1, Math.sqrt(dictation.level()) * 2) : 0), 'control');
  return (
    <>
      <span
        class="voice-level"
        aria-hidden="true"
        style={{
          transform: prefersReducedMotion() ? undefined : `scale(${0.7 + swell() * 0.55})`,
          opacity: props.listening ? 0.14 + swell() * 0.26 : 0,
        }}
      />
      <svg class="voice-button-icon" width={props.size} height={props.size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
        <rect x="5.5" y="1.5" width="5" height="8" rx="2.5" />
        <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5V14.5M5.5 14.5h5" />
      </svg>
    </>
  );
}

/** What is worth saying about `field` right now. */
function statusText(field: TextField | undefined): string | undefined {
  if (!field) return undefined;
  const error = dictation.error();
  if (error && (!error.field || error.field === field)) return error.message;
  if (dictation.field() !== field) return undefined;
  switch (dictation.phase()) {
    case 'starting': return 'Starting the microphone…';
    case 'downloading': return 'Getting voice input ready. This download happens once…';
    case 'listening': return 'Listening…';
    case 'finishing': return 'Finishing…';
    default: return undefined;
  }
}

const isError = (field: TextField | undefined) => !!dictation.error() && statusText(field) === dictation.error()?.message;

export function VoiceButton(props: { field: () => TextField | undefined }): JSX.Element {
  const listening = () => dictation.listensTo(props.field());
  return (
    <Show when={dictation.enabled()}>
      <button
        type="button"
        class="icon-button icon-button-medium voice-button"
        classList={{ listening: listening() }}
        data-dictation-ui
        aria-pressed={listening()}
        aria-label={listening() ? 'Stop voice input' : 'Start voice input'}
        title={micTitle(listening())}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          const field = props.field();
          if (field) dictation.toggle(field);
        }}
      >
        <MicGlyph listening={listening()} size={16} />
      </button>
    </Show>
  );
}

export function VoiceHint(props: { field: () => TextField | undefined }): JSX.Element {
  return (
    <Show when={statusText(props.field())}>
      {text => <div class="voice-hint" classList={{ error: isError(props.field()) }} role="status" aria-live="polite">{text()}</div>}
    </Show>
  );
}

interface Spot {
  left: number;
  top: number;
  below: boolean;
}

/** Where the mic goes on `field`, or undefined while the box is scrolled away, covered or too narrow. */
function findSpot(field: TextField, padding: number): Spot | undefined {
  const box = field.getBoundingClientRect();
  if (box.width < narrowestField || box.height < micSize - 4) return undefined;
  const left = box.right - micSize - (padding > micSize ? padding : micInset);
  const top = field instanceof HTMLTextAreaElement && box.height > micSize * 2
    ? box.bottom - micSize - micInset
    : box.top + (box.height - micSize) / 2;
  const middle = top + micSize / 2;
  if (document.elementFromPoint(box.left + 6, middle) !== field) return undefined;
  const under = document.elementFromPoint(left + micSize / 2, middle);
  const free = under && (under === field || !!under.closest('[data-dictation-ui]') || !!field.parentElement?.contains(under));
  return free ? { left, top, below: box.top < 44 } : undefined;
}

/**
 * Keeps text from running under the mic; undone when the mic leaves. A layer that redraws the box's text gets the same
 * space, or its lines would break elsewhere and the caret would stand away from the words.
 */
function reserveSpace(field: TextField, padding: number): () => void {
  if (getComputedStyle(field).boxSizing !== 'border-box') return () => undefined;
  const mirrors = field.parentElement?.querySelectorAll<HTMLElement>(':scope > [data-text-mirror]') ?? [];
  const layers = [field, ...mirrors].map(element => ({ element, previous: element.style.paddingRight }));
  for (const { element } of layers) element.style.paddingRight = `${Math.max(padding, micInset) + micSize + 2}px`;
  return () => {
    for (const { element, previous } of layers) element.style.paddingRight = previous;
  };
}

function FloatingMic(props: { field: TextField | undefined }): JSX.Element {
  const [shownField, setShownField] = createSignal<TextField>();
  const [spot, setSpot] = createSignal<Spot>();
  const listening = () => dictation.listensTo(shownField());
  /** 'Listening' and 'Starting' are what the mic itself shows; the bubble is for what it can't. */
  const note = () => (isError(shownField()) || (dictation.phase() !== 'listening' && dictation.phase() !== 'starting') ? statusText(shownField()) : undefined);
  const [lastNote, setLastNote] = createSignal('');
  createEffect(() => {
    const text = note();
    if (text) setLastNote(text);
  });

  createEffect(on(() => props.field, field => {
    if (!field) {
      setSpot(undefined);
      return;
    }
    const padding = parseFloat(getComputedStyle(field).paddingRight) || 0;
    let release: (() => void) | undefined;
    const follow = () => {
      const next = field.isConnected ? findSpot(field, padding) : undefined;
      if (next) release ??= reserveSpace(field, padding);
      const old = spot();
      if (next && old && shownField() === field && next.left === old.left && next.top === old.top && next.below === old.below) return;
      if (next) setShownField(field);
      setSpot(next);
    };
    follow();
    const timer = window.setInterval(follow, followMs);
    const resizes = new ResizeObserver(follow);
    resizes.observe(field);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    onCleanup(() => {
      window.clearInterval(timer);
      resizes.disconnect();
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
      release?.();
    });
  }));

  // Keeps its last place while it fades out.
  const [place, setPlace] = createSignal<Spot>({ left: 0, top: 0, below: false });
  createEffect(() => {
    const next = spot();
    if (next) setPlace(next);
  });

  return (
    <Portal>
      <div class="voice-floating" classList={{ below: place().below }} data-dictation-ui style={{ left: `${place().left}px`, top: `${place().top}px` }}>
        <Presence when={!!spot() && !!note()} origin={place().below ? 'top right' : 'bottom right'} offsetY={place().below ? -4 : 4} enter="reveal">
          <div class="voice-note" classList={{ error: isError(shownField()) }} role="status">{lastNote()}</div>
        </Presence>
        <Presence when={!!spot()} from={0.6}>
          <button
            type="button"
            tabIndex={-1}
            class="voice-mic"
            classList={{ listening: listening() }}
            aria-pressed={listening()}
            aria-label={listening() ? 'Stop voice input' : 'Start voice input'}
            title={micTitle(listening())}
            ref={element => pressable(element)}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              const field = shownField();
              if (field) dictation.toggle(field);
            }}
          >
            <MicGlyph listening={listening()} size={14} />
          </button>
        </Presence>
      </div>
    </Portal>
  );
}

const hasOwnMic = (field: TextField) => !!field.closest('[data-dictation="own"]');

/** Laid out and not on a covered screen: the home screen behind an open chat keeps its text box, but is inert. */
const isReachable = (field: TextField) => !!field.offsetParent && !field.closest('[inert]');

/** Where Ctrl+Shift+Space types: the box in use, the one used last, or the visible message box. */
function shortcutField(last: TextField | undefined): TextField | undefined {
  const focused = document.activeElement;
  if (isTextField(focused)) return focused;
  if (last && isTextField(last) && isReachable(last)) return last;
  return [...document.querySelectorAll('.composer-input')].find((item): item is TextField => isTextField(item) && isReachable(item));
}

export function VoiceHost(): JSX.Element {
  const [focused, setFocused] = createSignal<TextField>();
  let last: TextField | undefined;

  onMount(() => {
    const disconnect = connectDictation();
    const onFocusIn = (event: FocusEvent) => {
      if (!isTextField(event.target)) return;
      last = event.target;
      setFocused(event.target);
      if (dictation.active()) dictation.moveTo(event.target);
    };
    const onFocusOut = () => {
      // Switching to another app also fires focusout, but the box keeps the focus.
      queueMicrotask(() => { if (document.activeElement !== focused()) setFocused(undefined); });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.code !== 'Space' || event.repeat || !dictation.enabled()) return;
      if ((event.target as Element | null)?.closest?.('.monaco-editor, .xterm')) return;
      const listeningField = dictation.active() ? dictation.field() : undefined;
      const field = isTextField(document.activeElement) ? document.activeElement : listeningField ?? shortcutField(last);
      if (!field) return;
      event.preventDefault();
      event.stopPropagation();
      dictation.toggle(field);
    };
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);
    window.addEventListener('keydown', onKeyDown, true);
    if (isTextField(document.activeElement)) setFocused(document.activeElement);
    onCleanup(() => {
      disconnect();
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('keydown', onKeyDown, true);
    });
  });

  // Turning the setting off ends a running session.
  createEffect(on(dictation.enabled, isOn => { if (!isOn) dictation.stop(); }, { defer: true }));

  const micField = () => {
    if (!dictation.enabled()) return undefined;
    const field = (dictation.phase() !== 'off' ? dictation.field() : undefined) ?? focused();
    return field && !hasOwnMic(field) ? field : undefined;
  };

  return <FloatingMic field={micField()} />;
}
