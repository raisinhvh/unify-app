/**
 * DEV ONLY. A fake `window.unify` so the renderer runs in a plain browser (vite dev, tools/shot.mjs).
 * main.tsx loads it only when no host bridge exists, so it never ships in the Electron window's code path.
 *
 * Fixtures live in tools/fixtures/*.json and are picked with `?fixture=<name>` (default `home`):
 *
 *   {
 *     "extends": "base",            optional: start from another fixture's messages and persisted state
 *     "persisted": { ... },         renderer-local state (route, layout, panelOpen...) as persist.ts stores it
 *     "messages": [ ... ]           SidebarHostMessages sent after the renderer posts `ready`
 *     "timed": [                    optional: messages played later, `after` ms from `ready` (a run that moves on)
 *       { "after": 1200, "message": { ... } }
 *     ]
 *   }
 *
 * `?browser=live|loading|dialog|closed|blank|signin` adds a chat with built-in browser cards (a canvas-drawn frame, a
 * fake BrowserState; setBounds only logs) and shows it in a single pane. `?vault=empty|unavailable` changes the
 * in-memory login vault (default: three sample logins, two for the mock page's host). The Interfaces pane gets
 * sample interfaces and pages per project from mockInterfaces.ts; `?interfaces=empty` shows its empty state, `?interfaces=stale`
 * makes one of them stale, `nodata`, `approval` and `error` are the states of a page's data. The To-do pane gets a sample board from mockTodo.ts; `?todo=empty` empties it, and any
 * `?todo=` (or `?pane=todo`) adds a "things for you to check" note to the active chat.
 *
 * `?timed=0` skips the timed messages (the first frame), `?timed=end` sends them all straight away (the end
 * state), so screenshots of either are repeatable.
 *
 * Time fields (`updatedAt`, `resetsAt`, `fetchedAt`) may be negative or small: -42 means "42 minutes ago",
 * 300 means "300 minutes from now". Real epoch values pass through unchanged.
 *
 * The mock answers a few messages so the UI can be clicked through: newSession (with an optional project),
 * selectSession, sendPrompt (echo + a short streamed reply), cancel, approvalResponse (including "always
 * allow"), cancelProgress (logged; the fixture's timeline moves the task on), and setUnifyFeature
 * (persisted into the mock state and echoed as unifyFeaturesState). Host events
 * the fixtures do not drive (agentMessage, agentRoster, approvalRequest, ...) can be pushed from the console
 * through `__unifyMock.emit({...})`. Everything else is logged.
 */
import { setBridge, type UnifyBridge } from '../bridge';
import { createMockChecks } from './mockChecks';
import { createMockInterfaces, mockInterfacesModes } from './mockInterfaces';
import { createMockTodo } from './mockTodo';
import type { WorkflowRun } from '@engine/workflows/types';
import type { UsageKind, UsageStats, UsageStatsDay, UsageStatsKind, UsageStatsModel } from '@engine/unify/requests/stats';
import type { BrowserState, UnifyBrowserApi, UnifyVaultApi, VaultEntry } from '@engine/browser/contract';
import type { SidebarBackgroundProcess, SidebarHostMessage, SidebarSession, SidebarSubagentTool, SidebarWebviewMessage } from '../protocol';

interface Fixture {
  extends?: string;
  persisted?: Record<string, unknown>;
  messages?: SidebarHostMessage[];
  timed?: TimedMessage[];
}

interface TimedMessage {
  /** Milliseconds after the renderer posts `ready`. */
  after: number;
  message: SidebarHostMessage;
}

// Fixtures are dev-server only; production builds carry none.
const fixtureFiles: Record<string, () => Promise<Fixture>> = import.meta.env.DEV
  ? import.meta.glob<Fixture>('../tools/fixtures/*.json', { import: 'default' })
  : {};

async function loadFixture(name: string): Promise<Fixture> {
  const loader = fixtureFiles[`../tools/fixtures/${name}.json`];
  if (!loader) {
    console.warn(`[mock] no fixture "${name}"; available: ${Object.keys(fixtureFiles).join(', ')}`);
    return {};
  }
  const fixture = await loader();
  if (!fixture.extends) return fixture;
  const parent = await loadFixture(fixture.extends);
  const childMessages = fixture.messages || [];
  // A child's session list replaces the parent's: otherwise the parent's list lands first and the
  // renderer prunes the child's persisted panes (their chats are not in it yet).
  const childHasSessions = childMessages.some(message => message.type === 'sessionState');
  const parentMessages = (parent.messages || []).filter(message => !childHasSessions || message.type !== 'sessionState');
  return {
    persisted: { ...parent.persisted, ...fixture.persisted },
    messages: [...parentMessages, ...childMessages],
    timed: [...(parent.timed || []), ...(fixture.timed || [])],
  };
}

const timeKeys = new Set(['updatedAt', 'resetsAt', 'fetchedAt', 'startedAt', 'endedAt', 'until']);
const epochThreshold = 1e11;

type UnifyFeatureValue = boolean | number | string;

/**
 * The engine-side feature defaults (`src/engine/unify/settings.ts`), seeded into the mock state so screens
 * have values before the engine ever sends a `unifyFeaturesState`.
 */
const featureDefaults: Record<string, UnifyFeatureValue> = {
  'agents.messaging': true,
  'agents.messaging.scope': 'everyone',
  'agents.blockNativeAgents': true,
  'agents.maxParallel': 4,
  'agents.explorerRanges': true,
  'agents.stuckCommandMinutes': 5,
  'agents.messaging.showInChat': true,
  'chats.toolImages': true,
  'chats.subagentImageStrip': true,
  'knowledge.agentWrites': true,
  'knowledge.audiences': true,
  'notifications.desktop': true,
  'power.shutdownWhenIdle': false,
  'power.rememberArmed': false,
};

/** The incoming state object, or an empty one when a fixture persisted something that is not an object. */
function stateRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/** Feature values already in a persisted state, if any. */
function stateFeatures(value: unknown): Record<string, UnifyFeatureValue> | undefined {
  const features = stateRecord(value).unifyFeatures;
  return features && typeof features === 'object' ? features as Record<string, UnifyFeatureValue> : undefined;
}

/** Turns relative minutes into epoch milliseconds, recursively. */
function resolveTimes<T>(value: T, now: number): T {
  if (Array.isArray(value)) return value.map(item => resolveTimes(item, now)) as T;
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (timeKeys.has(key) && typeof item === 'number' && Math.abs(item) < epochThreshold) {
      result[key] = now + item * 60000;
    } else {
      result[key] = resolveTimes(item, now);
    }
  }
  return result as T;
}

// ---------------------------------------------------------------------------------------------------------------
// Workflows (screens/workflows): a small library so the screen renders and can be clicked through.

const minute = 60000;
const day = 24 * 60 * minute;
const workflowGlobalRoot = 'C:\\Users\\you\\.unify\\global-memory\\workflows';
const workflowProjectRoot = 'C:\\Projects\\Farming RNG\\.unify\\workflows';

const renderTurntableManifest = {
  name: 'render-turntable',
  description: 'Renders a 360° turntable of a Blender scene and encodes it to MP4 for store pages and previews.',
  runtime: 'python',
  entry: 'render.py',
  toolpack: 'blender',
  version: 3,
  inputs: {
    blend_file: {
      type: 'path',
      required: true,
      description: 'Scene to render; the active camera is used as the starting angle',
    },
    frames: {
      type: 'integer',
      default: 120,
      description: 'Frames for one full rotation',
    },
    resolution: {
      type: 'enum',
      default: '1080p',
      options: ['720p', '1080p', '4k'],
      description: '720p, 1080p or 4k',
    },
    samples: {
      type: 'integer',
      default: 64,
      description: 'Cycles samples per frame',
    },
    output_dir: {
      type: 'path',
      default: './renders',
      description: 'Frames, MP4 and contact sheet go here',
    },
  },
  steps: [
    'Open the scene in Blender headless',
    'Add a turntable rig: camera orbits the origin once',
    'Render the frames with Cycles',
    'Encode turntable.mp4 with ffmpeg at 24 fps',
    'Write a 4 × 3 contact sheet',
  ],
};

