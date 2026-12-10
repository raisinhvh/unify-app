# Live tuning panels contract (owner: main agent)

An agent inserts a panel of controls (sliders, number fields, dropdowns, checkboxes, colours, text) into the chat.
The user drags them while the running thing (Studio, a UI preview, a dev server) updates live, then presses **Keep**
and the final values go back to the agent, which writes them into the source. Engine and renderer build against this
file; change it only through the main agent.

Types live in `src/engine/sidebar/view.ts` (`TuningValue`, `TuningOption`, `TuningControl`, `TuningApply`,
`TuningPanel`) and are re-exported by `src/renderer/protocol.ts`.

## Agent tools (main chats and subagents)

### `add_tuning_panel` (returns at once; never waits for the user)
```ts
{
  title: string;
  description?: string;                 // one line shown under the title
  controls: Array<{                     // 1-24
    id: string;                         // /^[A-Za-z_][A-Za-z0-9_]*$/, unique
    label: string;
    type: 'slider' | 'number' | 'dropdown' | 'checkbox' | 'color' | 'text';
    value: number | boolean | string;   // the value in the source right now
    min?: number; max?: number; step?: number; unit?: string;   // slider needs min < max; step defaults to (max-min)/100
    options?: Array<string | { value: string; label?: string }>; // dropdown, 2-50; value must be one of them
    description?: string;
    group?: string;
  }>;
  file?: string;                        // where the values go; relative to the working copy. Default below.
                                        // Format follows the extension (.json, .luau/.lua, .js/.mjs/.ts, .cjs):
                                        // see "Value file formats" in docs/contracts/interfaces.md.
  tool?: string;                        // toolpack tool to call on every change, e.g. "roblox_execute"
  arguments?: Record<string, unknown>;  // its arguments with {{id}} / {{values}} placeholders
  replaces?: string;                    // panel id in this chat that this panel supersedes
}
```

`replaces`: the old panel (same chat, status `live`) becomes status `replaced`: read-only, values untouched, its
applier stops, no prompt is sent. Unknown or other-chat id → isError, nothing created.

When `tool` is set, the engine applies once with the initial values before returning and reports the outcome in the
result. If that apply fails the panel still exists, but the result is `isError: true` with the tool's error and the
reminder that `{{id}}` inserts a ready literal (strings already quoted, never wrap them in quotes), and that a fixed
panel should pass `replaces`.
Validation errors return `isError` with a message naming the bad control. Colours are normalised to lowercase
`#rrggbb`; numbers are clamped to min/max and snapped to step.

Result text: panel id, the absolute JSON file path, and one line telling the agent how to wire it, e.g.
`Panel tuning-3f2a is live. Values: C:\...\tuning\tuning-3f2a.json ({"speed":12,...}). Changes are written there
(and sent to roblox_execute). When the user presses Keep you get the final values as a new message.`

### `read_tuning_panel { panel_id }`
Returns `{ status, values }` as JSON text. Unknown id → isError.

## Engine behaviour
- Default file: `<chat folder>/tuning/<panelId>.json` (the chat's working-files folder, same place screenshots go).
  The file is written (temp file + rename) when the panel is created and on every change, in the format its
  extension selects (`src/engine/unify/valueFiles.ts`).
- Status `replaced` (set through `replaces`) is an end state like kept/discarded: changes and actions are ignored.
- `tool` must be a toolpack tool the agent could call itself (same `packCall` permission path). Placeholders are
  substituted in every string of `arguments`, recursively:
  - `{{id}}` → the control's literal: numbers as written (`12.5`), booleans `true`/`false`, strings and colours
    JSON-quoted (`"#ff8800"`), which is a valid string literal in Luau, JS and Python.
  - `{{values}}` → the JSON object of all values.
  - A string that is exactly `"{{id}}"` or `"{{values}}"` is replaced by the raw value/object (not text).
- Tool calls are serial with latest-wins: while one call runs, newer changes overwrite a single pending slot, which
  runs when the call ends. `applyState` goes `applying` → `idle` (with `appliedAt`) or `error` (with the tool's error
  text, shortened to 300 chars). Each state change posts a `tuningEvent`.
- `tuningEvent` posts for the user's own edits are throttled to one per ~100 ms per panel (the renderer already shows
  its local value optimistically); state changes (status, applyState) post at once.
- `tuningAction`:
  - `reset`: every control back to `initial`, applied like a change.
  - `discard`: reset, then status `discarded`.
  - `keep`: status `kept`, then queue a prompt to the panel's chat (`sendPrompt` in queue mode, like a user message):
    `Tuning panel "<title>" (<panelId>) kept. Final values: <JSON>. Write them back into the source where they came
    from, and remove any live-tuning hook you added for this panel.` Only changed controls are listed under
    `changed`; if nothing changed, the prompt says so and asks for no edits.
- Changes for a panel that is not `live` are ignored.
- Panels persist with the timeline (`tuning:<panelId>` item). After an app restart the engine rebuilds its panel map
  from persisted timelines on first use, so a reloaded live panel keeps working. Panels belong to one chat; a deleted
  chat drops its panels.
- Subagent panels go to the parent chat's timeline; Keep sends the prompt to the parent chat's agent.

## Renderer
- `Timeline` dispatches `kind: 'tuning'` to `screens/chats/TuningPanelCard.tsx`.
- While dragging, the card updates locally at once and posts `tuningChange` at most every ~60 ms, plus one final
  post on release. Incoming `tuningEvent` values do not overwrite a control the user is currently dragging/typing in.
- Buttons: Keep (primary), Reset, Discard. Kept/discarded/replaced panels show read-only with their final values
  and a short status line (replaced: "Replaced by a newer panel."). `applyState.error` shows inline under the title.
- Companion: `tuningEvent` is a per-chat cached type; `tuningChange` and `tuningAction` are allowed phone posts.
