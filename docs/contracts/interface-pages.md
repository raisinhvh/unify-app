# Interface pages contract (owner: main agent)

An interface (`docs/contracts/interfaces.md`) whose file has `blocks` is a **page**: statistics of the live game, a balance
sheet over the game's own data file, or switches next to the numbers they affect. A project can have several, each for
its own job. Old files keep working: controls without `blocks` have no `page` and show as one list, exactly like before.

Types and rules shared by engine and renderer are in `src/engine/unify/interfacePage.ts`. Read it first; this file
explains, that file defines. Change either only through the main agent.

## Examples

Statistics:

```ts
import type { UnifyInterface } from "./unify"

export default {
	title: "Live game",
	description: "Players and the join funnel.",
	filters: [
		{ id: "range", type: "dateRange", label: "Period", options: [7, 14, 28, 90], value: "28d" },
	],
	data: [
		{
			id: "overview",
			type: "workflow",
			workflow: "roblox/analytics",
			inputs: { report: "overview", days: "{{range.days}}", end_date: "{{range.end}}" },
			refresh: "open",
			every: 60,
		},
	],
	blocks: [
		{
			id: "summary",
			type: "stats",
			items: [
				{
					label: "Daily players",
					value: "last(find(overview.data.metrics, metric == 'DailyActiveUsers').daily)[1]",
					trend: "map(find(overview.data.metrics, metric == 'DailyActiveUsers').daily, row[1])",
					format: "compact",
				},
			],
		},
		{
			id: "players",
			type: "chart",
			title: "Daily players",
			chart: "line",
			rows: "find(overview.data.metrics, metric == 'DailyActiveUsers').daily",
			x: "row[0]",
			series: [{ label: "Players", y: "row[1]" }],
			layout: { x: 0, y: 3, w: 6, h: 7 },
		},
	],
} satisfies UnifyInterface
```

Balance:

```ts
import type { UnifyInterface } from "./unify"

export default {
	title: "Unit balance",
	data: [
		{
			id: "cards",
			type: "table",
			file: "src/Shared/CardService/Data/CardData.luau",
			path: "Cards",
			where: "Attack != null",
			columns: [
				{ id: "Class", field: "Class", label: "Class", readOnly: true },
				{ id: "Cost", field: "Cost", label: "Cost", min: 0, step: 5 },
				{ id: "Attack", field: "Attack", label: "Attack", min: 0 },
				{ id: "AttackInterval", field: "AttackInterval", label: "Interval", unit: "s", min: 0.05, step: 0.05 },
				{ id: "Health", field: "Health", label: "Health", min: 1 },
				{ id: "vsInfantry", field: "DamageMultipliers.Infantry", label: "Infantry", group: "Damage" },
				{ id: "dps", formula: "Attack / AttackInterval", label: "DPS", digits: 1 },
				{ id: "hpPerCost", formula: "Health / Cost", label: "HP per cost", digits: 1 },
			],
		},
	],
	blocks: [
		{ id: "sheet", type: "grid", source: "cards", groupBy: "Class" },
		{
			id: "value",
			type: "chart",
			title: "Cost against damage",
			chart: "scatter",
			rows: "cards",
			x: "Cost",
			series: [{ label: "DPS", y: "dps" }],
			label: "key",
			group: "Class",
		},
	],
} satisfies UnifyInterface
```

## Parts

- **Top level**: the keys of a plain interface plus `filters?`, `data?`, `blocks?`. `file` is required only when there are
  controls; `controls` only when there are no `blocks`. `page` is set when the file has `blocks`; `filters` or `data`
  without `blocks` is a warning.
- **Ids** of filters, sources and table columns match `/^[A-Za-z_][A-Za-z0-9_]{0,63}$/`; block ids may also hold `-`. Each
  is unique in its list, and a source is not called `filters` or `controls`.
- **Isolation**: a broken filter, source, block, column, stat item or series is left out and reported with its line and
  `filterId`, `sourceId` or `blockId`; the rest of the page works. An unknown key is a warning. More than `MAX_FILTERS`,
  `MAX_SOURCES` or `MAX_BLOCKS`: the extra ones are errors. A page whose blocks are all broken is an empty page, not fatal.
- **Filters**: `dateRange` or `select`. The file holds the starting value; the user's choice is remembered in Unify, not in
  the file. In `inputs`, `{{id}}` is the value, and a date range has `{{id.days}}`, `{{id.start}}`, `{{id.end}}` (the day after
  the last one) and `{{id.last}}`. A string that is only one placeholder becomes the value itself (a number for `days`).
  `"28d"` means the last 28 complete UTC days. A placeholder no filter has is an error on that source.
