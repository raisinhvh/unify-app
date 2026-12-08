#!/usr/bin/env bash
# Unify Workflows helper for bash (Git Bash on Windows).
#
# A workflow prints one JSON line per UI change:
#
#   ::unify::{"op":"set","id":"progress","element":{...}}
#
# Source it, then use the helpers. `set` keeps its builtin meaning for
# options (`set -e`); call `set <id> <json>` to send an element. Raw element
# JSON is passed through, so build it with the helpers below:
#
#   source "$UNIFY_WORKFLOW_HELPERS/unify-workflow.sh"
#   text intro "Rendering"
#   progress render "Rendering" 4 10
#   step plan "Prepare" active
#   result true "Rendered 3 frames"
#
# Pending elements flush when the 100 ms window opens, on shell exit, and on
# result(). The helpers never call `exit`.

_UNIFY_LINE_PREFIX='::unify::'
_UNIFY_FLUSH_MS=100
_UNIFY_LAST_FLUSH=0
_UNIFY_PENDING_IDS=()
_UNIFY_PENDING_JSON=()
_UNIFY_STEP_IDS=()
_UNIFY_STEP_LABELS=()
_UNIFY_STEP_STATES=()
_UNIFY_STEP_DETAILS=()
_UNIFY_JSON_MODE=pure

# ---------------------------------------------------------------------------
# Time, JSON escaping and output
# ---------------------------------------------------------------------------

# Set _UNIFY_NOW to the current epoch time. Command substitution forks, and
# forks are very slow in Git Bash, so tight loops use this global instead.
_unify_now_into() {
    if [[ -n ${EPOCHREALTIME:-} ]]; then
        local stamp=${EPOCHREALTIME/[.,]/}
        _UNIFY_NOW=$((10#$stamp / 1000))
        return
    fi
    _UNIFY_NOW=$((SECONDS * 1000))
}

# Escape one string with python or node; prints nothing when the tool fails.
_unify_escape_with() {
    local mode=$1
    local value=$2
    case "$mode" in
        python3|python)
            printf '%s' "$value" | "$mode" -c 'import json, sys; sys.stdout.write(json.dumps(sys.stdin.read()))' 2>/dev/null
            ;;
        node)
            printf '%s' "$value" | node -e 'const fs = require("fs"); process.stdout.write(JSON.stringify(fs.readFileSync(0, "utf8")));' 2>/dev/null
            ;;
    esac
}

# Windows often ships a python.exe stub that prints nothing, so probe it once.
_unify_escaper_works() {
    local mode=$1
    local sample
    sample=$(_unify_escape_with "$mode" 'a"b')
    [[ $sample == '"a\"b"' ]]
}

_unify_pick_json_mode() {
    if command -v python3 >/dev/null 2>&1 && _unify_escaper_works python3; then
        printf 'python3'
        return
    fi
    if command -v python >/dev/null 2>&1 && _unify_escaper_works python; then
        printf 'python'
        return
    fi
    if command -v node >/dev/null 2>&1 && _unify_escaper_works node; then
        printf 'node'
        return
    fi
    printf 'pure'
}

_UNIFY_JSON_MODE=$(_unify_pick_json_mode)

