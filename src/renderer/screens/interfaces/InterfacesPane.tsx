/**
 * Project interfaces (docs/contracts/interfaces.md and interface-pages.md › Renderer): the list of a project's
 * interfaces, or the one that is open. The Interfaces pane (shell/PaneContent.tsx) and the full-width screen
 * (InterfacesScreen.tsx) both show it; each keeps its own project and open page.
 *
 *   <InterfacesView project={folder()} interfaceId={open()} onOpen={setOpen} onProject={setFolder} elsewhere={[...]} />
 *
 *   - Posts `interfacesWatch` when it mounts and whenever the project changes; shows the latest `interfacesEvent`.
 *   - An `interfaceId` the project does not have (deleted, renamed) shows the list.
 *   - `elsewhere` are the other places a page can open in; they are entries of the page's More menu.
 *   - Focus follows: opening a page focuses its back button, going back focuses the row it came from.
 */
import { createEffect, createMemo, on, Show, untrack, type JSX } from 'solid-js';
import type { ProjectInterface } from '../../protocol';
import { ProjectSwitch } from '../chats/ProjectSwitch';
import { InterfaceList } from './InterfaceList';
import type { PagePlace } from './page/PageHeader';
import { PageView } from './page/PageView';
import { interfacesFor, watchInterfaces } from './state';
import './interfaces.css';

export { emptyInterfacesText } from './InterfaceList';
export { staleInterfaceText } from './page/PageNotices';

export interface InterfacesViewProps {
  project: string | undefined;
  /** The open page; the list shows without it. */
  interfaceId: string | undefined;
  onOpen: (interfaceId: string | undefined) => void;
  onProject: (path: string) => void;
  elsewhere: PagePlace[];
}

export function InterfacesView(props: InterfacesViewProps): JSX.Element {
  let root!: HTMLDivElement;
  // Deduped, so a store update that hands back the same path does not post another watch.
  const project = createMemo(() => props.project || undefined);
  createEffect(on(project, current => {
    if (current) {
      watchInterfaces(current);
    }
  }));

  const list = () => {
    const current = project();
    return current ? interfacesFor(current) : undefined;
  };
  const openItem = () => list()?.find(item => item.interfaceId === props.interfaceId);
  const openKey = createMemo(() => {
    const item = openItem();
    return item ? `${project()}\n${item.interfaceId}` : undefined;
  });

  const focusSoon = (selector: string) => {
    requestAnimationFrame(() => root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));
  };
  const openPage = (interfaceId: string) => {
    props.onOpen(interfaceId);
    focusSoon('.page-back');
  };
  const goBack = (interfaceId: string) => {
    props.onOpen(undefined);
    focusSoon(`.interface-row[data-interface="${interfaceId}"]`);
  };

  const page = () => {
    const folder = untrack(project)!;
    const first = untrack(openItem)!;
    // Keeps the last one, because this still runs once more when the interface is deleted while it is open.
    const item = createMemo<ProjectInterface>(
      previous => list()?.find(candidate => candidate.interfaceId === first.interfaceId) ?? previous,
      first,
    );
    return (
      <PageView
        project={folder}
        item={item()}
        all={list() ?? []}
        elsewhere={props.elsewhere}
        onBack={() => goBack(first.interfaceId)}
        onOpen={openPage}
      />
    );
  };

  return (
    <div class="interfaces-view" ref={root}>
      <Show
        when={openKey()}
        keyed
        fallback={
          <>
            <ProjectSwitch
              class="pane-git-repo"
              path={project()}
              onSelect={choice => props.onProject(choice.path)}
            />
            <Show
              when={project()}
              fallback={<p class="interfaces-note type-body">Pick a project folder to see its interfaces.</p>}
            >
              {folder => (
                <Show when={list()}>
                  {items => <InterfaceList project={folder()} items={items()} onOpen={openPage} />}
                </Show>
              )}
            </Show>
          </>
        }
      >
        {_key => page()}
      </Show>
    </div>
  );
}
