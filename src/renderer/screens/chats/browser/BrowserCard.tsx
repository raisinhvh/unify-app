/**
 * The chat's built-in browser in the feed (src/engine/browser/contract.ts, timeline item `kind: 'browser'`).
 *
 * - The chat's newest browser card is live: a slim header (globe, title, host, loader, expand) over a 16:10 preview
 *   of the latest frame. Frames are watched only while the card is on screen (or expanded). Older browser cards are
 *   one quiet "Browsed <title> <host>" row.
 * - Expanding is a shared-element zoom: a surface portaled into the chat pane grows from the preview's rect to the
 *   whole pane (header, timeline and composer of this pane only) on the Modal spring; the toolbar fades in behind
 *   it. Once settled, the page area's window rect goes to `setBounds` and the real, interactive page is drawn over
 *   it by the main process. Minimizing unsets the bounds first, then zooms back into wherever the card is now.
 * - The surface is measured once when a zoom starts; spring frames only write styles (no layout reads).
 * - Sign-in handoff (BrowserState.signIn): the card expands itself and a calm banner between the toolbar and the page
 *   asks the user to sign in, with Done / Cancel. The agent never types or sees the password.
 * - The key button fills a saved vault login (Settings, Passwords). Its menu would sit under the native page, so the
 *   page's bounds are unset while it is open (the last frame shows instead) and restored when it closes.
 *   Toolbar tooltips open upward for the same reason.
 * - Remote hosts (the phone companion: `browserApi().input` exists) have no native view. There the bounds mean "the
 *   page is shown at this size" and RemotePage turns taps, drags and typing on the frame into input; the toolbar
 *   gets a keyboard button (a user gesture, which iOS needs to raise the keyboard).
 */
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { BrowserRect, BrowserState, VaultEntry } from '@engine/browser/contract';
import {
  Button,
  Icon,
  IconButton,
  Loader,
  Menu,
  Popover,
  actionLoader,
  tooltip,
  type MenuEntry,
} from '../../../components';
import { Collapse, driveSpring, pressable, useSpring } from '../../../motion';
import type { SidebarTimelineItem } from '../../../protocol';
import { navigate } from '../../../router';
import { viewState } from '../../../store';
import { openSettingsSection } from '../../settings/SettingsScreen';
import { RemotePage, type RemotePageControls } from './RemotePage';
import {
  addressToUrl,
  browserApi,
  browserCommand,
  browserFrame,
  browserOpenRequest,
  browserState,
  clearBrowserOpenRequest,
  hostOf,
  setBrowserBounds,
  vaultApi,
  watchBrowser,
} from './browserStore';
import './browser.css';

type BrowserItem = Extract<SidebarTimelineItem, { kind: 'browser' }>;

type SignIn = NonNullable<BrowserState['signIn']>;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Below this the chrome is still hidden; it fades and settles over the rest of the zoom. */
const chromeDelay = 0.4;
/** How far (px) the toolbar slides down into place as it appears. */
const chromeTravel = 8;
/** Safety net for pane moves that change neither the page area's size nor the window (rearranged splits). */
const boundsPollMs = 400;

