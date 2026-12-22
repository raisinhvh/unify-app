/** Which changed files a check watches, and how they are put on its command line. */

export const FILES_PLACEHOLDER = '{files}';

/** Longest command line a batch may produce; cmd.exe stops at about 8000 characters. */
const COMMAND_LIMIT = { win32: 7500, posix: 100_000 };

export function globToRegExp(glob: string, platform: NodeJS.Platform = process.platform): RegExp {
  let source = '';
  let depth = 0;
  const closes = (from: number): boolean => glob.indexOf('}', from) >= 0;
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] !== '*') { source += '[^/]*'; continue; }
      while (glob[i + 1] === '*') i++;
      const startsSegment = source === '' || source.endsWith('/');
      if (startsSegment && glob[i + 1] === '/') { source += '(?:.*/)?'; i++; }
      else if (source.endsWith('/') && i === glob.length - 1) source = `${source.slice(0, -1)}(?:/.*)?`;
      else source += '.*';
    }
    else if (char === '?') source += '[^/]';
    else if (char === '{' && closes(i)) { depth++; source += '(?:'; }
    else if (char === '}' && depth) { depth--; source += ')'; }
    else if (char === ',' && depth) source += '|';
    else source += char.replace(/[.+^${}()|[\]\\]/, '\\$&');
  }
  while (depth--) source += ')';
  return new RegExp(`^${source}$`, platform === 'win32' ? 'i' : '');
}

/** The project-relative files (forward slashes) that trigger a check. */
export function matchFiles(definition: { when: string[]; ignore?: string[] }, files: Iterable<string>, platform: NodeJS.Platform = process.platform): string[] {
  const when = definition.when.map(glob => globToRegExp(glob, platform));
  const ignore = (definition.ignore ?? []).map(glob => globToRegExp(glob, platform));
  return [...new Set([...files].map(file => file.replaceAll('\\', '/')))]
    .filter(file => when.some(pattern => pattern.test(file)) && !ignore.some(pattern => pattern.test(file)))
    .sort();
}

/** A name a shell could read as more than a name stays off the command line; it is still in UNIFY_CHANGED_FILES. */
export function usableName(name: string): boolean {
  return !/["'%$`!\r\n\0]/.test(name);
}

export function quoteName(name: string, platform: NodeJS.Platform = process.platform): string {
  const safe = name.startsWith('-') ? `./${name}` : name;
  return platform === 'win32' ? `"${safe}"` : `'${safe.replaceAll("'", "'\\''")}'`;
}

/** Whether `{files}` sits inside quotes, where the quoting added around each name would be undone. */
export function placeholderQuoted(command: string, platform: NodeJS.Platform = process.platform): boolean {
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote && command.startsWith(FILES_PLACEHOLDER, i)) return true;
    if (platform !== 'win32' && char === '\\' && quote !== "'") { i++; continue; }
    if (quote) { if (char === quote) quote = ''; }
    else if (char === '"' || (platform !== 'win32' && (char === "'" || char === '`'))) quote = char;
  }
  return false;
}

/**
 * The command lines to run. Without `{files}` that is the command itself; with it, as many batches as the line length
 * needs, and none when no file can be named.
 */
export function buildCommands(command: string, files: string[], platform: NodeJS.Platform = process.platform, limit?: number): string[] {
  const parts = command.split(FILES_PLACEHOLDER);
  if (parts.length === 1) return [command];
  const room = limit ?? (platform === 'win32' ? COMMAND_LIMIT.win32 : COMMAND_LIMIT.posix);
  const uses = parts.length - 1;
  const fixed = command.length - uses * FILES_PLACEHOLDER.length;
  const commands: string[] = [];
  let batch: string[] = [];
  let length = 0;
  const flush = (): void => {
    if (batch.length) commands.push(parts.join(batch.join(' ')));
    batch = [];
    length = 0;
  };
  for (const name of files.filter(usableName)) {
    const quoted = quoteName(name, platform);
    if (batch.length && fixed + uses * (length + quoted.length + 1) > room) flush();
    batch.push(quoted);
    length += quoted.length + 1;
  }
  flush();
  return commands;
}
