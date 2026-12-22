/** The `automatic_checks` tool agents get. */
import { CHECKS_TOOL, CHECK_LIMITS } from './types';

export const CHECK_ACTIONS = ['list', 'save', 'remove', 'run', 'skip', 'unskip', 'resume', 'enable', 'disable'] as const;
export type CheckAction = (typeof CHECK_ACTIONS)[number];

export const CHECK_INSTRUCTIONS = `Automatic checks: commands Unify runs when a turn ends and matching files changed; failures come back to you. When a mistake keeps recurring, or you would run the same command after every change, write one with ${CHECKS_TOOL} (action list first to avoid duplicates): narrow globs, a fast command, a one-sentence plain description. Fix a failure rather than weakening the check. If it is unrelated to your work or was there before, skip it and say honestly why.`;

const globs = { type: 'array', items: { type: 'string' } };

export const CHECK_TOOLS = [
  {
    name: CHECKS_TOOL,
    description: 'Automatic checks are commands Unify runs itself when a turn ends and matching files changed; a failure comes back to you to fix. '
      + 'list shows them. save creates or updates one (name, when, command; unchanged fields stay). remove, enable, disable and resume (after a pause) take "check". '
      + 'run runs one now. skip stops one that fails for a reason unrelated to your work: give "check", an honest "reason" and "scope" turn or chat; unskip undoes it. '
      + 'save, remove, enable, disable and resume are for the main agent only.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...CHECK_ACTIONS] },
        check: { type: 'string', description: 'Id, file name or name of an existing check.' },
        name: { type: 'string', description: 'Short name, e.g. "Selene".' },
        description: { type: 'string', description: 'One plain sentence for the user: what it protects against.' },
        when: { ...globs, description: 'Globs of changed files that trigger it, relative to the project ("src/**/*.ts"; "*.ts" means the top folder only).' },
        ignore: { ...globs, description: 'Globs that never trigger it.' },
        command: { type: 'string', description: 'One-line shell command; exit code 0 passes. {files} (without quotes) becomes the changed matching files.' },
        cwd: { type: 'string', description: 'Folder to run in, relative to the project.' },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: CHECK_LIMITS.timeoutSecondsCap, description: `Default ${CHECK_LIMITS.timeoutSeconds}.` },
        maxFixes: { type: 'integer', minimum: 0, maximum: CHECK_LIMITS.maxFixesCap, description: `Times a failure may come back per user message; default ${CHECK_LIMITS.maxFixes}.` },
        scope: { type: 'string', enum: ['project', 'global', 'turn', 'chat'], description: 'save: project (default) or global. skip: turn or chat.' },
        reason: { type: 'string', description: 'Why it is skipped; the user sees this.' },
      },
      required: ['action'],
    },
  },
];
