/**
 * DEV ONLY. Sample interface pages and the engine side of them for mockInterfaces.ts (docs/contracts/interface-pages.md):
 *
 *   live-game      statistics: overview, funnel and events of a made-up game, with a period filter
 *   unit-balance   a table of 14 units with calculated columns, charts and one slider the formulas use
 *   army-map       a custom HTML block next to a small table, and an issue on a block
 *
 * A refresh takes about a second and gives slightly different numbers. Applying a table edit writes it into the rows,
 * except the Health of "Medic", which always answers with a conflict. Modes (`?interfaces=`): `nodata` starts without
 * saved results, `approval` asks to allow the workflows first, `error` makes every refresh fail (old data stays).
 */
import { resolveRange, type InterfacePage, type PageScalar, type PageSourceState, type TableRow } from '@engine/unify/interfacePage';
import type { BlockLayout, FilterValues, ProjectInterface, SidebarHostMessage, TableConflict, TableEdit } from '../protocol';

export type MockPagesMode = 'nodata' | 'approval' | 'error' | undefined;

export type PageMessage =
  | { type: 'interfaceOpen'; project: string; interfaceId: string }
  | { type: 'interfaceRefresh'; project: string; interfaceId: string; sources?: string[]; filters: FilterValues; approve?: string }
  | { type: 'interfaceCancel'; project: string; interfaceId: string; sourceId: string }
  | { type: 'interfaceLayout'; project: string; interfaceId: string; layouts: Record<string, BlockLayout> }
  | { type: 'interfaceTableApply'; project: string; interfaceId: string; sourceId: string; edits: TableEdit[] };

const day = 86_400_000;
const refreshTime = 900;

/* ---------- Pages ---------- */

const metric = (name: string) => `find(overview.data.metrics, metric == '${name}').daily`;

