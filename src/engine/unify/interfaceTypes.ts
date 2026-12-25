/** Editor declarations and concise agent-facing format help for project interface pages. */
import { EXPRESSION_FUNCTIONS } from './pageExpression';

const expressionHelp = `Expressions are text in their own small language, not JavaScript:
  Names: a source id (overview, cards), filters.<id>, controls.<id>. Per row also its fields, row, index (from 0), value, key, outer (the row around it).
  Operators: + - * / % == != < <= > >= && || ! ?? a ? b : c, list[0], list[-1] (last), 'text' in single quotes.
  Functions: ${EXPRESSION_FUNCTIONS.join(', ')}. The second argument runs once per row, for example sum(cards, Cost * 2) or find(metrics, metric == 'Playtime').
  A field of a list gives that field of every row. Missing data gives nothing, never an error.`;

export function interfaceTypesSource(): string {
  return `/** Data-only: export default { ... } satisfies UnifyInterface. Calls, variables and spreads are not allowed. */
export interface UnifyInterface {
  title: string;
  description?: string;
  /** Generated project-relative value file; required with controls. .luau/.lua/.json/.js/.mjs/.ts/.cjs. */
  file?: string;
  /** Optional toolpack tool, with {{controlId}} ready-literal substitutions. */
  tool?: string;
  arguments?: Record<string, unknown>;
  /** 1-24 controls; optional when blocks exist. */
  controls?: UnifyControl[];
  /** Filters feed workflow inputs: {{range}}, {{range.days}}, {{range.start}}, {{range.end}}, {{range.last}}. */
  filters?: PageFilter[];
  /** Up to 12 sources; table reads a project file, workflow holds outputs. */
  data?: PageSource[];
  /** Up to 40 blocks. If omitted, this remains an ordinary controls list, not a page. */
  blocks?: PageBlock[];
}
interface BaseControl<T extends string, V> {
  id: string; type: T; label: string; value: V; default?: V;
  description?: string; group?: string;
}
/** Durable switch or value. default enables Reset. */
export type UnifyControl =
  | (BaseControl<'slider', number> & { min: number; max: number; step?: number; unit?: string })
  | (BaseControl<'number', number> & { min?: number; max?: number; step?: number; unit?: string })
  | (BaseControl<'dropdown', string> & { options: (string | { value: string; label?: string })[] })
  | BaseControl<'checkbox', boolean>
  | BaseControl<'color', string>
  | BaseControl<'text', string>;
/** 28d means the last 28 complete UTC days; YYYY-MM-DD..YYYY-MM-DD is inclusive. */
export type PageFilter =
  | { id: string; type: 'dateRange'; label: string; options: number[]; value: string }
  | { id: string; type: 'select'; label: string; options: { value: string; label: string }[]; value: string };
/** workflow: refresh manual (default) or open; every is minutes, minimum 5. */
export type PageSource =
  | { id: string; type: 'workflow'; label?: string; workflow: string; inputs?: Record<string, unknown>; refresh?: 'manual' | 'open'; every?: number }
  /** table file (.luau/.lua/.json) is project-relative; path e.g. Cards or Config.Units; empty means root. */
  | { id: string; type: 'table'; label?: string; file: string; path?: string; where?: string; columns?: TableColumn[] };
/** Field columns can be edited; formula columns are computed and cannot be written to the file. */
export type TableColumn =
  | { id: string; field: string; label: string; unit?: string; min?: number; max?: number; step?: number; digits?: number; readOnly?: boolean; group?: string }
  | { id: string; formula: string; label: string; unit?: string; digits?: number; group?: string };
/** 12-column grid: x >= 0, y >= 0, w >= 1, x + w <= 12; h optional for content-height blocks. */
export interface BlockLayout { x: number; y: number; w: number; h?: number }
/** number (default), compact, percent (12.5 displays 12.5%), duration (seconds), date, text. */
export interface BlockFormat {
  format?: 'number' | 'compact' | 'percent' | 'duration' | 'date' | 'text';
  digits?: number; unit?: string; prefix?: string;
}
interface BaseBlock { id: string; title?: string; layout?: BlockLayout }
/** Every unshown control gets an automatic controls block. Example: { id: 'switches', type: 'controls', controls: ['Enabled'] }. */
export interface ControlsBlock extends BaseBlock { type: 'controls'; controls?: string[] }
/** Markdown. Example: { id: 'guide', type: 'text', text: '## How it works' }. */
export interface TextBlock extends BaseBlock { type: 'text'; text: string }
/** Expressions for numbers, percent change, and a tiny trend line. Example: { id: 'today', type: 'stats', items: [{ label: 'Players', value: 'overview.count', format: 'compact' }] }. */
export interface StatsBlock extends BaseBlock {
  type: 'stats'; items: (BlockFormat & { label: string; value: string; delta?: string; goodWhen?: 'up' | 'down'; trend?: string })[];
}
/** line/bar/funnel/scatter. Example: { id: 'value', type: 'chart', chart: 'scatter', rows: 'cards', x: 'Cost', series: [{ label: 'DPS', y: 'Attack / Interval' }], label: 'key', group: 'Class' }. */
export interface ChartBlock extends BaseBlock, BlockFormat {
  type: 'chart'; chart: 'line' | 'bar' | 'funnel' | 'scatter'; rows: string; x: string;
  series: { label: string; y: string }[]; label?: string; group?: string;
  sort?: string; limit?: number; stacked?: boolean; target?: string; xLabel?: string; yLabel?: string;
}
/** Read-only expression columns; bar fills behind a number. Example: { id: 'ranking', type: 'table', rows: 'cards', columns: [{ label: 'Cost', value: 'Cost', bar: true }] }. */
export interface TableBlock extends BaseBlock {
  type: 'table'; rows: string; columns: (BlockFormat & { label: string; value: string; bar?: boolean })[];
  sort?: string; limit?: number;
}
/** Editable table source. Example: { id: 'sheet', type: 'grid', source: 'cards', groupBy: 'Class' }. */
export interface GridBlock extends BaseBlock {
  type: 'grid'; source: string; columns?: string[]; groupBy?: string; nameColumn?: string;
}
/** HTML filename beside this definition, shown in a network-free sandbox. Example: { id: 'map', type: 'custom', file: 'map.html' }. */
export interface CustomBlock extends BaseBlock { type: 'custom'; file: string }
export type PageBlock = ControlsBlock | TextBlock | StatsBlock | ChartBlock | TableBlock | GridBlock | CustomBlock;
/*
${expressionHelp}
*/
`;
}

