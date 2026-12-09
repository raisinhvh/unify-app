import type { WebContents } from 'electron';
import type { BrowserTarget } from '../../engine/browser/contract';

const sleep = (milliseconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, milliseconds));
export const normalizeUrl = (url: string): string => /^[a-z][a-z\d+.-]*:/i.test(url) ? url : `https://${url}`;

export async function command(page: WebContents, method: string, params: Record<string, unknown> = {}): Promise<any> {
  return page.debugger.sendCommand(method, params);
}

export async function evaluate(page: WebContents, expression: string): Promise<unknown> {
  const response = await command(page, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (response.exceptionDetails) {
    throw new Error(response.result?.description || response.exceptionDetails.text || 'Page script failed');
  }
  return response.result?.value;
}

/** Find a target across open shadow roots and same-origin frames, then center it. */
export async function point(page: WebContents, target: BrowserTarget): Promise<{ x: number; y: number }> {
  if (Number.isFinite(target.x) && Number.isFinite(target.y)) {
    return { x: target.x!, y: target.y! };
  }
  const selector = target.selector || (Number.isInteger(target.ref) && target.ref! > 0 ? `[data-unify-ref="${target.ref}"]` : '');
  if (!selector) throw new Error('Supply a positive ref, selector, or x and y.');
  const location = await evaluate(page, `(() => {
    const find = root => {
      const direct = root.querySelector(${JSON.stringify(selector)});
      if (direct) return direct;
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) {
          const found = find(element.shadowRoot);
          if (found) return found;
        }
        if (element.tagName === 'IFRAME') {
          try {
            const found = find(element.contentDocument);
            if (found) return found;
          } catch {}
        }
      }
    };
    const element = find(document);
    if (!element) return null;
    element.scrollIntoView({ block: 'center', inline: 'center' });
    element.focus();
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  })()`);
  if (!location || typeof location !== 'object') throw new Error('Element not found. Take a fresh snapshot.');
  return location as { x: number; y: number };
}

export async function mouse(page: WebContents, x: number, y: number, type: string, count = 1): Promise<void> {
  await command(page, 'Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: type === 'mouseMoved' ? 'none' : 'left',
    clickCount: count,
  });
}

export async function click(page: WebContents, target: BrowserTarget & { double?: boolean }): Promise<void> {
  const { x, y } = await point(page, target);
  const count = target.double ? 2 : 1;
  await mouse(page, x, y, 'mouseMoved');
  await mouse(page, x, y, 'mousePressed', count);
  await mouse(page, x, y, 'mouseReleased', count);
}

const keys: Record<string, [string, number]> = {
  Enter: ['Enter', 13],
  Tab: ['Tab', 9],
  Escape: ['Escape', 27],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  ArrowUp: ['ArrowUp', 38],
  ArrowDown: ['ArrowDown', 40],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowRight: ['ArrowRight', 39],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
  Home: ['Home', 36],
  End: ['End', 35],
  Space: ['Space', 32],
};

export async function press(page: WebContents, value: string): Promise<void> {
  const parts = value.split('+');
  const key = parts.pop()!;
  const modifiers = parts.reduce((mask, part) => mask | ({ Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Shift: 8 } as Record<string, number>)[part], 0);
  const known = keys[key];
  if (!known && key.length !== 1) throw new Error(`Unsupported key: ${key}`);
  const code = known?.[0] || (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : key);
  const virtualKeyCode = known?.[1] || key.toUpperCase().charCodeAt(0);
  const params = {
    key: key === 'Space' ? ' ' : key,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
    modifiers,
  };
  // Enter only submits forms when its keyDown carries text ("\r"), like a real key press.
  const keyDownText = key === 'Enter' && !modifiers ? { text: '\r', unmodifiedText: '\r' } : {};
  await command(page, 'Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...keyDownText });
  if (key.length === 1 && !modifiers) {
    await command(page, 'Input.dispatchKeyEvent', { type: 'char', text: key, ...params });
  }
  await command(page, 'Input.dispatchKeyEvent', { type: 'keyUp', ...params });
}

export async function settle(page: WebContents): Promise<void> {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    try {
      if (await evaluate(page, 'document.readyState') === 'complete' && !page.isLoading()) break;
    } catch { /* swapping document */ }
    await sleep(200);
  }
  await sleep(300);
}

export async function screenshot(page: WebContents, fullPage = false): Promise<string> {
  const params: Record<string, unknown> = {
    format: 'jpeg',
    quality: 70,
    captureBeyondViewport: fullPage,
  };
  if (fullPage) {
    const metrics = await command(page, 'Page.getLayoutMetrics');
    const size = metrics.cssContentSize || metrics.contentSize;
    params.clip = {
      x: 0,
      y: 0,
      width: Math.min(size.width, 4000),
      height: Math.min(size.height, 8000),
      scale: 1,
    };
  }
  try {
    const captured = await Promise.race([
      command(page, 'Page.captureScreenshot', params),
      sleep(9000).then(() => { throw new Error('CDP screenshot timed out'); }),
    ]);
    return captured.data as string;
  } catch {
    const image = await page.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw new Error('Screenshot unavailable for hidden page.');
    return image.toJPEG(70).toString('base64');
  }
}

export { sleep };
