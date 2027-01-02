/**
 * Mobile companion protocol: the shared contract between the desktop bridge (src/main/companion/) and the phone web app
 * (companion/, hosted on GitHub Pages). Type-only on the phone side; keep this file free of runtime imports.
 *
 * Transport: one WebSocket at `wss://<tunnel host>/ws`, JSON text frames, one envelope per frame.
 * The phone must send `hello` within 5 seconds of connecting or the socket is closed.
 */
import type { SidebarHostMessage, SidebarWebviewMessage } from '../../engine/sidebar/view';
import type { BrowserState, BrowserUserCommand, BrowserUserInput, BrowserViewport } from '../../engine/browser/contract';

export const COMPANION_PROTOCOL_VERSION = 1;

/**
 * Where the phone app is hosted (separate public repo raisinhvh/unify-companion, GitHub Pages).
 * The pair link is `${COMPANION_APP_URL}#pair=<base64url(JSON PairPayload)>`.
 * The phone app keeps its own copy of these types (it cannot import from this repo).
 */
export const COMPANION_APP_URL = 'https://raisinhvh.github.io/unify-companion/';

/** Encoded into the QR code / pair link. The fragment never reaches any server. */
export interface PairPayload {
  /** WebSocket URL, e.g. "wss://abc-def.trycloudflare.com/ws". */
  u: string;
  /** Pairing token, 43 chars base64url (32 random bytes). */
  t: string;
  /** Computer name shown on the phone. */
  n: string;
  /** Protocol version. */
  v: number;
  /**
   * Relay base URL, e.g. "https://unify-companion-relay.alice.workers.dev" (no trailing slash). Present only when
   * Cloudflare is connected in Settings. The quick-tunnel host changes on every restart; when `u` stops answering the
   * phone asks the relay for the current one (see Relay below) instead of needing a new scan.
   */
  r?: string;
}

/**
 * Relay: a tiny Cloudflare Worker (script name COMPANION_RELAY_SCRIPT) deployed to the user's OWN free Cloudflare
 * account from Settings > Mobile companion, backed by one Workers KV namespace (title COMPANION_RELAY_SCRIPT,
 * binding HOSTS). Many PCs on one account share it; each PC is keyed by its pairing token.
 *
 *   key            relayKey(token) = base64url(SHA-256(utf8("unify-relay:" + token))), no padding. The phone computes
 *                  it with crypto.subtle, the desktop with node:crypto.
 *   GET  {r}/v1/health        200 "ok"
 *   GET  {r}/v1/hosts/{key}   200 { url: string, updatedAt: number } | 404. `url` is the current `u` (wss://.../ws).
 *   PUT  {r}/v1/hosts/{key}   body { url, token } -> 204. The Worker recomputes relayKey(token) and answers 403 unless
 *                             it equals {key}; `url` must match ^wss://[a-z0-9-]+\.trycloudflare\.com/ws$ (else 400).
 *                             Stored with a 30-day expirationTtl, refreshed on every publish.
 *   CORS           every response carries Access-Control-Allow-Origin: *; OPTIONS answers 204 with
 *                  Allow-Methods GET, PUT, OPTIONS and Allow-Headers content-type.
 *
 * The desktop publishes on every new tunnel URL (startup and every quick-tunnel reconnect). The API token is used
 * only to deploy and is never stored; Disconnect just forgets the relay locally (the Worker stays in the account).
 */
export const COMPANION_RELAY_SCRIPT = 'unify-companion-relay';
export const COMPANION_RELAY_KEY_PREFIX = 'unify-relay:';

/** Cloudflare "Create API token" page with the permissions the relay deploy needs already ticked. */
export const COMPANION_CLOUDFLARE_TOKEN_URL = 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys='
  + encodeURIComponent(JSON.stringify([
    { key: 'workers_scripts', type: 'edit' },
    { key: 'workers_kv_storage', type: 'edit' },
    { key: 'account_settings', type: 'read' },
  ]))
  + '&name=' + encodeURIComponent('Unify companion') + '&accountId=*&zoneId=all';

/**
 * UI messages the phone may post into the engine. Everything else is rejected by the bridge.
 * Rules the bridge enforces:
 * - Phone actions never change the desktop's active chat. `newSession` from the phone must carry
 *   `background: true` and a phone-generated `id` (UUID); the engine then creates the chat with that id without
 *   selecting it (engine option added for the companion), so the phone can subscribe to it right away.
 * - `renameSession` with an empty name is rejected (the engine would open a desktop input box).
 * - `setApproval`, `selectModel`, `selectEffort`, `selectSpeed` change the same global settings the desktop composer
 *   does (the phone composer has the same model picker and slash menu, e.g. `/permissions`). Slash commands typed in
 *   the phone composer are sent as ordinary `sendPrompt` text, exactly like the desktop.
 * - Approvals render exactly like the desktop chat: Allow / Always allow (when `canAlwaysAllow`) / Deny buttons.
 * - `setUnifyFeature` is accepted only for `power.shutdownWhenIdle` with a boolean value (the phone's Shut down PC
 *   button); `cancelShutdown` cancels it, like the desktop title-bar indicator and countdown overlay.
 */