const livePage: InterfacePage = {
  filters: [
    { id: 'range', type: 'dateRange', label: 'Period', options: [7, 14, 28, 90], value: '28d' },
    {
      id: 'platform',
      type: 'select',
      label: 'Platform',
      options: [
        { value: 'all', label: 'All platforms' },
        { value: 'phone', label: 'Phone' },
        { value: 'computer', label: 'Computer' },
        { value: 'console', label: 'Console' },
      ],
      value: 'all',
    },
  ],
  sources: [
    {
      id: 'overview',
      type: 'workflow',
      label: 'Overview',
      workflow: 'roblox/analytics',
      inputs: { report: 'overview', days: '{{range.days}}', end_date: '{{range.end}}', platform: '{{platform}}' },
      refresh: 'open',
      every: 60,
    },
    {
      id: 'joins',
      type: 'workflow',
      label: 'Join funnel',
      workflow: 'roblox/analytics',
      inputs: { report: 'funnel', days: '{{range.days}}' },
      refresh: 'manual',
    },
    {
      id: 'events',
      type: 'workflow',
      label: 'Events',
      workflow: 'roblox/analytics',
      inputs: { report: 'events', days: '{{range.days}}' },
      refresh: 'manual',
    },
  ],
  blocks: [
    {
      id: 'summary',
      type: 'stats',
      layout: { x: 0, y: 0, w: 12 },
      items: [
        {
          label: 'Daily players',
          value: `last(${metric('DailyActiveUsers')})[1]`,
          delta: `(last(${metric('DailyActiveUsers')})[1] / first(${metric('DailyActiveUsers')})[1] - 1) * 100`,
          goodWhen: 'up',
          trend: `map(${metric('DailyActiveUsers')}, row[1])`,
          format: 'compact',
        },
        {
          label: 'Session length',
          value: `avg(${metric('AverageSessionSeconds')}, row[1])`,
          delta: `(last(${metric('AverageSessionSeconds')})[1] / first(${metric('AverageSessionSeconds')})[1] - 1) * 100`,
          goodWhen: 'up',
          trend: `map(${metric('AverageSessionSeconds')}, row[1])`,
          format: 'duration',
        },
        {
          label: 'Day 1 retention',
          value: `avg(${metric('RetentionDay1')}, row[1])`,
          delta: `(last(${metric('RetentionDay1')})[1] / first(${metric('RetentionDay1')})[1] - 1) * 100`,
          goodWhen: 'up',
          trend: `map(${metric('RetentionDay1')}, row[1])`,
          format: 'percent',
          digits: 1,
        },
        {
          label: 'Crashes per 1,000 sessions',
          value: `last(${metric('CrashRate')})[1]`,
          delta: `(last(${metric('CrashRate')})[1] / first(${metric('CrashRate')})[1] - 1) * 100`,
          goodWhen: 'down',
          trend: `map(${metric('CrashRate')}, row[1])`,
          digits: 1,
        },
        { label: 'Playtime today', value: 'overview.data.playtimeSeconds', format: 'duration' },
      ],
    },
    {
      id: 'players',
      type: 'chart',
      title: 'Players per day',
      chart: 'line',
      rows: metric('DailyActiveUsers'),
      x: 'row[0]',
      series: [
        { label: 'Returning', y: 'row[1] - row[2]' },
        { label: 'New', y: 'row[2]' },
      ],
      layout: { x: 0, y: 3, w: 8, h: 7 },
    },
    {
      id: 'join-funnel',
      type: 'chart',
      title: 'First session',
      chart: 'funnel',
      rows: 'joins.data.funnels[0].steps',
      x: 'step',
      series: [{ label: 'Players', y: 'users' }],
      layout: { x: 8, y: 3, w: 4, h: 7 },
    },
    {
      id: 'playtime',
      type: 'chart',
      title: 'Average session',
      chart: 'line',
      rows: metric('AverageSessionSeconds'),
      x: 'row[0]',
      series: [{ label: 'Session', y: 'row[1]' }],
      target: '900',
      format: 'duration',
      layout: { x: 0, y: 10, w: 6, h: 6 },
    },
    {
      id: 'platforms',
      type: 'chart',
      title: 'Purchases by platform',
      chart: 'bar',
      rows: 'overview.data.purchases',
      x: 'platform',
      series: [
        { label: 'Game passes', y: 'passes' },
        { label: 'Products', y: 'products' },
        { label: 'Subscriptions', y: 'subscriptions' },
      ],
      stacked: true,
      format: 'compact',
      layout: { x: 6, y: 10, w: 6, h: 6 },
    },
    {
      id: 'event-table',
      type: 'table',
      title: 'Events',
      rows: 'events.data.events',
      columns: [
        { label: 'Event', value: 'event', format: 'text' },
        { label: 'Count', value: 'count', bar: true },
        { label: 'Players', value: 'users' },
        { label: 'Per player', value: 'count / users', digits: 1 },
      ],
      sort: '-count',
      layout: { x: 0, y: 16, w: 8, h: 8 },
    },
    {
      id: 'notes',
      type: 'text',
      title: 'Notes',
      text: 'Numbers are for **complete days in UTC**, so today is missing.\n\nUpdate 14 went live on 2 December. The tutorial was shortened in the same update.',
      layout: { x: 8, y: 16, w: 4 },
    },
  ],
};

