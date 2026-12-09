/**
 * Pairing (C01) and the "pair again" states (C12c): shown when no PC is paired, or the PC refused this phone
 * (pairing reset, companion turned off, another phone took over).
 *
 *   Scan QR code   the camera, read with BarcodeDetector where the browser has it. Where it does not (iOS), the
 *                  sheet says to use the Camera app, or to paste the link.
 *   Paste link     reads the clipboard when allowed, else a text field
 */
import { createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import { Button, Icon } from '../../renderer/components';
import type { PairPayload } from '../../main/companion/protocol';
import { connect, deniedReason, disconnect, pairedHostName, status } from '../bridge/connection';
import { forgetPair, parsePairLink, savePair } from '../pairing';
import { Glyph } from '../ui/Glyph';
import { offerHomeScreenHint } from '../ui/HomeScreenHint';
import { Sheet } from '../ui/Sheet';

interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}
type BarcodeDetectorConstructor = new (options: { formats: string[] }) => BarcodeDetectorLike;

const barcodeDetector = (): BarcodeDetectorConstructor | undefined =>
  (window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;

function pairWith(payload: PairPayload): void {
  savePair(payload);
  connect(payload);
  offerHomeScreenHint();
}

const steps = [
  { title: 'Open Unify on your PC', text: 'It has to stay running for the phone to connect.' },
  { title: 'In Unify, open Settings → Mobile companion', text: 'Turn it on if it is off. A QR code appears.' },
  { title: 'Scan the QR code', text: 'Use the scanner below or your phone camera.' },
];

function deniedCopy(host: string): { title: string; text: string } {
  switch (deniedReason()) {
    case 'replaced':
      return { title: 'Paired with another phone', text: `${host} now talks to a different phone. Scan the code again to use this one.` };
    case 'disabled':
      return { title: 'Companion turned off', text: `Mobile companion is off in Unify on ${host}. Turn it on in Settings → Mobile companion, then scan the code.` };
    case 'protocol':
      return { title: 'Update needed', text: `This app and Unify on ${host} do not speak the same version. Update Unify, then scan the code again.` };
    default:
      return {
        title: 'Pair again',
        text: `The pairing link for ${host} is no longer valid. Scan the code in Settings → Mobile companion.`,
      };
  }
}

function ScanSheet(props: { open: boolean; onClose: () => void; onPaste: () => void }): JSX.Element {
  const [error, setError] = createSignal<string>();
  let stream: MediaStream | undefined;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
  };
  onCleanup(stop);
  const close = () => {
    stop();
    props.onClose();
  };

  const start = async (video: HTMLVideoElement) => {
    const Detector = barcodeDetector();
    if (!Detector) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      video.srcObject = stream;
      await video.play();
      const detector = new Detector({ formats: ['qr_code'] });
      const scan = async () => {
        if (!stream) return;
        const codes = await detector.detect(video).catch(() => []);
        const payload = codes.map(code => parsePairLink(code.rawValue)).find(Boolean);
        if (payload) {
          close();
          pairWith(payload);
          return;
        }
        frame = requestAnimationFrame(() => void scan());
      };
      void scan();
    } catch {
      setError('The camera is not available. Allow camera access, or paste the link instead.');
    }
  };

  return (
    <Sheet open={props.open} onClose={close} title="Scan QR code">
      <Show
        when={barcodeDetector()}
        fallback={
          <div class="confirm-body">
            <div class="confirm-text">
              Open your phone's Camera app and point it at the QR code in Unify. It opens this app already paired.
              In the Home Screen app, copy the link under the QR code and paste it instead.
            </div>
          </div>
        }
      >
        <div class="scan-frame">
          <video class="scan-video" playsinline muted ref={element => queueMicrotask(() => void start(element))} />
          <span class="scan-target" aria-hidden="true" />
        </div>
        <Show when={error()}>
          <div class="section-note warn">{error()}</div>
        </Show>
      </Show>
      <Button
        variant="secondary"
        class="wide-button"
        onClick={() => {
          close();
          props.onPaste();
        }}
      >
        Paste link instead
      </Button>
    </Sheet>
  );
}

function PasteSheet(props: { open: boolean; onClose: () => void }): JSX.Element {
  const [text, setText] = createSignal('');
  const valid = () => parsePairLink(text());
  const submit = () => {
    const payload = valid();
    if (!payload) return;
    setText('');
    props.onClose();
    pairWith(payload);
  };
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Paste pairing link">
      <form
        class="sheet-form"
        onSubmit={event => {
          event.preventDefault();
          submit();
        }}
      >
        <input
          class="text-field"
          placeholder="https://…/unify-companion/#pair=…"
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          value={text()}
          onInput={event => setText(event.currentTarget.value)}
        />
        <Show when={text().trim() && !valid()}>
          <div class="section-note warn">That is not a Unify pairing link.</div>
        </Show>
        <Button variant="primary" class="wide-button" type="submit" disabled={!valid()}>
          Connect
        </Button>
      </form>
    </Sheet>
  );
}

export function PairingScreen(): JSX.Element {
  const [scanOpen, setScanOpen] = createSignal(false);
  const [pasteOpen, setPasteOpen] = createSignal(false);
  const denied = () => status() === 'denied';
  const host = () => pairedHostName() || 'your PC';

  /** Paste straight from the clipboard when the browser allows it; otherwise show the field. */
  const paste = async () => {
    try {
      const payload = parsePairLink(await navigator.clipboard.readText());
      if (payload) {
        pairWith(payload);
        return;
      }
    } catch {
      // Clipboard reads need permission (and a tap) on most phones; the field below works everywhere.
    }
    setPasteOpen(true);
  };

  const forget = () => {
    forgetPair();
    disconnect();
  };

  return (
    <div class="screen pairing-screen">
      <Show
        when={denied()}
        fallback={
          <div class="pairing-intro">
            <img class="app-icon" src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" />
            <h1 class="pairing-title">Connect to your PC</h1>
            <p class="pairing-text">Unify Companion is a remote for the Unify app on your computer. Your chats and agents stay on the PC.</p>
            <ol class="group-card steps-card">
              <For each={steps}>
                {(step, index) => (
                  <li class="step-row">
                    <span class="step-number">{index() + 1}</span>
                    <span class="row-text">
                      <span class="row-title">{step.title}</span>
                      <span class="row-subtitle">{step.text}</span>
                    </span>
                  </li>
                )}
              </For>
            </ol>
          </div>
        }
      >
        <div class="pairing-intro centered">
          <span class="state-icon">
            <Icon name="refresh" size={24} />
          </span>
          <h1 class="pairing-title">{deniedCopy(host()).title}</h1>
          <p class="pairing-text">{deniedCopy(host()).text}</p>
        </div>
      </Show>

      <div class="pairing-actions">
        <Button variant="primary" class="wide-button" onClick={() => setScanOpen(true)}>
          <Glyph name="qr" />
          Scan QR code
        </Button>
        <Button variant="secondary" class="wide-button" onClick={() => void paste()}>
          <Glyph name="link" />
          Paste link
        </Button>
        <p class="pairing-footnote">
          {denied() ? 'Your chats stay on the PC. Nothing is lost.' : 'Pairing links pair only this phone.'}
        </p>
        <Show when={denied()}>
          <Button variant="text" class="wide-button muted-button" onClick={forget}>
            Forget this PC
          </Button>
        </Show>
      </div>

      <ScanSheet open={scanOpen()} onClose={() => setScanOpen(false)} onPaste={() => setPasteOpen(true)} />
      <PasteSheet open={pasteOpen()} onClose={() => setPasteOpen(false)} />
    </div>
  );
}
