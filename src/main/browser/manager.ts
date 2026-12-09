import { app, BrowserWindow, ipcMain, nativeImage, session, WebContentsView, type WebContents } from 'electron';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { BrowserAction, BrowserActionResult, BrowserController, BrowserRect, BrowserState, BrowserUserCommand, BrowserUserInput, BrowserViewport } from '../../engine/browser/contract';
import { BROWSER_PARTITION } from '../../engine/browser/contract';
import { click, command, evaluate, mouse, normalizeUrl, point, press, screenshot, settle, sleep } from './driver';
import { snapshot } from './snapshot';
import { decrypt, hostMatches, registerVaultIpc } from './vault';

interface ChatBrowser {
  tabs: WebContentsView[];
  active: number;
  window?: BrowserWindow;
  rect?: BrowserRect;
  dialog?: { kind: string; message: string };
  downloads: string[];
  watchers: Set<WebContents>;
  remoteWatchers: Map<string, (dataUrl: string) => void>;
  remoteViewports: Map<string, BrowserViewport>;
  metricsActive?: boolean;
  frameRequest?: NodeJS.Timeout;
  frameTimer?: NodeJS.Timeout;
  lastFrame?: string;
  busyFrame: boolean;
  signIn?: BrowserState['signIn'];
  finishSignIn?: (message: string) => void;
}

export class ElectronBrowserController implements BrowserController {
  private readonly chats = new Map<string, ChatBrowser>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly listeners = new Set<(state: BrowserState) => void>();
  private readonly downloadOwners = new Map<number, ChatBrowser>();
  private readonly partition = session.fromPartition(BROWSER_PARTITION);
  private parkingWindow?: BrowserWindow;
  private readonly pendingWatchers = new Map<string, Set<WebContents>>();
  private readonly pendingRemoteWatchers = new Map<string, Map<string, (dataUrl: string) => void>>();
  private readonly pendingViewports = new Map<string, Map<string, BrowserViewport>>();

  /** Keep detached views rendered in an off-screen native window for Chromium capture. */
  private park(view: WebContentsView, viewport?: BrowserViewport): void {
    if (!this.parkingWindow || this.parkingWindow.isDestroyed()) {
      this.parkingWindow = new BrowserWindow({
        x: -20000,
        y: -20000,
        width: 1280,
        height: 800,
        show: true,
        skipTaskbar: true,
        focusable: false,
        webPreferences: { sandbox: true },
      });
    }
    view.setBounds({ x: 0, y: 0, width: viewport?.width || 1280, height: viewport?.height || 800 });
    this.parkingWindow.contentView.addChildView(view);
  }

  constructor() {
    this.partition.on('will-download', (_event, item, contents) => {
      const owner = this.downloadOwners.get(contents.id);
      if (!owner) return;
      const path = join(app.getPath('downloads'), item.getFilename());
      item.setSavePath(path);
      item.once('done', (_event, status) => {
        owner.downloads.push(`Download ${status}: ${path}`);
      });
    });
  }

  state(chatId: string): BrowserState | undefined {
    const browser = this.chats.get(chatId);
    if (!browser) return undefined;
    const page = browser.tabs[browser.active]?.webContents;
    return {
      chatId,
      open: !!page,
      url: page?.getURL() || '',
      title: page?.getTitle() || '',
      loading: page?.isLoading() || false,
      canGoBack: page?.navigationHistory.canGoBack() || false,
      canGoForward: page?.navigationHistory.canGoForward() || false,
      tabCount: browser.tabs.length,
      activeTab: browser.active,
      dialog: browser.dialog,
      signIn: browser.signIn,
    };
  }

