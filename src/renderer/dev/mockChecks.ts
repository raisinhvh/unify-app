/**
 * DEV ONLY. Answers the Checks screen (CheckRequest in @engine/checks/types) with sample checks in every state.
 * `?checks=empty` starts with none.
 */
import type { CheckDefinition, CheckOutcome, CheckRequest, CheckRunRecord, CheckScope, CheckState, CheckSummary } from '@engine/checks/types';
import type { SidebarHostMessage, SidebarWebviewMessage } from '../protocol';

const projectRoot = 'C:\\Projects\\Farming RNG';
const minutes = 60_000;

interface MockCheck {
  summary: CheckSummary;
  runs: CheckRunRecord[];
}

interface Seed {
  scope: CheckScope;
  slug: string;
  definition?: CheckDefinition;
  state: CheckState;
  createdBy?: string;
  error?: string;
  runs?: [outcome: CheckOutcome, minutesAgo: number, extra?: Partial<CheckRunRecord>][];
  skippedChats?: CheckSummary['skippedChats'];
}

const longOutput = [
  'FAIL  test/inventory.spec.luau',
  ...Array.from({ length: 24 }, (_, index) => `  ${index + 1}) Inventory > keeps the order of crops after a rebirth with a very long name that has to wrap somewhere sensible`),
  '     Expected: { "Wheat", "Corn", "Pumpkin" }',
  '     Received: { "Corn", "Wheat", "Pumpkin" }',
  '     at ReplicatedStorage/Shared/Inventory/Sorting/compareByRarityThenName.luau:48',
  '',
  '24 failed, 112 passed',
].join('\n');

const longChat = 'Rebirth migration with a very long chat name that goes on and on';

const seeds: Seed[] = [
  {
    scope: 'project',
    slug: 'selene',
    definition: { name: 'Luau lint (selene)', description: 'Catches mistakes in Luau code before you run the game.', when: ['src/**/*.luau'], command: 'selene {files}' },
    state: 'passed',
    createdBy: 'Kernel',
    runs: [
      ['passed', 5, { chatName: 'Conveyor shop', files: ['src/shared/Shop.luau', 'src/client/ShopUi.luau'], output: 'Results:\n0 errors\n0 warnings\n0 parse errors' }],
      ['fixed', 52, { chatName: 'Rebirth migration', attempt: 1, output: 'Results:\n0 errors\n0 warnings' }],
      ['failed', 54, { chatName: 'Rebirth migration', exitCode: 1, output: 'error[unused_variable]: `plot` is assigned a value, but never used\n   src/server/Plots.luau:14:8' }],
      ['passed', 300, { chatName: 'Spawn plot on join' }],
      ['passed', 1500],
      ['skipped', 1600, { chatName: 'Hero section copy', reason: 'Only comments changed.' }],
      ['passed', 3000, { chatName: 'Conveyor shop' }],
      ['passed', 4100, { chatName: 'Conveyor shop' }],
      ['timedOut', 4200, { chatName: 'Conveyor shop' }],
      ['passed', 5000, { chatName: 'Conveyor shop' }],
      ['passed', 6000, { chatName: 'Conveyor shop' }],
    ],
  },
  {
    scope: 'project',
    slug: 'tests',
    definition: {
      name: 'Inventory and saving tests',
      description: 'Makes sure players never lose crops or coins.',
      when: ['src/shared/**', 'src/server/**', 'test/**/*.luau'],
      ignore: ['src/shared/vendor/**'],
      command: 'lune run test -- --reporter=compact --only-changed {files}',
      timeoutSeconds: 600,
    },
    state: 'paused',
    createdBy: 'You',
    runs: [
      ['failed', 18, { chatName: longChat, attempt: 2, exitCode: 1, stopped: 'maxFixes', output: longOutput }],
      ['failed', 24, { chatName: longChat, attempt: 1, exitCode: 1, output: longOutput }],
      ['passed', 900, { chatName: 'Conveyor shop' }],
    ],
  },
  {
    scope: 'project',
    slug: 'setup-tools',
    definition: {
      name: 'Project setup script',
      description: 'Runs the script that came with this project.',
      when: ['wally.toml', 'default.project.json'],
      command: 'powershell -ExecutionPolicy Bypass -File scripts/check-setup-and-install-every-missing-tool.ps1 -Project "{files}"',
    },
    state: 'needsApproval',
  },
  {
    scope: 'project',
    slug: 'format',
    definition: { name: 'Code formatting', description: 'Keeps the code tidy and consistent.', when: ['src/**/*.luau'], command: 'stylua --check {files}' },
    state: 'off',
    createdBy: 'Sol',
    runs: [['passed', 7000]],
  },
  {
    scope: 'global',
    slug: 'typecheck',
    definition: { name: 'Type check', description: 'Finds values used the wrong way in TypeScript.', when: ['**/*.ts', '**/*.tsx'], command: 'npx tsc --noEmit -p tsconfig.json' },
    state: 'failed',
    createdBy: 'You',
    skippedChats: [{ chatId: 's-hub', chatName: 'Hub search ranking', reason: 'The errors are in a file another agent is still writing, so fixing them now would undo its work.' }],
    runs: [
      ['failed', 9, { chatName: 'Pane layout store', exitCode: 2, stopped: 'sameFailure', attempt: 1, output: "src/ui/pane/splits.ts(18,7): error TS2322: Type 'string' is not assignable to type 'number'." }],
      ['skipped', 40, { chatName: 'Hub search ranking', reason: 'The errors are in a file another agent is still writing.' }],
      ['passed', 200, { chatName: 'Pane layout store' }],
    ],
  },
  {
    scope: 'global',
    slug: 'secrets',
    definition: { name: 'No passwords in files', description: 'Stops keys and passwords from being saved in your code.', when: ['**'], command: 'gitleaks detect --no-git --redact' },
    state: 'idle',
    createdBy: 'Kernel',
  },
  {
    scope: 'global',
    slug: 'spelling',
    state: 'invalid',
    error: 'Unexpected token } in JSON at position 87 (line 5).',
  },
];

