/**
 * Route → screen. The chats route is special (Home + the pane workspace, drawn by the Shell); every other route
 * renders one screen inside the content area. Setup is drawn by the Shell too (full window over Home), so
 * its entry is empty. Files is a pane (shell/PaneContent.tsx), so it has no screen here.
 * To add or replace a screen, see screens/README.md.
 */
import type { JSX } from 'solid-js';
import type { RouteId } from '../router';
import { AgentsScreen } from './agents/AgentsScreen';
import { AppsScreen } from './apps/AppsScreen';
import { ChecksScreen } from './checks/ChecksScreen';
import { HubScreen } from './hub/HubScreen';
import { InterfacesScreen } from './interfaces/InterfacesScreen';
import { KnowledgeScreen } from './knowledge/KnowledgeScreen';
import { ProvidersScreen } from './providers/ProvidersScreen';
import { SettingsScreen } from './settings/SettingsScreen';
import { StatsScreen } from './stats/StatsScreen';
import { ToolpacksScreen } from './toolpacks/ToolpacksScreen';
import { UpdatesScreen } from './updates/UpdatesScreen';
import { WorkflowsScreen } from './workflows/WorkflowsScreen';

type ScreenRoute = 'knowledge' | 'workflows' | 'interfaces' | 'checks' | 'apps' | 'toolpacks' | 'hub' | 'agents' | 'providers' | 'stats' | 'settings' | 'updates' | 'setup';

const screens: Record<ScreenRoute, () => JSX.Element> = {
  knowledge: () => <KnowledgeScreen />,
  workflows: () => <WorkflowsScreen />,
  interfaces: () => <InterfacesScreen />,
  checks: () => <ChecksScreen />,
  apps: () => <AppsScreen />,
  toolpacks: () => <ToolpacksScreen />,
  hub: () => <HubScreen />,
  agents: () => <AgentsScreen />,
  providers: () => <ProvidersScreen />,
  stats: () => <StatsScreen />,
  settings: () => <SettingsScreen />,
  updates: () => <UpdatesScreen />,
  setup: () => null,
};

/** Routes the Shell draws itself, so they get no content card. */
export function routeHasScreen(route: RouteId): boolean {
  return route in screens && route !== 'setup';
}

export function screenFor(route: RouteId): JSX.Element {
  if (!routeHasScreen(route)) return null;
  return screens[route as ScreenRoute]();
}
