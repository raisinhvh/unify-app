-- Demo workflow: exercises most card elements. Runtime: Luau via `lune run`.

local fs = require("@lune/fs")
local process = require("@lune/process")
local wf = require(process.env.UNIFY_WORKFLOW_HELPERS .. "/unify_workflow")

local PNG = string.char(
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 252, 207, 192, 80,
    15, 0, 4, 133, 1, 128, 132, 169, 140, 33, 0, 0, 0, 0, 73,
    69, 78, 68, 174, 66, 96, 130
)

local args = wf.inputs()
local title = tostring(args.title or "Luau demo")
local frameCount = math.max(1, math.min(tonumber(args.frames) or 3, 3))
local outputDir = wf.run_dir()

local function writePng(name)
    local file = outputDir .. "/" .. name
    fs.writeFile(file, PNG)
    return file
end

local before = writePng("before.png")
local after = writePng("after.png")
local frames = {}
for index = 1, frameCount do
    table.insert(frames, writePng("frame-" .. index .. ".png"))
end

wf.text("text", title .. ": building a tiny contact sheet.")
wf.hide_log()

local steps = wf.Steps("steps", { "Prepare", "Render", "Finish" })
local sub = steps.sub(2, { "Encode", "Composite" })
steps.start(1)
task.wait(0.1)
steps.done(1, "0.1 s")
steps.start(2)
sub.start(1)
task.wait(0.05)
sub.done(1, "png")
sub.start(2)
sub.fail(2, "demo failure")
steps.fail(2, "1 of 2 failed")
steps.start(3)
steps.skip(3)

local bar = wf.Progress("progress", "Rendering frames", frameCount)
for index = 1, frameCount do
    bar.update(index, "20/s", string.format("%.2fs", (frameCount - index) * 0.05))
    task.wait(0.05)
end

local stages = wf.Progress("stages", "Pipeline", { "Load", "Render", "Save" })
for index = 0, 2 do
    stages.stage(index)
    task.wait(0.05)
end

local items = wf.Items("items", { "alpha", "beta", "gamma" })
items.start("alpha")
items.progress("alpha", 0.6)
items.done("alpha", "0.2 s")
items.start("beta")
task.wait(0.05)
items.fail("beta", "exploded")
items.start("gamma")
items.progress("gamma", 0.4)

local chart = wf.Chart("chart", "Throughput", { "in", "out" }, "MB/s", 10)
for index = 0, 4 do
    chart.add("in", index * 2)
    chart.add("out", index + 1)
    task.wait(0.02)
end

wf.preview("preview", frames[1], "Frame 1", "512 x 512", true, "Live")
wf.gallery("gallery", frames, { "Frame 1", "Frame 2", "Frame 3" })
wf.candidates("candidates", {
    { src = frames[1], score = "0.92", state = "best" },
    { src = frames[frameCount], score = "0.71", state = "candidate" },
}, "Picks")
wf.compare("compare", before, after, "slider", "Before", "After", "Placeholder pair")
wf.stats("stats", {
    { label = "Frames", value = tostring(frameCount), delta = "+0", tone = "neutral", trend = { 1, 2, 3 } },
    { label = "Failed", value = "1", delta = "+1", tone = "error" },
})
wf.notice("notice", "waiting", "Demo cooldown", os.time() * 1000 + 5000)
wf.table("table", { "Name", "State", "Time" }, {
    { "alpha", { text = "done", state = "done" }, "0.2 s" },
    { "beta", { text = "failed", state = "failed" }, "0.1 s" },
})
wf.properties("properties", {
    { key = "Runtime", value = "luau", copy = true },
    { key = "Frames", value = tostring(frameCount) },
})
wf.code("code", "print('demo')\n-- second line", "demo.luau", "luau")
wf.files("files", { before, after })
wf.row("row", { type = "text", text = "Left cell" }, { type = "properties", items = { { key = "k", value = "v" } } })
wf.set("scratch", { type = "text", text = "temporary" })
wf.remove("scratch")

wf.result(true, title .. ": " .. frameCount .. " frame(s) written", { frames = frameCount, output = after })
