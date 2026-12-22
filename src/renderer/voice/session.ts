/**
 * Dictation for this window: one microphone, typing into one text box at a time.
 *
 *   dictation.toggle(field)        start in that box, or stop when it is already listening there
 *   dictation.field()              the box being typed into
 *   dictation.phase()              'off' | 'starting' | 'downloading' | 'listening' | 'finishing'
 *
 * Moving to another text box moves dictation there; words already said still land in the old one. The engine runs
 * one session across all windows, so starting in another window stops this one.
 */
import { createRoot, createSignal } from 'solid-js';
import { bridge, post } from '../bridge';
import { onHostMessage, viewState } from '../store';
import { playTones } from '../store/tones';
import { DictationField, isTextField, type TextField } from './dictationField';
import { encodeSamples, openMicrophone, type Microphone } from './microphone';

export type DictationPhase = 'off' | 'starting' | 'downloading' | 'listening' | 'finishing';

/** Longest wait for the last words after stopping, in case the engine never answers. */
const finishTimeoutMs = 65_000;
const errorMs = 7000;

/** Low to high once speech is really being heard (not on the click), high to low when it stops. */
const startTones = [520, 780];
const stopTones = [780, 520];
const toneSeconds = 0.08;
/** The room and the microphone's own buffer still carry the start tones for a moment after they end. */
const toneTailMs = 100;

interface Session {
  id: string;
  targets: Map<number, DictationField>;
  target: number;
  microphone?: Microphone;
  microphoneOpen: boolean;
  /** The engine takes audio. Until then it throws it away, for example while Whisper downloads. */
  engineReady: boolean;
  /** The start tones played, so the stop tones will too. */
  announced: boolean;
  /** Until then the microphone would hear the start tones and Whisper would type them. */
  deafUntil: number;
  downloading: boolean;
  timer?: number;
}

const [phase, setPhase] = createRoot(() => createSignal<DictationPhase>('off'));
const [field, setField] = createRoot(() => createSignal<TextField>());
const [level, setLevel] = createRoot(() => createSignal(0));
const [error, setError] = createRoot(() => createSignal<{ message: string; field?: TextField }>());

/** Sessions still delivering words: the one recording, and stopped ones waiting for their last phrase. */
const sessions = new Map<string, Session>();
let current: Session | undefined;
let errorTimer: number | undefined;

/** Off on the phone companion: its boxes have the phone's own dictation, and the engine would type on both. */
function enabled(): boolean {
  return !!viewState.voiceAvailable && !!viewState.features.voice && !!navigator.mediaDevices?.getUserMedia && !bridge().browser?.input;
}

function report(message: string, at: TextField | undefined): void {
  setError({ message, field: at });
  window.clearTimeout(errorTimer);
  errorTimer = window.setTimeout(() => setError(undefined), errorMs);
}

function addTarget(session: Session, element: TextField): void {
  const target = session.target;
  const typing = new DictationField(element, () => {
    // The phrase is the user's now. A new target drops the rest of it; what they say next is typed as usual.
    session.targets.delete(target);
    if (session === current && session.target === target) retarget(session, element);
  }, () => {
    if (session === current) stop();
  });
  session.targets.set(target, typing);
}

function retarget(session: Session, element: TextField): void {
  session.target++;
  addTarget(session, element);
  post({ type: 'voiceCut', session: session.id, target: session.target });
}

function start(element: TextField): void {
  if (!enabled() || !isTextField(element)) return;
  if (current) stop();
  setError(undefined);
  // A box that was never clicked has its caret at the start; new words belong after what is already there.
  if (document.activeElement !== element && element.selectionStart === 0 && element.selectionEnd === 0) {
    element.setSelectionRange(element.value.length, element.value.length);
  }
  const session: Session = { id: crypto.randomUUID(), targets: new Map(), target: 0, microphoneOpen: false, engineReady: false, announced: false, deafUntil: 0, downloading: false };
  addTarget(session, element);
  sessions.set(session.id, session);
  current = session;
  setField(element);
  setLevel(0);
  setPhase('starting');
  element.focus({ preventScroll: true });
  post({ type: 'voiceStart', session: session.id });
  void record(session);
}