const balancePage: InterfacePage = {
  filters: [],
  sources: [
    {
      id: 'units',
      type: 'table',
      label: 'Units',
      file: 'src/Shared/Data/UnitData.luau',
      path: 'Units',
      columns: [
        { id: 'Class', field: 'Class', label: 'Class', readOnly: true },
        { id: 'Rarity', field: 'Rarity', label: 'Rarity' },
        { id: 'Cost', field: 'Cost', label: 'Cost', min: 0, step: 5 },
        { id: 'Cooldown', field: 'Cooldown', label: 'Cooldown', unit: 's', min: 0, step: 0.5 },
        { id: 'Attack', field: 'Attack', label: 'Attack', min: 0, step: 1 },
        { id: 'AttackInterval', field: 'AttackInterval', label: 'Interval', unit: 's', min: 0.05, step: 0.05 },
        { id: 'Health', field: 'Health', label: 'Health', min: 1, step: 10 },
        { id: 'Range', field: 'Range', label: 'Range', min: 0, step: 1 },
        { id: 'Speed', field: 'Speed', label: 'Speed', min: 0, step: 0.5 },
        { id: 'CanHitAir', field: 'CanHitAir', label: 'Hits air' },
        { id: 'vsInfantry', field: 'DamageMultipliers.Infantry', label: 'Infantry', group: 'Damage against', min: 0, max: 3, step: 0.1 },
        { id: 'vsVehicle', field: 'DamageMultipliers.Vehicle', label: 'Vehicle', group: 'Damage against', min: 0, max: 3, step: 0.1 },
        { id: 'dps', formula: 'Attack / AttackInterval', label: 'DPS', digits: 1, group: 'Calculated' },
        { id: 'dpsPerCost', formula: 'dps / Cost * 100', label: 'DPS per 100 cost', digits: 1, group: 'Calculated' },
        { id: 'hpPerCost', formula: 'Health / Cost', label: 'HP per cost', digits: 1, group: 'Calculated' },
        { id: 'timeToKill', formula: 'ceil(controls.targetHealth / Attack) * AttackInterval', label: 'Time to kill', unit: 's', digits: 1, group: 'Calculated' },
      ],
    },
  ],
  blocks: [
    { id: 'target', type: 'controls', layout: { x: 0, y: 0, w: 12 } },
    { id: 'sheet', type: 'grid', title: 'Units', source: 'units', groupBy: 'Class', layout: { x: 0, y: 2, w: 12, h: 13 } },
    {
      id: 'cost-damage',
      type: 'chart',
      title: 'Cost against damage per second',
      chart: 'scatter',
      rows: 'units',
      x: 'Cost',
      xLabel: 'Cost',
      yLabel: 'DPS',
      series: [{ label: 'DPS', y: 'dps' }],
      label: 'key',
      group: 'Class',
      layout: { x: 0, y: 15, w: 6, h: 8 },
    },
    {
      id: 'toughness',
      type: 'chart',
      title: 'Health per cost',
      chart: 'bar',
      rows: 'units',
      x: 'key',
      sort: '-hpPerCost',
      series: [{ label: 'HP per cost', y: 'hpPerCost' }],
      target: 'avg(units, hpPerCost)',
      digits: 1,
      layout: { x: 6, y: 15, w: 6, h: 8 },
    },
  ],
};

const armyHtml = `<!doctype html>
<style>
  body { margin: 0; font: 13px var(--font-ui); color: var(--text); }
  .row { display: grid; grid-template-columns: 90px 1fr 48px; align-items: center; gap: 10px; padding: 5px 0; }
  .track { height: 8px; border-radius: 4px; background: var(--border); overflow: hidden; }
  .fill { height: 100%; background: var(--chart-1, var(--accent)); }
  .number { text-align: right; color: var(--text2); font-variant-numeric: tabular-nums; }
  button { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 4px 10px; margin-top: 10px; }
</style>
<div id="rows"></div>
<button id="stronger">Tank attack +10</button>
<script>
  let units = [];
  unify.onData(({ sources }) => {
    units = sources.units || [];
    const most = Math.max(...units.map(unit => unit.Health || 0), 1);
    const list = document.getElementById('rows');
    list.replaceChildren(...units.slice(0, 6).map(unit => {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<span></span><div class="track"><div class="fill"></div></div><span class="number"></span>';
      row.children[0].textContent = unit.key;
      row.querySelector('.fill').style.width = (unit.Health / most * 100) + '%';
      row.children[2].textContent = unit.Health;
      return row;
    }));
  });
  document.getElementById('stronger').onclick = () => {
    const tank = units.find(unit => unit.key === 'Tank');
    unify.editCell('units', 'Tank', 'Attack', tank.Attack + 10);
  };
</script>`;

