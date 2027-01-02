/**
 * What sets the agents of Creatives (and the subagents they start) apart from every other agent: the chosen style
 * alone decides the look, so they get no rules, no memory and no skills but those given to "Creatives agents".
 *
 * Most of it is done by what they are told and started with (`agentLimits`). The checks at the end stop what a
 * runtime would still let them open. Cursor asks for nothing it reads, and a shell command can hide a path, so this
 * is a guard against drifting into old notes and not a security boundary.
 */
import type { Host as ExtensionHost } from '../extension';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { creativeStylesFolder, isStylePath } from '../creatives/stylesFolder';
import { builtinSkillsDir } from '../instructions/share';
import { hiddenSkills, skillsFor, visibleSkillDirs } from '../instructions/skillScopes';
import type { SkillRoots } from '../instructions/skillScopes';
import { globalMemoryFolder } from '../runtime/memory';
import { toolCommandText } from '../runtime/reckless';
import type { AudienceTarget } from '../unify/knowledgeAudience';
import { featureOn } from '../unify/optionalFeatures';
import { listWorkflows } from '../workflows/store';
import { EDIT_TOOLS } from './constants';
import type { Chat, SessionRecord, ToolInfo } from './types';

const MEMORY_CLOSED = 'Agents in Creatives do not use memory notes. Work from the brief, the chosen style and the skills you were given.';
const STYLES_CLOSED = 'Agents in Creatives cannot change a style themselves. Suggest the change with creative_suggest_style; the user accepts or declines it.';

/** Whose knowledge the main agent of a chat gets. */
export function audienceOf(record: Pick<SessionRecord, 'creative'>): AudienceTarget {
  return record.creative ? { kind: 'creatives' } : { kind: 'main' };
}

/** Whose knowledge a subagent gets: one started by a creative's agent is as isolated as that agent. */
export function subagentAudience(record: Pick<SessionRecord, 'creative'>, profile: string): AudienceTarget {
  return record.creative ? { kind: 'creatives' } : { kind: 'subagent', profile };
}

function skillRoots(host: ExtensionHost, cwd: string): SkillRoots {
  const { unifyHome, agentsHome } = host.instructionRoots();
  return { workspace: cwd, unifyHome, agentsHome, builtinRoot: builtinSkillsDir(host.context.extensionPath) };
}

/** Settings of a Claude or Codex turn that hold an agent to its audience. */
export function agentLimits(host: ExtensionHost, cwd: string, target: AudienceTarget): { isolated?: boolean; hiddenSkills?: string[] } {
  if (target.kind === 'creatives') return { isolated: true };
  const hidden = hiddenSkills(target, skillRoots(host, cwd));
  return hidden.length ? { hiddenSkills: hidden } : {};
}

/** The same for Unify's own runtime, as skill folders. Undefined when it can look for skills itself. */
export function agentSkillDirs(host: ExtensionHost, cwd: string, target: AudienceTarget): string[] | undefined {
  return target.kind === 'creatives' ? [] : visibleSkillDirs(target, skillRoots(host, cwd));
}

const posix = (path: string): string => path.replaceAll('\\', '/');

/** The instructions that replace memory, rules and the skills list for an agent of Creatives. */
export function creativeAgentInstructions(host: ExtensionHost, chat: Chat): string {
  const cwd = chat.mirror.cwd;
  const skills = skillsFor({ kind: 'creatives' }, skillRoots(host, cwd));
  const workflows = featureOn('features.workflows')
    ? listWorkflows(chat.record.noFolder ? undefined : cwd).filter(item => item.manifest && !item.error)
    : [];
  return [
    'You work in Creatives. The brief and the chosen style alone decide how the result looks and how you make it. Do not read or write memory notes (.unify/memory) or rules files (AGENTS.md, CLAUDE.md), and do not carry over a look or a workflow from other projects.',
    'Style folders are read-only. When the user\'s feedback would also improve the style for next time, suggest it with creative_suggest_style; the user accepts or declines it.',
    'Safety in Roblox Studio: remove every script from free models before you use them, and never change the game\'s own code.',
    skills.length
      ? `Skills: read a skill's file before work it covers.\n${skills.map(skill => `- ${skill.name}: ${skill.description ?? 'no description'} (${posix(skill.file)})`).join('\n')}`
      : '',
    workflows.length
      ? `Workflows for run_workflow (pass the id as path):\n${workflows.map(item => `- ${item.id}: ${item.manifest!.description ?? item.manifest!.name}`).join('\n')}`
      : '',
  ].filter(Boolean).join('\n');
}