/** Tells the user to start talking, once both the microphone and the engine are ready. */
function announce(session: Session): void {
  if (session !== current || session.announced || !session.microphoneOpen || !session.engineReady) return;
  session.announced = true;
  session.deafUntil = performance.now() + playTones(startTones, toneSeconds) + toneTailMs;
}

async function record(session: Session): Promise<void> {
  try {
    const microphone = await openMicrophone((samples, loudness) => hear(session, samples, loudness), () => {
      if (session !== current) return;
      report('The microphone was disconnected.', field());
      stop();
    });
    if (session !== current) {
      microphone.close();
      return;
    }
    session.microphone = microphone;
    session.microphoneOpen = true;
    announce(session);
    showPhase();
  } catch (failure) {
    if (session !== current) return;
    report((failure as Error).message, field());
    stop();
  }
}

function hear(session: Session, samples: Int16Array, loudness: number): void {
  if (session !== current) return;
  if (!enabled()) {
    stop();
    return;
  }
  const element = field();
  if (!element || !isTextField(element)) {
    // The box is gone (its form was sent or closed). Follow the focus, otherwise there is nowhere to type.
    const next = document.activeElement;
    if (isTextField(next)) moveTo(next);
    else {
      stop();
      return;
    }
  }
  session.targets.get(session.target)?.sync();
  if (performance.now() < session.deafUntil) return;
  setLevel(loudness);
  post({ type: 'voiceAudio', session: session.id, data: encodeSamples(samples) });
}

function showPhase(): void {
  if (!current) setPhase(sessions.size ? 'finishing' : 'off');
  else if (current.downloading) setPhase('downloading');
  else setPhase(current.microphoneOpen && current.engineReady ? 'listening' : 'starting');
  if (phase() === 'off') setField(undefined);
}

function closeMicrophone(session: Session, silent = false): void {
  session.microphone?.close();
  setLevel(0);
  if (session.announced && !silent) playTones(stopTones, toneSeconds);
}

/** Closes the microphone at once. Words already said still arrive. */
function stop(silent = false): void {
  const session = current;
  if (!session) return;
  current = undefined;
  closeMicrophone(session, silent);
  post({ type: 'voiceStop', session: session.id });
  session.timer = window.setTimeout(() => end(session), finishTimeoutMs);
  showPhase();
}

function end(session: Session): void {
  window.clearTimeout(session.timer);
  sessions.delete(session.id);
  if (session === current) {
    current = undefined;
    closeMicrophone(session);
  }
  showPhase();
}

/** Dictation follows the user into another text box. */
function moveTo(element: TextField): void {
  if (!current || field() === element) return;
  current.targets.get(current.target)?.sync();
  setField(element);
  retarget(current, element);
}

const listensTo = (element: TextField | undefined) => !!element && field() === element && phase() !== 'off' && phase() !== 'finishing';

function toggle(element: TextField): void {
  if (listensTo(element)) {
    stop();
  } else if (current) {
    element.focus({ preventScroll: true });
    moveTo(element);
  } else {
    start(element);
  }
}

/** Listens for the engine's answers; called once by VoiceHost. */
export function connectDictation(): () => void {
  const stopMessages = onHostMessage(message => {
    if (message.type !== 'voiceState' && message.type !== 'voiceText' && message.type !== 'voiceResult') return;
    const session = sessions.get(message.session);
    if (!session) {
      // Another window took over the microphone. It plays its own start tones.
      if (message.type === 'voiceState' && message.state !== 'off') stop(true);
      return;
    }
    if (message.type === 'voiceState') {
      if (message.error) report(message.error, field());
      if (message.state === 'off') {
        end(session);
      } else {
        session.downloading = message.state === 'downloading';
        session.engineReady = message.state === 'listening';
        announce(session);
        showPhase();
      }
      return;
    }
    const typing = session.targets.get(message.target);
    if (!typing?.element.isConnected) return;
    if (message.type === 'voiceText') typing.show(message.utterance, message.text);
    else typing.finish(message.utterance, message.parts);
  });
  return () => {
    stop();
    stopMessages();
    window.clearTimeout(errorTimer);
  };
}

export const dictation = {
  enabled,
  phase,
  field,
  /** Loudness of the microphone, 0..1. */
  level,
  error,
  listensTo,
  active: () => phase() !== 'off' && phase() !== 'finishing',
  toggle,
  moveTo,
  stop: () => stop(),
};