_unify_escape_raw() {
    local value=$1
    if [[ $_UNIFY_JSON_MODE == python3 || $_UNIFY_JSON_MODE == python || $_UNIFY_JSON_MODE == node ]]; then
        _unify_escape_with "$_UNIFY_JSON_MODE" "$value"
        return
    fi
    local escaped=$value
    escaped=${escaped//\\/\\\\}
    escaped=${escaped//\"/\\\"}
    escaped=${escaped//$'\b'/\\b}
    escaped=${escaped//$'\f'/\\f}
    escaped=${escaped//$'\n'/\\n}
    escaped=${escaped//$'\r'/\\r}
    escaped=${escaped//$'\t'/\\t}
    printf '"%s"' "$escaped"
}

# Return a quoted JSON string. Plain values skip the external escaper, which
# keeps tight progress loops fast.
_unify_json_string() {
    local value=$1
    if [[ $value != *[[:cntrl:]]* && $value != *\\* && $value != *\"* ]]; then
        printf '"%s"' "$value"
        return
    fi
    _unify_escape_raw "$value"
}

# Same as _unify_json_string but stores the result in _UNIFY_JSON, avoiding a
# fork. Hot paths (every progress tick) use this.
_unify_json_string_into() {
    local value=$1
    if [[ $value != *[[:cntrl:]]* && $value != *\\* && $value != *\"* ]]; then
        _UNIFY_JSON="\"$value\""
        return
    fi
    _UNIFY_JSON=$(_unify_escape_raw "$value")
}

_unify_emit() {
    printf '%s%s\n' "$_UNIFY_LINE_PREFIX" "$1"
}

_unify_pending_put() {
    local key=$1
    local json=$2
    local index=0
    local count=${#_UNIFY_PENDING_IDS[@]}
    while (( index < count )); do
        if [[ ${_UNIFY_PENDING_IDS[$index]} == "$key" ]]; then
            _UNIFY_PENDING_JSON[$index]=$json
            return
        fi
        index=$((index + 1))
    done
    _UNIFY_PENDING_IDS+=("$key")
    _UNIFY_PENDING_JSON+=("$json")
}

_unify_flush() {
    local index=0
    local count=${#_UNIFY_PENDING_JSON[@]}
    while (( index < count )); do
        _unify_emit "${_UNIFY_PENDING_JSON[$index]}"
        index=$((index + 1))
    done
    _UNIFY_PENDING_IDS=()
    _UNIFY_PENDING_JSON=()
    _unify_now_into
    _UNIFY_LAST_FLUSH=$_UNIFY_NOW
}

_unify_maybe_flush() {
    _unify_now_into
    if (( _UNIFY_NOW - _UNIFY_LAST_FLUSH >= _UNIFY_FLUSH_MS )); then
        _unify_flush
    fi
}

_unify_quote() {
    _unify_json_string "$1"
}

# ---------------------------------------------------------------------------
# Environment and operations
# ---------------------------------------------------------------------------

inputs() {
    if [[ -n ${UNIFY_WORKFLOW_INPUTS:-} ]]; then
        printf '%s\n' "$UNIFY_WORKFLOW_INPUTS"
    else
        printf '{}\n'
    fi
}

run_dir() {
    printf '%s\n' "${UNIFY_WORKFLOW_RUN_DIR:-}"
}

workflow_dir() {
    printf '%s\n' "${UNIFY_WORKFLOW_DIR:-}"
}

# Raw set: set <id> <element-json>
set() {
    if (( $# == 0 )) || [[ $1 == -* ]]; then
        builtin set "$@"
        return 0
    fi
    _unify_set_raw "$@"
}

_unify_set_raw() {
    local id=${1:-}
    local element=${2:-}
    [[ -z $id ]] && return 0
    [[ -z $element ]] && return 0
    _unify_json_string_into "$id"
    local quoted_id=$_UNIFY_JSON
    _unify_pending_put "$quoted_id" "{\"op\":\"set\",\"id\":$quoted_id,\"element\":$element}"
    _unify_maybe_flush
}

remove() {
    local id=${1:-}
    [[ -z $id ]] && return 0
    _unify_json_string_into "$id"
    local quoted_id=$_UNIFY_JSON
    _unify_pending_put "$quoted_id" "{\"op\":\"remove\",\"id\":$quoted_id}"
    _unify_maybe_flush
}

hide_log() {
    _unify_emit '{"op":"log","hidden":true}'
}

show_log() {
    _unify_emit '{"op":"log","hidden":false}'
}

# result <true|false> <summary> [outputs-json]
result() {
    local ok=${1:-false}
    local summary=${2:-}
    local outputs=${3:-}
    _unify_flush
    local ok_json=false
    case "$ok" in
        true|True|TRUE|1|yes|ok) ok_json=true ;;
    esac
    local message
    message="{\"op\":\"result\",\"ok\":$ok_json,\"summary\":$(_unify_json_string "$summary")"
    if [[ -n $outputs ]]; then
        message="$message,\"outputs\":$outputs"
    fi
    message="$message}"
    _unify_emit "$message"
}

# ---------------------------------------------------------------------------
# One-call helpers
# ---------------------------------------------------------------------------

text() {
    local id=${1:-}
    local value=${2:-}
    [[ -z $id ]] && return 0
    value=${value:0:2000}
    _unify_json_string_into "$value"
    _unify_set_raw "$id" "{\"type\":\"text\",\"text\":$_UNIFY_JSON}"
}

# notice <id> <tone> <text> [until-epoch-ms]
notice() {
    local id=${1:-}
    local tone=${2:-info}
    local value=${3:-}
    local until=${4:-}
    [[ -z $id ]] && return 0
    case "$tone" in
        info|success|warning|error|waiting) ;;
        *) tone=info ;;
    esac
    local element
    _unify_json_string_into "$value"
    element="{\"type\":\"notice\",\"tone\":\"$tone\",\"text\":$_UNIFY_JSON"
    if [[ $until =~ ^[0-9]+$ ]] && (( until > 0 )); then
        element="$element,\"until\":$until"
    fi
    element="$element}"
    _unify_set_raw "$id" "$element"
}

# progress <id> <label> <value> [max] [rate] [eta]
progress() {
    local id=${1:-}
    local label=${2:-}
    local value=${3:-0}
    local max=${4:-100}
    local rate=${5:-}
    local eta=${6:-}
    [[ -z $id ]] && return 0
    [[ $value =~ ^[0-9]+$ ]] || value=0
    [[ $max =~ ^[1-9][0-9]*$ ]] || max=100
    (( value > max )) && value=$max
    local element
    _unify_json_string_into "$label"
    element="{\"type\":\"progress\",\"label\":$_UNIFY_JSON,\"value\":$value,\"max\":$max"
    if [[ -n $rate ]]; then
        _unify_json_string_into "$rate"
        element="$element,\"rate\":$_UNIFY_JSON"
    fi
    if [[ -n $eta ]]; then
        _unify_json_string_into "$eta"
        element="$element,\"eta\":$_UNIFY_JSON"
    fi
    element="$element}"
    _unify_set_raw "$id" "$element"
}

_unify_steps_emit() {
    local id=$1
    local label_json
    local state
    local detail_json
    local items=()
    local index=0
    local count=${#_UNIFY_STEP_IDS[@]}
    while (( index < count )); do
        if [[ ${_UNIFY_STEP_IDS[$index]} == "$id" ]]; then
            _unify_json_string_into "${_UNIFY_STEP_LABELS[$index]}"
            label_json=$_UNIFY_JSON
            state=${_UNIFY_STEP_STATES[$index]}
            detail_json=''
            if [[ -n ${_UNIFY_STEP_DETAILS[$index]} ]]; then
                _unify_json_string_into "${_UNIFY_STEP_DETAILS[$index]}"
                detail_json=",\"detail\":$_UNIFY_JSON"
            fi
            items+=("{\"label\":$label_json,\"state\":\"$state\"$detail_json}")
            if (( ${#items[@]} >= 20 )); then
                break
            fi
        fi
        index=$((index + 1))
    done
    local joined=''
    if (( ${#items[@]} > 0 )); then
        local IFS=','
        joined="${items[*]}"
    fi
    _unify_set_raw "$id" "{\"type\":\"steps\",\"items\":[$joined]}"
}

# step <id> <label> [state] [detail]
# Adding a new step marks the previous active step done.
step() {
    local id=${1:-}
    local label=${2:-}
    local state=${3:-active}
    local detail=${4:-}
    [[ -z $id ]] && return 0
    [[ -z $label ]] && return 0
    case "$state" in
        pending|active|done|failed|skipped|cancelled) ;;
        *) state=active ;;
    esac
    local index=0
    local found=-1
    local count=${#_UNIFY_STEP_IDS[@]}
    local id_count=0
    while (( index < count )); do
        if [[ ${_UNIFY_STEP_IDS[$index]} == "$id" ]]; then
            id_count=$((id_count + 1))
            if [[ ${_UNIFY_STEP_LABELS[$index]} == "$label" ]]; then
                found=$index
            fi
        fi
        index=$((index + 1))
    done
    if (( found >= 0 )); then
        _UNIFY_STEP_STATES[$found]=$state
        if [[ -n $detail ]]; then
            _UNIFY_STEP_DETAILS[$found]=$detail
        fi
    elif (( id_count < 20 )); then
        if [[ $state == active ]]; then
            index=0
            while (( index < count )); do
                if [[ ${_UNIFY_STEP_IDS[$index]} == "$id" ]] && [[ ${_UNIFY_STEP_STATES[$index]} == active ]]; then
                    _UNIFY_STEP_STATES[$index]=done
                fi
                index=$((index + 1))
            done
        fi
        _UNIFY_STEP_IDS+=("$id")
        _UNIFY_STEP_LABELS+=("$label")
        _UNIFY_STEP_STATES+=("$state")
        _UNIFY_STEP_DETAILS+=("$detail")
    fi
    _unify_steps_emit "$id"
}

# Flush pending elements when the shell exits (result also flushes).
if [[ -z ${_UNIFY_EXIT_TRAP:-} ]]; then
    _UNIFY_EXIT_TRAP=1
    trap '_unify_flush' EXIT
fi

# Prefixed aliases, handy when a script defines its own `set`.
wf_set() { _unify_set_raw "$@"; }
wf_remove() { remove "$@"; }
wf_result() { result "$@"; }
wf_inputs() { inputs "$@"; }
wf_text() { text "$@"; }
wf_notice() { notice "$@"; }
wf_progress() { progress "$@"; }
wf_step() { step "$@"; }
wf_flush() { _unify_flush; }
