#!/usr/bin/env bash
# Demo workflow: exercises workflow card elements. Runtime: bash (Git Bash on Windows).

set -euo pipefail

source "$UNIFY_WORKFLOW_HELPERS/unify-workflow.sh"

PNG='\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\x0d\x49\x44\x41\x54\x78\xda\x63\xfc\xcf\xc0\x50\x0f\x00\x04\x85\x01\x80\x84\xa9\x8c\x21\x00\x00\x00\x00\x49\x45\x4e\x44\xae\x42\x60\x82'

run=$(run_dir)
mkdir -p "$run"

write_png() {
    printf "$PNG" > "$1"
}

json() {
    _unify_json_string "$1"
}

raw=$(inputs)
title='Bash demo'
frame_count=3
if command -v python >/dev/null 2>&1; then
    title=$(printf '%s' "$raw" | python -c 'import json, sys; print(json.load(sys.stdin).get("title", "Bash demo"))')
    frame_count=$(printf '%s' "$raw" | python -c 'import json, sys; print(json.load(sys.stdin).get("frames", 3))')
elif command -v node >/dev/null 2>&1; then
    title=$(printf '%s' "$raw" | node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(String(d.title || "Bash demo"));')
    frame_count=$(printf '%s' "$raw" | node -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); process.stdout.write(String(d.frames || 3));')
fi
case "$frame_count" in
    1|2|3) ;;
    *) frame_count=3 ;;
esac

before="$run/before.png"
after="$run/after.png"
write_png "$before"
write_png "$after"

frame_parts=()
for index in $(seq 1 "$frame_count"); do
    path="$run/frame-$index.png"
    write_png "$path"
    frame_parts+=("{\"src\":$(json "$path"),\"caption\":\"Frame $index\"}")
done
frames_json=$(IFS=,; printf '%s' "${frame_parts[*]}")

before_json=$(json "$before")
after_json=$(json "$after")

text text "$title: building a tiny contact sheet."

step steps "Prepare" active
sleep 0.1
step steps "Prepare" done "0.1 s"
step steps "Render" active
sleep 0.05
step steps "Render" failed "demo"
step steps "Finish" skipped

set steps-sub "{\"type\":\"steps\",\"items\":[{\"label\":\"Encode\",\"state\":\"done\",\"detail\":\"png\"},{\"label\":\"Composite\",\"state\":\"failed\"}]}"

for index in $(seq 1 "$frame_count"); do
    progress progress "Rendering frames" "$index" "$frame_count" "20/s" "0.1s"
    sleep 0.05
done

notice notice waiting "Demo cooldown" "$(( $(date +%s) * 1000 + 5000 ))"

# The shell progress helper has no staged variant; raw set carries segments.
set stages "{\"type\":\"progress\",\"label\":\"Pipeline\",\"value\":2,\"max\":3,\"segments\":[{\"label\":\"Load\",\"state\":\"done\"},{\"label\":\"Render\",\"state\":\"active\"},{\"label\":\"Save\",\"state\":\"pending\"}]}"
set items "{\"type\":\"items\",\"done\":1,\"total\":3,\"summary\":\"1 / 3 done · 1 failed\",\"items\":[{\"name\":\"alpha\",\"state\":\"done\",\"value\":\"0.2 s\"},{\"name\":\"beta\",\"state\":\"failed\",\"value\":\"exploded\"},{\"name\":\"gamma\",\"state\":\"active\",\"progress\":0.4}]}"
set chart "{\"type\":\"chart\",\"label\":\"Throughput\",\"unit\":\"MB/s\",\"value\":\"8 MB/s\",\"target\":10,\"series\":[{\"name\":\"in\",\"points\":[0,2,4,6,8]},{\"name\":\"out\",\"points\":[1,2,3,4,5]}]}"

set preview "{\"type\":\"preview\",\"src\":$before_json,\"caption\":\"Frame 1\",\"live\":true,\"liveLabel\":\"Live\"}"
set gallery "{\"type\":\"gallery\",\"items\":[$frames_json]}"
set candidates "{\"type\":\"candidates\",\"label\":\"Picks\",\"items\":[{\"src\":$before_json,\"score\":\"0.92\",\"state\":\"best\"},{\"src\":$after_json,\"score\":\"0.71\",\"state\":\"candidate\"}]}"
set compare "{\"type\":\"compare\",\"before\":$before_json,\"after\":$after_json,\"mode\":\"slider\",\"beforeLabel\":\"Before\",\"afterLabel\":\"After\"}"
set stats "{\"type\":\"stats\",\"items\":[{\"label\":\"Frames\",\"value\":\"$frame_count\",\"trend\":[1,2,3]},{\"label\":\"Failed\",\"value\":\"1\",\"tone\":\"error\"}]}"
set table "{\"type\":\"table\",\"columns\":[\"Name\",\"State\"],\"rows\":[[\"alpha\",{\"text\":\"done\",\"state\":\"done\"}],[\"beta\",{\"text\":\"failed\",\"state\":\"failed\"}]]}"
set properties "{\"type\":\"properties\",\"items\":[{\"key\":\"Runtime\",\"value\":\"bash\",\"copy\":true},{\"key\":\"Frames\",\"value\":\"$frame_count\"}]}"
set code "{\"type\":\"code\",\"path\":\"demo.sh\",\"language\":\"bash\",\"text\":\"echo demo\\n# second line\"}"
set files "{\"type\":\"files\",\"items\":[{\"path\":$before_json},{\"path\":$after_json}]}"
set row "{\"type\":\"row\",\"items\":[{\"type\":\"text\",\"text\":\"Left cell\"},{\"type\":\"properties\",\"items\":[{\"key\":\"k\",\"value\":\"v\"}]}]}"
set scratch "{\"type\":\"text\",\"text\":\"temporary\"}"
remove scratch

result true "$title: $frame_count frame(s) written" "{\"frames\":$frame_count,\"output\":$after_json}"
