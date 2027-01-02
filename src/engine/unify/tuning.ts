import type { TuningPanel, TuningValue, TuningControl } from '../sidebar/view';

/** Left out of the tool's description while interfaces are turned off. */
export const INTERFACES_HINT = ' For durable switches (test mode, debug flags), edit a data-only .unify/interfaces/<id>.ts file instead.';

export const TUNING_TOOLS = [
  { name: 'add_tuning_panel', description: `Use temporary live knobs to find values by feel; the panel ends when the user presses Keep.${INTERFACES_HINT} Value file format follows its extension: .luau writes a return {...} ModuleScript carried into Studio by Script Sync/Rojo for require. Or pass a toolpack tool: {{id}} is a ready literal (strings already double-quoted), so write SetAttribute("Layout", {{layout}}), not SetAttribute("Layout", "{{layout}}"). To fix a broken panel, pass replaces: <panelId>.`, inputSchema: { type: 'object', properties: {
    title: { type: 'string' }, description: { type: 'string' }, controls: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'object', properties: {
      id: { type: 'string' }, label: { type: 'string' }, type: { type: 'string', enum: ['slider', 'number', 'dropdown', 'checkbox', 'color', 'text'] },
      value: { oneOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] }, min: { type: 'number' }, max: { type: 'number' }, step: { type: 'number' }, unit: { type: 'string' },
      options: { type: 'array', items: { oneOf: [{ type: 'string' }, { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } }, required: ['value'] }] } },
      description: { type: 'string' }, group: { type: 'string' },
    }, required: ['id', 'label', 'type', 'value'] } }, file: { type: 'string', description: 'Relative to working copy; defaults to chat tuning folder.' },
    tool: { type: 'string', description: 'Toolpack tool called on creation and every change.' }, arguments: { type: 'object', description: '{{id}} inserts a ready literal; strings are already double-quoted. Never wrap placeholders in quotes.' }, replaces: { type: 'string', description: 'Live panel id this new panel replaces.' },
  }, required: ['title', 'controls'] } },
  { name: 'read_tuning_panel', description: 'Read the current status and values of a tuning panel.', inputSchema: { type: 'object', properties: { panel_id: { type: 'string' } }, required: ['panel_id'] } },
] as const;

const idPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const types = new Set(['slider', 'number', 'dropdown', 'checkbox', 'color', 'text']);

export function normaliseValue(control: TuningControl, input: unknown): TuningValue {
  if (control.type === 'slider' || control.type === 'number') {
    if (typeof input !== 'number' || !Number.isFinite(input)) throw new Error(`${control.id}: value must be a finite number`);
    let value = Math.min(control.max ?? Infinity, Math.max(control.min ?? -Infinity, input));
    if (control.step) {
      const base = control.min ?? 0;
      value = Math.min(control.max ?? Infinity, Math.max(control.min ?? -Infinity, base + Math.round((value - base) / control.step) * control.step));
      value = Number(value.toPrecision(12));
    }
    return value;
  }
  if (control.type === 'checkbox') {
    if (typeof input !== 'boolean') throw new Error(`${control.id}: value must be boolean`);
    return input;
  }
  if (typeof input !== 'string') throw new Error(`${control.id}: value must be a string`);
  if (control.type === 'color') {
    if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(input)) throw new Error(`${control.id}: invalid colour`);
    const value = input.toLowerCase();
    return value.length === 4 ? `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}` : value;
  }
  if (control.type === 'dropdown' && !control.options?.some(option => option.value === input)) throw new Error(`${control.id}: value must match an option`);
  return input;
}

