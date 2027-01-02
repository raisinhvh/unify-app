/**
 * What the Scheduler and the main process tell each other about the window. The engine says whether closing the window
 * must keep Unify in the tray; main says whether the window is there. Both run in one process and share this module.
 */
let keepsRunning = false;
let windowOpen = true;
const windowListeners = new Set<(open: boolean) => void>();

/** Whether a task needs Unify to go on without its window. */
export const schedulerKeepsRunning = (): boolean => keepsRunning;

export function setSchedulerKeepsRunning(value: boolean): void {
  keepsRunning = value;
}

/** False while the window is hidden in the tray. */
export const isWindowOpen = (): boolean => windowOpen;

export function setWindowOpen(open: boolean): void {
  if (windowOpen === open) return;
  windowOpen = open;
  for (const listener of windowListeners) listener(open);
}

/** Returns the unsubscribe function. */
export function onWindowOpenChange(listener: (open: boolean) => void): () => void {
  windowListeners.add(listener);
  return () => { windowListeners.delete(listener); };
}
