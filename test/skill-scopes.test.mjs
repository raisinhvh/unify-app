import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hiddenSkills, skillsFor, unsharedSkills, visibleSkillDirs } from '../dist/instructions/skillScopes.mjs';
import { agentLimits, agentSkillDirs, audienceOf, creativeAgentInstructions, creativeCallVerdict, creativePathVerdict, subagentAudience, writesInto } from '../dist/host/creativeAgents.mjs';

const MAIN = { kind: 'main' };
const BUILDER = { kind: 'subagent', profile: 'Builder' };
const CREATIVES = { kind: 'creatives' };

function write(file, content) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
}

/** A project, the user's own skills and Unify's, with audiences as the Knowledge screen stores them. */
function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'unify-skill-scopes-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const roots = { workspace: join(base, 'ws'), unifyHome: join(base, 'unify'), agentsHome: join(base, 'agents'), builtinRoot: join(base, 'app', 'media', 'skills') };
  const skill = (root, folder, name = folder) => write(join(root, folder, 'SKILL.md'), `---\nname: ${name}\ndescription: About ${name}\n---\nText`);
  const own = join(roots.agentsHome, 'skills');
  for (const folder of ['free', 'pictures', 'only-creatives', 'only-main']) skill(own, folder);
  skill(own, 'builder', 'Build things');
  skill(join(roots.workspace, '.claude', 'skills'), 'local');
  skill(roots.builtinRoot, 'creative-styles');
  skill(roots.builtinRoot, 'workflows');
  const id = folder => `skill:agents:skills/${folder}/SKILL.md`;
  write(join(roots.unifyHome, 'knowledge.json'), JSON.stringify({ items: {
    [id('pictures')]: { audiences: ['everyone', 'creatives'] },
    [id('only-creatives')]: { audiences: ['creatives'] },
    [id('only-main')]: { audiences: ['main'] },
    [id('builder')]: { audiences: ['profile:Builder'] },
  } }));
  return { base, roots };
}

const options = { enabled: true, creativesOn: true };
const folders = (target, roots, extra = {}) => skillsFor(target, roots, { ...options, ...extra }).map(skill => skill.folder).sort();

test('agents in Creatives get only the skills chosen for them, and everyone else never gets those', t => {
  const { roots } = setup(t);
  assert.deepEqual(folders(CREATIVES, roots), ['only-creatives', 'pictures']);
  assert.deepEqual(folders(MAIN, roots), ['creative-styles', 'free', 'local', 'only-main', 'pictures', 'workflows']);
  assert.deepEqual(folders(BUILDER, roots), ['builder', 'creative-styles', 'free', 'local', 'pictures', 'workflows']);
  // Turning rule audiences off gives every agent everything, but does not open Creatives up.
  assert.deepEqual(folders(CREATIVES, roots, { enabled: false }), ['only-creatives', 'pictures']);
});

test('the skill for making styles is gone while Creatives is off', t => {
  const { roots } = setup(t);
  assert.ok(!folders(MAIN, roots, { creativesOn: false }).includes('creative-styles'));
  assert.ok(hiddenSkills(MAIN, roots, { ...options, creativesOn: false }).includes('creative-styles'));
  assert.ok(unsharedSkills(roots, { ...options, creativesOn: false }).has('creative-styles'));
});

test('hidden skills are named by folder and by their own name', t => {
  const { roots } = setup(t);
  assert.deepEqual(hiddenSkills(MAIN, roots, options), ['Build things', 'builder', 'only-creatives']);
  assert.deepEqual([...unsharedSkills(roots, options)], ['only-creatives'], 'a copy some agent may use stays');
});

test('a runtime that cannot hide by name gets folders, and only when something is hidden', t => {
  const { roots } = setup(t);
  assert.ok(!visibleSkillDirs(MAIN, roots, options).some(folder => folder.endsWith('only-creatives')));
  write(join(roots.unifyHome, 'knowledge.json'), '{}');
  assert.equal(visibleSkillDirs(MAIN, roots, options), undefined);
});

function fakeHost({ base, roots }) {
  return {
    instructionRoots: () => ({ unifyHome: roots.unifyHome, agentsHome: roots.agentsHome }),
    context: { extensionPath: join(base, 'app') },
    rawToolPath: input => input?.file_path,
  };
}
const chatIn = (roots, creative = true) => ({ record: { creative, noFolder: false }, mirror: { cwd: roots.workspace } });

