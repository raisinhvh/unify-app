/**
 * Phone viewport fix: <html> gets keyboard-open while the on-screen keyboard is up. iOS keeps reporting the
 * home-indicator inset with the keyboard open, so without it the composer floats ~34pt above the keyboard bar.
 */
const keyboardClass = 'keyboard-open';

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !['button', 'checkbox', 'radio', 'file', 'range', 'color', 'submit', 'reset'].includes(target.type);
}

/** The screen's height in the current orientation (iOS reports screen.width/height in portrait). */
function screenHeight(): number {
  const landscape = window.matchMedia('(orientation: landscape)').matches;
  return landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
}

function update(): void {
  const viewport = window.visualViewport;
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const viewportShrunk = viewport ? screenHeight() - viewport.height > 150 : true;
  const keyboardOpen = coarse && isTextField(document.activeElement) && viewportShrunk;
  const root = document.documentElement;
  root.classList.toggle(keyboardClass, keyboardOpen);
}

export function watchViewport(): void {
  update();
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', () => requestAnimationFrame(update));
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', update);
  window.visualViewport?.addEventListener('resize', update);
}
