/**
 * Settings > Mobile companion (Figma D01 Desktop Settings → Mobile companion, 364:12203).
 *
 *   enable      starts the bridge and a Cloudflare quick tunnel in the main process
 *   status      Off / Downloading tunnel 42% / Starting / Online / Error, swapping in with a short rise
 *   pair        once online: the QR code on a white tile (phones scan it) and the pairing link (github.io) to copy
 *   paired      Keep phones paired: connect a Cloudflare account (API token) so a relay keeps the link across restarts
 *   phones      every connected phone, then Reset pairing (two clicks: it disconnects every phone)
 *
 * Everything comes from `window.unify.companion` (CompanionPreloadApi). Outside Electron the page shows disabled,
 * unless the browser preview asks for the dev mock with `?companionMock=<state>` (companionMock.ts).
 */
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type Accessor, type JSX } from 'solid-js';
import {
  COMPANION_CLOUDFLARE_TOKEN_URL,
  type CompanionCloudflareStatus,
  type CompanionPreloadApi,
  type CompanionStatus,
} from '../../../main/companion/protocol';
import { bridge } from '../../bridge';
import { Button, Icon, Toggle } from '../../components';
import { AnimatedList, Collapse, createSpring, prefersReducedMotion, Spring } from '../../motion';
import { createCompanionMock, requestedMockState } from './companionMock';
import { InfoRow, SectionHead } from './parts';

let devMock: CompanionPreloadApi | undefined;

/** The preload API, or in the vite preview the mock it asked for; undefined in a plain browser. */
function companionApi(): CompanionPreloadApi | undefined {
  if (window.unify?.companion) return window.unify.companion;
  if (import.meta.env.DEV) {
    const mockState = requestedMockState();
    if (mockState) devMock ??= createCompanionMock(mockState);
    return devMock;
  }
  return undefined;
}

/** How long Reset pairing waits for the confirming second click. */
const resetArmMs = 3000;
/** How long "Copied" shows before the button reads "Copy link" again. */
const copiedMs = 1600;

/**
 * Replays a short fade-and-rise on `element` whenever the value of `key` changes, so a new status or a new code arrives
 * instead of cutting in. Reduced motion: the fade stays, the rise goes.
 *
 * `key` is memoized: the companion pushes a fresh status object on every tick (download %, a phone connecting), and
 * `on()` alone would replay the swap for each one even when the shown value is the same.
 */
function swapIn(element: HTMLElement, key: Accessor<unknown>, rise = 4): void {
  const progress = new Spring(1, 'reveal', 1);
  progress.onChange(value => {
    element.style.opacity = String(Math.max(0, Math.min(1, value)));
    element.style.transform = value >= 1 || prefersReducedMotion() ? '' : `translateY(${(1 - value) * rise}px)`;
  });
  const value = createMemo(key);
  createEffect(on(value, () => {
    progress.jump(0);
    progress.set(1, prefersReducedMotion() ? 'control' : 'reveal');
  }, { defer: true }));
  onCleanup(() => progress.stop());
}

/** Our own main process draws the QR code; still, only markup that is an <svg> element goes into the DOM. */
function safeSvg(markup: string | undefined): string | undefined {
  const trimmed = markup?.trim();
  return trimmed && trimmed.startsWith('<svg') ? trimmed : undefined;
}

function connectedCaption(connectedAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - connectedAt) / 60_000));
  if (minutes < 1) return 'Connected just now';
  if (minutes < 60) return `Connected ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Connected ${hours} h ago`;
  const date = new Date(connectedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `Connected since ${date}`;
}

interface StatusView {
  label: string;
  caption: string;
  tone: 'muted' | 'ok' | 'warn';
}

function statusView(status: CompanionStatus | undefined): StatusView {
  switch (status?.state) {
    case 'downloading':
      return {
        label: `Downloading tunnel ${Math.round(status.downloadPercent ?? 0)}%`,
        caption: 'Getting the Cloudflare tunnel program. This happens once.',
        tone: 'muted',
      };
    case 'starting':
      return { label: 'Starting', caption: 'Opening the tunnel.', tone: 'muted' };
    case 'online':
      return { label: 'Online', caption: 'Paired phones can reach this PC.', tone: 'ok' };
    case 'error':
      return { label: 'Error', caption: status.error || 'The tunnel stopped.', tone: 'warn' };
    default:
      return { label: 'Off', caption: 'Turn on to pair a phone.', tone: 'muted' };
  }
}

/** Shown in the browser preview, where there is no main process to run a tunnel. */
function UnavailableCompanion(): JSX.Element {
  return (
    <InfoRow label="Enable mobile companion" caption="Available in the desktop app">
      <Toggle checked={false} label="Enable mobile companion" disabled onChange={() => undefined} />
    </InfoRow>
  );
}

