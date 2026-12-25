# Project interfaces contract (owner: main agent)

An **interface** is a durable page that belongs to a **project**, not to a chat. The simplest one is a list of
controls: test-mode switches, debug overlays, feature flags. One with `blocks` also shows statistics and edits the game's
data files; everything about those is in `docs/contracts/interface-pages.md`. It is a **data-only TypeScript file** that agents
create and change with their normal file tools (search a line, edit it, edit several lines at once). The user changes
values from the project's **Interfaces pane**; Unify writes the new value into that same file and regenerates a value
file that the running code reads.

Compare live tuning panels (`docs/contracts/tuning.md`): those are temporary, belong to one chat, are made with
`add_tuning_panel`, and end with Keep. Use tuning to find a value by feel, interfaces for a switch that stays.

Engine and renderer build against this file; change it only through the main agent.

## The definition file

`<project>/.unify/interfaces/<interfaceId>.ts`, where `interfaceId` matches `/^[a-z0-9][a-z0-9-]{0,63}$/`. Other
names in that folder are ignored (except `unify.d.ts`, see below). Renaming the file renames the interface.

```ts
// Data test mode: read by TestMode.luau through TestModeSettings.luau
import type { UnifyInterface } from "./unify"

export default {
	title: "Data test mode",
	description: "Studio only. Applies from the next playtest.",
	file: "src/Shared/DataService/Data/TestModeSettings.luau",
	controls: [
		{
			id: "Enabled",
			type: "checkbox",
			label: "Test mode",
			value: true,
			default: true,
		},
		{
			id: "Selected",
			type: "dropdown",
			label: "Layout",
			options: ["Unlimited", "Rich"],
			value: "Unlimited",
			default: "Unlimited",
		},
	],
} satisfies UnifyInterface
```

- Top level: `title` (required), `description?`, `file` (the value file, relative to the project, forward
  slashes; extension picks the format, see below; required when there are controls), `tool?` + `arguments?` (optional live apply, same rules as tuning:
  `{{id}}` is a ready literal, strings already quoted), `controls` (1-24; may be
  left out when there are `blocks`), and for pages `filters?`, `data?`, `blocks?`.
- A control is a tuning control (`TuningControl` rules in `src/engine/unify/tuning.ts`: `id`, `type`, `label`,
  `value`, `description?`, `group?`, `min/max/step/unit` for slider/number, `options` for dropdown: strings or
  `{ value, label? }`), plus `default?`: what Reset goes back to. Without `default`, Reset leaves that control alone.
- **Never executed.** Unify parses the file with the TypeScript parser. Allowed: comments, `import type`, one
  `export default <object literal>` optionally followed by `satisfies X` / `as X` / `as const`; values are string,
  number (incl. negative), boolean, template literals without `${}`, arrays and objects of those. Keys may be
  identifiers or strings. Trailing commas fine. Anything else (variables, calls, spreads, computed keys, other
  statements) is an issue at that node, never run.

### `unify.d.ts`

Whenever Unify reads or watches a project's `.unify/interfaces/` folder and it exists, it makes sure
`.unify/interfaces/unify.d.ts` exists with the current types (rewrite only when the content differs). It exports
`UnifyInterface`, `UnifyControl` and the page types with doc comments (the full reference of every block), so editors and `tsc` autocomplete and type-check the files.
Unify never creates the folder on its own.

## Durability (the core rule: one small mistake never ruins an interface)

Parsing is per piece, so damage stays local:

1. **Per-control isolation.** Each control is validated on its own. A broken control (unknown type, missing id,
   duplicate id, slider without min/max, non-literal value, ...) is left out of `controls` and reported as an
   `error` issue with its line and `controlId` (when it has a readable id). Every other control keeps working.
2. **Bad values are repaired, not fatal.** If a control's definition is fine but its `value` isn't valid (out of
   range, not one of the options, wrong type), the control uses the nearest valid value (clamp to min/max and step;
   else `default`; else the first option / `false` / `""` / min) and gets a `warning`. The file is not rewritten for
   this; the repaired value is what goes into the value file. Same for an invalid `default` (dropped, warning).
3. **Unknown keys** are a `warning` and ignored. More than 24 controls: the extra ones are errors.
4. **Fatal problems** (syntax so broken there is no default-export object literal, missing/invalid `title`, controls
   without a valid `file`, unsupported value-file extension, no `controls` and no `blocks`): the interface becomes `stale`. The pane shows the **last good version**
   read-only with the issues, and the **value file is left untouched**. TypeScript's parser recovers from most syntax
   errors, so a typo inside one control usually only breaks that control (rule 1), not the whole file.
