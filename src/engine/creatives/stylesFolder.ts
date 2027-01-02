/**
 * Where the styles of Creatives are. Agents in normal chats write them there with their own file tools (the
 * creative-styles skill in media/skills), so the folder is open to them although it is outside the project.
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export function creativeStylesFolder(unifyHome: string): string {
  return join(unifyHome, 'creatives', 'styles');
}

/** Set by the host once the folder exists; shared by the approvals and the runtime argument builders. */
let active: string | undefined;
export function setActiveStylesFolder(folder: string | undefined): void { active = folder; }
export function activeStylesFolder(): string | undefined { return active; }

/** Whether an absolute path is a file or folder inside the styles folder. */
export function isStylePath(path: string): boolean {
  if (!active || !isAbsolute(path)) return false;
  const within = relative(resolve(active), resolve(path));
  return !!within && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within);
}