function count(runs: CheckRunRecord[]): CheckSummary['counts'] {
  const of = (...outcomes: CheckOutcome[]) => runs.filter(run => outcomes.includes(run.outcome)).length;
  return { passed: of('passed'), fixed: of('fixed'), failed: of('failed', 'timedOut'), skipped: of('skipped') };
}

function build(seed: Seed, now: number): MockCheck {
  const id = `${seed.scope}:${seed.slug}`;
  const runs: CheckRunRecord[] = (seed.runs ?? []).map(([outcome, ago, extra], index) => ({
    id: `${id}:${index}`,
    checkId: id,
    outcome,
    startedAt: now - ago * minutes - 4200,
    endedAt: now - ago * minutes,
    chatId: extra?.chatName ? `chat-${index}` : undefined,
    files: ['src/shared/Inventory.luau'],
    attempt: 0,
    ...extra,
  }));
  const root = seed.scope === 'project' ? `${projectRoot}\\.unify\\checks` : 'C:\\Users\\You\\.unify\\checks';
  return {
    runs,
    summary: {
      id,
      scope: seed.scope,
      path: `${root}\\${seed.slug}.json`,
      definition: seed.definition && { ...seed.definition, enabled: seed.state !== 'off' },
      state: seed.state,
      error: seed.error,
      createdBy: seed.createdBy,
      updatedAt: now - 2 * 24 * 60 * minutes,
      lastRun: runs[0],
      counts: count(runs),
      skippedChats: seed.skippedChats ?? [],
    },
  };
}

const requestTypes = [
  'checkList',
  'checkRuns',
  'saveCheck',
  'removeCheck',
  'setCheckEnabled',
  'approveCheck',
  'resumeCheck',
  'unskipCheck',
  'runCheck',
  'cancelCheck',
];

