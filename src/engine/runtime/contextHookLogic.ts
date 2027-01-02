import * as path from 'node:path';
import { checkRead, shellWholeFileReads, spillOutput } from './contextGuards';
import { shortenLongCommand } from './longCommands';
import { SERVER_ROUTE_MESSAGE, startsServer } from './serverCommands';

/** Returns only actionable hook feedback; malformed input must never interrupt a tool. */
export function handleContextHook(route: 'claude' | 'codex', input: Record<string, unknown>): Record<string, unknown> | undefined {
  try {
    if (route !== 'claude' && route !== 'codex') return undefined;
    const tool = input.tool_name;
    const event = input.hook_event_name;
    const details = input.tool_input && typeof input.tool_input === 'object' && !Array.isArray(input.tool_input)
      ? input.tool_input as Record<string, unknown> : {};
    const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
    if (event === 'PreToolUse') {
      if (route === 'claude' && (tool === 'Bash' || tool === 'PowerShell') && details.run_in_background !== true
        && typeof details.command === 'string' && startsServer(details.command)) {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: SERVER_ROUTE_MESSAGE } };
      }
      let files: string[] = [];
      if (route === 'claude' && tool === 'Read' && typeof details.file_path === 'string' && !('offset' in details) && !('limit' in details)) {
        files = [details.file_path];
      } else if (tool === 'Bash' || tool === 'PowerShell') {
        const command = details.command;
        if (typeof command === 'string') files = shellWholeFileReads(command);
        else if (Array.isArray(command) && command.every(part => typeof part === 'string')) files = shellWholeFileReads(command.join(' '));
      }
      for (const file of files) {
        const verdict = checkRead(path.resolve(cwd, file), { ranged: false }, file);
        if (verdict.block) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: verdict.message } };
      }
      // No permissionDecision: the shortened command still goes through Unify's approval, which reads the original back.
      const short = route === 'claude' && tool === 'Bash' && typeof details.command === 'string' ? shortenLongCommand(details.command) : undefined;
      if (short) return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...details, command: short } } };
      return undefined;
    }
    if (event !== 'PostToolUse' || (tool !== 'Bash' && tool !== 'PowerShell')) return undefined;
    const response = input.tool_response;
    if (route === 'claude') {
      if (!response || typeof response !== 'object' || Array.isArray(response)) return undefined;
      const fields = response as Record<string, unknown>;
      const stdout = typeof fields.stdout === 'string' ? fields.stdout : '';
      const stderr = typeof fields.stderr === 'string' ? fields.stderr : '';
      if (!stdout && !stderr) return undefined;
      const combined = stderr ? `${stdout}${stdout ? '\n' : ''}${stderr}` : stdout;
      const result = spillOutput(combined, String(tool).toLowerCase());
      if (!result.spilled) return undefined;
      return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: { ...fields, stdout: result.text, stderr: '' } } };
    }
    const fields = response && typeof response === 'object' && !Array.isArray(response) ? response as Record<string, unknown> : {};
    const text = typeof response === 'string' ? response : ['output', 'aggregated_output', 'stdout', 'stderr'].filter(key => typeof fields[key] === 'string').map(key => fields[key]).join('\n');
    if (!text) return undefined;
    const result = spillOutput(text, 'bash');
    return result.spilled ? { decision: 'block', reason: result.text } : undefined;
  } catch {
    return undefined;
  }
}