function PairPanel(props: { status: CompanionStatus }): JSX.Element {
  // A memo, so a status tick with the same code does not rewrite the SVG.
  const qrMarkup = createMemo(() => safeSvg(props.status.qrSvg));
  const [copied, setCopied] = createSignal(false);
  let copiedTimer = 0;
  onCleanup(() => window.clearTimeout(copiedTimer));

  const copyLink = async () => {
    const link = props.status.pairUrl;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      return;
    }
    setCopied(true);
    window.clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => setCopied(false), copiedMs);
  };

  return (
    <div class="companion-pair">
      <div
        class="companion-qr"
        role="img"
        aria-label="QR code for pairing a phone"
        ref={element => {
          swapIn(element, qrMarkup, 6);
          createEffect(() => {
            element.innerHTML = qrMarkup() ?? '';
          });
        }}
      />
      <div class="companion-pair-side">
        <div class="setting-row-label">Pairing link</div>
        <div class="settings-field companion-link">
          <span class="companion-link-text type-mono" title={props.status.pairUrl}>{props.status.pairUrl}</span>
          <Button
            variant="text"
            icon={copied() ? 'check' : undefined}
            disabled={!props.status.pairUrl}
            onClick={() => void copyLink()}
          >
            {copied() ? 'Copied' : 'Copy link'}
          </Button>
        </div>
        <p class="companion-hint type-caption">
          {props.status.cloudflare?.state === 'connected'
            ? "Scan with your phone's camera. Phones stay paired when Unify restarts."
            : "Scan with your phone's camera. The link changes each time Unify restarts; scan again then."}
        </p>
      </div>
    </div>
  );
}

function ResetPairingButton(props: { onReset: () => void; disabled?: boolean }): JSX.Element {
  const [armed, setArmed] = createSignal(false);
  let disarmTimer = 0;
  onCleanup(() => window.clearTimeout(disarmTimer));

  const onClick = () => {
    window.clearTimeout(disarmTimer);
    if (armed()) {
      setArmed(false);
      props.onReset();
      return;
    }
    setArmed(true);
    disarmTimer = window.setTimeout(() => setArmed(false), resetArmMs);
  };

  return (
    <Button
      variant="text"
      class={armed() ? 'companion-reset armed' : 'companion-reset'}
      disabled={props.disabled}
      onClick={onClick}
    >
      {armed() ? 'Click again to reset' : 'Reset pairing'}
    </Button>
  );
}

function DisconnectCloudflareButton(props: { onDisconnect: () => void }): JSX.Element {
  const [armed, setArmed] = createSignal(false);
  let disarmTimer = 0;
  onCleanup(() => window.clearTimeout(disarmTimer));

  const onClick = () => {
    window.clearTimeout(disarmTimer);
    if (armed()) {
      setArmed(false);
      props.onDisconnect();
      return;
    }
    setArmed(true);
    disarmTimer = window.setTimeout(() => setArmed(false), resetArmMs);
  };

  return (
    <Button
      variant="text"
      class={armed() ? 'companion-reset armed' : 'companion-reset'}
      onClick={onClick}
    >
      {armed() ? 'Click again to disconnect' : 'Disconnect'}
    </Button>
  );
}

/**
 * Keep phones paired: connect the user's own Cloudflare account so the main process deploys the relay Worker there.
 *
 *   disconnected   explanation + Connect Cloudflare, which opens a two-step panel (create a token, paste it)
 *   connecting     the panel stays open with the current step and a small spinner; inputs are disabled
 *   error          the panel stays open with the error as a warn caption, ready for another token
 *   connected      account name + relay URL, and a two-click Disconnect; a failed publish shows as a warn caption
 *   outdated       connected, plus a notice and Connect Cloudflare to deploy the current relay again
 *
 * The token is cleared from the field (and this component) as soon as it is sent.
 */