- **Data**: `workflow` runs a workflow and holds its outputs; `table` reads a table out of a `.luau`, `.lua` or `.json` file
  of the project. `refresh: "manual"` (default) runs only from Refresh, or when a filter the source uses changes; `"open"`
  also when the page opens with old data; `every` minutes (at least `MIN_REFRESH_MINUTES`, clamped with a warning) while
  the page is visible.
- **Blocks**: `controls`, `text`, `stats`, `chart` (`line`, `bar`, `funnel`, `scatter`), `table`, `grid`, `custom`. If the file has
  controls and no block shows some of them, a controls block (id `controls`, or the next free `controls2`...) with the
  rest is put first. Two blocks may show the same control.

## Expressions

Strings such as `rows`, `y`, `value`, `formula`, `where`: `src/engine/unify/pageExpression.ts`, a parser and evaluator of its
own, never `eval`. The parser of definition files compiles every expression, so a syntax error is an issue at that line.

Names: a source id (a workflow's outputs, a table's rows), `filters.<id>`, `controls.<id>`; per row also the row's fields
and `row`, `index`, `value`, `key`, `outer`. Missing data gives nothing, never an error.

## Formats

`BlockFormat`: `number` (default), `compact`, `percent` (12.5 is 12.5%), `duration` (seconds), `date`, `text`; plus `digits`, `unit`,
`prefix`. Drawn by `page/format.ts` everywhere.

## Layout

12 columns, `PAGE_ROW` and `PAGE_GAP` px. `layout: { x, y, w, h? }` in grid units, compacted upwards. Without `layout` a block goes
after the ones before it at its `DEFAULT_SIZES`, beside the previous one when it fits. Without `h` a controls, text or stats
block is as tall as its content, in whole rows; other blocks use the default height.

Under 720 px of page width: 6 columns (`w <= 4` is half when another half stands beside it, everything else full width). Under 440 px: one column. Moving and resizing
only work in the 12-column form.

A finished drag or resize sends the changed blocks once (`interfaceLayout`). Unify writes their `layout` into the file the way
it writes control values: patch the literal, read back, atomic, start over when the file changed meanwhile.

## Data in the engine (`src/engine/host/interfaceData.ts`)

- `interfaceOpen`: answers with an `interfaceDataEvent` that holds a state for **every** source of the page (idle without data
  when nothing is saved) and one `interfaceBlockEvent` per custom block. Reads the page's table files, then watches them
  and the block files (a 2 s stat poll) and posts new rows or html on change. It never runs a workflow. A page
  whose file changed (new source, other table file) is picked up without opening it again.
- `interfaceRefresh { sources?, filters, approve? }`: runs those sources, all when absent; a table source is read again. Always
  answers with a new state for each, also when nothing changed. Filter values go through `filterValues`. The same source
  with the same inputs already running: joins that run. Other inputs: cancels it and starts over. A cancelled run
  never saves its result, and its source goes back to idle with the old data.
- **Trust**: a workflow whose hash is not trusted gives state `approval` with `{ name, command, path, hash }`. A refresh
  whose `approve` equals the hash found on disk now trusts it and runs; any other hash asks again.
- Results are saved per project, interface and source in Unify's storage, with `filters` (`usedFilterValues`) and
  `fetchedAt`. Larger than `MAX_SOURCE_BYTES`: an error. Every error keeps the old data. Runs are recorded like other workflow
  runs, `startedBy: 'You'`, without a chat.
- `interfaceTableApply`: reads the file fresh. An edit whose cell no longer equals `from` is a conflict (`changed`, `missing`,
  `readonly`) and is not written; the others are written in one atomic write once `patchTable` verified them. Posts the
  new rows (`interfaceDataEvent`), then always `interfaceApplyResult`.
- Table files must be inside the project after resolving links. Custom files are plain names directly inside
  `.unify/interfaces/`, `.html` only, at most 512 KB.
- There is no close message: several windows and panes can show one page. A page stays watched until its definition is
  gone, the app closes, or 12 other pages were used after it.
- `read_interfaces` shows agents each source's state and the shape of its data (`src/engine/unify/dataOutline.ts`), never the data.

## Table files (`src/engine/unify/tableSource.ts`, pure)

