/**
 * Keeps Unify in the tray when its window is closed while the Scheduler still has tasks for that (background.ts says
 * when). The window is only hidden, so the engine, its chats and the phone connection go on.
 */
import { app, Menu, nativeImage, Tray, type BrowserWindow, type NativeImage } from 'electron';
import { join } from 'node:path';
import { schedulerKeepsRunning, setWindowOpen } from '../engine/scheduler/background';

export interface TrayOptions {
  extensionPath: string;
  window(): BrowserWindow | undefined;
  /** Called when the window goes to the tray. */
  onHide(): void;
  notify(title: string, body: string): void;
  log(line: string): void;
}

export interface WindowTray {
  /** Makes closing this window hide it while tasks need Unify. */
  attach(window: BrowserWindow): void;
  /** Brings the window back, out of the tray or from behind other windows. */
  show(): void;
}

const ICON_SIZE = 16;

/** Installed builds have no build folder; there the icon comes from the program itself. */
async function trayIcon(extensionPath: string): Promise<NativeImage> {
  const image = nativeImage.createFromPath(join(extensionPath, 'build', 'icon.png'));
  if (!image.isEmpty()) return image.resize({ width: ICON_SIZE, height: ICON_SIZE, quality: 'best' });
  return app.getFileIcon(process.execPath, { size: 'small' });
}

export function createWindowTray(options: TrayOptions): WindowTray {
  let tray: Tray | undefined;
  let icon: NativeImage | undefined;
  let quitting = false;
  let explained = false;
  app.on('before-quit', () => { quitting = true; });

  // Loaded ahead, so closing the window never has to wait for it.
  void app.whenReady()
    .then(() => trayIcon(options.extensionPath))
    .then(image => { icon = image; })
    .catch(error => options.log(`tray icon failed: ${String(error)}`));

  function show(): void {
    const window = options.window();
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    const old = tray;
    tray = undefined;
    // Not at once: this can run inside a click on that very icon.
    if (old) setImmediate(() => old.destroy());
    setWindowOpen(true);
  }

  /** False when there is no tray icon to come back from; then the window must close as usual. */
  function hide(window: BrowserWindow): boolean {
    if (!icon || icon.isEmpty()) return false;
    try {
      tray ??= new Tray(icon);
    } catch (error) {
      options.log(`tray failed: ${String(error)}`);
      return false;
    }
    tray.setToolTip('Unify');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Unify', click: show },
      { label: 'Quit', click: () => app.quit() },
    ]));
    tray.on('click', show);
    window.hide();
    options.onHide();
    setWindowOpen(false);
    if (!explained) {
      explained = true;
      options.notify('Unify is still running', 'It is in the tray, so your scheduled tasks can start. Quit it from there.');
    }
    return true;
  }

  return {
    attach(window) {
      // Windows is shutting down or the user signs out: nothing may hold the window back.
      window.on('query-session-end', () => { quitting = true; });
      window.on('session-end', () => { quitting = true; });
      window.on('close', event => {
        // macOS keeps apps without windows by itself.
        if (quitting || process.platform === 'darwin' || !schedulerKeepsRunning()) return;
        if (hide(window)) event.preventDefault();
      });
    },
    show,
  };
}