export const INTERFACE_FORMAT_HELP = `// .unify/interfaces/live-game.ts (data-only TypeScript; no calls, spreads or variables)
import type { UnifyInterface } from "./unify"
export default {
  title: "Live game",
  filters: [{ id: "range", type: "dateRange", label: "Period", options: [7, 28], value: "28d" }],
  data: [{ id: "overview", type: "workflow", workflow: "roblox/analytics", inputs: { report: "overview", days: "{{range.days}}", end_date: "{{range.end}}" }, refresh: "open", every: 60 }],
  blocks: [{ id: "players", type: "chart", chart: "line", rows: "find(overview.data.metrics, metric == 'DailyActiveUsers').daily", x: "row[0]", series: [{ label: "Players", y: "row[1]" }], layout: { x: 0, y: 0, w: 6, h: 7 } }],
} satisfies UnifyInterface

Balance: data: [{ id: "cards", type: "table", file: "src/Cards.luau", path: "Cards", columns: [{ id: "Cost", field: "Cost", label: "Cost", min: 0 }, { id: "dps", formula: "Attack / Interval", label: "DPS", digits: 1 }] }], blocks: [{ id: "sheet", type: "grid", source: "cards" }].
Blocks: controls {controls?: string[]}, text {text: markdown}, stats {items: [{label,value,delta?,trend?,goodWhen?,format?}]}, chart {chart: line|bar|funnel|scatter,rows,x,series:[{label,y}]}, table {rows,columns:[{label,value,bar?}]}, grid {source,columns?,groupBy?}, custom {file: "map.html"}.
${expressionHelp}
Formats: number, compact, percent (12.5 → 12.5%), duration (seconds), date, text; digits, unit, prefix. Layout: {x,y,w,h?}, 12 columns, h optional for content-height blocks.
Filters: select {options:[{value,label}],value} or dateRange {options:[7,28],value:"28d"}; inputs can use {{range}}, {{range.days}}, {{range.start}}, {{range.end}}, {{range.last}}.
Controls-only: provide file (.json/.luau/.lua/.js/.mjs/.ts/.cjs), controls (1-24), title. Pages may omit controls and file; controls without a block get an automatic controls block. Add default for Reset.
Write the data part first with blocks: [], then call read_interfaces: it shows the shape of each source's data and, once there are blocks, which expressions give nothing.`;