export const COMPANION_ALLOWED_POSTS = [
  'sendPrompt',
  'cancel',
  'approvalResponse',
  'questionResponse',
  'tuningChange',
  'tuningAction',
  'todoTick',
  'todoAdd',
  'todoRemove',
  'todoClearDone',
  'todoReport',
  'unqueue',
  'editMessage',
  'forkChat',
  'refreshUsage',
  'newSession',
  'renameSession',
  'deleteSession',
  'cancelScheduledPrompt',
  'sendScheduledPromptNow',
  'stopBackgroundProcess',
  'setApproval',
  'selectModel',
  'selectEffort',
  'selectSpeed',
  'setUnifyFeature',
  'cancelShutdown',
] as const;
export type CompanionAllowedPost = (typeof COMPANION_ALLOWED_POSTS)[number];

/**
 * Outbox: what the phone does while the PC is unreachable. Each op is an ordinary allowed post, kept on the phone
 * until the PC acks its id.
 * - Direct: after `welcome` and before `subscribe`, the phone sends every kept op as one `outbox`, oldest first.
 * - Relay: meanwhile a copy waits in the phone's mailbox (see Mailbox), so the PC can apply it with the phone closed.
 * - The PC runs ops in order through the same checks as `post`, remembers applied ids across restarts (capped) and
 *   acks repeats without running them, so an op that arrives both ways runs once. An op it refuses is acked too.
 * - After an `outboxAck` the phone drops those ops and rewrites or deletes its mailbox.
 */
export interface CompanionOutboxOp {
  /** UUID. */
  id: string;
  /** When the user did it (ms). */
  at: number;
  message: SidebarWebviewMessage;
}

/** Posts the phone may keep for later. `newSession` still needs `background: true` and an `id`. */
export const COMPANION_OFFLINE_POSTS = [
  'todoTick',
  'todoAdd',
  'todoRemove',
  'todoClearDone',
  'todoReport',
  'sendPrompt',
  'newSession',
  'renameSession',
  'deleteSession',
  'cancelScheduledPrompt',
] as const satisfies readonly CompanionAllowedPost[];

/**
 * Mailbox: the relay Worker also keeps one encrypted box per phone, so ops reach the PC once it is back.
 *
 *   auth           base64url(SHA-256(utf8(COMPANION_MAILBOX_AUTH_PREFIX + token)))
 *   id             base64url(SHA-256(utf8(COMPANION_MAILBOX_ID_PREFIX + auth)))
 *   key            SHA-256(utf8(COMPANION_MAILBOX_KEY_PREFIX + token)), raw 32 bytes, AES-256-GCM
 *   body           base64url(iv (12 random bytes) + ciphertext + tag (16)) of the JSON CompanionMailboxBox
 *   Every call sends `Authorization: Bearer <auth>`; the Worker answers 403 unless it hashes to {id}. It never sees
 *   the token, so it can neither read a box nor act as the phone.
 *
 *   PUT    {r}/v1/mail/{id}/{device}   text body -> 204, 413 over COMPANION_MAILBOX_LIMIT characters. 30-day TTL
 *   DELETE {r}/v1/mail/{id}/{device}   204
 *   GET    {r}/v1/mail/{id}            200 { boxes: { device: string; body: string }[] }
 *   GET    {r}/v1/version              200 { version: number }. 404 on a Worker deployed before the mailbox.
 *   {device} is a UUID the phone keeps. CORS additionally allows DELETE and the authorization header.
 *
 * Workers KV on the free plan allows about 1,000 writes and 1,000 lists a day and can be up to 60 s behind. So the
 * phone writes (debounced) only while the PC is unreachable, and the PC lists only at start, when the tunnel comes
 * up, after sleep and every 5 minutes. The PC deletes a box only when its body is still the one it applied.
 */
export const COMPANION_MAILBOX_AUTH_PREFIX = 'unify-mailbox-auth:';
export const COMPANION_MAILBOX_ID_PREFIX = 'unify-mailbox:';
export const COMPANION_MAILBOX_KEY_PREFIX = 'unify-mailbox-key:';
export const COMPANION_MAILBOX_LIMIT = 10_000_000;
/** What `/v1/version` answers; raise it whenever the Worker changes. */
export const COMPANION_RELAY_VERSION = 2;

