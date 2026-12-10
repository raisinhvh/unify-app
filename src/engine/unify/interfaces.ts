import type { ProjectInterface, TuningValue } from '../sidebar/view';

export const INTERFACE_TOOLS = [
  {
    name: 'read_interfaces',
    description: "List the project's durable switches (.unify/interfaces/<id>.ts files the user changes from the Interfaces pane) with their current values and any problems. Call it after creating or editing an interface file to check it. With no interfaces yet, it returns the file format and an example.",
    inputSchema: { type: 'object', properties: { interface_id: { type: 'string' } } },
  },
] as const;

export function checkInterfaceId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
    throw new Error('interface_id must be a lowercase slug (1-64 letters, digits or hyphens; start with a letter or digit).');
  }
}

export function interfaceValues(item: ProjectInterface): Record<string, TuningValue> {
  return Object.fromEntries(item.controls.map(control => [control.id, control.value]));
}
