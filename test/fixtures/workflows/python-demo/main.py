"""Demo workflow: exercises most card elements. Runtime: Python 3.8+, stdlib only."""

import os
import time

import unify_workflow as wf

PNG = bytes([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 252, 207, 192, 80,
    15, 0, 4, 133, 1, 128, 132, 169, 140, 33, 0, 0, 0, 0, 73,
    69, 78, 68, 174, 66, 96, 130,
])

args = wf.inputs()
title = str(args.get("title", "Python demo"))
frame_count = max(1, min(int(args.get("frames", 3)), 3))
output_dir = wf.run_dir()
os.makedirs(output_dir, exist_ok=True)


def write_png(name):
    path = os.path.join(output_dir, name)
    with open(path, "wb") as handle:
        handle.write(PNG)
    return path


before = write_png("before.png")
after = write_png("after.png")
frames = [write_png("frame-%d.png" % (index + 1)) for index in range(frame_count)]

wf.text("text", title + ": building a tiny contact sheet.")
wf.hide_log()

steps = wf.Steps("steps", ["Prepare", "Render", "Finish"])
sub = steps.sub(1, ["Encode", "Composite"])
steps.start(0)
time.sleep(0.1)
steps.done(0, "0.1 s")
steps.start(1)
sub.start(0)
time.sleep(0.05)
sub.done(0, "png")
sub.start(1)
sub.fail(1, "demo failure")
steps.fail(1, "1 of 2 failed")
steps.start(2)
steps.skip(2)

bar = wf.Progress("progress", "Rendering frames", frame_count)
for index in range(1, frame_count + 1):
    bar.update(index, rate="20/s", eta="%.2fs" % ((frame_count - index) * 0.05))
    time.sleep(0.05)

stages = wf.Progress("stages", "Pipeline", ["Load", "Render", "Save"])
for index in range(3):
    stages.stage(index)
    time.sleep(0.05)

items = wf.Items("items", ["alpha", "beta", "gamma"])
items.start("alpha")
items.progress("alpha", 0.6)
items.done("alpha", "0.2 s")
items.start("beta")
time.sleep(0.05)
items.fail("beta", "exploded")
items.start("gamma")
items.progress("gamma", 0.4)

chart = wf.Chart("chart", "Throughput", ["in", "out"], unit="MB/s", target=10)
for index in range(5):
    chart.add("in", index * 2)
    chart.add("out", index + 1)
    time.sleep(0.02)

wf.preview("preview", frames[0], "Frame 1", "512 x 512", True, "Live")
wf.gallery("gallery", frames, ["Frame %d" % (index + 1) for index in range(len(frames))])
wf.candidates("candidates", [
    {"src": frames[0], "score": "0.92", "state": "best"},
    {"src": frames[-1], "score": "0.71", "state": "candidate"},
], "Picks")
wf.compare("compare", before, after, "slider", "Before", "After", "Placeholder pair")
wf.stats("stats", [
    {"label": "Frames", "value": str(frame_count), "delta": "+0", "tone": "neutral", "trend": [1, 2, 3]},
    {"label": "Failed", "value": "1", "delta": "+1", "tone": "error"},
])
wf.notice("notice", "waiting", "Demo cooldown", int(time.time() * 1000) + 5000)
wf.table("table", ["Name", "State", "Time"], [
    ["alpha", {"text": "done", "state": "done"}, "0.2 s"],
    ["beta", {"text": "failed", "state": "failed"}, "0.1 s"],
])
wf.properties("properties", [{"key": "Runtime", "value": "python", "copy": True},
                             {"key": "Frames", "value": str(frame_count)}])
wf.code("code", "print('demo')\n# second line", "demo.py", "python")
wf.files("files", [before, after])
wf.row("row", {"type": "text", "text": "Left cell"}, {"type": "properties", "items": [{"key": "k", "value": "v"}]})
wf.set("scratch", {"type": "text", "text": "temporary"})
wf.remove("scratch")

wf.result(True, "%s: %d frame(s) written" % (title, frame_count),
          {"frames": frame_count, "output": after})
