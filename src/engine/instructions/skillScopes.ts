/**
 * Which skills an agent may use, by the audiences set in the Knowledge screen.
 *
 * Runtimes find skills on disk by themselves, so a skill an agent may not use has to be hidden by name
 * (`hiddenSkills`) or left out of the folders the runtime scans (`visibleSkillDirs`). Agents in Creatives load no
 * skills from disk at all: they get `skillsFor({ kind: 'creatives' })` as a list in their instructions.
 */
import * as fs from 'node:fs';
import { join } from 'node:path';
import { appliesTo, audiencesForMany } from '../unify/knowledgeAudience';
import type { AudienceApplyOptions, AudienceTarget, KnowledgeAudienceReadOptions } from '../unify/knowledgeAudience';
import { featureOn } from '../unify/optionalFeatures';
import { getUnifyFeature } from '../unify/settings';
import type { Audience } from '../unify/requests/types';
import { skillDescription } from './store';

/** The built-in skill for writing Creatives styles; it only exists for agents while the Creatives app is on. */
export const CREATIVE_STYLES_SKILL = 'creative-styles';

/** The built-in skill for writing workflows; gone for agents while workflows are turned off. */
export const WORKFLOWS_SKILL = 'unify-workflows';

const WORKSPACE_SKILL_FOLDERS = ['.agents/skills', '.claude/skills', '.dsh/skills'];

export interface SkillRoots {
  workspace?: string;
  unifyHome?: string;
  agentsHome: string;
  /** Skills shipped with Unify (`media/skills`); they have no audience settings. */
  builtinRoot?: string;
}

export interface SkillScopeOptions extends AudienceApplyOptions, KnowledgeAudienceReadOptions {
  /** Overrides the `apps.creatives` feature (tests use this instead of writing settings). */
  creativesOn?: boolean;
  /** Overrides the `features.workflows` feature, likewise. */
  workflowsOn?: boolean;
}

export interface ScopedSkill {
  /** Folder name. */
  folder: string;
  /** Name in the frontmatter, or the folder name. */
  name: string;
  description?: string;
  /** Absolute skill folder. */
  directory: string;
  /** Absolute SKILL.md path. */
  file: string;
  audiences: Audience[];
  builtin: boolean;
}

interface SkillSource {
  root: string;
  /** Knowledge id up to the skill's folder name; unset for built-in skills. */
  idPrefix?: string;
}

function skillSources(roots: SkillRoots): SkillSource[] {
  const workspace = roots.workspace
    ? WORKSPACE_SKILL_FOLDERS.map(folder => ({ root: join(roots.workspace!, folder), idPrefix: `skill:ws:${folder}/` }))
    : [];
  return [
    ...workspace,
    { root: join(roots.agentsHome, 'skills'), idPrefix: 'skill:agents:skills/' },
    ...(roots.unifyHome ? [{ root: join(roots.unifyHome, 'skills'), idPrefix: 'skill:unify:skills/' }] : []),
    ...(roots.builtinRoot ? [{ root: roots.builtinRoot }] : []),
  ];
}

function frontmatterName(text: string): string | undefined {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  const raw = frontmatter ? /^name:[ \t]*(.+)$/m.exec(frontmatter)?.[1]?.trim() : undefined;
  return raw ? (/^(["'])(.*)\1$/.exec(raw)?.[2] ?? raw) : undefined;
}

function skillFolders(root: string): string[] {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Every skill an agent could find, each folder name once: the project's before the user's before Unify's own. */
export function listScopedSkills(roots: SkillRoots, options?: SkillScopeOptions): ScopedSkill[] {
  const found: (Omit<ScopedSkill, 'audiences'> & { id?: string })[] = [];
  const seen = new Set<string>();
  for (const source of skillSources(roots)) {
    for (const folder of skillFolders(source.root)) {
      if (seen.has(folder)) continue;
      const directory = join(source.root, folder);
      const file = join(directory, 'SKILL.md');
      let text: string;
      try { text = fs.readFileSync(file, 'utf8').slice(0, 8192); } catch { continue; }
      seen.add(folder);
      found.push({
        id: source.idPrefix ? `${source.idPrefix}${folder}/SKILL.md` : undefined,
        folder,
        name: frontmatterName(text) ?? folder,
        description: skillDescription(text),
        directory,
        file,
        builtin: !source.idPrefix,
      });
    }
  }
  const knowledgeFile = options?.knowledgeFile ?? (roots.unifyHome ? join(roots.unifyHome, 'knowledge.json') : undefined);
  const audiences = audiencesForMany(found.map(skill => skill.id ?? ''), { knowledgeFile });
  return found.map(({ id: _id, ...skill }, index) => ({ ...skill, audiences: audiences[index] }));
}

function reaches(skill: ScopedSkill, target: AudienceTarget, options?: SkillScopeOptions): boolean {
  if (skill.builtin && skill.folder === CREATIVE_STYLES_SKILL && !(options?.creativesOn ?? getUnifyFeature('apps.creatives'))) return false;
  if (skill.builtin && skill.folder === WORKFLOWS_SKILL && !(options?.workflowsOn ?? featureOn('features.workflows'))) return false;
  return appliesTo(skill.audiences, target, options);
}

/** The skills `target` may use. */
export function skillsFor(target: AudienceTarget, roots: SkillRoots, options?: SkillScopeOptions): ScopedSkill[] {
  return listScopedSkills(roots, options).filter(skill => reaches(skill, target, options));
}

/** Names (folder and frontmatter) of the skills `target` may not use. */
export function hiddenSkills(target: AudienceTarget, roots: SkillRoots, options?: SkillScopeOptions): string[] {
  const skills = listScopedSkills(roots, options);
  const visible = new Set(skills.filter(skill => reaches(skill, target, options)).flatMap(skill => [skill.folder, skill.name]));
  const hidden = skills.filter(skill => !reaches(skill, target, options)).flatMap(skill => [skill.folder, skill.name]);
  return [...new Set(hidden)].filter(name => !visible.has(name)).sort();
}

/**
 * Skill folders to hand a runtime that cannot hide a skill by name, or undefined when nothing is hidden and it can
 * scan the usual folders itself.
 */
export function visibleSkillDirs(target: AudienceTarget, roots: SkillRoots, options?: SkillScopeOptions): string[] | undefined {
  const skills = listScopedSkills(roots, options);
  const visible = skills.filter(skill => reaches(skill, target, options));
  return visible.length === skills.length ? undefined : visible.map(skill => skill.directory);
}

/**
 * Folder names no agent outside Creatives may use. The copies in an account's folder are shared by every project
 * and every agent of that account, so project skills do not count and a skill some agent may use stays.
 */
export function unsharedSkills(roots: SkillRoots, options?: SkillScopeOptions): Set<string> {
  const hidden = listScopedSkills({ ...roots, workspace: undefined }, options).filter(skill => {
    if (skill.builtin) return !reaches(skill, { kind: 'main' }, options);
    return skill.audiences.every(audience => audience === 'creatives');
  });
  return new Set(hidden.map(skill => skill.folder));
}
