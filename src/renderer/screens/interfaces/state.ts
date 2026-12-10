/**
 * Project interfaces as the engine last sent them (docs/contracts/interfaces.md), one list per project.
 *
 *   watchInterfaces(project)      posts `interfacesWatch` (the engine reads disk and answers with `interfacesEvent`)
 *   interfacesFor(project)        the latest list, or undefined until the first answer
 *   changeInterface / interfaceAction   post `interfaceChange` / `interfaceAction`
 */
import { createRoot, createSignal } from 'solid-js';
import { post } from '../../bridge';
import type { ProjectInterface, SidebarWebviewMessage, TuningValue } from '../../protocol';
import { onHostMessage } from '../../store';

const [lists, setLists] = createRoot(() => createSignal<ReadonlyMap<string, ProjectInterface[]>>(new Map()));

onHostMessage(message => {
  if (message.type !== 'interfacesEvent') return;
  setLists(current => {
    const next = new Map(current);
    next.set(message.project, message.interfaces);
    return next;
  });
});

type InterfaceMessage =
  | { type: 'interfacesWatch'; project: string }
  | { type: 'interfaceChange'; project: string; interfaceId: string; values: Record<string, TuningValue> }
  | { type: 'interfaceAction'; project: string; interfaceId: string; action: 'reset' | 'delete' };

/**
 * protocol.ts widens every outgoing message with `project?: SidebarProject` (read on `newSession`), which clashes
 * with these messages' `project: string`, so they are cast here. The engine reads them as view.ts declares them.
 */
function postInterface(message: InterfaceMessage): void {
  post(message as unknown as SidebarWebviewMessage);
}

export function interfacesFor(project: string): ProjectInterface[] | undefined {
  return lists().get(project);
}

export function watchInterfaces(project: string): void {
  postInterface({ type: 'interfacesWatch', project });
}

export function changeInterface(project: string, interfaceId: string, values: Record<string, TuningValue>): void {
  postInterface({ type: 'interfaceChange', project, interfaceId, values });
}

export function interfaceAction(project: string, interfaceId: string, action: 'reset' | 'delete'): void {
  postInterface({ type: 'interfaceAction', project, interfaceId, action });
}

/** `file` relative to `project`, with forward slashes; the absolute path when it lies outside the project. */
export function relativeToProject(project: string, file: string): string {
  const normalise = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = normalise(project);
  const target = normalise(file);
  const caseless = /^[a-z]:\//i.test(root);
  const prefix = `${root}/`;
  const inside = caseless
    ? target.toLowerCase().startsWith(prefix.toLowerCase())
    : target.startsWith(prefix);
  return inside ? target.slice(prefix.length) : target;
}
