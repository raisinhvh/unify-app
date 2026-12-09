/**
 * Built-in agent browser: the shared contract between the engine (the `browser` agent tool), the Electron main
 * process (which owns the WebContentsViews and drives them over the DevTools protocol) and the renderer (the
 * browser card in the chat timeline).
 *
 * - There is one browser per chat, keyed by the chat's record id. A chat's subagents share it.
 * - Every browser uses the persistent session partition BROWSER_PARTITION, so sign-ins survive restarts.
 * - The engine never imports Electron. The main process registers its controller with `configureBrowser` before the
 *   engine activates; the engine reads it with `browserController()`.
 * - Main pushes BrowserState to every window on `unify:browser-state` and preview frames on `unify:browser-frame`
 *   (only to windows that asked to watch that chat).
 */

export const BROWSER_PARTITION = 'persist:unify-browser';

/** Name of the single agent tool. */
export const BROWSER_TOOL = 'browser';

/** Target of an action: a ref from the latest snapshot, a CSS selector, or viewport coordinates in CSS pixels. */
export interface BrowserTarget {
    ref?: number;
    selector?: string;
    x?: number;
    y?: number;
}

export type BrowserAction =
    | { type: 'open'; url?: string }
    | { type: 'navigate'; url: string }
    | { type: 'snapshot' }
    | { type: 'screenshot'; fullPage?: boolean }
    | ({ type: 'click'; double?: boolean } & BrowserTarget)
    | ({ type: 'type'; text: string; clear?: boolean; submit?: boolean } & BrowserTarget)
    | { type: 'press'; key: string }
    | ({ type: 'scroll'; direction?: 'up' | 'down' | 'left' | 'right'; amount?: number } & BrowserTarget)
    | ({ type: 'select'; value: string } & BrowserTarget)
    | ({ type: 'hover' } & BrowserTarget)
    | { type: 'back' }
    | { type: 'forward' }
    | { type: 'reload' }
    | { type: 'wait'; ms?: number; text?: string; selector?: string }
    | { type: 'evaluate'; expression: string }
    | { type: 'tabs'; action: 'list' | 'new' | 'switch' | 'close'; index?: number; url?: string }
    | { type: 'dialog'; accept: boolean; text?: string }
    /**
     * Hands the page to the user to sign in themselves, then resolves when they click Done or Cancel (or after
     * 10 minutes). Agents use this instead of typing credentials. `reason` is shown to the user.
     */
    | { type: 'sign_in'; reason?: string }
    | { type: 'close' };

export type BrowserActionType = BrowserAction['type'];

export interface BrowserRunOptions {
    /** Attach a viewport screenshot to the result. `screenshot` actions always attach one. */
    screenshot?: boolean;
}

export interface BrowserActionResult {
    /** What happened, then the page's URL and title. */
    text: string;
    /** Numbered interactive elements plus bounded visible page text, after the action settled. Omitted for close. */
    snapshot?: string;
    /** Base64 JPEG (no data: prefix). */
    screenshot?: string;
    isError?: boolean;
}

/** Live state of one chat's browser, pushed whenever it changes (navigation, title, loading, tabs, open/close). */
export interface BrowserState {
    chatId: string;
    open: boolean;
    url: string;
    title: string;
    loading: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    tabCount: number;
    activeTab: number;
    /** Set while a JavaScript dialog (alert/confirm/prompt) is waiting for an answer. */
    dialog?: { kind: string; message: string };
    /**
     * Set while an agent's `sign_in` action waits for the user. The card expands itself, shows the message and
     * Done / Cancel, and the user signs in on the live page (optionally with the vault's fill button).
     */
    signIn?: { message: string; host: string; startedAt: number };
}

/** Implemented by the Electron main process (src/main/browser/). */
export interface BrowserController {
    /** Runs one agent action, opening the chat's browser first when needed. Resolves within ~45 s. */
    run(chatId: string, action: BrowserAction, options?: BrowserRunOptions): Promise<BrowserActionResult>;
    state(chatId: string): BrowserState | undefined;
    /** Called for every state change of any chat's browser. Returns an unsubscribe function. */
    onState(listener: (state: BrowserState) => void): () => void;
    /** Closes a chat's browser (chat deleted). */
    close(chatId: string): Promise<void>;
}

let controller: BrowserController | undefined;

export function configureBrowser(next: BrowserController | undefined): void {
    controller = next;
}

export function browserController(): BrowserController | undefined {
    return controller;
}

/** Window rect in CSS pixels of the renderer that sent it (main converts with the window's zoom factor). */
export interface BrowserRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** User toolbar actions from the card. */
export type BrowserUserCommand =
    | { type: 'back' }
    | { type: 'forward' }
    | { type: 'reload' }
    | { type: 'stop' }
    | { type: 'navigate'; url: string }
    | { type: 'close' }
    /** Ends a pending sign-in handoff: the user finished signing in. */
    | { type: 'signInDone' }
    /** Ends a pending sign-in handoff: the user declined. The agent is told the user cancelled. */
    | { type: 'signInCancel' }
    /** Fills a saved vault login into the active page. Main does it; the agent never sees the values. */
    | { type: 'fillLogin'; entryId: string };