export function GlobeGlyph(props: { size?: number }): JSX.Element {
  return (
    <svg
      class="icon bc-globe"
      width={props.size ?? 14}
      height={props.size ?? 14}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.33333" />
      <path
        d="M2 8H14M8 2C9.6 3.7 10.4 5.7 10.4 8C10.4 10.3 9.6 12.3 8 14C6.4 12.3 5.6 10.3 5.6 8C5.6 5.7 6.4 3.7 8 2Z"
        stroke="currentColor"
        stroke-width="1.33333"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** A key, for sign-in and the vault's fill button (not in the Figma icon set yet; same 16px stroke style). */
function KeyGlyph(props: { size?: number }): JSX.Element {
  return (
    <svg
      class="icon"
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="5.33333" cy="10.6667" r="3" stroke="currentColor" stroke-width="1.33333" />
      <path
        d="M7.5 8.5L13.3333 2.66667M11.3333 4.66667L13 6.33333M9.66667 6.33333L11 7.66667"
        stroke="currentColor"
        stroke-width="1.33333"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** A keyboard, for raising the phone's keyboard over the remote page (same 16px stroke style as KeyGlyph). */
function KeyboardGlyph(props: { size?: number }): JSX.Element {
  return (
    <svg
      class="icon"
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect x="1.66667" y="3.66667" width="12.6667" height="8.66667" rx="1.66667" stroke="currentColor" stroke-width="1.33333" />
      <path
        d="M4.33333 6.33333H4.34M6.66667 6.33333H6.67333M9 6.33333H9.00667M11.3333 6.33333H11.34M5.33333 9.66667H10.6667"
        stroke="currentColor"
        stroke-width="1.33333"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** True when this card is the chat's newest browser card (only that one is live). */
function isNewestBrowserCard(chatId: string, id: string): boolean {
  const timeline = viewState.timeline[chatId] || [];
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    if (timeline[index].kind === 'browser') return timeline[index].id === id;
  }
  return true;
}

function sameRect(first: BrowserRect | undefined, second: BrowserRect): boolean {
  return !!first
    && first.x === second.x
    && first.y === second.y
    && first.width === second.width
    && first.height === second.height;
}

export function BrowserCard(props: { chatId: string; item: BrowserItem }): JSX.Element {
  const newest = createMemo(() => isNewestBrowserCard(props.chatId, props.item.id));
  const state = () => (newest() ? browserState(props.chatId) : undefined);
  const frame = () => browserFrame(props.chatId);
  const url = () => state()?.url || props.item.url || '';
  const host = () => hostOf(url());
  const title = () => state()?.title || props.item.title || host() || 'Browser';
  const closed = () => state()?.open === false;
  const loading = () => !!state()?.loading && !closed();
  const dialog = () => (closed() ? undefined : state()?.dialog);
  const signIn = () => (closed() ? undefined : state()?.signIn);

  return (
    <Show when={newest()} fallback={<BrowsedRow title={props.item.title || hostOf(props.item.url) || 'a page'} host={hostOf(props.item.url)} />}>
      <LiveBrowserCard
        chatId={props.chatId}
        title={title()}
        host={host()}
        url={url()}
        frame={frame()}
        closed={closed()}
        loading={loading()}
        canGoBack={!!state()?.canGoBack}
        canGoForward={!!state()?.canGoForward}
        dialog={dialog()?.message}
        signIn={signIn()}
      />
    </Show>
  );
}

/** An older browser card: the page it was on, no live frame. */
function BrowsedRow(props: { title: string; host: string }): JSX.Element {
  return (
    <div class="feed-entry bc-row type-caption">
      <GlobeGlyph size={14} />
      <span class="bc-row-verb">Browsed</span>
      <span class="bc-row-title">{props.title}</span>
      <Show when={props.host && props.host !== props.title}>
        <span class="bc-row-host">{props.host}</span>
      </Show>
    </div>
  );
}

interface LiveProps {
  chatId: string;
  title: string;
  host: string;
  url: string;
  frame: string | undefined;
  closed: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  dialog: string | undefined;
  signIn: SignIn | undefined;
}

function LiveBrowserCard(props: LiveProps): JSX.Element {
  let card: HTMLDivElement | undefined;
  let preview: HTMLButtonElement | undefined;
  let layer: HTMLDivElement | undefined;
  let surface: HTMLDivElement | undefined;
  let chrome: HTMLDivElement | undefined;
  let page: HTMLDivElement | undefined;
  let address: HTMLInputElement | undefined;

  const [paneRoot, setPaneRoot] = createSignal<HTMLElement>();
  const [onScreen, setOnScreen] = createSignal(false);
  /** Where the user wants the browser: expanded over the pane or back in the card. */
  const [expanded, setExpanded] = createSignal(false);
  /** The surface is mounted from the first expand frame until the collapse has fully landed. */
  const [overlay, setOverlay] = createSignal(false);
  /** Expanded and at rest: the native page is shown and follows the page area. */
  const [settled, setSettled] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  const [typed, setTyped] = createSignal('');
  /** The fill menu or its "no logins" note is open: the native page steps aside so it is not drawn over them. */
  const [fillOpen, setFillOpen] = createSignal(false);
  /** The phone companion: no native view, the page area takes input itself (RemotePage). */
  const remote = !!browserApi()?.input;
  const [remoteControls, setRemoteControls] = createSignal<RemotePageControls>();
  const [keyboardOpen, setKeyboardOpen] = createSignal(false);

  /* Zoom */

  const progress = useSpring(0, 'modal', 1);
  let from: Box = { x: 0, y: 0, width: 0, height: 0 };
  let to: Box = { x: 0, y: 0, width: 0, height: 0 };
  let radiusFrom = 10;
  let radiusTo = 0;
  /** True while spring frames own the surface's geometry; false once it sits at 100% of the pane. */
  let driven = false;

  const paint = (value: number) => {
    if (!surface || !chrome || !driven) return;
    const x = from.x + (to.x - from.x) * value;
    const y = from.y + (to.y - from.y) * value;
    const width = from.width + (to.width - from.width) * value;
    const height = from.height + (to.height - from.height) * value;
    surface.style.transform = `translate(${x}px, ${y}px)`;
    surface.style.width = `${width}px`;
    surface.style.height = `${height}px`;
    surface.style.borderRadius = `${radiusFrom + (radiusTo - radiusFrom) * value}px`;
    const reveal = Math.min(1, Math.max(0, (value - chromeDelay) / (1 - chromeDelay)));
    chrome.style.opacity = String(reveal);
    chrome.style.transform = reveal >= 1 ? '' : `translateY(${(reveal - 1) * chromeTravel}px)`;
  };

  /**
   * Measures both ends of the zoom once: the card's preview (wherever it has scrolled to, the chrome's height
   * stacked above it so the page area lands exactly on the preview) and the pane.
   */
  const measure = () => {
    if (!layer || !surface || !chrome || !preview) return false;
    const layerRect = layer.getBoundingClientRect();
    const previewRect = preview.getBoundingClientRect();
    const chromeHeight = chrome.offsetHeight;
    const previewVisible = previewRect.bottom > layerRect.top && previewRect.top < layerRect.bottom;
    // A card scrolled out of view (opened from the composer's browser indicator) zooms from the bottom of the
    // pane instead, where the indicator sits, at the preview's size.
    const width = Math.min(previewRect.width, layerRect.width);
    const height = previewRect.height + chromeHeight;
    from = previewVisible
      ? {
        x: previewRect.left - layerRect.left,
        y: previewRect.top - layerRect.top - chromeHeight,
        width: previewRect.width,
        height,
      }
      : {
        x: (layerRect.width - width) / 2,
        y: Math.max(0, layerRect.height - height),
        width,
        height: Math.min(height, layerRect.height),
      };
    to = { x: 0, y: 0, width: layerRect.width, height: layerRect.height };
    radiusFrom = parseFloat(getComputedStyle(preview).borderTopLeftRadius) || 0;
    const pane = paneRoot();
    radiusTo = pane ? parseFloat(getComputedStyle(pane).borderTopLeftRadius) || 0 : 0;
    return true;
  };

  /** The zoom came to rest: unmount after a collapse, or hand the expanded surface to CSS. */
  const landed = (value: number) => {
    if (value <= 0 && !expanded()) {
      driven = false;
      setOverlay(false);
      return;
    }
    if (value >= 1 && expanded()) {
      // CSS owns the geometry from now on, so the surface follows the pane's own size.
      driven = false;
      if (surface) {
        surface.style.transform = '';
        surface.style.width = '';
        surface.style.height = '';
        surface.style.borderRadius = '';
      }
      if (chrome) {
        chrome.style.opacity = '';
        chrome.style.transform = '';
      }
      setSettled(true);
    }
  };

  /** Starts (or redirects) the zoom toward `target` from wherever it is now. */
  const zoom = (target: 0 | 1) => {
    driven = true;
    paint(progress.value);
    driveSpring(progress, target);
    // Already there (a reverse in the same frame, reduced motion): set() schedules nothing, so land by hand.
    if (!progress.moving) landed(progress.value);
  };

  const expand = () => {
    if (expanded() || props.closed || !paneRoot()) return;
    setExpanded(true);
    // The portal renders synchronously, so the surface normally exists from here on.
    setOverlay(true);
    if (measure()) {
      zoom(1);
      return;
    }
    requestAnimationFrame(() => {
      if (expanded() && measure()) zoom(1);
    });
  };

  const collapse = () => {
    if (!expanded()) return;
    // The native view goes first: it draws above everything and would otherwise sit over the shrinking surface.
    unsetBounds();
    setSettled(false);
    setExpanded(false);
    setEditing(false);
    if (!measure()) {
      progress.jump(0);
      setOverlay(false);
      return;
    }
    zoom(0);
  };

  onMount(() => {
    const stopChange = progress.onChange(paint);
    const stopRest = progress.onRest(landed);
    onCleanup(() => {
      stopChange();
      stopRest();
    });
  });

  /* Native view bounds */

  let sentBounds: BrowserRect | undefined;

  const unsetBounds = () => {
    if (!sentBounds) return;
    sentBounds = undefined;
    setBrowserBounds(props.chatId, null);
  };

  const sendBounds = () => {
    if (!settled() || !page || !page.isConnected) {
      unsetBounds();
      return;
    }
    const rect = page.getBoundingClientRect();
    // A hidden pane (display: none, a collapsed tile) has no box: take the page away rather than float it.
    if (rect.width < 2 || rect.height < 2) {
      unsetBounds();
      return;
    }
    const next: BrowserRect = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
    if (sameRect(sentBounds, next)) return;
    sentBounds = next;
    setBrowserBounds(props.chatId, next);
  };

  createEffect(() => {
    if (!settled() || props.closed || fillOpen()) {
      unsetBounds();
      return;
    }
    sendBounds();
    const resizes = new ResizeObserver(() => sendBounds());
    if (page) resizes.observe(page);
    const pane = paneRoot();
    if (pane) resizes.observe(pane);
    const onWindowResize = () => sendBounds();
    window.addEventListener('resize', onWindowResize);
    const poll = window.setInterval(sendBounds, boundsPollMs);
    onCleanup(() => {
      resizes.disconnect();
      window.removeEventListener('resize', onWindowResize);
      window.clearInterval(poll);
    });
  });

  onCleanup(() => {
    unsetBounds();
    progress.stop();
  });

  // The browser closing while expanded leaves the last frame on the surface with the closed label.

  /* Sign-in handoff: each new request expands the card once; the user minimizes it again when they like. */

  let expandedForSignIn: number | undefined;
  createEffect(on([() => props.signIn?.startedAt, paneRoot], ([startedAt, pane]) => {
    if (startedAt === undefined || !pane || expandedForSignIn === startedAt) return;
    expandedForSignIn = startedAt;
    expand();
  }));

  /* The composer's browser indicator asked to open this chat's browser (browserStore requestBrowserOpen). */

  createEffect(on([browserOpenRequest, paneRoot], ([request, pane]) => {
    if (!request || request.chatId !== props.chatId || !pane || props.closed) return;
    clearBrowserOpenRequest();
    expand();
  }));

  /** The banner keeps its last request while it springs away after the handoff ends. */
  const [shownSignIn, setShownSignIn] = createSignal<SignIn | undefined>(props.signIn);
  createEffect(() => {
    if (props.signIn) setShownSignIn(props.signIn);
  });

  /* Frames: only while the card is on screen, or expanded. */

  const wantsFrames = createMemo(() => onScreen() || overlay());
  createEffect(() => {
    if (!wantsFrames()) return;
    watchBrowser(props.chatId, true);
    onCleanup(() => watchBrowser(props.chatId, false));
  });

  onMount(() => {
    if (!card) return;
    setPaneRoot(card.closest<HTMLElement>('.chat-pane') ?? card.closest<HTMLElement>('.timeline-pane') ?? undefined);
    const visibility = new IntersectionObserver(entries => {
      for (const entry of entries) setOnScreen(entry.isIntersecting);
    });
    visibility.observe(card);
    onCleanup(() => visibility.disconnect());
  });

  /* Keys */

  createEffect(() => {
    if (!expanded()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as Node | null;
      const pane = paneRoot();
      const unfocused = !target || target === document || target === document.body;
      if (!unfocused && pane && !pane.contains(target)) return;
      if (target === address && editing()) {
        // First Escape in the address field drops the edit; the next one minimizes.
        event.preventDefault();
        setEditing(false);
        address?.blur();
        return;
      }
      event.preventDefault();
      collapse();
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  /* Address field */

  const shownAddress = () => (editing() ? typed() : props.url);
  createEffect(on(() => props.url, () => {
    if (!editing()) setTyped(props.url);
  }));

  const submitAddress = () => {
    const next = addressToUrl(typed());
    setEditing(false);
    address?.blur();
    if (next) browserCommand(props.chatId, { type: 'navigate', url: next });
  };

  /** Close ends the session, so it asks first; Minimize is the way back to the chat. */
  const [confirmingClose, setConfirmingClose] = createSignal(false);
  createEffect(() => {
    if (!expanded() || props.closed) setConfirmingClose(false);
  });

  const closeBrowser = () => {
    setConfirmingClose(false);
    collapse();
    browserCommand(props.chatId, { type: 'close' });
  };

  return (
    <div class="feed-entry bc-card" classList={{ 'bc-card-closed': props.closed }} ref={card}>
      <div class="bc-header">
        <GlobeGlyph />
        <span class="bc-title type-caption">{props.title}</span>
        <Show when={props.host && props.host !== props.title}>
          <span class="bc-host type-caption">{props.host}</span>
        </Show>
        <Show when={props.loading}>
          <span class="bc-loading" role="status" aria-label="Loading">
            <Loader id={actionLoader.loading} size={12} />
          </span>
        </Show>
        <span class="bc-spacer" />
        <Show when={!props.closed}>
          <IconButton
            class="bc-expand"
            icon="maximize"
            label="Expand browser"
            size="small"
            tooltipPlacement="bottom-end"
            onClick={expand}
          />
        </Show>
      </div>
      <Show when={props.dialog}>
        <DialogBanner message={props.dialog!} />
      </Show>
      <Collapse open={!!props.signIn}>
        <Show when={shownSignIn()}>
          {request => <SignInBanner chatId={props.chatId} request={request()} compact />}
        </Show>
      </Collapse>
      <button
        type="button"
        class="bc-preview"
        classList={{ 'bc-preview-away': overlay() }}
        ref={preview}
        disabled={props.closed}
        aria-label={props.closed ? 'Browser closed' : 'Expand browser'}
        onClick={expand}
      >
        <FrameView frame={props.frame} closed={props.closed} loading={props.loading} />
      </button>
      <Show when={overlay() && paneRoot()}>
        {pane => (
          <Portal mount={pane()}>
            <div class="bc-layer" ref={layer}>
              <div
                class="bc-surface"
                classList={{
                  'bc-surface-settled': settled(),
                  'bc-remote': remote,
                }}
                ref={surface}
                role="dialog"
                aria-label={`Browser: ${props.title}`}
              >
                <div class="bc-chrome" ref={chrome}>
                  <div class="bc-toolbar">
                    <IconButton
                      icon="close"
                      class="bc-close"
                      label="Close browser"
                      size="small"
                      tooltipPlacement="top-start"
                      disabled={props.closed}
                      onClick={() => setConfirmingClose(open => !open)}
                    />
                    <IconButton
                      icon="chevronRight"
                      class="bc-back"
                      label="Back"
                      size="small"
                      tooltipPlacement="top-start"
                      disabled={!props.canGoBack || props.closed}
                      onClick={() => browserCommand(props.chatId, { type: 'back' })}
                    />
                    <IconButton
                      icon="chevronRight"
                      label="Forward"
                      size="small"
                      tooltipPlacement="top-start"
                      disabled={!props.canGoForward || props.closed}
                      onClick={() => browserCommand(props.chatId, { type: 'forward' })}
                    />
                    <IconButton
                      icon={props.loading ? 'stop' : 'refresh'}
                      label={props.loading ? 'Stop' : 'Reload'}
                      size="small"
                      tooltipPlacement="top-start"
                      disabled={props.closed}
                      onClick={() => browserCommand(props.chatId, { type: props.loading ? 'stop' : 'reload' })}
                    />
                    <label class="bc-address-field">
                      <GlobeGlyph size={13} />
                      <input
                        ref={address}
                        class="bc-address type-caption"
                        value={shownAddress()}
                        spellcheck={false}
                        autocomplete="off"
                        aria-label="Address"
                        disabled={props.closed}
                        onFocus={event => {
                          setTyped(props.url);
                          setEditing(true);
                          event.currentTarget.select();
                        }}
                        onBlur={() => setEditing(false)}
                        onInput={event => setTyped(event.currentTarget.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            submitAddress();
                          }
                        }}
                      />
                    </label>
                    <span class="bc-toolbar-title type-caption">{props.title}</span>
                    <FillButton
                      chatId={props.chatId}
                      host={props.host}
                      disabled={props.closed}
                      onOpenChange={setFillOpen}
                    />
                    <Show when={remote}>
                      <button
                        type="button"
                        class="icon-button icon-button-small bc-keyboard"
                        classList={{ active: keyboardOpen() }}
                        aria-label={keyboardOpen() ? 'Hide keyboard' : 'Show keyboard'}
                        aria-pressed={keyboardOpen()}
                        disabled={props.closed || !settled()}
                        ref={element => pressable(element)}
                        // Keeps the hidden textarea focused, so the click can lower the keyboard instead of re-raising it.
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => remoteControls()?.toggleKeyboard()}
                      >
                        <KeyboardGlyph />
                      </button>
                    </Show>
                    <IconButton
                      icon="minimize"
                      label="Minimize (back to chat)"
                      size="small"
                      tooltipPlacement="top-end"
                      onClick={collapse}
                    />
                  </div>
                  <Collapse open={confirmingClose()}>
                    <div class="bc-signin bc-confirm-close" role="alertdialog" aria-label="Close browser?">
                      <span class="bc-signin-text">
                        <span class="bc-signin-title type-caption">Close the browser?</span>
                        <span class="bc-signin-message type-caption">
                          This ends the browser session. Minimize keeps it running.
                        </span>
                      </span>
                      <span class="bc-signin-actions">
                        <Button variant="text" onClick={() => setConfirmingClose(false)}>
                          Cancel
                        </Button>
                        <Button variant="primary" class="bc-signin-done" onClick={closeBrowser}>
                          Close
                        </Button>
                      </span>
                    </div>
                  </Collapse>
                  <Show when={props.dialog}>
                    <DialogBanner message={props.dialog!} />
                  </Show>
                  <Collapse open={!!props.signIn}>
                    <Show when={shownSignIn()}>
                      {request => <SignInBanner chatId={props.chatId} request={request()} />}
                    </Show>
                  </Collapse>
                </div>
                <div class="bc-page" classList={{ 'bc-page-closed': props.closed }} ref={page}>
                  <FrameView frame={props.frame} closed={props.closed} loading={props.loading} />
                  <Show when={remote && settled() && !props.closed}>
                    <RemotePage
                      chatId={props.chatId}
                      onControls={setRemoteControls}
                      onKeyboardChange={setKeyboardOpen}
                    />
                  </Show>
                </div>
              </div>
            </div>
          </Portal>
        )}
      </Show>
    </div>
  );
}

function DialogBanner(props: { message: string }): JSX.Element {
  return (
    <div class="bc-dialog type-caption" role="status">
      <span class="bc-dialog-label">Page asked:</span>
      <span class="bc-dialog-message">{props.message}</span>
    </div>
  );
}

/**
 * The agent handed the page to the user to sign in. Calm, not alarming: a key, where to sign in, the agent's
 * reason, and Done / Cancel. `compact` is the narrow card's version.
 */
function SignInBanner(props: { chatId: string; request: SignIn; compact?: boolean }): JSX.Element {
  const heading = () => (props.request.host ? `Sign in to ${props.request.host}` : 'Sign in');
  return (
    <div class="bc-signin" classList={{ 'bc-signin-compact': props.compact }} role="status">
      <span class="bc-signin-badge">
        <KeyGlyph size={props.compact ? 13 : 14} />
      </span>
      <span class="bc-signin-text">
        <span class="bc-signin-title type-caption">{heading()}</span>
        <Show when={props.request.message}>
          <span class="bc-signin-message type-caption">{props.request.message}</span>
        </Show>
      </span>
      <span class="bc-signin-actions">
        <Button
          variant="text"
          class="bc-signin-cancel"
          onClick={() => browserCommand(props.chatId, { type: 'signInCancel' })}
        >
          Cancel
        </Button>
        <Button
          variant="primary"
          class="bc-signin-done"
          onClick={() => browserCommand(props.chatId, { type: 'signInDone' })}
        >
          Done
        </Button>
      </span>
    </div>
  );
}

/**
 * Fills a saved login into the page (main does it; nothing reaches the agent). One match fills at once, several
 * open a menu to pick from, none opens a note linking to Settings. Hidden when the host has no vault.
 */
function FillButton(props: {
  chatId: string;
  host: string;
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
}): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  const [entries, setEntries] = createSignal<VaultEntry[]>([]);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [emptyOpen, setEmptyOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const anyOpen = () => menuOpen() || emptyOpen();

  createEffect(() => props.onOpenChange(anyOpen()));
  onCleanup(() => props.onOpenChange(false));

  const fill = (entryId: string) => browserCommand(props.chatId, { type: 'fillLogin', entryId });

  const toggle = async () => {
    const vault = vaultApi();
    if (!vault || busy() || props.disabled) return;
    if (anyOpen()) {
      setMenuOpen(false);
      setEmptyOpen(false);
      return;
    }
    setBusy(true);
    let found: VaultEntry[] = [];
    try {
      found = await vault.matches(props.chatId);
    } catch {
      found = [];
    }
    setBusy(false);
    setEntries(found);
    if (found.length === 1) {
      fill(found[0].id);
      return;
    }
    if (found.length === 0) {
      setEmptyOpen(true);
      return;
    }
    setMenuOpen(true);
  };

  const menuItems = (): MenuEntry[] => [
    { kind: 'group', label: 'Fill login' },
    ...entries().map(entry => ({
      id: entry.id,
      label: entry.label || entry.username,
      hint: entry.label ? entry.username : hostOf(entry.origin),
    })),
  ];

  const openSettings = () => {
    setEmptyOpen(false);
    openSettingsSection('passwords');
    navigate('settings');
  };

  return (
    <Show when={vaultApi()}>
      <button
        type="button"
        class="icon-button icon-button-small bc-fill"
        classList={{ active: anyOpen() }}
        aria-label="Fill saved login"
        aria-haspopup="menu"
        aria-expanded={anyOpen()}
        disabled={props.disabled}
        ref={element => {
          setAnchor(element);
          pressable(element);
          // Above, not below: the native page draws over anything under the toolbar.
          tooltip(element, 'Fill saved login', { placement: 'top-end' });
        }}
        onClick={() => void toggle()}
      >
        <KeyGlyph />
      </button>
      <Menu
        anchor={anchor()}
        open={menuOpen()}
        onClose={() => setMenuOpen(false)}
        onSelect={fill}
        items={menuItems()}
        placement="bottom-end"
        highlightFirst
      />
      <Popover
        anchor={anchor()}
        open={emptyOpen()}
        onClose={() => setEmptyOpen(false)}
        placement="bottom-end"
        class="bc-fill-empty"
      >
        <span class="bc-fill-empty-text type-caption">
          {props.host ? `No saved logins for ${props.host}` : 'No saved logins for this page'}
        </span>
        <Button
          variant="text"
          class="bc-fill-empty-link"
          trailingIcon="chevronRight"
          onClick={openSettings}
        >
          Add in Settings
        </Button>
      </Popover>
    </Show>
  );
}

/** The latest frame, a quiet placeholder before the first one, and the closed label over a dimmed last frame. */
function FrameView(props: { frame: string | undefined; closed: boolean; loading: boolean }): JSX.Element {
  return (
    <>
      <Show
        when={props.frame}
        fallback={
          <span class="bc-empty type-caption">
            <Show when={!props.closed} fallback={<GlobeGlyph size={16} />}>
              <Loader id={actionLoader.loading} size={14} />
            </Show>
            <span>{props.closed ? 'Browser closed' : 'Opening browser'}</span>
          </span>
        }
      >
        <img class="bc-frame" src={props.frame} alt="" draggable={false} />
      </Show>
      <Show when={props.closed && props.frame}>
        <span class="bc-closed-label type-caption">
          <Icon name="close" size={12} />
          Browser closed
        </span>
      </Show>
    </>
  );
}
