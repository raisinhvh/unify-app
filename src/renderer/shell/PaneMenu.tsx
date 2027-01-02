/**
 * The pane types a user can open: the rail's Panes menu, plus the row list LayoutMenu and EmptySlot share.
 *
 *   paneChoices()   Files (only with editor.enabled), Terminal, Source Control, Interfaces and To-do (with their features), Creatives (once enabled), each with icon + label
 *   <PaneMenu anchor={railButton} open={open()} onClose={close} onPick={kind => …} />
 *
 * The menu is the shared Menu (Popover springs, arrow keys move, Enter opens, Escape closes and refocuses the
 * anchor), placed to the right of its anchor. Styles: paneMenu.css.
 */
import type { JSX } from 'solid-js';
import { Menu, type IconName, type MenuEntry } from '../components';
import { appEnabled } from '../screens/apps/registry';
import { feature, type FeatureId } from '../store/features';
import type { PaneKind } from './layout';
import './paneMenu.css';

/** Pane kinds offered in the rail menu, the layout menu and empty slots. */
export type MenuPaneKind = Extract<PaneKind, 'files' | 'terminal' | 'git' | 'interfaces' | 'todo' | 'creatives'>;

export interface PaneChoice {
  kind: MenuPaneKind;
  label: string;
  icon: IconName;
}

const allChoices: PaneChoice[] = [
  { kind: 'files', label: 'Files', icon: 'files' },
  { kind: 'terminal', label: 'Terminal', icon: 'terminal' },
  { kind: 'git', label: 'Source Control', icon: 'branch' },
  { kind: 'interfaces', label: 'Interfaces', icon: 'sliders' },
  { kind: 'todo', label: 'To-do', icon: 'checklist' },
  { kind: 'creatives', label: 'Creatives', icon: 'creative' },
];

/** Pane kinds that belong to a feature the user can turn off in Settings. */
const paneFeatures: Partial<Record<PaneKind, FeatureId>> = {
  files: 'editor.enabled',
  interfaces: 'features.interfaces',
  todo: 'features.todo',
  workflows: 'features.workflows',
};

/** Whether the feature a pane kind belongs to is on. */
export function paneAvailable(kind: PaneKind): boolean {
  const needed = paneFeatures[kind];
  return !needed || feature(needed);
}

/** The pane types available right now (each hides while its feature is off, Creatives while its app is). */
export function paneChoices(): PaneChoice[] {
  return allChoices.filter(choice => paneAvailable(choice.kind)
    && (choice.kind !== 'creatives' || appEnabled('creatives')));
}

/** Whether a pane kind is one of the menu's (lights the rail entry while such a pane is focused). */
export function isMenuPaneKind(kind: string | undefined): kind is MenuPaneKind {
  return allChoices.some(choice => choice.kind === kind);
}

export interface PaneMenuProps {
  anchor: HTMLElement | undefined;
  open: boolean;
  onClose: () => void;
  onPick: (kind: MenuPaneKind) => void;
}

export function PaneMenu(props: PaneMenuProps): JSX.Element {
  const items = (): MenuEntry[] => paneChoices().map(choice => ({ id: choice.kind, label: choice.label, icon: choice.icon }));
  return (
    <Menu
      anchor={props.anchor}
      open={props.open}
      onClose={props.onClose}
      onSelect={id => props.onPick(id as MenuPaneKind)}
      items={items()}
      placement="right-start"
      class="pane-menu"
    />
  );
}
