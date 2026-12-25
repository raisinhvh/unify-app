/**
 * DEV ONLY. Answers the Interfaces pane's messages for mockBridge.ts (docs/contracts/interfaces.md):
 *
 *   interfacesWatch    → interfacesEvent with three sample interfaces
 *   interfaceChange    → stores the values and re-sends the list (ignored for stale interfaces)
 *   interfaceAction    → reset (back to `initial`) or delete, then re-sends the list
 *
 * Pages (blocks, data, table edits) are sampled and answered by mockInterfacePages.ts.
 *
 * Modes (`?interfaces=`): `empty` sends an empty list; `stale` marks "Debug overlay" stale (its file lost its
 * title), so the read-only last working version shows. `nodata`, `approval` and `error` are about pages.
 *
 * "Debug overlay" has a checkbox and a dropdown; "Spawn rate" has a slider and a `problem`; "Test mode" has
 * issues: a warning on a usable control (its value was repaired) and an error for a broken control (listed).
 */
import type { InterfaceIssue, ProjectInterface, SidebarHostMessage, TuningValue } from '../protocol';
import { createMockPages, samplePages } from './mockInterfacePages';

export const mockInterfacesModes = ['empty', 'stale', 'nodata', 'approval', 'error'] as const;
export type MockInterfacesMode = typeof mockInterfacesModes[number] | undefined;

type InterfaceMessage =
  | { type: 'interfacesWatch'; project: string }
  | { type: 'interfaceChange'; project: string; interfaceId: string; values: Record<string, TuningValue> }
  | { type: 'interfaceAction'; project: string; interfaceId: string; action: 'reset' | 'delete' };

function joinPath(project: string, relative: string): string {
  const separator = project.includes('\\') ? '\\' : '/';
  return `${project.replace(/[\\/]+$/, '')}${separator}${relative.replace(/\//g, separator)}`;
}

function sampleInterfaces(project: string, mode: MockInterfacesMode): ProjectInterface[] {
  const now = Date.now();
  const staleIssues: InterfaceIssue[] = [
    { severity: 'error', line: 2, message: '"title" must be a non-empty string.' },
  ];
  return [
    ...samplePages(project, relative => joinPath(project, relative)),
    {
      interfaceId: 'debug-overlay',
      project,
      definitionFile: joinPath(project, '.unify/interfaces/debug-overlay.ts'),
      title: 'Debug overlay',
      description: 'Shows hitboxes and the frame timer while you test.',
      controls: [
        { id: 'enabled', label: 'Show overlay', type: 'checkbox', value: true, initial: false },
        {
          id: 'detail',
          label: 'Detail',
          type: 'dropdown',
          value: 'normal',
          initial: 'normal',
          options: [
            { value: 'minimal', label: 'Minimal' },
            { value: 'normal', label: 'Normal' },
            { value: 'verbose', label: 'Verbose' },
          ],
        },
      ],
      apply: { file: joinPath(project, 'src/Shared/Debug/DebugOverlaySettings.luau') },
      issues: mode === 'stale' ? staleIssues : [],
      stale: mode === 'stale' ? true : undefined,
      updatedAt: now - 3_600_000,
    },
    {
      interfaceId: 'spawn-rate',
      project,
      definitionFile: joinPath(project, '.unify/interfaces/spawn-rate.ts'),
      title: 'Spawn rate',
      description: 'How often enemies spawn in the test arena.',
      controls: [
        { id: 'perMinute', label: 'Enemies per minute', type: 'slider', value: 12, initial: 12, min: 0, max: 60, step: 1 },
      ],
      apply: { file: joinPath(project, '.unify/interfaces/spawn-rate.values.json'), tool: 'roblox_execute' },
      issues: [],
      problem: 'Tool roblox_execute is not available. Values are still written to the file.',
      updatedAt: now - 600_000,
    },
    {
      interfaceId: 'data-test-mode',
      project,
      definitionFile: joinPath(project, '.unify/interfaces/data-test-mode.ts'),
      title: 'Test mode',
      description: 'Skips the tutorial and gives test currency in Studio.',
      controls: [
        { id: 'enabled', label: 'Enabled', type: 'checkbox', value: false, initial: false },
        { id: 'startingCoins', label: 'Starting coins', type: 'slider', value: 10_000, initial: 500, min: 0, max: 10_000, step: 100 },
      ],
      apply: { file: joinPath(project, 'src/Shared/Config/Settings/TestModeSettings.luau') },
      issues: [
        { severity: 'warning', line: 14, message: 'startingCoins 25000 is above max 10000; using 10000.', controlId: 'startingCoins' },
        { severity: 'error', line: 21, message: 'Slider "spawnRadius" needs both min and max.', controlId: 'spawnRadius' },
      ],
      updatedAt: now - 120_000,
    },
  ];
}

/** Returns a handler for mockBridge's `handle`; true when it answered the message. */
export function createMockInterfaces(emit: (message: SidebarHostMessage) => void, mode: MockInterfacesMode) {
  const byProject = new Map<string, ProjectInterface[]>();

  const listFor = (project: string): ProjectInterface[] => {
    let list = byProject.get(project);
    if (!list) {
      list = mode === 'empty' ? [] : sampleInterfaces(project, mode);
      byProject.set(project, list);
    }
    return list;
  };

  const send = (project: string) => {
    const interfaces = [...listFor(project)].sort((first, second) => first.title.localeCompare(second.title));
    window.setTimeout(() => emit({ type: 'interfacesEvent', project, interfaces } as SidebarHostMessage), 60);
  };

  const update = (project: string, interfaceId: string, change: (item: ProjectInterface) => ProjectInterface | undefined) => {
    const next: ProjectInterface[] = [];
    for (const item of listFor(project)) {
      const changed = item.interfaceId === interfaceId ? change(item) : item;
      if (changed) next.push(changed);
    }
    byProject.set(project, next);
    send(project);
  };

  const handlePages = createMockPages(
    emit,
    mode === 'empty' || mode === 'stale' ? undefined : mode,
    (project, interfaceId) => listFor(project).find(item => item.interfaceId === interfaceId),
    update,
  );

  return (raw: { type: string }): boolean => {
    const message = raw as InterfaceMessage;
    switch (message.type) {
      case 'interfacesWatch':
        send(message.project);
        return true;
      case 'interfaceChange':
        update(message.project, message.interfaceId, item => item.stale ? item : ({
          ...item,
          updatedAt: Date.now(),
          controls: item.controls.map(control => (control.id in message.values ? { ...control, value: message.values[control.id] } : control)),
        }));
        return true;
      case 'interfaceAction':
        update(message.project, message.interfaceId, item => message.action === 'delete'
          ? undefined
          : item.stale ? item : { ...item, updatedAt: Date.now(), controls: item.controls.map(control => ({ ...control, value: control.initial })) });
        return true;
      default:
        return handlePages(raw);
    }
  };
}