const armyPage: InterfacePage = {
  filters: [],
  sources: [
    {
      id: 'units',
      type: 'table',
      label: 'Units',
      file: 'src/Shared/Data/UnitData.luau',
      path: 'Units',
      where: "Class != 'Support'",
      columns: [
        { id: 'Class', field: 'Class', label: 'Class', readOnly: true },
        { id: 'Attack', field: 'Attack', label: 'Attack', min: 0 },
        { id: 'Health', field: 'Health', label: 'Health', min: 1 },
      ],
    },
  ],
  blocks: [
    { id: 'army', type: 'custom', title: 'Army at a glance', file: 'army-map.html', layout: { x: 0, y: 0, w: 6, h: 7 } },
    { id: 'army-sheet', type: 'grid', title: 'Units', source: 'units', layout: { x: 6, y: 0, w: 6, h: 7 } },
  ],
};

/** The definition files' folder is joined by the caller. */
export function samplePages(project: string, file: (relative: string) => string): ProjectInterface[] {
  const now = Date.now();
  return [
    {
      interfaceId: 'live-game',
      project,
      definitionFile: file('.unify/interfaces/live-game.ts'),
      title: 'Live game',
      description: 'Players, the first session and what people buy.',
      controls: [],
      page: livePage,
      apply: { file: '' },
      issues: [],
      updatedAt: now - 7_200_000,
    },
    {
      interfaceId: 'unit-balance',
      project,
      definitionFile: file('.unify/interfaces/unit-balance.ts'),
      title: 'Unit balance',
      description: 'Every unit side by side, with damage and value for cost.',
      controls: [
        { id: 'targetHealth', label: 'Target health', type: 'slider', value: 250, initial: 250, min: 50, max: 2000, step: 50 },
      ],
      page: balancePage,
      apply: { file: file('src/Shared/Config/BalanceTestSettings.luau') },
      issues: [],
      updatedAt: now - 1_800_000,
    },
    {
      interfaceId: 'army-map',
      project,
      definitionFile: file('.unify/interfaces/army-map.ts'),
      title: 'Army map',
      description: 'Unit health drawn by a custom block.',
      controls: [],
      page: armyPage,
      apply: { file: '' },
      issues: [
        { severity: 'warning', line: 31, message: '"colour" is not a key of a grid block.', blockId: 'army-sheet' },
        { severity: 'error', line: 38, message: 'Block "speeds": "chart" must be line, bar, funnel or scatter.', blockId: 'speeds' },
      ],
      updatedAt: now - 60_000,
    },
  ];
}

/* ---------- Data ---------- */

/** Repeatable noise between -1 and 1. */
function wobble(seed: number): number {
  const value = Math.sin(seed * 12.9898) * 43_758.5453;
  return (value - Math.floor(value)) * 2 - 1;
}

