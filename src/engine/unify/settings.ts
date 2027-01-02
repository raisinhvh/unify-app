/**
 * Unify feature settings (engine side). Shared contract — owner: main agent.
 *
 * Values persist in ~/.unify/settings.json (UNIFY_HOME overrides the folder) as { features: Record<UnifyFeatureId, UnifyFeatureValue> }.
 * The renderer's list of features lives in src/renderer/store/features.ts; the engine only needs the
 * engine-scope ids below (any other id is stored and mirrored as-is so UI-only toggles persist too).
 *
 * Protocol (implemented by the sidebar/extension owner):
 *   UI → engine: { type: 'setUnifyFeature'; id: string; value: boolean | number | string; chatId?: string }
 *   engine → UI: viewState.unifyFeatures: Record<string, boolean | number | string>
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export type UnifyFeatureValue = boolean | number | string;

export const ENGINE_FEATURE_DEFAULTS = {
  /** Apps are off until the user enables them in the Apps screen; nothing else mentions or runs an app that is off. */
  'apps.creatives': false,
  'apps.scheduler': false,
  'agents.messaging': true,
  'agents.messaging.scope': 'everyone',
  'agents.blockNativeAgents': true,
  'agents.codexRuntime': true,
  'agents.maxParallel': 4,
  'agents.imagesToParent': true,
  'agents.explorerRanges': true,
  'agents.stuckCommandMinutes': 5,
  'agents.noQuestions': false,
  'tools.rangeEdits': true,
  'tools.readGuard': true,
  'tools.outputSpill': true,
  'chats.showYourWork': true,
  'chat.friendlyInternalRows': true,
  'knowledge.agentWrites': true,
  'knowledge.audiences': true,
  'notifications.desktop': true,
  'toolpacks.autoUpdate': false,
  'power.shutdownWhenIdle': false,
  'power.rememberArmed': false,
  /** Parts of Unify the user can turn off, for agents too (optionalFeatures.ts). */
  'features.todo': true,
  'features.interfaces': true,
  'features.tuning': true,
  'features.checks': true,
  'features.workflows': true,
  'features.browser': true,
  'features.images': true,
  'features.sounds': true,
} as const satisfies Record<string, UnifyFeatureValue>;

export type EngineFeatureId = keyof typeof ENGINE_FEATURE_DEFAULTS;
export type AgentMessagingScope = 'everyone' | 'same-chat' | 'parent-child';

type Listener = (id: string, value: UnifyFeatureValue) => void;

/** Unify's data folder. `UNIFY_HOME` overrides it (tests point it at a temp folder). */
export function unifyHome(): string {
  return process.env.UNIFY_HOME || path.join(os.homedir(), '.unify');
}

function settingsFilePath(): string {
  return path.join(unifyHome(), 'settings.json');
}

let cachedValues: Record<string, UnifyFeatureValue> | undefined;
const listeners = new Set<Listener>();

function loadValues(): Record<string, UnifyFeatureValue> {
  if (cachedValues) return cachedValues;
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFilePath(), 'utf8')) as { features?: Record<string, UnifyFeatureValue> };
    cachedValues = parsed.features && typeof parsed.features === 'object' ? { ...parsed.features } : {};
  } catch {
    cachedValues = {};
  }
  return cachedValues;
}

/** Tests only: forget cached values so the next read uses the current UNIFY_HOME. */
export function resetUnifySettingsCache(): void {
  cachedValues = undefined;
}

/** Current value of an engine-scope feature (stored value, else default). */
export function getUnifyFeature<K extends EngineFeatureId>(id: K): (typeof ENGINE_FEATURE_DEFAULTS)[K] extends boolean ? boolean : (typeof ENGINE_FEATURE_DEFAULTS)[K] extends number ? number : string {
  const stored = loadValues()[id];
  const fallback = ENGINE_FEATURE_DEFAULTS[id];
  const value = stored === undefined || typeof stored !== typeof fallback ? fallback : stored;
  return value as never;
}

/** Every stored value (all scopes), for mirroring into viewState.unifyFeatures. */
export function allUnifyFeatures(): Record<string, UnifyFeatureValue> {
  return { ...loadValues() };
}

/** Persist one value and notify listeners. */
export function setUnifyFeature(id: string, value: UnifyFeatureValue): void {
  const values = loadValues();
  values[id] = value;
  const settingsFile = settingsFilePath();
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  // settings.json also holds other settings (unify.models, accessibility, ...) written by the shim; keep them.
  let rest: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rest = parsed as Record<string, unknown>;
  } catch (error) {
    // A file that exists but does not parse must not be replaced by features alone.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('settings.json could not be read; not overwriting it.');
  }
  const temporaryFile = `${settingsFile}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify({ ...rest, features: values }, null, 2));
  fs.renameSync(temporaryFile, settingsFile);
  for (const listener of listeners) listener(id, value);
}

/** Subscribe to changes; returns an unsubscribe function. */
export function onUnifyFeatureChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