```ts
/** Throws an Error with a readable message ("There is no table called Cards."). */
export function parseTable(source: string, type: 'luau' | 'json', path: string): TableRow[];
export interface CellWrite { row: string; field: string; value: PageScalar }
/** New source with only those literals replaced. Throws when a cell is missing or read-only, or the result does not read back. */
export function patchTable(source: string, type: 'luau' | 'json', path: string, writes: readonly CellWrite[]): string;
```

- Luau has its own lexer (comments, long strings, `1_000`, hex, exponent). `path` is `Name` (`local Name = {`, `Name = {`, a typed local
  `local Name: { [string]: Card } = {`, and through one wrapping call such as `table.freeze({ ... })`), `A.B` (`A.B = {`, or a key
  inside `A`), or empty (the returned table, also for `return Name`). Rows are `Key = {`, `["Key"] = {` or list entries (key = 1-based index).
- A cell is a plain field. A number, string or boolean literal is editable, a leading minus included; anything else is
  read-only with its `raw` text (and its value, when that is plain arithmetic on numbers: `1 / 6`). Nested tables become dotted fields (`Splash.Radius`); a list of plain values is one
  read-only cell. A field name that itself holds a dot is read-only. The comment behind a value on the same line is
  its `note`.
- A write changes only the literal's own characters; quote style and everything around it stays. Numbers as `String(n)`.
- An editable cell takes only its own type.

## Custom blocks

One HTML file with inline CSS and JS next to the definition file, shown in `<iframe sandbox="allow-scripts">` from the static
`block-frame.html` with a strict CSP: no network, no access to Unify, the project or the disk. Inside:

```js
unify.onData(({ sources, filters, controls, theme }) => { ... })   // now and on every change; tables are lists of rows
unify.setControl("Enabled", true)
unify.editCell("cards", "Tanker", "Attack", 200)                   // a pending edit, like typing in the grid
unify.refresh()
```

Iframes inside a block are removed, fonts of the app do not load there, and `unify.refresh()` without a recent click or key
runs at most once a minute. The policy in `index.html` must keep frames to 'self' (now through `default-src`): it keeps a block from navigating away with data.

`theme` holds the app's colours and font by CSS variable name (`--text`, `--text2`, `--text3`, `--surface`, `--border`, `--accent`, `--chart-1`
to `--chart-6`, `--font-ui`); they are also set on `:root`.

## Messages

Doc comments in `view.ts`. Renderer to engine, all with `project` and `interfaceId`: `interfaceOpen`, `interfaceRefresh { sources?, filters,
approve? }`, `interfaceCancel { sourceId }`, `interfaceLayout { layouts }`, `interfaceTableApply { sourceId, edits }`. Engine to renderer:
`interfaceDataEvent { sources }` (only the changed sources; `data`, `rows`, `fetchedAt`, `filters` left out mean "as before"),
`interfaceBlockEvent { blockId, html?, error? }`, `interfaceApplyResult { sourceId, applied, conflicts, error? }`. Not sent to the companion.

## Renderer

- Pane kind `'interfaces'`. Several may be open; opening it again focuses the existing one unless the user chose "Open
  beside". `PaneInstance.interfaceId?` (persisted) is the open page; without it the pane shows the list. The same view
  is a full-width screen (route `interfaces`).
- **List**: one row per interface, sorted by title: title, description, what is in it ("3 switches", "2 charts, 1 table"),
  problems, when its data was updated. Click opens it.
- **Page header**: back to the list, title (a menu of the project's other pages), "Updated 5 min ago" and Refresh (only with
  workflow data), more menu (Open beside, Open full width, Open file, Reset controls, Delete with the confirmation of
  `interfaces.md`). Under it the filters row, then the notices.
- **Controls-only interface**: the same header, the controls list as before, and the definition and value file as a caption.
- An issue with `blockId` shows at its block (or at the top when the block was left out), with `controlId` under its control,
  the rest at the top. Clicking opens the file at that line.
- `src/renderer/screens/interfaces/page/model.ts` (`createPageModel`) is the only thing blocks talk to; `store.ts` is behind it.
- `page/PageView.tsx` draws the header, filters, notices, the grid, and each block's frame and title. `page/blocks/*.tsx`: one component
  per block type, `(props: BlockProps<...>)` from `page/blocks/types.ts`. A block fills the box it gets and draws no frame and
  no title.
- A block shows its own empty and loading state with `BlockNotice` (`page/BlockNotice.tsx`): no data yet, waiting for approval, an
  expression error. Old data stays on screen while a source runs.