function workflowData(sourceId: string, filters: FilterValues, run: number): unknown {
  const range = resolveRange(filters.range ?? '28d') ?? resolveRange('28d')!;
  const start = Date.parse(`${range.start}T00:00:00Z`);
  const share = filters.platform && filters.platform !== 'all' ? 0.35 : 1;
  const days = Array.from({ length: range.days }, (_, index) => ({
    date: new Date(start + index * day).toISOString().slice(0, 10),
    weekday: new Date(start + index * day).getUTCDay(),
    number: Math.floor(start / day) + index,
  }));
  if (sourceId === 'joins') {
    const starts = Math.round((9_200 + run * 40) * range.days / 28);
    const rates = [1, 0.91, 0.74, 0.69, 0.41, 0.33];
    const names = ['Joined', 'Finished loading', 'Placed first unit', 'Won first battle', 'Opened a crate', 'Started second battle'];
    return {
      data: {
        funnels: [{
          funnel: 'FirstSession',
          steps: names.map((step, index) => ({
            step,
            users: Math.round(starts * rates[index]),
            stepRate: index ? rates[index] / rates[index - 1] * 100 : 100,
            overallRate: rates[index] * 100,
          })),
          biggestDrop: 'Opened a crate',
        }],
      },
    };
  }
  if (sourceId === 'events') {
    const names = ['BattleStarted', 'BattleWon', 'BattleLost', 'CrateOpened', 'UnitUpgraded', 'QuestClaimed', 'ShopOpened', 'TradeSent', 'CodeRedeemed', 'SettingsChanged', 'ClanJoined', 'DailyRewardClaimedOnSeventhDay'];
    return {
      data: {
        events: names.map((event, index) => {
          const users = Math.round(8_000 / (1 + index * 0.45)) + run * 11;
          return {
            event,
            count: Math.round(users * (6.2 - index * 0.42) * range.days / 28),
            users,
            sum: null,
          };
        }),
      },
    };
  }
  const series = (base: number, growth: number, noise: number, weekend: number, digits: number) => days.map((item, index) => {
    const lift = item.weekday === 0 || item.weekday === 6 ? 1 + weekend : 1;
    const value = base * (1 + growth * index / Math.max(1, days.length - 1)) * lift * (1 + wobble(item.number + run) * noise);
    return [item.date, Number(value.toFixed(digits))] as [string, number];
  });
  return {
    data: {
      playtimeSeconds: 3_412_800 + run * 7_300,
      metrics: [
        {
          metric: 'DailyActiveUsers',
          label: 'Daily active users',
          daily: series(4_200 * share, 0.34, 0.05, 0.22, 0).map(([date, value], index) => [date, value, Math.round(value * (0.31 + wobble(index) * 0.04))]),
        },
        { metric: 'AverageSessionSeconds', label: 'Average session', daily: series(780, 0.12, 0.04, 0.06, 0) },
        { metric: 'RetentionDay1', label: 'Day 1 retention', daily: series(24, 0.09, 0.05, 0, 2) },
        { metric: 'CrashRate', label: 'Crash rate', daily: series(3.4, -0.4, 0.12, 0, 2) },
      ],
      purchases: [
        { platform: 'Phone', passes: 18_400, products: 26_900, subscriptions: 4_100 },
        { platform: 'Computer', passes: 21_700, products: 15_200, subscriptions: 6_800 },
        { platform: 'Tablet', passes: 7_900, products: 9_600, subscriptions: 1_200 },
        { platform: 'Console', passes: 5_300, products: 4_400, subscriptions: 900 },
      ],
    },
  };
}

type Unit = [key: string, unitClass: string, rarity: string, cost: number, cooldown: number, attack: number, interval: number | string, health: number, range: number, speed: number, air: boolean, infantry: number, vehicle: number, note?: string];

const units: Unit[] = [
  ['Rifleman', 'Infantry', 'Common', 50, 3, 12, 0.6, 100, 22, 12, true, 1, 0.5],
  ['Scout', 'Infantry', 'Common', 40, 2.5, 8, 0.4, 70, 18, 18, true, 1.2, 0.3],
  ['Gunner', 'Infantry', 'Rare', 120, 6, 9, '1 / 6', 180, 24, 9, true, 1, 0.6],
  ['Sniper', 'Infantry', 'Epic', 160, 8, 95, 2.2, 80, 60, 10, true, 1.5, 0.4, 'one shot on anything light'],
  ['Medic', 'Support', 'Rare', 90, 7, 4, 1, 120, 14, 12, false, 1, 0.2],
  ['Engineer', 'Support', 'Rare', 110, 9, 6, 0.8, 140, 12, 11, false, 1, 0.8],
  ['Radio Operator', 'Support', 'Epic', 180, 14, 5, 1, 110, 16, 11, false, 1, 0.2],
  ['Jeep', 'Light vehicle', 'Common', 200, 10, 14, 0.25, 420, 26, 22, true, 1.1, 0.7],
  ['Armoured Car', 'Light vehicle', 'Rare', 280, 13, 38, 0.9, 680, 30, 17, false, 1, 1],
  ['Tank', 'Heavy vehicle', 'Rare', 450, 20, 140, 2.4, 1600, 38, 8, false, 0.8, 1.4, 'raised after update 12'],
  ['Artillery', 'Heavy vehicle', 'Epic', 520, 26, 310, 5.5, 700, 90, 5, false, 1.3, 1.1],
  ['Siege Walker', 'Heavy vehicle', 'Legendary', 900, 45, 220, 1.8, 3400, 34, 6, false, 1, 1.6],
  ['Helicopter', 'Air', 'Epic', 480, 22, 26, 0.3, 620, 32, 20, true, 1.2, 0.8],
  ['Bomber', 'Air', 'Legendary', 750, 40, 540, 8, 900, 12, 24, false, 1.4, 1.5],
];

