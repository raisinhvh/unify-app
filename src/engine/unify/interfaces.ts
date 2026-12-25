import type { ProjectInterface, TuningValue } from '../sidebar/view';

export const INTERFACE_TOOLS = [
  {
    name: 'read_interfaces',
    description: "List the project's interfaces (.unify/interfaces/<id>.ts): switches, live statistics dashboards and balance sheets, with values and problems including blocks without data. Call after editing a definition. format: true returns every block type and examples; so does an empty project.",
    inputSchema: { type: 'object', properties: { interface_id: { type: 'string' }, format: { type: 'boolean' } } },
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