const renderTurntableReadme = [
  '# render-turntable',
  '',
  'Run it on a saved .blend with the subject at the world origin. The rig is added to a copy of the scene, so the original file is never changed. Frames that already exist in output_dir are skipped, which makes re-runs after a crash cheap.',
  '',
  '- Needs Blender 4.1 or newer and ffmpeg on PATH',
  '- The blender toolpack must be connected for the live preview',
  '',
].join('\n');

const renderTurntableScript = [
  '"""render-turntable: 360° turntable of a .blend, encoded to MP4."""',
  'import json',
  'import subprocess',
  'from pathlib import Path',
  '',
  'import bpy  # provided by the blender toolpack runtime',
  'from unify import step, progress, preview, files',
  '',
  'def add_rig(frames: int) -> None:',
  '    # Parent the active camera to an empty and spin it once over the range.',
  '    pivot = bpy.data.objects.new("turntable_pivot", None)',
  '    bpy.context.scene.collection.objects.link(pivot)',
  '    camera = bpy.context.scene.camera',
  '    camera.parent = pivot',
  '    pivot.rotation_euler = (0, 0, 0)',
  '    pivot.keyframe_insert("rotation_euler", frame=1)',
  '    pivot.rotation_euler = (0, 0, 6.283185)',
  '    pivot.keyframe_insert("rotation_euler", frame=frames + 1)',
  '',
  'def main(inputs: dict) -> None:',
  '    out = Path(inputs["output_dir"]) / Path(inputs["blend_file"]).stem',
  '    out.mkdir(parents=True, exist_ok=True)',
  '',
  '    with step("Open the scene in Blender headless"):',
  '        bpy.ops.wm.open_mainfile(filepath=inputs["blend_file"])',
  '',
  '    with step("Add a turntable rig"):',
  '        add_rig(inputs["frames"])',
  '',
  '    with step("Render the frames with Cycles"):',
  '        scene = bpy.context.scene',
  '        scene.cycles.samples = inputs["samples"]',
  '        for frame in range(1, inputs["frames"] + 1):',
  '            target = out / f"turntable_{frame:04d}.png"',
  '            if target.exists():',
  '                continue  # re-runs skip finished frames',
  '            scene.frame_set(frame)',
  '            scene.render.filepath = str(target)',
  '            bpy.ops.render.render(write_still=True)',
  '            progress(frame, inputs["frames"], label="Rendering frames")',
  '            preview(target, live=True)',
  '',
  '    with step("Encode turntable.mp4 with ffmpeg at 24 fps"):',
  '        subprocess.run(["ffmpeg", "-y", "-framerate", "24",',
  '                        "-i", str(out / "turntable_%04d.png"),',
  '                        "-pix_fmt", "yuv420p", str(out / "turntable.mp4")], check=True)',
  '',
  '    with step("Write a 4 × 3 contact sheet"):',
  '        files([out / "turntable.mp4", out / "contact_sheet.png"])',
  '',
  'if __name__ == "__main__":',
  '    main(json.loads(Path("inputs.json").read_text()))',
  '',
].join('\n');

interface MockWorkflowDefinition {
  scope: 'global' | 'project';
  topic: string[];
  name: string;
  description?: string;
  runtime?: string;
  entry?: string;
  toolpack?: string;
  /** Replaces the generated manifest (render-turntable). */
  manifest?: Record<string, unknown>;
  /** A broken workflow.json: the folder is listed with this error and no manifest. */
  error?: string;
  /** Days ago it was created and last edited. */
  createdDaysAgo: number;
  editedDaysAgo: number;
}

const mockWorkflowDefinitions: MockWorkflowDefinition[] = [
  { scope: 'global', topic: ['animation'], name: 'retarget-mixamo-clip', description: 'Retargets a Mixamo FBX onto an R15 rig and bakes the result.', runtime: 'python', entry: 'retarget.py', toolpack: 'blender', createdDaysAgo: 40, editedDaysAgo: 12 },
  { scope: 'global', topic: ['animation'], name: 'loop-check', description: 'Checks that a clip\'s first and last poses match within a tolerance.', runtime: 'python', entry: 'check.py', toolpack: 'blender', createdDaysAgo: 33, editedDaysAgo: 33 },
  { scope: 'global', topic: ['blender'], name: 'render-turntable', manifest: renderTurntableManifest, createdDaysAgo: 67, editedDaysAgo: 2 },
  { scope: 'global', topic: ['blender'], name: 'bake-normal-maps', description: 'Bakes high-poly detail onto a low-poly mesh as a tangent-space normal map.', runtime: 'python', entry: 'bake.py', toolpack: 'blender', createdDaysAgo: 50, editedDaysAgo: 9 },
  { scope: 'global', topic: ['blender'], name: 'decimate-for-roblox-ugc', description: 'Decimates a mesh under the UGC triangle budget and exports an FBX.', runtime: 'python', entry: 'decimate.py', toolpack: 'blender', createdDaysAgo: 21, editedDaysAgo: 4 },
  { scope: 'global', topic: ['images'], name: 'remove-background', description: 'Cuts the subject out of every image in a folder.', runtime: 'python', entry: 'cutout.py', createdDaysAgo: 80, editedDaysAgo: 30 },
  { scope: 'global', topic: ['images'], name: 'icon-sheet', description: 'Packs icons into a padded sprite sheet with a JSON index.', runtime: 'node', entry: 'sheet.mjs', createdDaysAgo: 18, editedDaysAgo: 6 },
  { scope: 'global', topic: ['video'], name: 'trim-silence', description: 'Cuts silent stretches out of a recording.', runtime: 'bash', entry: 'trim.sh', createdDaysAgo: 44, editedDaysAgo: 44 },
  { scope: 'global', topic: ['video'], name: 'make-gif', description: 'Turns a clip into a small looping GIF.', runtime: 'powershell', entry: 'gif.ps1', createdDaysAgo: 15, editedDaysAgo: 3 },
  { scope: 'project', topic: ['roblox'], name: 'export-animation-clips', description: 'Exports every animation in the rig to KeyframeSequences.', runtime: 'luau', entry: 'export.luau', toolpack: 'roblox-studio', createdDaysAgo: 12, editedDaysAgo: 1 },
  { scope: 'project', topic: ['roblox'], name: 'publish-to-creator-store', description: 'Uploads a model to the Creator Store with its thumbnail.', runtime: 'node', entry: 'publish.mjs', toolpack: 'roblox-studio', createdDaysAgo: 9, editedDaysAgo: 9 },
  { scope: 'project', topic: ['farming'], name: 'crop-balance-sheet', error: 'workflow.json: Unexpected token } in JSON at position 214 (line 9, column 3)', entry: 'balance.py', createdDaysAgo: 5, editedDaysAgo: 0 },
];

interface MockWorkflow {
  summary: {
    id: string;
    scope: 'global' | 'project';
    topic: string[];
    path: string;
    manifest?: Record<string, unknown>;
    error?: string;
    files: string[];
    createdAt: number;
    updatedAt: number;
  };
  contents: Map<string, string>;
}

function scriptStub(definition: MockWorkflowDefinition): string {
  const header = definition.description ?? definition.name;
  switch (definition.runtime) {
    case 'node':
      return `// ${definition.name}: ${header}\nimport { step } from 'unify';\n\nawait step('Run', async () => {\n  // ...\n});\n`;
    case 'bash':
      return `#!/usr/bin/env bash\n# ${definition.name}: ${header}\nset -euo pipefail\n`;
    case 'powershell':
      return `# ${definition.name}: ${header}\n$ErrorActionPreference = 'Stop'\n`;
    case 'luau':
      return `-- ${definition.name}: ${header}\nlocal Unify = require("unify")\n\nUnify.step("Run", function()\nend)\n`;
    default:
      return `"""${definition.name}: ${header}"""\nfrom unify import step\n\nwith step("Run"):\n    pass\n`;
  }
}