function CloudflareSection(props: {
  api: CompanionPreloadApi;
  status: Accessor<CompanionStatus | undefined>;
  setStatus: (status: CompanionStatus) => void;
}): JSX.Element {
  const cloudflare = () => props.status()?.cloudflare ?? { state: 'disconnected' as const };
  const connected = () => cloudflare().state === 'connected';
  const connecting = () => cloudflare().state === 'connecting';
  const failed = () => cloudflare().state === 'error';
  const [expanded, setExpanded] = createSignal(false);
  const [token, setToken] = createSignal('');
  let tokenInput: HTMLInputElement | undefined;

  const outdated = () => connected() && !!cloudflare().outdated;
  const panelOpen = () => (!connected() || outdated()) && (expanded() || connecting() || failed());

  // Connected (from any path) closes the panel, so a later disconnect starts collapsed again.
  createEffect(on(connected, isConnected => {
    if (isConnected) setExpanded(false);
  }));

  /** The last connected status: the connected row keeps its text while it swaps away. */
  const lastConnected = createMemo<CompanionCloudflareStatus | undefined>(previous => (connected() ? cloudflare() : previous));

  const openPanel = () => {
    setExpanded(true);
    requestAnimationFrame(() => tokenInput?.focus({ preventScroll: true }));
  };

  const cancel = () => {
    setToken('');
    setExpanded(false);
  };

  const connect = () => {
    const apiToken = token().trim();
    if (!apiToken || connecting()) return;
    setToken('');
    if (tokenInput) tokenInput.value = '';
    void props.api.connectCloudflare(apiToken).then(props.setStatus);
  };

  const disconnect = () => {
    void props.api.disconnectCloudflare().then(props.setStatus);
  };

  const panelMessage = () => (connecting() ? cloudflare().step || 'Connecting' : cloudflare().error || 'Could not connect.');

  return (
    <>
      <div class="settings-gap" />
      <SectionHead title="Keep phones paired" />
      <Show
        when={connected()}
        fallback={
          <InfoRow
            label="Cloudflare"
            caption="Without this, the pairing link changes each time Unify restarts. Connect a free Cloudflare account and phones stay paired."
          >
            <Show when={!panelOpen()}>
              <Button variant="primary" icon="cloud" onClick={openPanel}>Connect Cloudflare</Button>
            </Show>
          </InfoRow>
        }
      >
        <InfoRow
          label="Cloudflare"
          caption={
            <span class="companion-cf-connected">
              <span>Connected to <span class="settings-strong">{lastConnected()?.accountName ?? 'Cloudflare'}</span></span>
              <span class="companion-cf-relay type-mono" title={lastConnected()?.relayUrl}>{lastConnected()?.relayUrl}</span>
              <Show when={lastConnected()?.outdated}>
                <span class="companion-cf-warn">Connect Cloudflare once more so your phone can send changes while this PC is off.</span>
              </Show>
              <Show when={lastConnected()?.error}>
                {error => <span class="companion-cf-warn">{error()}</span>}
              </Show>
            </span>
          }
        >
          <Show when={outdated() && !panelOpen()}>
            <Button variant="primary" icon="cloud" onClick={openPanel}>Connect Cloudflare</Button>
          </Show>
          <DisconnectCloudflareButton onDisconnect={disconnect} />
        </InfoRow>
      </Show>
      <Collapse open={panelOpen()}>
        <div class="companion-cf-panel">
          <div class="companion-cf-step">
            <span class="companion-cf-number type-caption">1</span>
            <div class="companion-cf-step-text">
              <div class="setting-row-label">Create a token</div>
              <div class="setting-row-description type-caption">
                The permissions are already filled in. Click Continue to summary, then Create Token.
              </div>
            </div>
            <Button
              variant="secondary"
              icon="pop"
              disabled={connecting()}
              onClick={() => bridge().openExternal(COMPANION_CLOUDFLARE_TOKEN_URL)}
            >
              Create a token
            </Button>
          </div>
          <div class="companion-cf-step">
            <span class="companion-cf-number type-caption">2</span>
            <div class="companion-cf-step-text">
              <div class="setting-row-label">Paste the token</div>
              <div class="companion-cf-entry">
                <label class="settings-field companion-cf-field" classList={{ disabled: connecting() }}>
                  <input
                    ref={tokenInput}
                    type="password"
                    placeholder="Paste API token"
                    aria-label="Cloudflare API token"
                    autocomplete="off"
                    spellcheck={false}
                    disabled={connecting()}
                    value={token()}
                    onInput={event => setToken(event.currentTarget.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') connect();
                      if (event.key === 'Escape' && !connecting()) cancel();
                    }}
                  />
                </label>
                <Button variant="primary" disabled={!token().trim() || connecting()} onClick={connect}>Connect</Button>
              </div>
            </div>
          </div>
          <div class="companion-cf-foot">
            <Collapse open={connecting() || failed()} class="companion-cf-message-wrap">
              <p
                class="companion-cf-message type-caption"
                classList={{ warn: failed() }}
                role="status"
                aria-live="polite"
                ref={element => swapIn(element, panelMessage, 2)}
              >
                <Show when={connecting()}>
                  <span class="companion-cf-spinner" aria-hidden="true" />
                </Show>
                {panelMessage()}
              </p>
            </Collapse>
            <Button variant="text" class="companion-cf-cancel" disabled={connecting()} onClick={cancel}>Cancel</Button>
          </div>
        </div>
      </Collapse>
    </>
  );
}