export function normalisePanel(args: Record<string, unknown>, panelId: string, file: string): TuningPanel {
  if (typeof args.title !== 'string' || !args.title.trim()) throw new Error('Panel title is required');
  if (!Array.isArray(args.controls) || args.controls.length < 1 || args.controls.length > 24) throw new Error('Panel needs 1-24 controls');
  const seen = new Set<string>();
  const controls = args.controls.map((raw: unknown, index: number): TuningControl => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Control ${index + 1}: invalid control`);
    const data = raw as Record<string, unknown>;
    const id = typeof data.id === 'string' ? data.id : `control ${index + 1}`;
    if (!idPattern.test(id) || seen.has(id)) throw new Error(`${id}: invalid or duplicate id`);
    seen.add(id);
    if (typeof data.label !== 'string' || !data.label.trim() || !types.has(String(data.type))) throw new Error(`${id}: invalid label or type`);
    const type = data.type as TuningControl['type'];
    for (const key of ['min', 'max', 'step'] as const) if (data[key] !== undefined && (typeof data[key] !== 'number' || !Number.isFinite(data[key]))) throw new Error(`${id}: invalid ${key}`);
    if (data.step !== undefined && (data.step as number) <= 0) throw new Error(`${id}: step must be positive`);
    if (data.min !== undefined && data.max !== undefined && (data.min as number) >= (data.max as number)) throw new Error(`${id}: min must be less than max`);
    if (type === 'slider' && (typeof data.min !== 'number' || typeof data.max !== 'number')) throw new Error(`${id}: slider needs min and max`);
    let options: TuningControl['options'];
    if (type === 'dropdown') {
      if (!Array.isArray(data.options) || data.options.length < 2 || data.options.length > 50) throw new Error(`${id}: dropdown needs 2-50 options`);
      options = data.options.map((option: unknown) => {
        if (typeof option === 'string') return { value: option, label: option };
        if (!option || typeof option !== 'object' || typeof (option as { value?: unknown }).value !== 'string') throw new Error(`${id}: invalid option`);
        const item = option as { value: string; label?: unknown };
        if (item.label !== undefined && typeof item.label !== 'string') throw new Error(`${id}: invalid option label`);
        return { value: item.value, label: (item.label as string | undefined) ?? item.value };
      });
    }
    const control: TuningControl = { id, label: data.label, type, value: 0, initial: 0,
      ...(data.min !== undefined ? { min: data.min as number } : {}), ...(data.max !== undefined ? { max: data.max as number } : {}),
      ...(type === 'slider' || type === 'number' ? { step: data.step as number | undefined ?? (type === 'slider' ? ((data.max as number) - (data.min as number)) / 100 : undefined) } : {}),
      ...(options ? { options } : {}) };
    for (const key of ['description', 'group', 'unit'] as const) if (typeof data[key] === 'string') control[key] = data[key] as string;
    control.value = control.initial = normaliseValue(control, data.value);
    return control;
  });
  return { panelId, title: args.title.trim(), description: typeof args.description === 'string' ? args.description : undefined, controls,
    apply: { file, tool: typeof args.tool === 'string' ? args.tool : undefined, arguments: args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments) ? args.arguments as Record<string, unknown> : undefined },
    status: 'live', createdAt: Date.now() };
}

export function panelValues(panel: TuningPanel): Record<string, TuningValue> {
  return Object.fromEntries(panel.controls.map(control => [control.id, control.value]));
}

export function substituteArguments(value: unknown, values: Record<string, TuningValue>): unknown {
  if (Array.isArray(value)) return value.map(item => substituteArguments(item, values));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substituteArguments(item, values)]));
  if (typeof value !== 'string') return value;
  if (value === '{{values}}') return values;
  const exact = /^{{([A-Za-z_][A-Za-z0-9_]*)}}$/.exec(value);
  if (exact && Object.hasOwn(values, exact[1])) return values[exact[1]];
  return value.replace(/{{(values|[A-Za-z_][A-Za-z0-9_]*)}}/g, (match, id: string) => id === 'values' ? JSON.stringify(values) : Object.hasOwn(values, id) ? JSON.stringify(values[id]) : match);
}

export function keepPrompt(panel: TuningPanel): string {
  const values = panelValues(panel);
  const changed = panel.controls.filter(control => control.value !== control.initial).map(control => control.id);
  return `Tuning panel "${panel.title}" (${panel.panelId}) kept. Final values: ${JSON.stringify(values)}. ${changed.length ? `Changed controls: ${changed.join(', ')}. Write them back into the source where they came from, and remove any live-tuning hook you added for this panel.` : 'No controls changed. Make no source edits for this panel; remove any live-tuning hook you added for this panel.'}`;
}

/** One in-flight apply; bursts overwrite one pending value. */
export class LatestWinsApplier<T> {
  private running = false;
  private pending: T | undefined;
  constructor(private readonly apply: (value: T) => Promise<void>) {}
  push(value: T): void {
    this.pending = value;
    if (!this.running) void this.drain();
  }
  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (this.pending !== undefined) {
        const value = this.pending;
        this.pending = undefined;
        try { await this.apply(value); } catch { /* An apply failure must not drop the pending update. */ }
      }
    } finally { this.running = false; }
  }
}