function createMockWorkflows(now: number): Map<string, MockWorkflow> {
  const workflows = new Map<string, MockWorkflow>();
  for (const definition of mockWorkflowDefinitions) {
    const workflow = buildMockWorkflow(definition, now);
    workflows.set(workflow.summary.id, workflow);
  }
  return workflows;
}

function buildMockWorkflow(definition: MockWorkflowDefinition, now: number): MockWorkflow {
  const relative = [...definition.topic, definition.name].join('/');
  const root = definition.scope === 'global' ? workflowGlobalRoot : workflowProjectRoot;
  const manifest = definition.error
    ? undefined
    : definition.manifest ?? {
      name: definition.name,
      description: definition.description ?? '',
      runtime: definition.runtime ?? 'python',
      entry: definition.entry ?? 'main.py',
      ...(definition.toolpack ? { toolpack: definition.toolpack } : {}),
      version: 1,
      steps: ['Read the inputs', 'Do the work', 'Report the result'],
    };
  const entry = String(manifest?.entry ?? definition.entry ?? 'main.py');
  const contents = new Map<string, string>();
  // The broken manifest has a trailing comma and a stray brace, which is what the listed error describes.
  contents.set('workflow.json', definition.error
    ? `{\n  "name": "${definition.name}",\n  "runtime": "python",\n  "entry": "${entry}",\n  "inputs": {\n    "season": { "type": "string" },\n  }\n  }\n}\n`
    : `${JSON.stringify(manifest, null, 2)}\n`);
  contents.set(entry, definition.name === 'render-turntable' ? renderTurntableScript : scriptStub(definition));
  contents.set('README.md', definition.name === 'render-turntable'
    ? renderTurntableReadme
    : `# ${definition.name}\n\n${definition.description ?? ''}\n`);
  return {
    summary: {
      id: `${definition.scope}:${relative}`,
      scope: definition.scope,
      topic: definition.topic,
      path: `${root}\\${relative.split('/').join('\\')}`,
      ...(manifest ? { manifest } : {}),
      ...(definition.error ? { error: definition.error } : {}),
      files: [...contents.keys()],
      createdAt: now - definition.createdDaysAgo * day,
      updatedAt: now - definition.editedDaysAgo * day - 2 * 60 * minute,
    },
    contents,
  };
}

/** Epoch ms for today/yesterday/days ago at a wall-clock time. */
/* ?browser=<mode>: a chat with built-in browser cards (screens/chats/browser). */

const browserSessionId = 's-browser';

/** The mock browser's current page, for the mock vault's matches(). */
let mockBrowserUrl = '';

/**
 * `live` (default), `loading`, `dialog` (a page dialog waiting), `closed` (the browser was closed), `blank` (no frame
 * yet), `signin` (an agent's sign-in handoff waiting: the card expands itself).
 */
type MockBrowserMode = 'live' | 'loading' | 'dialog' | 'closed' | 'blank' | 'signin';

function mockBrowserMode(value: string | null): MockBrowserMode | undefined {
  if (value === null) return undefined;
  return (['live', 'loading', 'dialog', 'closed', 'blank', 'signin'] as const).find(mode => mode === value) ?? 'live';
}

/* `window.unify.vault`: saved browser logins, in memory. `?vault=empty` starts with none, `?vault=unavailable`
   pretends the OS has no secure storage (saving is refused). */

type MockVaultMode = 'normal' | 'empty' | 'unavailable';

function mockVaultMode(value: string | null): MockVaultMode {
  return value === 'empty' || value === 'unavailable' ? value : 'normal';
}

function createMockVaultApi(mode: MockVaultMode, pageUrl: () => string): UnifyVaultApi {
  const day = 24 * 60 * minute;
  const now = Date.now();
  const entries: VaultEntry[] = mode === 'empty'
    ? []
    : [
        { id: 'v1', origin: 'https://github.com', username: 'raisin-dev', updatedAt: now - 3 * day },
        { id: 'v2', origin: 'https://docs.solidjs.com', username: 'docs@example.com', label: 'Solid docs', updatedAt: now - day },
        { id: 'v3', origin: 'https://docs.solidjs.com', username: 'team@example.com', label: 'Team account', updatedAt: now - 2 * day },
      ];
  const passwords = new Map<string, string>([
    ['v1', 'correct-horse-battery'],
    ['v2', 'solid-signals-42'],
    ['v3', 'team-stores-7'],
  ]);
  const delay = <T>(value: T) => new Promise<T>(resolve => window.setTimeout(() => resolve(value), 80));
  const hostMatches = (origin: string, host: string) => {
    const entryHost = new URL(origin).hostname;
    return host === entryHost || host.endsWith(`.${entryHost}`);
  };
  return {
    available: () => delay(mode !== 'unavailable'),
    list: () => delay(entries.map(entry => ({ ...entry }))),
    save: async request => {
      await delay(undefined);
      if (mode === 'unavailable') throw new Error('This system has no secure storage for passwords.');
      let origin: string;
      try {
        origin = new URL(request.origin).origin;
      } catch {
        throw new Error('That site address is not valid.');
      }
      if (!request.username.trim()) throw new Error('Enter a username.');
      const existing = request.id ? entries.find(entry => entry.id === request.id) : undefined;
      if (!existing && !request.password) throw new Error('Enter a password.');
      const saved: VaultEntry = {
        id: existing?.id ?? `v${Date.now()}`,
        origin,
        username: request.username.trim(),
        label: request.label || undefined,
        updatedAt: Date.now(),
      };
      if (existing) entries.splice(entries.indexOf(existing), 1, saved);
      else entries.push(saved);
      if (request.password) passwords.set(saved.id, request.password);
      console.info('[mock] vault save', saved);
      return { ...saved };
    },
    remove: async id => {
      await delay(undefined);
      const index = entries.findIndex(entry => entry.id === id);
      if (index >= 0) entries.splice(index, 1);
      passwords.delete(id);
    },
    reveal: async id => delay(passwords.get(id) ?? ''),
    matches: async chatId => {
      const host = chatId === browserSessionId ? new URL(pageUrl()).hostname : '';
      return delay(entries.filter(entry => host && hostMatches(entry.origin, host)).map(entry => ({ ...entry })));
    },
  };
}