  onState(listener: (state: BrowserState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(chatId: string): void {
    const state = this.state(chatId) || {
      chatId,
      open: false,
      url: '',
      title: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      tabCount: 0,
      activeTab: 0,
    };
    for (const listener of this.listeners) listener(state);
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('unify:browser-state', state);
    }
  }

  private createTab(chatId: string, browser: ChatBrowser, url = 'about:blank'): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    this.park(view);
    const page = view.webContents;
    this.downloadOwners.set(page.id, browser);
    page.debugger.attach('1.3');
    void command(page, 'Page.enable').catch(() => undefined);
    void command(page, 'Runtime.enable').catch(() => undefined);
    // A parked view never holds OS focus, and Chromium then drops CDP key events after a cross-process navigation
    // (Enter would not submit forms). Focus emulation makes the page accept them as if it were focused; it does
    // not block real user keyboard input once the view is attached (verified with OS-level input).
    void command(page, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
    for (const event of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) {
      page.on(event as 'did-start-loading', () => this.emit(chatId));
    }
    page.debugger.on('message', (_event, method, params) => {
      if (method === 'Page.javascriptDialogOpening') {
        browser.dialog = { kind: String(params.type), message: String(params.message) };
        this.emit(chatId);
      }
      if (method === 'Page.javascriptDialogClosed') {
        browser.dialog = undefined;
        this.emit(chatId);
      }
    });
    page.setWindowOpenHandler(details => {
      const tab = this.createTab(chatId, browser, details.url);
      browser.tabs.push(tab);
      this.activateTab(chatId, browser, browser.tabs.length - 1);
      return { action: 'deny' };
    });
    page.on('render-process-gone', () => {
      if (!this.chats.has(chatId) || !browser.tabs.includes(view)) return;
      const index = browser.tabs.indexOf(view);
      const replacement = this.createTab(chatId, browser, page.getURL() || 'about:blank');
      if (browser.window && index === browser.active && !browser.window.isDestroyed()) browser.window.contentView.removeChildView(view);
      this.parkingWindow?.contentView.removeChildView(view);
      browser.tabs[index] = replacement;
      if (index === browser.active) {
        this.attach(browser);
        this.applyViewport(browser);
        browser.lastFrame = undefined;
        this.emit(chatId);
        this.requestFrame(chatId);
      }
      if (!page.isDestroyed()) page.close();
    });
    page.on('destroyed', () => { this.downloadOwners.delete(page.id); });
    if (url !== 'about:blank') void page.loadURL(normalizeUrl(url)).catch(() => undefined);
    return view;
  }

  private ensure(chatId: string): ChatBrowser {
    let browser = this.chats.get(chatId);
    if (!browser) {
      browser = { tabs: [], active: 0, downloads: [], watchers: this.pendingWatchers.get(chatId) || new Set(), remoteWatchers: this.pendingRemoteWatchers.get(chatId) || new Map(), remoteViewports: this.pendingViewports.get(chatId) || new Map(), busyFrame: false };
      this.pendingWatchers.delete(chatId);
      this.pendingRemoteWatchers.delete(chatId);
      this.pendingViewports.delete(chatId);
      this.chats.set(chatId, browser);
      browser.tabs.push(this.createTab(chatId, browser));
      this.applyViewport(browser);
      this.updateFrameTimer(chatId, browser);
      this.emit(chatId);
    }
    return browser;
  }

  private activateTab(chatId: string, browser: ChatBrowser, index: number): void {
    const previous = browser.tabs[browser.active];
    if (browser.window && previous && !browser.window.isDestroyed()) {
      browser.window.contentView.removeChildView(previous);
      this.park(previous);
    }
    browser.active = index;
    browser.dialog = undefined;
    this.attach(browser);
    this.applyViewport(browser);
    browser.lastFrame = undefined;
    this.emit(chatId);
  }

  private attach(browser: ChatBrowser): void {
    const view = browser.tabs[browser.active];
    if (!view || !browser.window || browser.window.isDestroyed() || !browser.rect) return;
    const zoom = browser.window.webContents.getZoomFactor();
    const r = browser.rect;
    view.setBounds({
      x: Math.round(r.x * zoom),
      y: Math.round(r.y * zoom),
      width: Math.max(1, Math.round(r.width * zoom)),
      height: Math.max(1, Math.round(r.height * zoom)),
    });
    if (view !== browser.window.contentView.children.find(child => child === view)) {
      this.parkingWindow?.contentView.removeChildView(view);
      browser.window.contentView.addChildView(view);
      view.webContents.focus();
    }
  }

  setBounds(chatId: string, window: BrowserWindow, rect: BrowserRect | null): void {
    const browser = this.chats.get(chatId);
    if (!browser) return;
    const valid = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      && rect.width > 0 && rect.height > 0;
    if (valid && browser.window === window) {
      browser.rect = rect;
      this.attach(browser);
      this.applyViewport(browser);
      return;
    }
    if (browser.window && !browser.window.isDestroyed()) {
      browser.window.contentView.removeChildView(browser.tabs[browser.active]);
    }
    browser.window = undefined;
    browser.rect = undefined;
    if (valid) {
      browser.window = window;
      browser.rect = rect;
      this.attach(browser);
    } else if (browser.tabs[browser.active]) {
      this.park(browser.tabs[browser.active]);
    }
    this.applyViewport(browser);
  }

  private activeViewport(browser: ChatBrowser): BrowserViewport | undefined {
    return browser.window && !browser.window.isDestroyed() ? undefined : [...browser.remoteViewports.values()].at(-1);
  }

  private applyViewport(browser: ChatBrowser): void {
    const view = browser.tabs[browser.active];
    if (!view) return;
    const viewport = this.activeViewport(browser);
    if (!browser.window) this.park(view, viewport);
    const page = view.webContents;
    if (viewport) {
      browser.metricsActive = true;
      void command(page, 'Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 2, mobile: true }).catch(() => undefined);
    } else {
      browser.metricsActive = false;
      void command(page, 'Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    }
    browser.lastFrame = undefined;
  }

  /** Set a phone's viewport; the most recently set viewport takes precedence. */
  setRemoteViewport(chatId: string, watcherId: string, viewport: BrowserViewport | null): void {
    if (viewport && (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)
      || viewport.width < 100 || viewport.width > 4000 || viewport.height < 100 || viewport.height > 4000)) return;
    const browser = this.chats.get(chatId);
    const viewports = browser?.remoteViewports || this.pendingViewports.get(chatId) || new Map<string, BrowserViewport>();
    viewports.delete(watcherId);
    if (viewport) viewports.set(watcherId, { width: Math.round(viewport.width), height: Math.round(viewport.height) });
    if (!browser) {
      if (viewports.size) this.pendingViewports.set(chatId, viewports);
      else this.pendingViewports.delete(chatId);
      return;
    }
    this.applyViewport(browser);
    this.requestFrame(chatId);
  }

  /** Watch a chat's active tab from a remote socket, including before it opens. */
  watchRemote(chatId: string, watcherId: string, send: ((dataUrl: string) => void) | undefined): void {
    const browser = this.chats.get(chatId);
    const watchers = browser?.remoteWatchers || this.pendingRemoteWatchers.get(chatId) || new Map<string, (dataUrl: string) => void>();
    if (send) watchers.set(watcherId, send);
    else watchers.delete(watcherId);
    if (!browser) {
      if (watchers.size) this.pendingRemoteWatchers.set(chatId, watchers);
      else this.pendingRemoteWatchers.delete(chatId);
      return;
    }
    this.updateFrameTimer(chatId, browser);
  }

  watch(chatId: string, sender: WebContents, watching: boolean): void {
    const browser = this.chats.get(chatId);
    const watchers = browser?.watchers || this.pendingWatchers.get(chatId) || new Set<WebContents>();
    if (watching) {
      watchers.add(sender);
      sender.once('destroyed', () => this.watch(chatId, sender, false));
    } else watchers.delete(sender);
    if (!browser) {
      if (watchers.size) this.pendingWatchers.set(chatId, watchers);
      else this.pendingWatchers.delete(chatId);
      return;
    }
    this.updateFrameTimer(chatId, browser);
  }

  private updateFrameTimer(chatId: string, browser: ChatBrowser): void {
    if (browser.watchers.size || browser.remoteWatchers.size) {
      if (!browser.frameTimer) {
        browser.frameTimer = setInterval(() => void this.frame(chatId, browser), 250);
        void this.frame(chatId, browser);
      }
    } else if (browser.frameTimer) {
      clearInterval(browser.frameTimer);
      browser.frameTimer = undefined;
    }
  }

  /** Capture a fresh frame shortly after user input. */
  requestFrame(chatId: string): void {
    const browser = this.chats.get(chatId);
    if (!browser) return;
    clearTimeout(browser.frameRequest);
    browser.frameRequest = setTimeout(() => {
      browser.frameRequest = undefined;
      void this.frame(chatId, browser);
    }, 120);
  }

  /** Apply direct phone input without waiting for the agent action queue. */
  async userInput(chatId: string, input: BrowserUserInput): Promise<{ editable?: boolean }> {
    const browser = this.chats.get(chatId);
    const view = browser?.tabs[browser.active];
    if (!view || !input || typeof input !== 'object') return {};
    const page = view.webContents;
    const viewport = this.activeViewport(browser);
    const bounds = view.getBounds();
    const width = viewport?.width || bounds.width / (browser.window?.webContents.getZoomFactor() || 1);
    const height = viewport?.height || bounds.height / (browser.window?.webContents.getZoomFactor() || 1);
    const fraction = (value: number): number => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid input coordinate.');
      return value;
    };
    try {
      if (input.type === 'tap' || input.type === 'scroll') {
        const x = fraction(input.x) * width;
        const y = fraction(input.y) * height;
        if (input.type === 'tap') {
          await mouse(page, x, y, 'mouseMoved');
          await mouse(page, x, y, 'mousePressed');
          await mouse(page, x, y, 'mouseReleased');
          await sleep(150);
          const editable = Boolean(await evaluate(page, `(() => {
            let root = document;
            let element = root.activeElement;
            for (let depth = 0; depth < 20 && element; depth++) {
              if (element.shadowRoot?.activeElement) root = element.shadowRoot;
              else if (element.tagName === 'IFRAME') {
                try { if (element.contentDocument) root = element.contentDocument; else break; } catch { break; }
              } else break;
              element = root.activeElement;
            }
            return !!element && (element.isContentEditable || element.tagName === 'TEXTAREA'
              || (element.tagName === 'INPUT' && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(element.type)));
          })()`));
          return { editable };
        }
        await command(page, 'Input.dispatchMouseEvent', {
          type: 'mouseWheel', x, y, deltaX: fraction(input.deltaX) * width, deltaY: fraction(input.deltaY) * height,
        });
      } else if (input.type === 'text') {
        if (typeof input.text !== 'string' || input.text.length > 2000) throw new Error('Invalid input text.');
        await command(page, 'Input.insertText', { text: input.text });
      } else if (input.type === 'key') {
        if (typeof input.key !== 'string' || input.key.length > 64) throw new Error('Invalid input key.');
        await press(page, input.key);
      }
      return {};
    } finally {
      this.requestFrame(chatId);
    }
  }

  private async frame(chatId: string, browser: ChatBrowser): Promise<void> {
    if (browser.busyFrame || (!browser.watchers.size && !browser.remoteWatchers.size) || this.chats.get(chatId) !== browser) return;
    browser.busyFrame = true;
    // A capture that never settles (capturePage on a parked window, CDP mid-navigation) would hold busyFrame
    // forever and freeze the preview on its last frame, so every capture is bounded.
    const bounded = <T>(work: Promise<T>, milliseconds: number, label: string): Promise<T> => Promise.race([
      work,
      sleep(milliseconds).then((): never => { throw new Error(`${label} timed out`); }),
    ]);
    const page = browser.tabs[browser.active]?.webContents;
    try {
      if (!page || page.isDestroyed()) return;
      const viewport = this.activeViewport(browser);
      let preview: Buffer;
      let sharp: string | undefined;
      if (viewport) {
        const captured = await bounded(command(page, 'Page.captureScreenshot', { format: 'jpeg', quality: 65, captureBeyondViewport: false }), 3000, 'CDP preview');
        const image = Buffer.from(captured.data, 'base64');
        const native = nativeImage.createFromBuffer(image);
        preview = native.resize({ width: 640 }).toJPEG(65);
        sharp = native.getSize().width > 1200 ? native.resize({ width: 1200 }).toJPEG(65).toString('base64') : captured.data;
      } else {
        // CDP renders a fresh frame; capturePage on a parked (hidden) page can return the last painted one.
        let image: Electron.NativeImage;
        try {
          const captured = await bounded(command(page, 'Page.captureScreenshot', { format: 'jpeg', quality: 65, captureBeyondViewport: false }), 2000, 'CDP preview');
          image = nativeImage.createFromBuffer(Buffer.from(captured.data, 'base64'));
        } catch {
          image = await bounded(page.capturePage(undefined, { stayHidden: true, stayAwake: true }), 2000, 'capturePage preview');
        }
        if (image.isEmpty()) return;
        preview = image.resize({ width: 640 }).toJPEG(65);
      }
      if (this.chats.get(chatId) !== browser || browser.tabs[browser.active]?.webContents !== page) return;
      const hash = createHash('sha256').update(preview).update(sharp || '').digest('hex');
      if (hash === browser.lastFrame) return;
      browser.lastFrame = hash;
      const small = `data:image/jpeg;base64,${preview.toString('base64')}`;
      for (const sender of browser.watchers) {
        if (!sender.isDestroyed()) sender.send('unify:browser-frame', chatId, small);
      }
      for (const send of browser.remoteWatchers.values()) send(sharp && viewport ? `data:image/jpeg;base64,${sharp}` : small);
    } catch {
      // Page may be navigating or closing. A stalled compositor stops producing frames, so ask for a repaint.
      if (page && !page.isDestroyed()) page.invalidate();
    } finally {
      browser.busyFrame = false;
    }
  }

  async run(chatId: string, action: BrowserAction, options: { screenshot?: boolean } = {}): Promise<BrowserActionResult> {
    if (!chatId || chatId.length > 512) return { isError: true, text: 'Invalid chat id.' };
    const prior = this.queues.get(chatId) || Promise.resolve();
    const next = prior.catch(() => undefined).then(async () => {
      try {
        if (action.type === 'sign_in') return await this.execute(chatId, action, options);
        return await Promise.race([
          this.execute(chatId, action, options),
          new Promise<BrowserActionResult>(resolve => setTimeout(
            () => resolve({ isError: true, text: 'Browser action timed out (45 seconds).' }),
            44000,
          )),
        ]);
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    });
    this.queues.set(chatId, next);
    void next.finally(() => {
      if (this.queues.get(chatId) === next) this.queues.delete(chatId);
    });
    return next;
  }

  private async execute(chatId: string, action: BrowserAction, options: { screenshot?: boolean }): Promise<BrowserActionResult> {
    if (action.type === 'close') {
      await this.close(chatId);
      return { text: 'Browser closed.' };
    }
    const browser = this.ensure(chatId);
    let page = browser.tabs[browser.active].webContents;
    let label: string = action.type;
    switch (action.type) {
      case 'open':
      case 'navigate':
        if (action.url) {
          await command(page, 'Page.navigate', { url: normalizeUrl(action.url) });
          await settle(page);
        }
        break;
      case 'sign_in': {
        const host = (() => {
          try { return new URL(page.getURL()).host; } catch { return ''; }
        })();
        browser.signIn = {
          message: action.reason || 'Sign in, then click Done.',
          host,
          startedAt: Date.now(),
        };
        label = await new Promise<string>(resolve => {
          const timeout = setTimeout(() => browser.finishSignIn?.('Sign-in timed out.'), 600000);
          browser.finishSignIn = message => {
            clearTimeout(timeout);
            browser.finishSignIn = undefined;
            browser.signIn = undefined;
            this.emit(chatId);
            resolve(message);
          };
          this.emit(chatId);
        });
        if (!this.chats.has(chatId)) return { text: label };
        break;
      }
      case 'snapshot':
        break;
      case 'screenshot':
        break;
      case 'click':
        await click(page, action);
        await sleep(300);
        break;
      case 'type':
        if (action.ref || action.selector || action.x !== undefined) await click(page, action);
        if (await this.passwordFocused(page)) {
          throw new Error('Password fields are filled by the user. Use the sign_in action to hand the page to the user.');
        }
        if (action.clear !== false) {
          await press(page, 'Control+A');
          await press(page, 'Delete');
        }
        await command(page, 'Input.insertText', { text: action.text });
        if (action.submit) {
          await press(page, 'Enter');
          await settle(page);
        }
        break;
      case 'press':
        if (await this.passwordFocused(page) && !['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(action.key)) {
          throw new Error('Password fields are filled by the user. Use the sign_in action to hand the page to the user.');
        }
        await press(page, action.key);
        await sleep(200);
        break;
      case 'hover': {
        const location = await point(page, action);
        await mouse(page, location.x, location.y, 'mouseMoved');
        break;
      }
      case 'scroll': {
        if (action.ref || action.selector) await point(page, action);
        else {
          const direction = action.direction || 'down';
          const amount = Math.min(10000, Math.max(0, action.amount ?? 700));
          await command(page, 'Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: action.x ?? 600,
            y: action.y ?? 450,
            deltaX: direction === 'left' ? -amount : direction === 'right' ? amount : 0,
            deltaY: direction === 'up' ? -amount : direction === 'down' ? amount : 0,
          });
        }
        await sleep(250);
        break;
      }
      case 'select': {
        const selector = action.selector || `[data-unify-ref="${action.ref}"]`;
        const selected = await evaluate(page, `(() => {
          const find = root => {
            const element = root.querySelector(${JSON.stringify(selector)});
            if (element) return element;
            for (const child of root.querySelectorAll('*')) {
              if (child.shadowRoot) {
                const found = find(child.shadowRoot);
                if (found) return found;
              }
            }
          };
          const element = find(document);
          if (!element || element.tagName !== 'SELECT') return false;
          const option = Array.from(element.options).find(option =>
            option.value === ${JSON.stringify(action.value)} || option.label === ${JSON.stringify(action.value)});
          if (!option) return false;
          element.value = option.value;
          element.dispatchEvent(new Event('input', { bubbles: true }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
        if (!selected) throw new Error('Select or option not found.');
        break;
      }
      case 'back':
      case 'forward': {
        const history = await command(page, 'Page.getNavigationHistory');
        const entry = history.entries[history.currentIndex + (action.type === 'back' ? -1 : 1)];
        if (!entry) throw new Error('No page in that direction.');
        await command(page, 'Page.navigateToHistoryEntry', { entryId: entry.id });
        await settle(page);
        break;
      }
      case 'reload':
        await command(page, 'Page.reload');
        await settle(page);
        break;
      case 'wait': {
        const end = Date.now() + Math.min(20000, Math.max(0, action.ms ?? (action.text || action.selector ? 20000 : 1000)));
        if (!action.text && !action.selector) await sleep(Math.max(0, end - Date.now()));
        else {
          let found = false;
          do {
            found = Boolean(await evaluate(page, `(() => ${action.text ? `(document.body?.innerText||'').includes(${JSON.stringify(action.text)})` : `!!document.querySelector(${JSON.stringify(action.selector)})`})()`));
            if (found) break;
            await sleep(300);
          } while (Date.now() < end);
          if (!found) throw new Error('Wait timed out.');
        }
        break;
      }
      case 'evaluate': {
        if (await this.passwordFilled(page)) throw new Error('evaluate is disabled while a password field is filled.');
        const value = await evaluate(page, action.expression);
        const json = JSON.stringify(value) ?? String(value);
        label = `Evaluate result: ${json.slice(0, 20000)}${json.length > 20000 ? ' [truncated]' : ''}`;
        break;
      }
      case 'tabs': {
        if (action.action === 'new') {
          browser.tabs.push(this.createTab(chatId, browser, action.url || 'about:blank'));
          this.activateTab(chatId, browser, browser.tabs.length - 1);
          page = browser.tabs[browser.active].webContents;
          if (action.url) await settle(page);
        } else if (action.action === 'switch' || action.action === 'close') {
          const index = action.index ?? browser.active;
          if (!Number.isInteger(index) || index < 0 || index >= browser.tabs.length) throw new Error('Tab index not found.');
          if (action.action === 'switch') this.activateTab(chatId, browser, index);
          else {
            const [tab] = browser.tabs.splice(index, 1);
            if (browser.window && !browser.window.isDestroyed()) browser.window.contentView.removeChildView(tab);
            this.parkingWindow?.contentView.removeChildView(tab);
            tab.webContents.close();
            if (!browser.tabs.length) browser.tabs.push(this.createTab(chatId, browser));
            browser.active = Math.min(browser.active, browser.tabs.length - 1);
            this.attach(browser);
            this.emit(chatId);
          }
          page = browser.tabs[browser.active].webContents;
        }
        label = `Tabs:\n${browser.tabs.map((tab, index) => `[${index}] ${tab.webContents.getTitle()} ${tab.webContents.getURL()}${index === browser.active ? ' (current)' : ''}`).join('\n')}`;
        break;
      }
      case 'dialog':
        await command(page, 'Page.handleJavaScriptDialog', { accept: action.accept, promptText: action.text || '' });
        browser.dialog = undefined;
        this.emit(chatId);
        break;
    }
    const notice = browser.downloads.splice(0).join('\n');
    const text = `${label}${notice ? `\n${notice}` : ''}\nURL: ${page.getURL()}\nTitle: ${page.getTitle()}${browser.dialog ? `\nDialog: ${browser.dialog.kind}: ${browser.dialog.message}` : ''}`;
    const result: BrowserActionResult = { text };
    if (action.type !== 'screenshot' && !browser.dialog) {
      result.snapshot = await snapshot(page, browser.dialog);
    } else if (browser.dialog) {
      result.snapshot = `Dialog open: ${browser.dialog.kind}: ${browser.dialog.message}`;
    }
    if (options.screenshot || action.type === 'screenshot') {
      result.screenshot = await screenshot(page, action.type === 'screenshot' && !!action.fullPage);
    }
    this.emit(chatId);
    return result;
  }

  /** Resolve a pending handoff immediately, without entering the agent queue. */
  finishSignIn(chatId: string, done: boolean): void {
    this.chats.get(chatId)?.finishSignIn?.(done ? 'The user finished signing in.' : 'The user cancelled sign-in.');
  }

  /** Return the active page URL for vault matching. */
  currentUrl(chatId: string): string {
    return this.state(chatId)?.url || '';
  }

  private async passwordFocused(page: WebContents): Promise<boolean> {
    return Boolean(await evaluate(page, `(() => {
      const focused = root => {
        const active = root.activeElement;
        if (!active) return false;
        if (active.matches('input[type="password"]')) return true;
        if (active.shadowRoot) return focused(active.shadowRoot);
        if (active.tagName === 'IFRAME') {
          try { return focused(active.contentDocument); } catch { return false; }
        }
        return false;
      };
      return focused(document);
    })()`));
  }

  private async passwordFilled(page: WebContents): Promise<boolean> {
    return Boolean(await evaluate(page, `(() => {
      const visit = root => {
        for (const element of root.querySelectorAll('*')) {
          if (element.matches('input[type="password"]') && element.value) return true;
          if (element.shadowRoot && visit(element.shadowRoot)) return true;
          if (element.tagName === 'IFRAME') {
            try { if (element.contentDocument && visit(element.contentDocument)) return true; } catch {}
          }
        }
        return false;
      };
      return visit(document);
    })()`));
  }

  /** Fill a saved login only on an explicit user command, without submitting. */
  async fillLogin(chatId: string, entryId: string): Promise<void> {
    const page = this.chats.get(chatId)?.tabs[this.chats.get(chatId)!.active]?.webContents;
    if (!page) throw new Error('Browser is not open.');
    const { entry, password } = await decrypt(entryId);
    if (!hostMatches(page.getURL(), entry.origin)) throw new Error('Saved login does not match this page.');
    const filled = await evaluate(page, `(() => {
      const username = ${JSON.stringify(entry.username)};
      const password = ${JSON.stringify(password)};
      const visible = element => {
        const bounds = element.getBoundingClientRect();
        const style = element.ownerDocument.defaultView.getComputedStyle(element);
        return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const inputs = [];
      const visit = root => {
        for (const element of root.querySelectorAll('*')) {
          if (element.tagName === 'INPUT' && visible(element)) inputs.push(element);
          if (element.shadowRoot) visit(element.shadowRoot);
          if (element.tagName === 'IFRAME') {
            try { if (element.contentDocument) visit(element.contentDocument); } catch {}
          }
        }
      };
      visit(document);
      const focused = inputs.find(input => input === input.ownerDocument.activeElement || input === input.getRootNode().activeElement);
      const target = focused?.type === 'password' ? focused : inputs.find(input => input.type === 'password');
      if (!target) return false;
      const candidates = inputs.filter(input => (input.type === 'text' || input.type === 'email') && input.form === target.form && input.ownerDocument === target.ownerDocument);
      const preceding = candidates.filter(input => input.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
      const user = focused && focused !== target && candidates.includes(focused) ? focused : preceding;
      const fill = (input, value) => {
        const view = input.ownerDocument.defaultView;
        const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new view.Event('input', { bubbles: true }));
        input.dispatchEvent(new view.Event('change', { bubbles: true }));
      };
      if (user) fill(user, username);
      fill(target, password);
      return true;
    })()`);
    if (!filled) throw new Error('No visible password field found.');
  }

  /** Dispatch a user toolbar command with the desktop's existing queue behavior. */
  userCommand(chatId: string, action: BrowserUserCommand): void {
    if (action.type === 'stop') this.stop(chatId);
    else if (action.type === 'signInDone' || action.type === 'signInCancel') this.finishSignIn(chatId, action.type === 'signInDone');
    else if (action.type === 'fillLogin') void this.fillLogin(chatId, action.entryId).catch(() => undefined);
    else if (action.type === 'close') void this.close(chatId);
    else void this.run(chatId, action);
  }

  stop(chatId: string): void {
    const browser = this.chats.get(chatId);
    browser?.tabs[browser.active]?.webContents.stop();
  }

  async close(chatId: string): Promise<void> {
    const browser = this.chats.get(chatId);
    if (!browser) return;
    browser.finishSignIn?.('Browser closed during sign-in.');
    this.chats.delete(chatId);
    if (browser.frameTimer) clearInterval(browser.frameTimer);
    clearTimeout(browser.frameRequest);
    if (browser.watchers.size) this.pendingWatchers.set(chatId, browser.watchers);
    if (browser.remoteWatchers.size) this.pendingRemoteWatchers.set(chatId, browser.remoteWatchers);
    browser.remoteViewports.clear();
    this.pendingViewports.delete(chatId);
    if (browser.window && !browser.window.isDestroyed()) {
      browser.window.contentView.removeChildView(browser.tabs[browser.active]);
    }
    for (const tab of browser.tabs) {
      this.parkingWindow?.contentView.removeChildView(tab);
      if (!tab.webContents.isDestroyed()) tab.webContents.close();
    }
    this.emit(chatId);
  }

  disposeWindow(window: BrowserWindow): void {
    for (const [chatId, browser] of this.chats) {
      browser.watchers.delete(window.webContents);
      if (browser.window === window) this.setBounds(chatId, window, null);
      if (!browser.watchers.size && !browser.remoteWatchers.size && browser.frameTimer) { clearInterval(browser.frameTimer); browser.frameTimer = undefined; }
    }
  }

  async dispose(): Promise<void> {
    for (const chatId of [...this.chats.keys()]) await this.close(chatId);
    if (this.parkingWindow && !this.parkingWindow.isDestroyed()) this.parkingWindow.destroy();
  }
}

export function registerBrowserIpc(controller: ElectronBrowserController): void {
  registerVaultIpc(chatId => controller.currentUrl(chatId));
  ipcMain.handle('unify:browser-state-get', (_event, chatId: unknown) => typeof chatId === 'string' ? controller.state(chatId) : undefined);
  ipcMain.on('unify:browser-watch', (event, chatId: unknown, watching: unknown) => {
    if (typeof chatId === 'string' && typeof watching === 'boolean') controller.watch(chatId, event.sender, watching);
  });
  ipcMain.on('unify:browser-bounds', (event, chatId: unknown, rect: BrowserRect | null) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && typeof chatId === 'string') controller.setBounds(chatId, window, rect);
  });
  ipcMain.on('unify:browser-command', (_event, chatId: unknown, action: BrowserUserCommand) => {
    if (typeof chatId === 'string' && action && typeof action.type === 'string') controller.userCommand(chatId, action);
  });
  app.on('browser-window-created', (_event, window) => window.on('closed', () => controller.disposeWindow(window)));
}