function inside(folder: string, path: string): boolean {
  const within = relative(resolve(folder), path);
  return !within || (within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within));
}

const MEMORY_IN_TEXT = /(^|[^\w-])\.unify\/+(global-)?memory(?![\w-])/i;

/**
 * Whether an agent of Creatives may open `path` with a file tool: the reason when not, true for its own skills
 * (they lie outside the project, which would otherwise ask the user), undefined when the usual rules decide.
 */
export function creativePathVerdict(host: ExtensionHost, chat: Chat, path: string, edits: boolean): string | true | undefined {
  if (!chat.record.creative || !path) return undefined;
  const absolute = resolve(chat.mirror.cwd, path.trim());
  const { unifyHome } = host.instructionRoots();
  if (MEMORY_IN_TEXT.test(posix(absolute)) || (unifyHome && inside(globalMemoryFolder(unifyHome), absolute))) return MEMORY_CLOSED;
  if (edits) return isStylePath(absolute) ? STYLES_CLOSED : undefined;
  const skills = skillsFor({ kind: 'creatives' }, skillRoots(host, chat.mirror.cwd));
  return skills.some(skill => inside(skill.directory, absolute)) ? true : undefined;
}

const WRITE_COMMAND = /(^|[\s(&{'"])(rm|rmdir|del|erase|rd|mv|move|ren|tee|touch|mkdir|md|ni|ri|mi|rni|sc|ac|sed\s+(?:\S+\s+)*?-i\S*|(?:set|add|clear)-content|out-file|(?:new|remove|move|rename|set|clear)-item)(?=\s)/i;
const COPY_COMMAND = /(^|[\s(&{'"])(cp|copy|xcopy|robocopy|cpi|copy-item)(?=\s)/i;

/** Whether a shell command changes files under `folder` (compared in lower case with forward slashes). */
export function writesInto(command: string, folder: string): boolean {
  const target = posix(folder).toLowerCase();
  // Git Bash writes C:\ as /c/.
  const spellings = [target, target.replace(/^([a-z]):/, '/$1')];
  const text = posix(command.replaceAll('\\\\', '\\')).toLowerCase();
  return text.split(/&&|\|\|?|[;\n]/).some(part => spellings.some(spelling => {
    const at = part.lastIndexOf(spelling);
    if (at < 0) return false;
    if (/>{1,2}\s*["']?$/.test(part.slice(0, at))) return true;
    if (WRITE_COMMAND.test(part.slice(0, at))) return true;
    // Copying out of a style is fine: only the last argument is where a copy goes.
    if (!COPY_COMMAND.test(part.slice(0, at))) return false;
    if (/-destination\s+["']?$/.test(part.slice(0, at))) return true;
    const rest = part.slice(at);
    const closed = /["']$/.test(part.slice(0, at)) ? rest.replace(/^[^"']*["']/, '') : rest.replace(/^\S*/, '');
    return !/^\s+[^\s-]/.test(closed) && !/^\s+-destination/.test(closed);
  }));
}

/** The same question for any tool call that reaches the approvals. */
export function creativeCallVerdict(host: ExtensionHost, chat: Chat, description: string, info: ToolInfo | undefined): string | true | undefined {
  // Workflows live in the memory folder; running one is not reading notes.
  if (!chat.record.creative || info?.workflowApproval) return undefined;
  const edits = !!info && EDIT_TOOLS.test(info.tool);
  const path = info && host.rawToolPath(info.input);
  if (path) {
    const verdict = creativePathVerdict(host, chat, path, edits);
    if (verdict !== undefined) return verdict;
  }
  // The text of an edit is not a command: it may mention any folder.
  if (edits) return undefined;
  const text = posix(toolCommandText(description, info?.input).replaceAll('\\\\', '\\'));
  const { unifyHome } = host.instructionRoots();
  if (MEMORY_IN_TEXT.test(text) || (unifyHome && text.toLowerCase().includes(posix(globalMemoryFolder(unifyHome)).toLowerCase()))) return MEMORY_CLOSED;
  const styles = unifyHome ? creativeStylesFolder(unifyHome) : undefined;
  return styles && writesInto(text, styles) ? STYLES_CLOSED : undefined;
}