/** A fake docs page drawn on a canvas, as the JPEG data URL the main process would send. */
function drawMockBrowserFrame(): string {
  const width = 1280;
  const height = 800;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return '';
  context.fillStyle = '#FFFFFF';
  context.fillRect(0, 0, width, height);
  // Site header.
  context.fillStyle = '#0F172A';
  context.fillRect(0, 0, width, 64);
  context.fillStyle = '#38BDF8';
  context.beginPath();
  context.arc(44, 32, 13, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#F8FAFC';
  context.font = 'bold 22px sans-serif';
  context.fillText('Solid Docs', 70, 40);
  context.font = '16px sans-serif';
  context.fillStyle = '#CBD5E1';
  ['Guides', 'Reference', 'Tutorial', 'Blog'].forEach((label, index) => context.fillText(label, 760 + index * 110, 39));
  // Sidebar.
  context.fillStyle = '#F1F5F9';
  context.fillRect(0, 64, 260, height - 64);
  context.font = '15px sans-serif';
  ['Getting started', 'Reactivity', 'Signals', 'Stores', 'Effects', 'Resources', 'Context', 'Portals', 'Suspense'].forEach((label, index) => {
    if (index === 3) {
      context.fillStyle = '#E0F2FE';
      context.fillRect(16, 100 + index * 40 - 22, 228, 34);
    }
    context.fillStyle = index === 3 ? '#0369A1' : '#334155';
    context.fillText(label, 32, 100 + index * 40);
  });
  // Article.
  context.fillStyle = '#0F172A';
  context.font = 'bold 40px sans-serif';
  context.fillText('Stores', 320, 150);
  context.fillStyle = '#475569';
  context.font = '18px sans-serif';
  context.fillText('Stores are proxies that track nested reads, so components update only where data changed.', 320, 195);
  for (let line = 0; line < 4; line += 1) {
    context.fillStyle = '#CBD5E1';
    context.fillRect(320, 236 + line * 30, line === 3 ? 520 : 860, 12);
  }
  // Code block.
  context.fillStyle = '#1E293B';
  context.fillRect(320, 380, 880, 200);
  context.font = '17px monospace';
  const code: Array<[string, string]> = [
    ['#C084FC', 'const [state, setState] = createStore({'],
    ['#E2E8F0', '  todos: [],'],
    ['#E2E8F0', '  filter: "all",'],
    ['#C084FC', '});'],
    ['#94A3B8', '// setState("todos", todos => [...todos, item])'],
  ];
  code.forEach(([colour, text], index) => {
    context.fillStyle = colour;
    context.fillText(text, 348, 420 + index * 32);
  });
  for (let line = 0; line < 4; line += 1) {
    context.fillStyle = '#CBD5E1';
    context.fillRect(320, 620 + line * 30, line === 3 ? 380 : 860, 12);
  }
  return canvas.toDataURL('image/jpeg', 0.86);
}

/**
 * `window.unify.browser` for the dev mock: a fake state and one drawn frame. setBounds only logs (and keeps the
 * last rect on `__unifyMock.browserBounds`, for screenshot checks); commands move the fake state along.
 */
function createMockBrowserApi(mode: MockBrowserMode): UnifyBrowserApi {
  const stateListeners = new Set<(state: BrowserState) => void>();
  const frameListeners = new Set<(chatId: string, dataUrl: string) => void>();
  const frame = mode === 'blank' ? '' : drawMockBrowserFrame();
  let state: BrowserState = {
    chatId: browserSessionId,
    open: mode !== 'closed',
    url: 'https://docs.solidjs.com/concepts/stores',
    title: 'Stores - Solid Docs',
    loading: mode === 'loading' || mode === 'blank',
    canGoBack: true,
    canGoForward: false,
    tabCount: 1,
    activeTab: 0,
    ...(mode === 'dialog' ? { dialog: { kind: 'confirm', message: 'Leave this page? Changes you made may not be saved.' } } : {}),
    ...(mode === 'signin'
      ? {
          signIn: {
            message: 'Sign in so I can check the stores examples behind the account wall. I will wait here.',
            host: 'docs.solidjs.com',
            startedAt: Date.now(),
          },
        }
      : {}),
  };
  mockBrowserUrl = state.url;
  const push = (next: Partial<BrowserState>) => {
    state = { ...state, ...next };
    mockBrowserUrl = state.url;
    for (const listener of stateListeners) listener(state);
  };
  const mock = window as unknown as { __unifyMock: Record<string, unknown> };
  return {
    state: async chatId => (chatId === browserSessionId ? state : undefined),
    onState: listener => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    watch: (chatId, watching) => {
      console.info(`[mock] browser watch ${chatId}: ${watching}`);
      if (watching && frame && chatId === browserSessionId) {
        window.setTimeout(() => {
          for (const listener of frameListeners) listener(chatId, frame);
        }, 60);
      }
    },
    onFrame: listener => {
      frameListeners.add(listener);
      return () => frameListeners.delete(listener);
    },
    setBounds: (chatId, rect) => {
      console.info(`[mock] browser bounds ${chatId}`, rect);
      mock.__unifyMock.browserBounds = rect;
    },
    command: (chatId, command) => {
      console.info(`[mock] browser command ${chatId}`, command);
      if (command.type === 'close') push({ open: false, loading: false, dialog: undefined, signIn: undefined });
      if (command.type === 'signInDone' || command.type === 'signInCancel') push({ signIn: undefined });
      if (command.type === 'stop') push({ loading: false });
      if (command.type === 'navigate' || command.type === 'reload') {
        const url = command.type === 'navigate' ? command.url : state.url;
        push({ url, loading: true, canGoBack: true });
        window.setTimeout(() => push({ loading: false, title: new URL(url).host }), 700);
      }
    },
  };
}

function mockBrowserMessages(mode: MockBrowserMode, now: number): SidebarHostMessage[] {
  return [
    {
      type: 'sessionState',
      activeSessionId: browserSessionId,
      sessions: [
        {
          id: browserSessionId,
          name: 'Check the Solid store docs',
          updatedAt: now - minute,
          project: { name: 'Unify', path: 'C:/Users/User/Documents/Projects/Programs/Unify' },
        },
      ],
    },
    {
      type: 'timelineState',
      sessionId: browserSessionId,
      subagents: {},
      timeline: [
        { id: 'bu1', kind: 'message', role: 'user', text: 'Find the npm page for solid-js, then check how stores work in the Solid docs.' },
        { id: `browser:${now - 9 * minute}`, kind: 'browser', chatId: browserSessionId, startedAt: now - 9 * minute, url: 'https://www.npmjs.com/package/solid-js', title: 'solid-js - npm' },
        { id: 'ba1', kind: 'message', role: 'assistant', text: 'solid-js is on 1.9. Opening the stores guide next.' },
        { id: 'bu2', kind: 'message', role: 'user', text: 'Show me the setState path syntax.' },
        { id: `browser:${now - 2 * minute}`, kind: 'browser', chatId: browserSessionId, startedAt: now - 2 * minute, url: 'https://docs.solidjs.com/concepts/stores', title: 'Stores - Solid Docs' },
        ...(mode === 'closed'
          ? [{ id: 'ba2', kind: 'message' as const, role: 'assistant' as const, text: 'Done. `setState("todos", index, "done", true)` sets one field by path.' }]
          : []),
      ],
    },
  ] as SidebarHostMessage[];
}

/**
 * Nine months of believable token usage for the Stats screen: weekday-heavy, a two-week gap, a few heavy days,
 * Opus doing most of the work and an older model that drops out (so the charts show an "Other" series).
 */
function mockUsageStats(now: number): UsageStats {
  let seed = 20261208;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const between = (low: number, high: number) => low + (high - low) * random();
  const spanDays = 270;
  const hourWeights = Array.from({ length: 24 }, (_, hour) => {
    if (hour >= 10 && hour <= 16) return 1;
    if (hour >= 8 && hour <= 21) return 0.55;
    if (hour >= 1 && hour <= 6) return 0.03;
    return 0.15;
  });
  const hourWeightSum = hourWeights.reduce((sum, weight) => sum + weight, 0);
  const kindShares: Array<[UsageKind, number]> = [
    ['main', 0.76],
    ['subagent', 0.15],
    ['explorer', 0.05],
    ['keepalive', 0.025],
    ['oneshot', 0.015],
  ];

  const days: UsageStatsDay[] = [];
  const models = new Map<string, UsageStatsModel>();
  const kinds = new Map<UsageKind, UsageStatsKind>();
  const hours = new Array<number>(24).fill(0);
  const totals = {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    total: 0,
    turns: 0,
    chats: 0,
  };
  let firstAt: number | undefined;
  let lastAt: number | undefined;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);

  for (let offset = spanDays - 1; offset >= 0; offset -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const skipRoll = random();
    if (offset >= 119 && offset <= 132) continue;
    if (offset > 0 && skipRoll < (weekend ? 0.55 : 0.12)) continue;

    const ramp = 0.35 + 0.65 * (1 - offset / spanDays);
    let total = 200_000_000 * ramp * between(0.55, 1.35);
    if (weekend) total *= 0.35;
    if (random() < 0.03) total *= 2.6;
    total = Math.round(total);
    const output = Math.round(total * between(0.005, 0.009));
    const input = Math.round(total * between(0.006, 0.012));
    const cacheWrite = Math.round(total * between(0.025, 0.045));
    const cacheRead = total - output - input - cacheWrite;
    const turns = Math.max(1, Math.round(total / between(1_250_000, 1_550_000)));

    const opusShare = between(0.93, 0.96);
    const shares: Array<[string, number]> = [['Opus', opusShare]];
    const restShare = 1 - opusShare;
    if (offset > 150) {
      shares.push(['Haiku', restShare * 0.4], ['Sonnet', restShare * 0.25], ['GPT-5', restShare * 0.3], ['Fable', restShare * 0.05]);
    } else {
      shares.push(['Haiku', restShare * 0.5], ['Sonnet', restShare * 0.37], ['Fable', restShare * 0.13]);
    }

    const byModel: Record<string, number> = {};
    const dayAt = date.getTime() + 17 * 3_600_000;
    for (const [model, share] of shares) {
      const modelTotal = Math.round(total * share);
      byModel[model] = modelTotal;
      let entry = models.get(model);
      if (!entry) {
        entry = {
          model,
          input: 0,
          cacheRead: 0,
          cacheWrite: 0,
          output: 0,
          total: 0,
          turns: 0,
          lastUsedAt: 0,
        };
        models.set(model, entry);
      }
      entry.input += Math.round(input * share);
      entry.cacheRead += Math.round(cacheRead * share);
      entry.cacheWrite += Math.round(cacheWrite * share);
      entry.output += Math.round(output * share);
      entry.total += modelTotal;
      entry.turns += Math.max(1, Math.round(turns * share));
      entry.lastUsedAt = Math.max(entry.lastUsedAt, Math.min(now, dayAt - Math.round(random() * 3_600_000 * 6)));
    }

    for (const [kind, share] of kindShares) {
      let entry = kinds.get(kind);
      if (!entry) {
        entry = {
          kind,
          input: 0,
          cacheRead: 0,
          cacheWrite: 0,
          output: 0,
          total: 0,
          turns: 0,
        };
        kinds.set(kind, entry);
      }
      entry.input += Math.round(input * share);
      entry.cacheRead += Math.round(cacheRead * share);
      entry.cacheWrite += Math.round(cacheWrite * share);
      entry.output += Math.round(output * share);
      entry.total += Math.round(total * share);
      entry.turns += Math.round(turns * share);
    }

    hourWeights.forEach((weight, hour) => {
      hours[hour] += Math.round(total * (weight / hourWeightSum) * between(0.7, 1.3));
    });

    totals.input += input;
    totals.cacheRead += cacheRead;
    totals.cacheWrite += cacheWrite;
    totals.output += output;
    totals.total += total;
    totals.turns += turns;
    const dayStart = date.getTime() + 9 * 3_600_000;
    firstAt = firstAt ?? dayStart;
    lastAt = Math.min(now, dayAt);
    days.push({
      date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
      input,
      cacheRead,
      cacheWrite,
      output,
      total,
      turns,
      byModel,
    });
  }
  totals.chats = Math.round(totals.turns / 25);

  return {
    days,
    models: [...models.values()].sort((a, b) => b.total - a.total),
    kinds: [...kinds.values()].sort((a, b) => b.total - a.total),
    hours,
    totals,
    firstAt,
    lastAt,
  };
}

