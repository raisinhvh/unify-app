# node-demo

Small demo workflow for the Node helpers (`unify-workflow.js`). It writes three
placeholder PNGs into the run folder and sends every card element: text, steps with
sub-steps, progress, a segmented bar, items, chart, preview, gallery, candidates,
compare, stats, notice, table, properties, code, files and a row.

Run it from the Workflows screen, or from an agent with
`run_workflow { path: "test/fixtures/workflows/node-demo" }`.

Inputs: `title` (string, default "Node demo") and `frames` (integer, 1-3, default 3).
The whole run takes well under two seconds. Outputs stay in `run_dir()`.