5. **The value file never loses a key.** It holds every usable control's value, plus, for each broken control, the
   value it had in the last good version (so code reading `Settings.Enabled` keeps working while the agent fixes it).
   Keys of controls that were removed from the file on purpose (no longer present at all, not broken) are dropped.
6. **Last good version** is kept per interface in memory and persisted in Unify's own storage (not the project), so a
   file that is broken when Unify starts still shows its last good controls.
7. **All writes are atomic** (temp file + rename), for both the definition and the value file. The value file is
   rewritten only when its rendered content changes.

### Value writes from the pane

When the user changes a control, Unify:
1. Reads the file fresh and parses it.
2. Replaces only the text of that control's `value:` literal (keeps everything else byte for byte, including
   comments, quotes style elsewhere and CRLF/LF). If the control has no `value` key, inserts `value: <literal>,` as a
   new line after its `id` line with the same indentation.
3. Re-parses the result and checks the control now reads back as the new value; otherwise the write is abandoned and
   the control gets an error issue (never writes a corrupted file).
4. Writes atomically, but first checks the file content still matches what it read in step 1; if not, it starts over
   from step 1 (up to 3 tries), so it never overwrites an agent's newer edit.
5. Writes the value file and queues the live apply (if `tool`).

Literals: strings as JSON double-quoted strings, numbers as written by `String(n)`, booleans `true`/`false`.

Reset writes every control with a `default` back to it (one file write). Delete removes the definition file; the value
file stays (code may still require it).

## Watching

- The engine watches `<project>/.unify/interfaces/` for every project the renderer asked about (`interfacesWatch`)
  and every project with a loaded chat, using `fs.watch` with a short debounce (~150 ms) and a poll fallback. A change
  re-parses that file, updates the last good version when usable, rewrites the value file when needed, posts
  `interfacesEvent`, and queues the live apply when values changed.
- If the folder doesn't exist yet, watch the parent so creating it is noticed.

## Agent feedback (how an agent learns it broke something)

1. When an agent's file-edit tool call (any edit tool Unify recognises, `isEditTool`/`editTargets`) touches a file
   under `.unify/interfaces/`, Unify remembers which chat (or subagent) made it.
2. After the watcher re-parses that file, if it has `error` issues (or became stale), or had them before and is now
   clean, Unify queues a short note for that agent:
   `Unify: .unify/interfaces/data-test-mode.ts has 1 error: line 14: "Huge" is not one of Layout's options. The rest
   of the interface still works.` / `Unify: .unify/interfaces/data-test-mode.ts is valid again.` Warnings are
   included only together with errors. One note per file per check; a newer note for the same file replaces an
   unsent one.
3. Delivery: appended to that agent's next Unify MCP tool result (the same path agent mail uses, in
   `delegate/messaging.ts`), and if still unsent when its next turn starts, at the start of that prompt.
4. Backup: `read_interfaces` lists issues for every interface.

## Agent tools

`set_interface` and `delete_interface` are removed (agents edit and delete the files). One tool remains:

### `read_interfaces { interface_id?, format? }`
Description: "List the project's interfaces (.unify/interfaces/<id>.ts files the user opens in Unify: switches,
statistics dashboards, balance sheets) with their values and any problems, including blocks that get nothing from
their data. Call it after creating or editing an interface file to check it. format: true returns the file format with
every block type and examples; so does a project with no interfaces."
Returns JSON text `[{ interfaceId, title, definitionFile, valueFile?, values, issues, stale?, sources?, problems? }]`
(paths relative to the project; `sources: [{ id, state, updated?, error? }]`; `problems` from `checkPage` with the saved
data, freshly read table files and the starting filter values), and, when there are no interfaces or none match, the format help: the example above plus 6-8 lines of
rules. Unknown id → isError (with the format help).

## Agent context

Every chat's agent instructions (where `chatStorageInstructions` is added) include one short line:
`The project's interfaces (switches, statistics dashboards, balance sheets the user opens in Unify) live in
.unify/interfaces/<id>.ts (data-only TS; read_interfaces { format: true } shows the format). Edit those files to add or
change them; use add_tuning_panel only for temporary feel-tuning.`
When the project has interfaces, append: `Current: <title> (<valueFile>): <id>=<value>, ...; ...`, the whole line
under ~600 characters (truncate with "…"). An interface without controls is listed by title only.

## Value file formats (shared with tuning panels: `src/engine/unify/valueFiles.ts`)