function wallClock(daysAgo: number, hours: number, minutes: number): number {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hours, minutes, 0, 0);
  return date.getTime();
}

function mockWorkflowRuns(workflowId: string): Record<string, unknown>[] {
  if (workflowId !== 'global:blender/render-turntable') {
    if (workflowId.startsWith('project:farming')) return [];
    const startedAt = wallClock(3, 10, 15);
    return [{ runId: `${workflowId}:1`, workflowId, state: 'done', startedAt, endedAt: startedAt + 48000, startedBy: 'Main', summary: 'Finished without warnings' }];
  }
  // Today's runs are pinned to "2h ago" and earlier, so the caption reads "Last run 2h ago" whenever it is shot.
  const now = Date.now();
  const runs: [number, number, string, string][] = [
    [now - 2 * 60 * minute, 161, 'done', 'Sword turntable for the store page'],
    [now - 4 * 60 * minute - 25 * minute, 178, 'done', 'Shield and sword preview renders'],
    [wallClock(1, 18, 20), 0, 'failed', 'Encode crashed on missing frames'],
    [wallClock(3, 9, 12), 190, 'done', 'Pumpkin crop turntable'],
    [wallClock(5, 16, 45), 142, 'done', 'Farmer NPC idle preview'],
  ];
  return runs.map(([startedAt, seconds, state, summary], index) => ({
    runId: `run-${index + 1}`,
    workflowId,
    chatId: 's1',
    state,
    startedAt,
    endedAt: startedAt + (seconds || 37) * 1000,
    startedBy: 'Main',
    summary,
  }));
}