export interface CompanionMailboxBox {
  v: 1;
  ops: CompanionOutboxOp[];
}

/** Phone -> desktop. */
export type CompanionClientEnvelope =
  | { type: 'outbox'; ops: CompanionOutboxOp[] }
  /**
   * Chats to keep readable offline (at most 20 ids; the phone asks only for those changed since its copy). Answered
   * by one `offlineChat` each, prepared one at a time in the background.
   */
  | { type: 'offlineChats'; chatIds: string[] }
  | { type: 'hello'; token: string; device: string; protocol: number }
  /** Chat whose full stream the phone wants; null for none (chat list only). The bridge answers with that chat's timeline. */
  | { type: 'subscribe'; chatId: string | null; visible?: boolean }
  /** `sendPrompt` and `cancel` must carry `chatId`. */
  | { type: 'post'; message: SidebarWebviewMessage }
  /**
   * Web Push (free, no relay): the desktop sends pushes straight to the phone browser's push service with its own
   * VAPID key. `subscription` is PushSubscription.toJSON(); null unsubscribes this device.
   */
  | { type: 'push'; subscription: { endpoint: string; keys: { p256dh: string; auth: string } } | null }
  | { type: 'ping' }
  /** The app on the phone's screen (see Apps below), null for none or while the phone is hidden. */
  | { type: 'watchApp'; app: string | null }
  /**
   * Built-in browser (src/engine/browser/contract.ts), see "Browser" below. chatId at most 128 chars; the bridge
   * drops anything malformed. Stopping, disconnecting or a new hello undoes this phone's watch and viewport.
   */
  | { type: 'browserWatch'; chatId: string; watching: boolean }
  /** The phone's expanded page area (CSS px, each side 100-4000), or null when the card is minimized. */
  | { type: 'browserViewport'; chatId: string; viewport: BrowserViewport | null }
  /** Toolbar commands. `fillLogin` is refused (the vault stays on the PC). */
  | { type: 'browserCommand'; chatId: string; command: BrowserUserCommand }
  | { type: 'browserInput'; chatId: string; input: BrowserUserInput };

/**
 * Push payloads (JSON, encrypted per RFC 8291) sent when an approval/question arrives or a turn finishes and no
 * phone socket has that chat subscribed and visible: { title, body, chatId, kind: 'approval' | 'question' | 'done' }.
 * Push subscriptions survive tunnel restarts; they are dropped on Reset pairing or a 404/410 from the push service.
 */
export interface CompanionPushPayload {
  title: string;
  body: string;
  chatId: string;
  kind: 'approval' | 'question' | 'done';
}

/** Desktop -> phone. */
export type CompanionServerEnvelope =
  /** Sent after a valid hello. `snapshot` replays the latest global state (see below) in order. */
  | { type: 'welcome'; host: { name: string; version: string }; snapshot: SidebarHostMessage[]; mediaBase: string; vapidPublicKey: string; apps?: string[] }
  | { type: 'host'; message: SidebarHostMessage }
  /** These ops are done (or refused); the phone forgets them. */
  | { type: 'outboxAck'; ids: string[] }
  /** One chat's messages in order, ending with `chatLoaded`; replaying them shows the chat as it was. */
  | { type: 'offlineChat'; chatId: string; messages: SidebarHostMessage[] }
  /** Sent just before the bridge closes the socket. */
  | { type: 'denied'; reason: 'bad-token' | 'protocol' | 'timeout' | 'disabled' | 'replaced' }
  | { type: 'pong' }
  /** Every state change of any chat's browser, to every phone; also sent for the chat on each `subscribe`. */
  | { type: 'browserState'; state: BrowserState }
  /** JPEG data URL, only to phones watching that chat. */
  | { type: 'browserFrame'; chatId: string; dataUrl: string }
  /** Answer to this phone's `tap`: whether an editable element now has focus. */
  | { type: 'browserFocus'; chatId: string; editable: boolean };

/**
 * Browser: the phone uses the chat's built-in browser like the desktop card does.
 * - Frames: while any phone watches a chat, its frames go to that phone (same ~4/s, only on change). A phone with a
 *   viewport set gets sharp frames (2x its viewport); otherwise preview-sized ones (640 wide). Frames are skipped
 *   for a phone whose socket has more than ~1 MB buffered, so a slow link drops frames instead of lagging.
 * - Viewport: while a phone's viewport is set and the desktop has not attached the page to a window, main resizes
 *   the page to that size and emulates a mobile device (Emulation.setDeviceMetricsOverride, mobile, 2x). The latest
 *   phone to set one wins. Cleared when every phone unsets it (or disconnects), or while the desktop attaches.
 * - Input: applied at once, outside the agent queue. A tap triggers an immediate frame and a `browserFocus` answer.
 */