| Extension | Content |
| --- | --- |
| `.json` | `{ "<id>": value, ... }` (2-space indent, trailing newline) |
| `.luau`, `.lua` | `-- Generated by Unify ("<title>"). Change it from Unify, not by hand.` then `return {` one `\t<id> = <literal>,` per control `}` |
| `.js`, `.mjs`, `.ts` | `// Generated by Unify ...` then `export default { ...JSON... };` |
| `.cjs` | `// Generated by Unify ...` then `module.exports = { ...JSON... };` |

A Luau value file is a normal ModuleScript source, so Script Sync and Rojo both carry it into Studio and code reads it
with `require(...)`. This is the recommended wiring for Roblox. The value file must not be the definition file and
must be inside the project.

## Types (`src/engine/sidebar/view.ts`, re-exported by `src/renderer/protocol.ts`)

`ProjectInterface` and `InterfaceIssue` (see view.ts for the doc comments): `interfaceId`, `project`,
`definitionFile`, `title`, `description?`, `controls` (usable ones; `value` = current, `initial` = `default` ??
`value`), `page?`, `apply` (`file` is `''` without controls), `applyState?`, `issues`, `stale?`, `problem?`, `updatedAt`.

## Engine module split

- `src/engine/unify/interfaceSource.ts` (pure, no fs): parsing and patching.
  ```ts
  export interface ParsedControl { control: TuningControl; hasDefault: boolean; line: number }
  export interface ParsedInterface {
    title?: string; description?: string; file?: string; tool?: string; arguments?: Record<string, unknown>;
    controls: ParsedControl[];          // usable controls, file order, values already repaired
    page?: InterfacePage;               // set when the file has a `blocks` list
    brokenControlIds: string[];         // ids of controls that are present but broken
    issues: InterfaceIssue[];           // sorted by line
    fatal: boolean;                     // see Durability rule 4
  }
  export function parseInterfaceSource(source: string): ParsedInterface;
  /** New source with that control's value replaced (or inserted). Throws if the control can't be found or the result doesn't read back. */
  export function patchInterfaceValues(source: string, values: Record<string, TuningValue>): string;
  /** New source with those blocks' `layout` replaced or inserted. Same guarantees as patchInterfaceValues. */
  export function patchInterfaceLayout(source: string, layouts: Record<string, BlockLayout>): string;
  export function interfaceTypesSource(): string;   // content of unify.d.ts
  export const INTERFACE_FORMAT_HELP: string;       // example + rules, for read_interfaces
  ```
  Loads `typescript` lazily (`createRequire`) the first time it parses; `typescript` is a runtime dependency and an
  esbuild external of the engine bundle.
- `src/engine/host/interfaces.ts`: watching, last good versions, value-file writes, pane messages, live apply,
  agent notes, `read_interfaces`, the context line, `interfaceLayout`. Exports `atomicWrite`.
- `src/engine/host/interfaceData.ts`, `src/engine/unify/{interfacePage,pageExpression,pageScope,tableSource}.ts`: pages.

## Messages (pages: see interface-pages.md)

Renderer → engine: `interfacesWatch { project }`, `interfaceChange { project, interfaceId, values }` (ignored for
stale interfaces and unknown controls), `interfaceAction { project, interfaceId, action: 'reset' | 'delete' }`. Opening the file uses the existing
`openFile { path: definitionFile, line? }` message.

Engine → renderer: `interfacesEvent { project, interfaces: ProjectInterface[] }`, the full list for a project sorted by
title. Sent for `interfacesWatch`, after any watched change, and after user changes (throttled to one per ~100 ms per
project; applyState changes post at once).

Tool applies: one `LatestWinsApplier` per interface, `packCall` on the chat that last edited the file (or any loaded
chat of that project; if none, `applyState.error = 'Open a chat in this project to apply live.'`, value file still
written).

Companion: not on the phone in this version.

## Renderer

- The pane, its list and the page header: `interface-pages.md`, "Renderer". A controls-only interface shows as below.
- Header: "Interfaces" + `ProjectSwitch`.
- The open interface: title, description, controls (shared `TuningControlInput`), Reset (disabled when no
  control with a default differs from it), overflow menu with Open file and Delete (confirm: "Delete this interface?
  Its value file stays in the project."). Footer caption: the definition file and the value file, relative.
- Issues: errors and warnings listed on the card (`line N: message`); an issue with `controlId` of a usable control
  shows under that control instead. Clicking an issue opens the file at that line (`openFile`).
- `stale`: controls disabled, a one-line notice "The file has errors; showing the last working version." above them.
- `problem` with no controls: the problem text and the issues.
- Empty state: "No interfaces yet. Ask an agent to make one, for example a test mode switch, game statistics or a balance sheet."