export function createMockChecks(emit: (message: SidebarHostMessage) => void, mode?: 'empty'): (message: SidebarWebviewMessage) => boolean {
  const now = Date.now();
  const checks = new Map((mode === 'empty' ? [] : seeds).map(seed => [`${seed.scope}:${seed.slug}`, build(seed, now)]));
  const timers = new Map<string, number>();

  const send = (body: Record<string, unknown>) => emit(body as unknown as SidebarHostMessage);
  // Copies, as messages from the real engine are: the screen's store must not share objects with the mock.
  const pushState = () => send({ type: 'checkState', project: projectRoot, items: structuredClone([...checks.values()].map(check => check.summary)) });
  const change = (id: string, patch: Partial<CheckSummary>) => {
    const check = checks.get(id);
    if (!check) return;
    check.summary = { ...check.summary, ...patch };
    pushState();
  };
  const settled = (check: MockCheck): CheckState => {
    if (check.summary.definition?.enabled === false) return 'off';
    const outcome = check.runs.find(run => run.outcome !== 'cancelled' && run.outcome !== 'skipped')?.outcome;
    if (!outcome) return 'idle';
    return outcome === 'failed' || outcome === 'timedOut' ? 'failed' : 'passed';
  };
  const finish = (id: string, outcome: CheckOutcome, startedAt: number) => {
    const check = checks.get(id);
    if (!check) return;
    const failed = outcome === 'failed';
    check.runs.unshift({
      id: `${id}:${Date.now()}`,
      checkId: id,
      outcome,
      startedAt,
      endedAt: Date.now(),
      files: ['src/shared/Inventory.luau'],
      attempt: 0,
      exitCode: outcome === 'cancelled' ? null : failed ? 1 : 0,
      output: failed ? longOutput : outcome === 'passed' ? 'All good.' : undefined,
    });
    change(id, { state: settled(check), lastRun: check.runs[0], counts: count(check.runs) });
  };

  const answer = (message: CheckRequest) => {
    if (message.type === 'checkList') return pushState();
    if (message.type === 'saveCheck') {
      const slug = message.definition.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'check';
      const id = message.id ?? `${message.scope}:${slug}`;
      if (!message.id && checks.has(id)) {
        return send({ type: 'checkError', requestId: message.requestId, message: `A check called “${message.definition.name}” already exists here.` });
      }
      const check = checks.get(id) ?? build({ scope: message.scope, slug, definition: message.definition, state: 'idle', createdBy: 'You' }, Date.now());
      check.summary = { ...check.summary, definition: message.definition, updatedAt: Date.now() };
      check.summary.state = settled(check);
      checks.set(id, check);
      send({ type: 'checkSaved', requestId: message.requestId, item: structuredClone(check.summary) });
      return pushState();
    }
    const check = checks.get(message.id);
    const requestId = 'requestId' in message ? message.requestId : undefined;
    if (!check) return send({ type: 'checkError', requestId, message: 'That check no longer exists.' });
    switch (message.type) {
      case 'checkRuns':
        return send({ type: 'checkRunList', requestId: message.requestId, id: message.id, runs: structuredClone(check.runs) });
      case 'removeCheck':
        checks.delete(message.id);
        send({ type: 'checkRemoved', requestId: message.requestId, id: message.id });
        return pushState();
      case 'setCheckEnabled': {
        const definition = check.summary.definition;
        if (!definition) return;
        check.summary = { ...check.summary, definition: { ...definition, enabled: message.enabled } };
        return change(message.id, { state: settled(check) });
      }
      case 'approveCheck':
        return change(message.id, { state: settled(check) });
      case 'resumeCheck':
        return change(message.id, { state: settled(check) });
      case 'unskipCheck':
        return change(message.id, { skippedChats: check.summary.skippedChats.filter(skip => skip.chatId !== message.chatId) });
      case 'runCheck': {
        if (check.summary.state === 'needsApproval') return send({ type: 'checkError', message: 'Allow this check before running it.' });
        const startedAt = Date.now();
        const outcome = message.id === 'global:typecheck' ? 'failed' : 'passed';
        change(message.id, { state: 'running' });
        timers.set(message.id, window.setTimeout(() => finish(message.id, outcome, startedAt), 4000));
        return;
      }
      case 'cancelCheck':
        window.clearTimeout(timers.get(message.id));
        return finish(message.id, 'cancelled', Date.now() - 1000);
    }
  };

  return raw => {
    const message = raw as unknown as CheckRequest;
    if (!requestTypes.includes(message.type)) return false;
    window.setTimeout(() => answer(message), 120);
    return true;
  };
}