/**
 * Direct user input from a remote viewer (the phone companion), which has no native view to touch. Applied to the
 * chat's active page at once over CDP, outside the agent queue (like the desktop user's own clicks).
 * `x`/`y` and the scroll deltas are FRACTIONS of the page viewport (0..1 from the top-left of the latest frame), so
 * they stay correct while the viewport size changes; main multiplies by the viewport's CSS size.
 */
export type BrowserUserInput =
    /** A click at a point. Main answers the sender with `focus` (whether an editable element now has focus). */
    | { type: 'tap'; x: number; y: number }
    /** A mouse wheel at a point; positive deltaY scrolls the page content up (like a wheel moving down). */
    | { type: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
    /** Text inserted at the focused element (Input.insertText). */
    | { type: 'text'; text: string }
    /** One key, same names as the agent's `press` action (Enter, Backspace, Tab, ArrowLeft, ...). */
    | { type: 'key'; key: string };

/** Size of a remote viewer's page area in CSS pixels; main emulates a mobile viewport of this size. */
export interface BrowserViewport {
    width: number;
    height: number;
}

/**
 * `window.unify.browser` (src/preload/index.ts; typed for the renderer in src/renderer/bridge.ts).
 * IPC channels: unify:browser-state-get (invoke), unify:browser-watch, unify:browser-bounds, unify:browser-command
 * (send), unify:browser-state and unify:browser-frame (main to renderer).
 */
export interface UnifyBrowserApi {
    /** Current state of a chat's browser, or undefined when it never opened. */
    state(chatId: string): Promise<BrowserState | undefined>;
    onState(listener: (state: BrowserState) => void): () => void;
    /**
     * While watching, main sends this window preview frames of the chat's browser (JPEG data URLs, about 4 per
     * second while the page changes, none while it is idle). The card watches only while it is on screen.
     */
    watch(chatId: string, watching: boolean): void;
    onFrame(listener: (chatId: string, dataUrl: string) => void): () => void;
    /**
     * Shows the live, interactive browser over `rect` of this window (the maximized card's page area), or hides it
     * with null. Send again whenever the rect changes. The native view draws above all page content.
     */
    setBounds(chatId: string, rect: BrowserRect | null): void;
    command(chatId: string, command: BrowserUserCommand): void;
    /**
     * Remote hosts only (the phone companion; absent on the desktop, where the native view takes input itself).
     * When present, the card's page area takes taps, drags and typing and sends them here, and `setBounds` means
     * "the interactive page is shown at this size" (the host emulates that viewport) instead of placing a native view.
     */
    input?(chatId: string, input: BrowserUserInput): void;
    /** Remote hosts only: after a tap, whether an editable element in the page now has focus (raise the keyboard). */
    onFocus?(listener: (chatId: string, editable: boolean) => void): () => void;
}

/* Login vault --------------------------------------------------------------------------------------------------
 * Saved logins for the built-in browser, edited by the user in Settings and filled into pages only by the user
 * (the card's key button). Main stores them in userData/browser-vault.json; each password is encrypted with
 * Electron safeStorage (Windows DPAPI / macOS Keychain) and never crosses into the engine or an agent.
 * Passwords only leave main on an explicit `reveal` from Settings.
 */

/** One saved login, as the renderer sees it: never the password. */
export interface VaultEntry {
    id: string;
    /** Site origin the login belongs to, e.g. "https://github.com". Fill offers entries whose host matches the
     *  page's host or a parent domain of it. */
    origin: string;
    username: string;
    /** Optional display name; the host is shown when empty. */
    label?: string;
    updatedAt: number;
}

/** Create (no id) or update (id) an entry. An update with `password` omitted keeps the stored password. */
export interface VaultSave {
    id?: string;
    origin: string;
    username: string;
    password?: string;
    label?: string;
}

/**
 * `window.unify.vault` (src/preload/index.ts). IPC channels, all `invoke`: unify:vault-list, unify:vault-save,
 * unify:vault-remove, unify:vault-reveal, unify:vault-matches, unify:vault-available.
 */
export interface UnifyVaultApi {
    /** False when the OS offers no encryption (safeStorage unavailable): Settings shows why and saving is refused. */
    available(): Promise<boolean>;
    list(): Promise<VaultEntry[]>;
    /** Resolves the saved entry; rejects with a readable message (bad origin, empty username, no password on create). */
    save(entry: VaultSave): Promise<VaultEntry>;
    remove(id: string): Promise<void>;
    /** The stored password, for the Settings "show" toggle only. */
    reveal(id: string): Promise<string>;
    /** Entries for the chat browser's current page host, for the card's fill menu. */
    matches(chatId: string): Promise<VaultEntry[]>;
}