function unitRows(): TableRow[] {
  return units.map((unit, index) => {
    const [key, unitClass, rarity, cost, cooldown, attack, interval, health, range, speed, air, infantry, vehicle, note] = unit;
    const line = 12 + index * 18;
    const values: Record<string, PageScalar> = {
      Class: unitClass,
      Rarity: rarity,
      Cost: cost,
      Cooldown: cooldown,
      Attack: attack,
      AttackInterval: typeof interval === 'number' ? interval : null,
      Health: health,
      Range: range,
      Speed: speed,
      CanHitAir: air,
      'DamageMultipliers.Infantry': infantry,
      'DamageMultipliers.Vehicle': vehicle,
    };
    const row: TableRow = { key, line, cells: {} };
    Object.entries(values).forEach(([field, value], position) => {
      row.cells[field] = { value, editable: true, line: line + position + 1 };
    });
    if (typeof interval === 'string') {
      row.cells.AttackInterval = { value: 1 / 6, editable: false, raw: interval, line: line + 6 };
    }
    if (note) {
      row.cells.Attack.note = note;
    }
    // A unit that leaves a field out, like real data does.
    if (key === 'Radio Operator') {
      delete row.cells['DamageMultipliers.Vehicle'];
    }
    return row;
  });
}

/* ---------- Engine ---------- */

/**
 * `item` finds a page, `change` replaces it in the list (layout edits). Returns a handler that is true when it
 * answered the message.
 */