/**
 * Apps (Creatives, ...): appChannels.ts lists each one, and both sides read that list.
 * - `welcome.apps` names the apps this PC can show on a phone. Missing on a Unify from before apps.
 * - Requests go in ordinary `post` envelopes with a `requestId`. The answer goes to the phone that asked and nobody else.
 * - An app's own messages go only to phones that sent `watchApp` for it, as `host` envelopes.
 * - Files: GET ${tunnel}/apps/<token>/creatives/<creative id>/<media or layers>/<name>, with ranges. The token is in
 *   the path because the app builds more addresses from a folder's address.
 */

/**
 * What the bridge forwards (`host` envelopes):
 * - Always (every chat): sessionState, sessionDeleted, runState, queueState, approvalRequest, approvalResolved,
 *   questionRequest, questionResolved, usageState, agentRoster, approvalState, modelState, scheduledPromptsState,
 *   todoState, error.
 * - Only for the subscribed chat (matched by sessionId / chatId): timelineState, chatLoaded, userMessage,
 *   assistantDelta, assistantMessage, toolEvent (with sessionId), subagentEvent, mediaMessage, noteMessage,
 *   workflowEvent, appEvent, jobState, backgroundProcesses, chatDiffState (read-only on the phone), agentMessage.
 *   Goal: everything a Unify chat shows on the desktop also shows on the phone.
 * - Never: anything else (editor, diff, settings, voice, uiRequest, ...).
 *
 * `welcome.snapshot` contains, in this order: the latest sessionState, usageState, agentRoster, approvalState and
 * modelState seen; the latest runState and queueState of every chat; then every approvalRequest / questionRequest
 * that has not been resolved yet.
 *
 * Media: mediaMessage items name files under Unify's media folder. The phone loads them from
 * `${mediaBase}/<file>?token=<token>` (served by the bridge over the same tunnel, GET only, token required).
 */

/** Desktop settings UI <-> Electron main (preload `window.unify.companion`). */
export interface CompanionStatus {
  enabled: boolean;
  state: 'off' | 'downloading' | 'starting' | 'online' | 'error';
  /** 0-100 while the tunnel binary downloads. */
  downloadPercent?: number;
  /** Public tunnel base URL once online, e.g. "https://abc-def.trycloudflare.com". */
  publicUrl?: string;
  /** Pair link (COMPANION_APP_URL + #pair=...), once online. */
  pairUrl?: string;
  /** SVG markup of the pair link's QR code, once online. */
  qrSvg?: string;
  devices: { id: string; name: string; connectedAt: number }[];
  error?: string;
  /** The Cloudflare relay that keeps phones paired across restarts (always present). */
  cloudflare: CompanionCloudflareStatus;
}

export interface CompanionCloudflareStatus {
  /**
   * disconnected   no relay; the pair link changes on every restart
   * connecting     connectCloudflare is running; `step` says what it is doing
   * connected      relay deployed; pair links carry `r`
   * error          the last connect failed (`error`); nothing was saved
   */
  state: 'disconnected' | 'connecting' | 'connected' | 'error';
  /** While connecting: "Checking token", "Setting up workers.dev", "Creating storage", "Deploying relay". */
  step?: string;
  /** Cloudflare account the relay lives in, once connected. */
  accountName?: string;
  /** Relay base URL, once connected (same value as PairPayload.r). */
  relayUrl?: string;
  /** The deployed Worker is older than COMPANION_RELAY_VERSION: phone changes wait on the phone until it is connected again. */
  outdated?: boolean;
  /** Last connect error, or the last failed publish of the tunnel URL while connected. Plain sentence for the UI. */
  error?: string;
}

export interface CompanionPreloadApi {
  getStatus(): Promise<CompanionStatus>;
  setEnabled(enabled: boolean): Promise<CompanionStatus>;
  /** New token: every paired phone is disconnected and must scan again. */
  resetPairing(): Promise<CompanionStatus>;
  /**
   * Verifies the API token, deploys the relay to that Cloudflare account and remembers the relay (not the token).
   * Progress and the result arrive through onStatus (`cloudflare`); resolves with the final status, never rejects.
   * While online, the pair link and QR code gain `r` (phones paired earlier scan once more).
   */
  connectCloudflare(apiToken: string): Promise<CompanionStatus>;
  /** Forgets the relay on this PC (the Worker stays in the account). The pair link drops `r`. */
  disconnectCloudflare(): Promise<CompanionStatus>;
  onStatus(listener: (status: CompanionStatus) => void): () => void;
}
