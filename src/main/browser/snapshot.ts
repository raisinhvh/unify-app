import type { WebContents } from 'electron';
import { evaluate } from './driver';

/** Page-local refs are refreshed by every snapshot, including open shadow DOM. */
const snapshotScript = `(() => {
  const visible = element => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  const nodes = [];
  const visit = root => {
    for (const element of root.querySelectorAll('*')) {
      if (element.matches('a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="option"],[role="textbox"],[role="combobox"],[contenteditable],[onclick],summary,label[for]') && visible(element)) {
        nodes.push(element);
      }
      if (element.shadowRoot) visit(element.shadowRoot);
      if (element.tagName === 'IFRAME') {
        try {
          if (element.contentDocument) visit(element.contentDocument);
        } catch {}
      }
    }
  };
  visit(document);

  const clear = root => {
    for (const element of root.querySelectorAll('[data-unify-ref]')) {
      element.removeAttribute('data-unify-ref');
    }
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) clear(element.shadowRoot);
      if (element.tagName === 'IFRAME') {
        try {
          if (element.contentDocument) clear(element.contentDocument);
        } catch {}
      }
    }
  };
  clear(document);

  const lines = nodes.slice(0, 250).map((element, index) => {
    element.setAttribute('data-unify-ref', String(index + 1));
    const tag = element.tagName.toLowerCase();
    const role = element.getAttribute('role');
    const type = element.getAttribute('type');
    const name = (element.getAttribute('aria-label') || element.innerText || element.getAttribute('title') || '')
      .replace(/\\s+/g, ' ').trim().slice(0, 100);
    return '[' + (index + 1) + '] ' + tag
      + (type ? '[type=' + type + ']' : '')
      + (role ? ' role=' + role : '')
      + (name ? ' "' + name + '"' : '')
      + (element.getAttribute('placeholder') ? ' placeholder="' + element.getAttribute('placeholder') + '"' : '')
      + ('value' in element && element.value ? ' value="' + (element.matches('input[type="password"]') ? '••••' : String(element.value).slice(0, 100)) + '"' : '');
  });
  const text = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
  return {
    url: location.href,
    title: document.title,
    lines,
    text: text.slice(0, 14000),
    truncated: text.length > 14000,
  };
})()`;

export async function snapshot(page: WebContents, dialog?: { kind: string; message: string }): Promise<string> {
  const info = await evaluate(page, snapshotScript) as {
    url: string;
    title: string;
    lines: string[];
    text: string;
    truncated: boolean;
  };
  const result = `Title: ${info.title}\nURL: ${info.url}${dialog ? `\nDialog open: ${dialog.kind}: ${dialog.message}` : ''}\nElements (refs reset each snapshot):\n${info.lines.join('\n')}\nVisible text: ${info.text}${info.truncated ? ' [text truncated]' : ''}`;
  return result.length > 20000 ? `${result.slice(0, 19980)} [truncated]` : result;
}