export function createMockPages(
  emit: (message: SidebarHostMessage) => void,
  mode: MockPagesMode,
  item: (project: string, interfaceId: string) => ProjectInterface | undefined,
  change: (project: string, interfaceId: string, change: (item: ProjectInterface) => ProjectInterface) => void,
) {
  const approval = {
    name: 'Roblox analytics',
    command: 'node analytics.mjs',
    path: 'C:/Users/you/.unify/memory/workflows/roblox/analytics',
    hash: '6f1c2a90d4',
  };
  const rowsByProject = new Map<string, TableRow[]>();
  const runs = new Map<string, number>();
  const timers = new Map<string, number>();
  let approved = mode !== 'approval';

  const rowsOf = (project: string): TableRow[] => {
    const rows = rowsByProject.get(project) ?? unitRows();
    rowsByProject.set(project, rows);
    return rows;
  };
  const sendSources = (project: string, interfaceId: string, sources: PageSourceState[]) => {
    emit({
      type: 'interfaceDataEvent',
      project,
      interfaceId,
      sources,
    });
  };
  const later = (run: () => void, delay = 60) => window.setTimeout(run, delay);

  const open = (project: string, interfaceId: string) => {
    const page = item(project, interfaceId)?.page;
    if (!page) {
      return;
    }
    const defaults = Object.fromEntries(page.filters.map(filter => [filter.id, filter.value]));
    const states = page.sources.map((source): PageSourceState => {
      if (source.type === 'table') {
        return { sourceId: source.id, state: 'idle', rows: rowsOf(project), fetchedAt: Date.now() };
      }
      if (mode === 'nodata') {
        return { sourceId: source.id, state: 'idle' };
      }
      if (mode === 'approval') {
        return { sourceId: source.id, state: 'approval', approval };
      }
      return {
        sourceId: source.id,
        state: mode === 'error' ? 'error' : 'idle',
        data: workflowData(source.id, defaults, 0),
        fetchedAt: Date.now() - 5 * 60_000,
        filters: defaults,
        ...(mode === 'error' ? { error: 'The cookie has expired. Sign in to Roblox again.' } : {}),
      };
    });
    sendSources(project, interfaceId, states);
    for (const block of page.blocks) {
      if (block.type === 'custom') {
        emit({
          type: 'interfaceBlockEvent',
          project,
          interfaceId,
          blockId: block.id,
          html: armyHtml,
        });
      }
    }
  };

  const refresh = (message: Extract<PageMessage, { type: 'interfaceRefresh' }>) => {
    const { project, interfaceId, filters } = message;
    const page = item(project, interfaceId)?.page;
    if (message.approve === approval.hash) {
      approved = true;
    }
    for (const source of page?.sources ?? []) {
      if (message.sources && !message.sources.includes(source.id)) {
        continue;
      }
      if (source.type === 'table') {
        later(() => sendSources(project, interfaceId, [{ sourceId: source.id, state: 'idle', rows: rowsOf(project), fetchedAt: Date.now() }]));
        continue;
      }
      if (!approved) {
        later(() => sendSources(project, interfaceId, [{ sourceId: source.id, state: 'approval', approval }]));
        continue;
      }
      const key = `${project}\n${interfaceId}\n${source.id}`;
      const run = (runs.get(key) ?? 0) + 1;
      runs.set(key, run);
      window.clearTimeout(timers.get(key));
      later(() => sendSources(project, interfaceId, [{ sourceId: source.id, state: 'running', progress: 'Asking Roblox' }]));
      timers.set(key, later(() => {
        sendSources(project, interfaceId, [mode === 'error'
          ? { sourceId: source.id, state: 'error', error: 'The cookie has expired. Sign in to Roblox again.' }
          : { sourceId: source.id, state: 'idle', data: workflowData(source.id, filters, run), fetchedAt: Date.now(), filters }]);
      }, refreshTime + run % 3 * 200));
    }
  };

  const applyEdits = (message: Extract<PageMessage, { type: 'interfaceTableApply' }>) => {
    const { project, interfaceId, sourceId, edits } = message;
    const conflicts: TableConflict[] = [];
    let applied = 0;
    const rows = rowsOf(project).map(row => ({ ...row, cells: { ...row.cells } }));
    for (const edit of edits) {
      const cell = rows.find(row => row.key === edit.row)?.cells[edit.field];
      const moved = edit.row === 'Medic' && edit.field === 'Health' && cell?.value === 120;
      if (moved && cell) {
        // Somebody else changed it: the file now says 135.
        rows.find(row => row.key === edit.row)!.cells[edit.field] = { ...cell, value: 135 };
        conflicts.push({ ...edit, current: 135, reason: 'changed' });
      } else if (!cell) {
        conflicts.push({ ...edit, current: null, reason: 'missing' });
      } else if (!cell.editable) {
        conflicts.push({ ...edit, current: null, reason: 'readonly' });
      } else if (cell.value !== edit.from) {
        conflicts.push({ ...edit, current: cell.value, reason: 'changed' });
      } else {
        rows.find(row => row.key === edit.row)!.cells[edit.field] = { ...cell, value: edit.to };
        applied += 1;
      }
    }
    rowsByProject.set(project, rows);
    sendSources(project, interfaceId, [{ sourceId, state: 'idle', rows, fetchedAt: Date.now() }]);
    emit({
      type: 'interfaceApplyResult',
      project,
      interfaceId,
      sourceId,
      applied,
      conflicts,
    });
  };

  return (raw: { type: string }): boolean => {
    const message = raw as PageMessage;
    switch (message.type) {
      case 'interfaceOpen':
        later(() => open(message.project, message.interfaceId));
        return true;
      case 'interfaceRefresh':
        refresh(message);
        return true;
      case 'interfaceCancel': {
        window.clearTimeout(timers.get(`${message.project}\n${message.interfaceId}\n${message.sourceId}`));
        later(() => sendSources(message.project, message.interfaceId, [{ sourceId: message.sourceId, state: 'idle' }]));
        return true;
      }
      case 'interfaceLayout':
        change(message.project, message.interfaceId, current => current.page
          ? {
            ...current,
            updatedAt: Date.now(),
            page: {
              ...current.page,
              blocks: current.page.blocks.map(block => ({ ...block, layout: message.layouts[block.id] ?? block.layout })),
            },
          }
          : current);
        return true;
      case 'interfaceTableApply':
        later(() => applyEdits(message), 350);
        return true;
      default:
        return false;
    }
  };
}
