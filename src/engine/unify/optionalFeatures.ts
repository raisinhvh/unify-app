/**
 * Features the user can turn off in Settings > Features. An off feature is gone for agents too: its tools are not
 * listed, calls to them are refused (a session that started earlier may still know them), and no instructions
 * mention it. Saved data stays, so turning it back on brings everything back.
 *
 * Adding one: the id here and in ENGINE_FEATURE_DEFAULTS (settings.ts), its Settings row in
 * src/renderer/store/features.ts, `featureOn(id)` around its instructions, and its screen or pane in
 * src/renderer/shell (Shell.tsx `routeFeatures`, PaneMenu.tsx `paneFeatures`).
 */
import { getUnifyFeature } from './settings';

/** The tools each feature gives agents. */
const FEATURE_TOOLS = {
  'features.todo': ['update_todo'],
  'features.interfaces': ['read_interfaces'],
  'features.tuning': ['add_tuning_panel', 'read_tuning_panel'],
  'features.checks': ['automatic_checks'],
  'features.workflows': ['run_workflow', 'cancel_workflow', 'wait_for_workflows'],
  'features.browser': ['browser'],
  'features.images': ['generate_image'],
  'features.sounds': ['generate_sound', 'list_sound_voices'],
} as const;

export type OptionalFeatureId = keyof typeof FEATURE_TOOLS;

const featureIds = Object.keys(FEATURE_TOOLS) as OptionalFeatureId[];
const featureByTool = new Map<string, OptionalFeatureId>(featureIds.flatMap(id => FEATURE_TOOLS[id].map(tool => [tool, id] as const)));

export function featureOn(id: OptionalFeatureId): boolean {
  // Only an explicit off counts.
  return getUnifyFeature(id) !== false;
}

/** Whether the feature a tool belongs to is turned off. Tools of no optional feature are never off. */
export function toolOff(tool: string): boolean {
  const id = featureByTool.get(tool);
  return !!id && !featureOn(id);
}

/** The answer to a call of a tool that is turned off, or undefined when the call may run. */
export function refuseOffTool(tool: string): { text: string; isError: true } | undefined {
  return toolOff(tool) ? { text: `The user turned ${tool} off in Settings. Go on without it.`, isError: true } : undefined;
}

/** Changes whenever one of the features is switched, so open sessions know to fetch their tool list again. */
export function offFeatures(): string {
  return featureIds.filter(id => !featureOn(id)).join(',');
}