export async function installMockBridge(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const fixtureName = params.get('fixture') || 'home';
  const fixture = resolveTimes(await loadFixture(fixtureName), Date.now());
  const storageKey = `unify-mock-state:${fixtureName}`;
  // A named fixture always starts from its own persisted state, so screenshots are repeatable.
  const keepState = !params.has('fixture');
  const storedState = keepState ? sessionStorage.getItem(storageKey) : null;
  let state: unknown = storedState ? JSON.parse(storedState) : fixture.persisted ?? {};
  // `?theme=<id>` overrides the persisted theme (tools/shot.mjs --theme).
  const themeOverride = params.get('theme');
  if (themeOverride) state = { ...(state as Record<string, unknown>), theme: themeOverride };
  // `?design=<id>` overrides the persisted design (tools/shot.mjs --design).
  const designOverride = params.get('design');
  if (designOverride) state = { ...(state as Record<string, unknown>), design: designOverride };
  // `?scheme=dark|light|system` overrides the persisted mode (tools/shot.mjs --scheme).
  const schemeOverride = params.get('scheme');
  if (schemeOverride) state = { ...(state as Record<string, unknown>), scheme: schemeOverride };
  // `?pane=interfaces` (or todo, creatives, files, knowledge, workflows, terminal, git) shows that pane alone, for screenshots.
  // `&page=<interfaceId>` opens that interface in it.
  const paneOverride = params.get('pane');
  if (paneOverride && ['files', 'knowledge', 'workflows', 'terminal', 'git', 'interfaces', 'todo', 'creatives'].includes(paneOverride)) {
    state = {
      ...(state as Record<string, unknown>),
      route: 'chats',
      panelOpen: false,
      layout: {
        root: { type: 'leaf', key: 'k-mock-pane', paneId: 'p-mock-pane' },
        panes: { 'p-mock-pane': { kind: paneOverride, interfaceId: params.get('page') ?? undefined } },
        focused: 'k-mock-pane',
      },
    };
  }
  // `?browser=<mode>` opens a chat with built-in browser cards in a single pane (see createMockBrowserApi).
  const browserMode = mockBrowserMode(params.get('browser'));
  if (browserMode) {
    state = {
      ...(state as Record<string, unknown>),
      route: 'chats',
      panelOpen: false,
      layout: { preset: 'single', cells: [browserSessionId], splits: { x: 0.5, y: 0.5 }, focused: 0 },
    };
  }
  // Engine feature values live in the same persisted state; the mock seeds the engine defaults and then
  // answers setUnifyFeature itself, so toggles work with no engine attached.
  let features: Record<string, UnifyFeatureValue> = { ...featureDefaults, ...(stateFeatures(state) || {}) };
  /** Writes the current feature values back into the mock state (and sessionStorage), so reloads keep them. */
  const rememberState = (next: unknown): void => {
    state = { ...stateRecord(next), unifyFeatures: features };
    if (keepState) sessionStorage.setItem(storageKey, JSON.stringify(state));
  };
  rememberState(state);

  const listeners = new Set<(message: SidebarHostMessage) => void>();
  const emit = (message: SidebarHostMessage) => {
    for (const listener of listeners) listener(message);
  };
  // Lets dev tools (motion-audit scenarios, the console) push host messages: __unifyMock.emit({...}).
  (window as unknown as { __unifyMock: unknown }).__unifyMock = { emit };
  const sessions: SidebarSession[] = [];
  let activeSessionId: string | undefined;

  const sendSessions = () => emit({ type: 'sessionState', sessions: [...sessions], activeSessionId });

  // ?fixture=chat-progress: running tools with progress bars and the chat's background processes. Times are
  // absolute, taken from now, so the elapsed labels and bar positions are the same on every load.
  const progressSessionId = 's-progress';
  let progressProcesses: SidebarBackgroundProcess[] = [];
  const emitProgressDemo = () => {
    const now = Date.now();
    emit({
      type: 'timelineState',
      sessionId: progressSessionId,
      subagents: {},
      timeline: [
        { id: 'pu1', kind: 'message', role: 'user', text: 'Start the dev server, write the tests, then lint.' },
        { id: 'pt1', kind: 'tool', event: { id: 'pt1', kind: 'shell', title: 'Shell', detail: 'npm run build', state: 'running', progress: { startedAt: now - 5000, fraction: 0.42, label: '42%' } } },
        { id: 'pt2', kind: 'tool', event: { id: 'pt2', kind: 'shell', title: 'Shell', detail: 'npm test', state: 'running', progress: { startedAt: now - 8000, expectedMs: 20000 } } },
        { id: 'pa1', kind: 'message', role: 'assistant', text: 'Tests pass. Installing the new lint plugin.' },
        { id: 'pt3', kind: 'tool', event: { id: 'pt3', kind: 'shell', title: 'Shell', detail: 'npm install eslint-plugin-solid', state: 'running', progress: { startedAt: now - 3000 } } },
        { id: 'pt4', kind: 'tool', event: { id: 'pt4', kind: 'shell', title: 'git status', full: 'git status', state: 'running', waitingFor: 'npm install' } },
      ],
    });
    progressProcesses = [
      { id: 'bg1', kind: 'shell', title: 'npm run dev', startedAt: now - 192000, state: 'running', stoppable: true },
      { id: 'bg2', kind: 'subagent', title: 'Sol: write tests', startedAt: now - 60000, state: 'running' },
      { id: 'bg3', kind: 'shell', title: 'npm run lint', startedAt: now - 120000, endedAt: now - 30000, state: 'done' },
    ];
    emit({ type: 'backgroundProcesses', sessionId: progressSessionId, processes: progressProcesses });
  };

  // ?fixture=chatpane: gives the running subagent "sol" a realistic history (prompt, replies, a run of tool calls
  // with the last still running, an edit, a compaction note, a workflow card, a send_message), sent through
  // subagentEvent like the engine does, so its feed can be opened from its row and previewed.
  const emitSubagentDemo = () => {
    const sessionId = 's-header';
    const agentId = 'sol';
    const now = Date.now();
    const event = (fields: Partial<Extract<SidebarHostMessage, { type: 'subagentEvent' }>>) => emit({
      type: 'subagentEvent',
      sessionId,
      agentId,
      ...fields,
    });
    const tool = (id: string, kind: SidebarSubagentTool['kind'], title: string, detail: string, state: SidebarSubagentTool['state'] = 'complete') => {
      event({ messageId: id, role: 'tool', text: '', tool: { kind, title, detail, state } });
    };
    event({ title: 'Sol', state: 'running', prompt: 'Wire the pane layout store: persist the preset and splits, and restore them on start.' });
    event({ messageId: 'sa1', role: 'assistant', text: 'I will start by reading how the pane layout is stored today, then find every place that reads `layoutMode`.' });
    tool('st1', 'read', 'Read', 'src/ui/pane/layout.ts');
    tool('st2', 'search', 'Searched', '"layoutMode", 6 hits');
    tool('st3', 'read', 'Read', 'src/renderer/persist.ts');
    tool('st4', 'shell', 'Shell', 'git log --oneline -5 -- src/ui/pane');
    tool('st5', 'read', 'Read', 'src/ui/pane/header.ts');
    event({ messageId: 'sa2', role: 'assistant', text: 'The layout lives only in memory. `persist.ts` already writes a `layout` key, so the store can read it back on start instead of adding a second key.' });
    event({
      messageId: 'se1',
      role: 'tool',
      text: '',
      tool: {
        kind: 'edit',
        title: 'Edit',
        detail: 'src/ui/pane/layout.ts',
        state: 'complete',
        edit: {
          path: 'src/ui/pane/layout.ts',
          files: 1,
          additions: 2,
          deletions: 1,
          streaming: false,
          lines: [
            { kind: 'context', text: 'export function createLayoutStore() {', oldLine: 12, newLine: 12 },
            { kind: 'removed', text: '  const [layout, setLayout] = createSignal(defaultLayout);', oldLine: 13 },
            { kind: 'added', text: '  const saved = readPersisted(\'layout\');', newLine: 13 },
            { kind: 'added', text: '  const [layout, setLayout] = createSignal(saved ?? defaultLayout);', newLine: 14 },
            { kind: 'context', text: '  return { layout, setLayout };', oldLine: 14, newLine: 15 },
          ],
        },
      },
    });
    event({ messageId: 'sn1', role: 'tool', text: 'Context compacted; continuing in a fresh session (part 2)' });
    event({
      messageId: 'workflow:sw1',
      role: 'tool',
      text: '',
      workflow: {
        runId: 'sw1',
        name: 'run-pane-tests',
        path: 'C:/Users/User/.unify/global-memory/workflows/run-pane-tests',
        scope: 'global',
        state: 'running',
        startedAt: now - 42000,
        startedBy: 'Sol',
        elements: [
          { id: 'progress', element: { type: 'progress', label: 'Running pane tests', value: 14, max: 22 } },
        ],
        log: [{ text: 'ok 14 - restores splits after reload' }],
        logTotal: 14,
        logHidden: true,
        runDir: 'C:/Users/User/Documents/Projects/Programs/Unify/.unify/runs/sw1',
      } as unknown as WorkflowRun,
    });
    event({ messageId: 'sm1', role: 'tool', text: 'The layout store now restores the preset and splits. Tests are running; I will report when they finish.', to: 'Main' });
    event({ messageId: 'sa3', role: 'assistant', text: 'While the tests run, I will check the header still reads the restored layout.' });
    tool('st6', 'search', 'Searched', '"useLayout", 4 hits');
    tool('st7', 'read', 'Read', 'src/ui/pane/PaneHeader.tsx');
    tool('st8', 'read', 'Read', 'src/ui/pane/splits.ts');
    tool('st9', 'shell', 'Shell', 'npm test -- pane', 'running');
    // One more call a moment later, so the batch ticker can be seen sliding the new call in.
    window.setTimeout(() => {
      tool('st9', 'shell', 'Shell', 'npm test -- pane', 'complete');
      tool('st10', 'read', 'Read', 'test/pane/layout.test.ts', 'running');
    }, 1500);
  };

  // The browser preview's session list replaces the fixture's, so later sessionState sends keep its pane open.
  const seedMessages = browserMode ? mockBrowserMessages(browserMode, Date.now()) : fixture.messages || [];
  for (const message of seedMessages) {
    if (message.type === 'sessionState') {
      sessions.splice(0, sessions.length, ...message.sessions);
      activeSessionId = message.activeSessionId;
    }
  }

  const streamReply = (sessionId: string, text: string) => {
    const entryId = `assistant:${Date.now()}`;
    emit({ type: 'runState', sessionId, state: 'thinking', label: 'Thinking' });
    const words = text.split(' ');
    words.forEach((word, index) => {
      window.setTimeout(() => {
        emit({ type: 'assistantDelta', sessionId, entryId, text: (index ? ' ' : '') + word });
        if (index === words.length - 1) emit({ type: 'runState', sessionId, state: 'idle' });
      }, 400 + index * 60);
    });
  };

  const workflows = createMockWorkflows(Date.now());
  const emitWorkflows = () => emit({
    type: 'workflowState',
    project: 'C:\\Projects\\Farming RNG',
    roots: [
      { scope: 'global', path: workflowGlobalRoot },
      { scope: 'project', path: workflowProjectRoot },
    ],
    items: [...workflows.values()].map(workflow => workflow.summary),
  } as unknown as SidebarHostMessage);

  /** Answers the Workflows screen's requests (WorkflowRequest in @engine/workflows/types); false when not one. */
  const handleWorkflowRequest = (raw: SidebarWebviewMessage): boolean => {
    const message = raw as unknown as Record<string, unknown> & { type: string; requestId?: string; id?: string; file?: string };
    const reply = (body: Record<string, unknown>) => window.setTimeout(() => emit({ requestId: message.requestId, ...body } as unknown as SidebarHostMessage), 120);
    const workflow = message.id ? workflows.get(message.id) : undefined;
    const missing = () => reply({ type: 'workflowError', message: `No workflow ${message.id}` });
    switch (message.type) {
      case 'workflowList':
        emitWorkflows();
        return true;
      case 'readWorkflowFile': {
        const content = workflow?.contents.get(String(message.file));
        if (content === undefined) missing();
        else reply({ type: 'workflowFileContent', id: message.id, file: message.file, content });
        return true;
      }
      case 'saveWorkflowFile':
        if (!workflow) {
          missing();
          return true;
        }
        workflow.contents.set(String(message.file), String(message.content));
        workflow.summary = { ...workflow.summary, updatedAt: Date.now() };
        reply({ type: 'workflowSaved', item: workflow.summary });
        return true;
      case 'createWorkflow': {
        const scope = message.scope === 'project' ? 'project' : 'global';
        const topic = Array.isArray(message.topic) ? message.topic.map(String) : [];
        const definition: MockWorkflowDefinition = {
          scope,
          topic,
          name: String(message.name),
          description: 'New workflow',
          runtime: String(message.runtime),
          entry: ({ node: 'main.mjs', bash: 'main.sh', powershell: 'main.ps1', luau: 'main.luau' } as Record<string, string>)[String(message.runtime)] ?? 'main.py',
          createdDaysAgo: 0,
          editedDaysAgo: 0,
        };
        const created = buildMockWorkflow(definition, Date.now());
        workflows.set(created.summary.id, created);
        reply({ type: 'workflowSaved', item: created.summary });
        window.setTimeout(emitWorkflows, 200);
        return true;
      }
      case 'removeWorkflow':
        if (message.id) workflows.delete(message.id);
        reply({ type: 'workflowRemoved', id: message.id });
        window.setTimeout(emitWorkflows, 200);
        return true;
      case 'workflowRuns':
        reply({ type: 'workflowRunList', id: message.id, runs: mockWorkflowRuns(String(message.id)) });
        return true;
      case 'askAgentToRunWorkflow': {
        console.info(`[mock] ask agent to run ${message.id}${message.chatId ? ` in ${message.chatId}` : ' in a new chat'}`);
        const chatId = typeof message.chatId === 'string' ? message.chatId : undefined;
        const target = chatId ?? `mock-${Date.now()}`;
        if (!chatId) {
          sessions.unshift({ id: target, name: 'Run workflow', updatedAt: Date.now() });
          activeSessionId = target;
          sendSessions();
          emit({ type: 'timelineState', sessionId: target, timeline: [], subagents: {} });
        }
        const path = workflow ? workflow.summary.path : String(message.id);
        emit({ type: 'userMessage', sessionId: target, text: `Run the workflow at ${path}.`, entryId: `user:${Date.now()}` });
        streamReply(target, 'This is the dev mock. The engine is not connected, so the workflow did not run.');
        return true;
      }
      default:
        return false;
    }
  };

  /** Answers the Stats screen (UsageStatsRequest in @engine/unify/requests/stats). `?stats=empty|error` for those states. */
  const handleStatsRequest = (raw: SidebarWebviewMessage): boolean => {
    const message = raw as unknown as { type: string; requestId?: string };
    if (message.type !== 'usageStats') return false;
    const statsMode = new URLSearchParams(location.search).get('stats');
    const body = statsMode === 'error'
      ? {
        type: 'usageStatsError',
        message: 'Could not read the usage log.',
      }
      : {
        type: 'usageStatsState',
        ...(statsMode === 'empty'
          ? {
            days: [],
            models: [],
            kinds: [],
            hours: new Array<number>(24).fill(0),
            totals: {
              input: 0,
              cacheRead: 0,
              cacheWrite: 0,
              output: 0,
              total: 0,
              turns: 0,
              chats: 0,
            },
          }
          : mockUsageStats(Date.now())),
      };
    window.setTimeout(() => emit({ requestId: message.requestId, ...body } as unknown as SidebarHostMessage), 160);
    return true;
  };

  /** Answers the chat summary popover (ChatUsageRequest in @engine/unify/requests/stats). `?chatStats=empty|error`. */
  const handleChatStatsRequest = (raw: SidebarWebviewMessage): boolean => {
    const message = raw as unknown as { type: string; requestId?: string; chatId?: string };
    if (message.type !== 'chatStats') return false;
    const chatStatsMode = new URLSearchParams(location.search).get('chatStats');
    const now = Date.now();
    const tokens = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
      input,
      cacheRead,
      cacheWrite,
      output,
      total: input + cacheRead + cacheWrite + output,
    });
    const sumTokens = (parts: ReturnType<typeof tokens>[]) => parts.reduce((sum, part) => tokens(
      sum.input + part.input,
      sum.cacheRead + part.cacheRead,
      sum.cacheWrite + part.cacheWrite,
      sum.output + part.output,
    ), tokens(0, 0, 0, 0));
    const main = tokens(18_420, 1_942_300, 126_800, 41_350);
    const subagent = tokens(6_210, 612_900, 58_400, 18_920);
    const explorer = tokens(3_480, 148_200, 21_600, 4_120);
    const keepalive = tokens(120, 84_000, 0, 60);
    const totals = sumTokens([main, subagent, explorer, keepalive]);
    let body: Record<string, unknown>;
    if (chatStatsMode === 'error') {
      body = {
        type: 'chatStatsError',
        message: 'Could not read the usage log.',
      };
    } else if (chatStatsMode === 'empty') {
      body = {
        type: 'chatStatsState',
        chatId: message.chatId,
        totals: { ...tokens(0, 0, 0, 0), turns: 0 },
        kinds: [],
        models: [],
        lastContext: 0,
        peakContext: 0,
        lastOutput: 0,
      };
    } else {
      body = {
        type: 'chatStatsState',
        chatId: message.chatId,
        totals: { ...totals, turns: 64 },
        kinds: [
          { kind: 'main', ...main, turns: 38 },
          { kind: 'subagent', ...subagent, turns: 9 },
          { kind: 'explorer', ...explorer, turns: 14 },
          { kind: 'keepalive', ...keepalive, turns: 3 },
        ],
        models: [
          { model: 'Opus 5.5', ...sumTokens([main, keepalive]), turns: 41, lastUsedAt: now - 4 * 60_000 },
          { model: 'Sonnet 5.5', ...sumTokens([subagent, explorer]), turns: 23, lastUsedAt: now - 11 * 60_000 },
        ],
        lastContext: 168_240,
        peakContext: 181_900,
        lastOutput: 1_240,
        firstAt: now - 3 * 3_600_000,
        lastAt: now - 4 * 60_000,
      };
    }
    window.setTimeout(() => emit({ requestId: message.requestId, ...body } as unknown as SidebarHostMessage), 160);
    return true;
  };

  const interfacesMode = params.get('interfaces');
  const handleInterfaces = createMockInterfaces(
    emit,
    mockInterfacesModes.find(mode => mode === interfacesMode),
  );

  const todoMode = params.get('todo');
  const mockTodo = createMockTodo(emit, todoMode === 'empty' ? 'empty' : undefined);
  const showTodoNote = paneOverride === 'todo' || params.has('todo');

  const handleChecks = createMockChecks(emit, params.get('checks') === 'empty' ? 'empty' : undefined);

  // Its sample pictures would otherwise be packed into the app with this file's chunk.
  const mockCreatives = import.meta.env.DEV ? await import('./mockCreatives') : undefined;
  const handleCreatives = mockCreatives?.createMockCreatives(emit, params.get('creatives'));
  const mockScheduler = import.meta.env.DEV ? await import('./mockScheduler') : undefined;
  const handleScheduler = mockScheduler?.createMockScheduler(
    emit,
    params.get('scheduler') ?? (fixtureName === 'scheduler-empty' ? 'empty' : null),
  );

  const handle = (message: SidebarWebviewMessage) => {
    if (handleCreatives?.(message)) return;
    if (handleScheduler?.(message)) return;
    if (handleChecks(message)) return;
    if (handleInterfaces(message)) return;
    if (mockTodo.handle(message)) return;
    if (handleStatsRequest(message)) return;
    if (handleChatStatsRequest(message)) return;
    if (handleWorkflowRequest(message)) return;
    const sessionId = message.chatId || activeSessionId;
    switch (message.type) {
      case 'ready': {
        // The browser preview brings its own session list; the fixture's would prune its pane first.
        if (browserMode) for (const item of mockBrowserMessages(browserMode, Date.now())) emit(item);
        for (const item of fixture.messages || []) {
          if (!browserMode || item.type !== 'sessionState') emit(item);
        }
        mockTodo.send();
        if (showTodoNote && activeSessionId) {
          const noteChat = activeSessionId;
          window.setTimeout(() => mockTodo.sendNote(noteChat), 400);
        }
        if (fixtureName === 'chat-progress') emitProgressDemo();
        if (fixtureName === 'chatpane') emitSubagentDemo();
        const timedMode = params.get('timed');
        const timed = [...(fixture.timed || [])].sort((first, second) => first.after - second.after);
        if (timedMode === '0') break;
        if (timedMode === 'end') {
          for (const entry of timed) emit(entry.message);
          break;
        }
        for (const entry of timed) window.setTimeout(() => emit(entry.message), entry.after);
        break;
      }
      case 'newSession': {
        const id = `mock-${Date.now()}`;
        sessions.unshift({ id, name: 'New chat', updatedAt: Date.now(), ...(message.project ? { project: message.project } : {}) });
        activeSessionId = id;
        sendSessions();
        emit({ type: 'timelineState', sessionId: id, timeline: [], subagents: {} });
        break;
      }
      case 'loadChat': {
        // ?loadDelay=ms holds the reply to preview a pane's "Loading history" state.
        const delay = Number(params.get('loadDelay')) || 0;
        const chatId = message.sessionId;
        window.setTimeout(() => emit({ type: 'chatLoaded', sessionId: chatId }), delay);
        break;
      }
      case 'selectSession':
        activeSessionId = message.sessionId;
        sendSessions();
        break;
      case 'sendPrompt':
        if (!sessionId) break;
        if (message.subagentId) {
          // "Send to subagent": the engine puts it in the subagent's turn and its feed shows the bubble.
          emit({ type: 'subagentEvent', sessionId, agentId: message.subagentId, messageId: `user:${Date.now()}`, role: 'user', text: message.prompt });
          break;
        }
        emit({ type: 'userMessage', sessionId, text: message.prompt, entryId: `user:${Date.now()}` });
        streamReply(sessionId, 'This is the dev mock. The engine is not connected, so nothing ran.');
        break;
      case 'setUnifyFeature':
        if (typeof message.id === 'string' && message.id && ['boolean', 'number', 'string'].includes(typeof message.value)) {
          features = { ...features, [message.id]: message.value };
          rememberState(state);
          emit({ type: 'unifyFeaturesState', features: { ...features } });
        }
        break;
      case 'approvalResponse':
        if (sessionId) emit({ type: 'approvalResolved', sessionId, id: message.id, allowed: message.allow === true });
        console.info(`[mock] approval ${message.id}: ${message.allow ? 'allowed' : 'rejected'}${message.always ? ' (always allow)' : ''}`);
        break;
      case 'questionResponse':
        emit({ type: 'questionResolved', sessionId: message.chatId ?? activeSessionId ?? '', id: message.id, answers: message.answers });
        break;
      case 'cancelProgress':
        console.info(`[mock] cancel progress ${message.id}`);
        break;
      case 'listProviderModels': {
        // Answers with the fixture's Cursor list (the engine runs `cursor-agent models`); other accounts list nothing.
        const listed = (fixture.messages || []).find(item => item.type === 'modelState' && item.cursorBackends);
        const backends = listed && listed.type === 'modelState' ? listed.cursorBackends || [] : [];
        window.setTimeout(() => emit({ type: 'providerModels', accountId: message.accountId, models: backends.map(item => item.value) }), 300);
        break;
      }
      case 'stopBackgroundProcess':
        if (message.sessionId === progressSessionId) {
          // The engine ends the process and reports it; the mock keeps the ended entry in the list.
          progressProcesses = progressProcesses.map(process => process.id === message.id
            ? { ...process, state: 'stopped' as const, endedAt: Date.now(), stoppable: false }
            : process);
          emit({ type: 'backgroundProcesses', sessionId: progressSessionId, processes: progressProcesses });
        }
        break;
      case 'cancel':
        if (sessionId) {
          emit({ type: 'runState', sessionId, state: 'cancelling' });
          window.setTimeout(() => emit({ type: 'runState', sessionId, state: 'idle' }), 300);
        }
        break;
      default:
        // Local inference requests go to a fake engine (screens/providers/local/localMock.ts).
        if (String(message.type).startsWith('local')) {
          void import('../screens/providers/local/localMock').then(mock => mock.handleLocalMock(
            message as unknown as Parameters<typeof mock.handleLocalMock>[0],
            reply => emit(reply as unknown as SidebarHostMessage),
            { fixtureMessages: (fixture.messages || []) as { type: string }[] },
          ));
          break;
        }
        console.info('[mock] post', message);
    }
  };

  const bridge: UnifyBridge = {
    post: message => queueMicrotask(() => handle(message)),
    onMessage: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: <T>() => state as T,
    setState: value => {
      // The renderer persists the whole view state (including unifyFeatures); keep the mock's copy in step
      // with values it has not seen yet, then write the authoritative feature record back.
      const incoming = stateFeatures(value);
      if (incoming) features = { ...features, ...incoming };
      rememberState(value);
    },
    platform: 'win32',
    // Rail footer: `?appdev=0` previews an installed build (no DEV badge).
    appInfo: { version: '1.1.0', dev: new URLSearchParams(window.location.search).get('appdev') !== '0' },
    window: {
      minimize: () => console.info('[mock] minimize'),
      maximize: () => console.info('[mock] maximize'),
      close: () => console.info('[mock] close'),
      isMaximized: async () => false,
    },
    // Opens the pop-out UI in a browser window with the same fixture, so it can be clicked through.
    popOut: chatId => {
      window.open(`?popout=${encodeURIComponent(chatId)}&fixture=${encodeURIComponent(fixtureName)}`, '_blank', 'width=560,height=760');
    },
    pickFolder: async () => window.prompt('Folder path (dev mock)') || undefined,
    openExternal: url => window.open(url, '_blank'),
  };
  // The built-in browser (screens/chats/browser) for every fixture; `?browser=<mode>` picks its fake state.
  (bridge as UnifyBridge & { browser?: UnifyBrowserApi }).browser = createMockBrowserApi(browserMode ?? 'live');
  // Saved logins (Settings, Passwords; the browser card's key button); `?vault=empty|unavailable` picks the state.
  (bridge as UnifyBridge & { vault?: UnifyVaultApi }).vault = createMockVaultApi(
    mockVaultMode(params.get('vault')),
    () => mockBrowserUrl,
  );
  setBridge(bridge);

  // `?update=<state>`: the app updater in that state (there is no updater bridge here); see updatePreview.ts.
  const updatePreview = params.get('update');
  if (updatePreview) {
    const { applyUpdatePreview } = await import('./updatePreview');
    applyUpdatePreview(updatePreview);
  }
}