function CompanionControls(props: { api: CompanionPreloadApi }): JSX.Element {
  const [status, setStatus] = createSignal<CompanionStatus>();
  /** The switch's position while a setEnabled call is on its way. */
  const [wanted, setWanted] = createSignal<boolean>();
  const [now, setNow] = createSignal(Date.now());

  onMount(() => {
    const unsubscribe = props.api.onStatus(next => {
      setStatus(next);
      setWanted(undefined);
    });
    onCleanup(unsubscribe);
    void props.api.getStatus().then(initial => {
      if (!status()) setStatus(initial);
    });
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    onCleanup(() => window.clearInterval(clock));
  });

  const enabled = () => wanted() ?? status()?.enabled ?? false;
  const view = () => statusView(status());
  const state = () => status()?.state ?? 'off';
  const online = () => state() === 'online';
  const devices = () => status()?.devices ?? [];
  const downloadPercent = () => (state() === 'downloading' ? status()?.downloadPercent ?? 0 : 100);
  const progressWidth = createSpring(downloadPercent, 'indicator', { precision: 100 });

  /** The last status that had a code: the pair panel keeps it while it collapses away. */
  const pairStatus = createMemo<CompanionStatus | undefined>(previous => {
    const current = status();
    return current?.state === 'online' && safeSvg(current.qrSvg) ? current : previous;
  });

  // Built once: InfoRow reads its caption more than once, and the swap animation must stay on one element.
  const statusCaption = (
    <span class="companion-status-caption" classList={{ warn: view().tone === 'warn' }} ref={element => swapIn(element, () => view().caption, 2)}>
      {view().caption}
    </span>
  );

  const setEnabled = (next: boolean) => {
    setWanted(next);
    void props.api.setEnabled(next).then(result => {
      setStatus(result);
      setWanted(undefined);
    }, () => setWanted(undefined));
  };

  const resetPairing = () => {
    void props.api.resetPairing().then(setStatus);
  };

  return (
    <>
      <InfoRow label="Enable mobile companion" caption="Starts a tunnel so your paired phones can reach this PC.">
        <Toggle checked={enabled()} label="Enable mobile companion" onChange={setEnabled} />
      </InfoRow>
      <InfoRow
        label="Status"
        caption={statusCaption}
      >
        <Show when={state() === 'error'}>
          <Button variant="text" icon="refresh" onClick={() => setEnabled(true)}>Retry</Button>
        </Show>
        <span
          class="companion-status type-caption"
          classList={{ ok: view().tone === 'ok', warn: view().tone === 'warn' }}
          ref={element => swapIn(element, state)}
        >
          <Show when={online()}>
            <Icon name="check" size={14} />
          </Show>
          {view().label}
        </span>
      </InfoRow>
      <Collapse open={state() === 'downloading'}>
        <div class="companion-progress-row">
          <div class="companion-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(downloadPercent())}>
            <div class="companion-progress-fill" style={{ width: `${Math.max(0, Math.min(100, progressWidth()))}%` }} />
          </div>
        </div>
      </Collapse>
      <Collapse open={online() && !!safeSvg(status()?.qrSvg)}>
        <div class="companion-pair-block">
          <div class="setting-row-label">Pair a phone</div>
          <div class="setting-row-description type-caption">Scan the code, or copy the link and open it on the phone.</div>
          <Show when={pairStatus()}>
            {current => <PairPanel status={current()} />}
          </Show>
        </div>
      </Collapse>
      <CloudflareSection api={props.api} status={status} setStatus={setStatus} />
      <div class="settings-gap" />
      <SectionHead title="Connected phones" />
      <Show when={devices().length === 0}>
        <p class="companion-empty type-caption">{online() ? 'No phones connected yet.' : 'No phones connected.'}</p>
      </Show>
      <AnimatedList each={devices()} key={device => device.id}>
        {device => <InfoRow label={device().name} caption={connectedCaption(device().connectedAt, now())} />}
      </AnimatedList>
      <InfoRow label="Reset pairing" caption="Disconnects every phone. Each one has to scan the new code.">
        <ResetPairingButton onReset={resetPairing} disabled={!status()} />
      </InfoRow>
    </>
  );
}

export function CompanionPage(): JSX.Element {
  const api = companionApi();
  return (
    <Show when={api} fallback={<UnavailableCompanion />}>
      {available => <CompanionControls api={available()} />}
    </Show>
  );
}
