/**
 * Interfaces route: the same view as the Interfaces pane at the width of the window, for pages with many blocks.
 * It keeps its own project and open page, so it never changes what a pane shows.
 *
 *   openInterfaceFullWidth(project, interfaceId)   shows one page here (the pane's "Open full width")
 */
import { createSignal, type JSX } from 'solid-js';
import { bridge } from '../../bridge';
import { readPersisted, writePersisted } from '../../persist';
import { navigate } from '../../router';
import { openPane } from '../../shell/layout';
import { viewState } from '../../store';
import { InterfacesView } from './InterfacesPane';
import '../knowledge/knowledge.css';

interface Shown {
  project?: string;
  interfaceId?: string;
}

const persistKey = 'interfacesScreen';
const [shown, setShown] = createSignal<Shown>(readPersisted<Shown>(persistKey, {}));

function show(next: Shown): void {
  setShown(next);
  writePersisted(persistKey, next);
}

export function openInterfaceFullWidth(project: string, interfaceId: string): void {
  show({ project, interfaceId });
  navigate('interfaces');
}

function openInPane(project: string, interfaceId: string): void {
  navigate('chats');
  openPane('interfaces', { cwd: project, interfaceId });
}

export function InterfacesScreen(): JSX.Element {
  const chatProject = () => viewState.sessions.find(session => session.id === viewState.activeSessionId)?.project?.path;
  const project = () => shown().project || chatProject() || bridge().projectPath || undefined;
  return (
    <div class="knowledge-screen">
      <main class="knowledge-main">
        <InterfacesView
          project={project()}
          interfaceId={shown().interfaceId}
          onOpen={interfaceId => show({ project: project(), interfaceId })}
          onProject={path => show({ project: path })}
          elsewhere={[
            {
              id: 'pane',
              label: 'Open in a pane',
              icon: 'layout',
              run: openInPane,
            },
          ]}
        />
      </main>
    </div>
  );
}