test('a creative and the subagents it starts share one audience', t => {
  const context = setup(t);
  assert.deepEqual(audienceOf({ creative: true }), CREATIVES);
  assert.deepEqual(audienceOf({}), MAIN);
  assert.deepEqual(subagentAudience({ creative: true }, 'Builder'), CREATIVES);
  assert.deepEqual(subagentAudience({}, 'Builder'), BUILDER);
  const host = fakeHost(context);
  assert.deepEqual(agentLimits(host, context.roots.workspace, CREATIVES), { isolated: true });
  assert.deepEqual(agentSkillDirs(host, context.roots.workspace, CREATIVES), []);
});

test('a creative is told its skills and nothing of the others', t => {
  const context = setup(t);
  // Workflows are looked up in the real home otherwise.
  const home = process.env.UNIFY_HOME;
  process.env.UNIFY_HOME = context.roots.unifyHome;
  t.after(() => { if (home === undefined) delete process.env.UNIFY_HOME; else process.env.UNIFY_HOME = home; });
  const text = creativeAgentInstructions(fakeHost(context), chatIn(context.roots));
  assert.match(text, /- pictures: About pictures \(.*pictures\/SKILL\.md\)/);
  assert.match(text, /only-creatives/);
  assert.doesNotMatch(text, /only-main|workflows\/SKILL|local/);
  assert.match(text, /creative_suggest_style/);
});

test('file tools of a creative cannot open memory, and read its skills without asking', t => {
  const context = setup(t);
  const { roots } = context;
  const host = fakeHost(context);
  const chat = chatIn(roots);
  for (const path of ['.unify/memory/INDEX.md', join(roots.unifyHome, 'memory', 'INDEX.md'), '.unify/global-memory/a.md']) {
    for (const edits of [true, false]) assert.match(String(creativePathVerdict(host, chat, path, edits)), /do not use memory/, path);
  }
  const own = join(roots.agentsHome, 'skills', 'pictures', 'SKILL.md');
  assert.equal(creativePathVerdict(host, chat, own, false), true);
  assert.equal(creativePathVerdict(host, chat, own, true), undefined, 'changing a skill is not waved through');
  assert.equal(creativePathVerdict(host, chat, join(roots.agentsHome, 'skills', 'only-main', 'SKILL.md'), false), undefined);
  assert.equal(creativePathVerdict(host, chat, 'src/memory.md', false), undefined);
  assert.equal(creativePathVerdict(host, chatIn(roots, false), '.unify/memory/INDEX.md', true), undefined);
});

test('commands of a creative cannot touch memory or write into a style', t => {
  const context = setup(t);
  const host = fakeHost(context);
  const chat = chatIn(context.roots);
  const styles = join(context.roots.unifyHome, 'creatives', 'styles');
  const run = command => creativeCallVerdict(host, chat, command, { tool: 'Bash', input: { command } });
  assert.match(String(run('cat ~/.unify/memory/INDEX.md')), /do not use memory/);
  assert.match(String(run(`rm -rf "${join(styles, 'mine')}"`)), /creative_suggest_style/);
  assert.equal(run(`cat "${join(styles, 'mine', 'STYLE.md')}"`), undefined);
  assert.equal(run('npm test'), undefined);
  // The words of an edit are not a command.
  assert.equal(creativeCallVerdict(host, chat, 'Edit', { tool: 'Edit', input: { file_path: 'notes.md', new_string: 'see .unify/memory/' } }), undefined);
});

test('a command that writes into a folder is told from one that only reads it', () => {
  const styles = 'C:\\Users\\Me\\.unify\\creatives\\styles';
  for (const command of [
    `echo hi > "${styles}\\mine\\STYLE.md"`,
    'rm /c/Users/Me/.unify/creatives/styles/mine/STYLE.md',
    `Set-Content -Path "${styles}\\mine\\a.md" -Value x`,
    `sed -i 's/a/b/' ${styles}\\mine\\a.md`,
    `cp a.md "${styles}\\mine\\a.md"`,
    `cd work && mv a.md ${styles}\\mine`,
  ]) assert.equal(writesInto(command, styles), true, command);
  for (const command of [
    `cat "${styles}\\mine\\STYLE.md"`,
    `cp "${styles}\\mine\\a.png" work/a.png`,
    `python -B "${styles}\\mine\\scripts\\thumb.py" export in.png out.png`,
    `cat "${styles}\\mine\\a.md" > copy.md`,
    'rm work/a.png',
  ]) assert.equal(writesInto(command, styles), false, command);
});
