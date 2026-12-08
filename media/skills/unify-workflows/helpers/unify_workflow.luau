-- Unify Workflows helper for Luau, run with `lune run entry.luau`.
--
-- A workflow prints one JSON line per UI change:
--
--   ::unify::{"op":"set","id":"progress","element":{...}}
--
-- Use the helpers below; they clamp values to the engine's limits and
-- coalesce repeated updates of one id to ten per second.
--
--   local wf = require(os.getenv("UNIFY_WORKFLOW_HELPERS") .. "/unify_workflow")
--   wf.text("intro", "Starting")
--   local steps = wf.Steps("steps", { "Load", "Render" })
--   steps.start(0)
--   ...
--   wf.result(true, "Rendered 3 frames")

local serde = require("@lune/serde")
local process = require("@lune/process")

local LINE_PREFIX = "::unify::"
local FLUSH_WINDOW_MS = 100

local MAX_GALLERY_ITEMS = 4
local MAX_CANDIDATE_ITEMS = 4
local MAX_STAT_ITEMS = 4
local MAX_STEPS = 20
local MAX_SUB_STEPS = 12
local MAX_QUEUE_ITEMS = 200
local MAX_TABLE_ROWS = 50
local MAX_TABLE_COLUMNS = 4
local MAX_PROPERTY_ITEMS = 12
local MAX_CODE_LINES = 40
local MAX_CHART_SERIES = 3
local MAX_CHART_POINTS = 200
local MAX_TREND_POINTS = 40
local MAX_FILE_ITEMS = 50
local MAX_TEXT_CHARS = 2000

local ITEM_STATES = {
    pending = true,
    active = true,
    done = true,
    failed = true,
    skipped = true,
    cancelled = true,
}
local TONES = {
    info = true,
    success = true,
    warning = true,
    error = true,
    waiting = true,
}
local CANDIDATE_STATES = {
    running = true,
    candidate = true,
    best = true,
    rejected = true,
}
local DELTA_TONES = { ok = true, error = true, neutral = true }
local COMPARE_MODES = { slider = true, side = true }
local ROW_TYPES = {
    preview = true,
    compare = true,
    chart = true,
    stats = true,
    notice = true,
    text = true,
    properties = true,
    files = true,
}
local ELEMENT_TYPES = {
    steps = true,
    progress = true,
    text = true,
    preview = true,
    gallery = true,
    candidates = true,
    compare = true,
    stats = true,
    items = true,
    chart = true,
    notice = true,
    table = true,
    properties = true,
    code = true,
    files = true,
    row = true,
}

-- id -> { remove = true } or { element = table }; keeps the latest per id.
local pending = {}
local last_flush = 0
local timer_scheduled = false

local function now_ms()
    local success, value = pcall(function()
        return DateTime.now().UnixTimestampMillis
    end)
    if success and type(value) == "number" then
        return value
    end
    return os.clock() * 1000
end

local function write_line(message)
    local success, encoded = pcall(serde.encode, "json", message)
    if not success or type(encoded) ~= "string" then
        return
    end
    pcall(function()
        process.stdout:write(LINE_PREFIX .. encoded .. "\n")
    end)
end

local flush

local function schedule_flush()
    if timer_scheduled then
        return
    end
    timer_scheduled = true
    local delay = (FLUSH_WINDOW_MS - (now_ms() - last_flush)) / 1000
    if delay < 0 then
        delay = 0
    end
    if task and task.delay then
        task.delay(delay, function()
            timer_scheduled = false
            flush()
        end)
    end
end

flush = function()
    timer_scheduled = false
    local queued = pending
    pending = {}
    last_flush = now_ms()
    for id, item in pairs(queued) do
        if item.remove then
            write_line({ op = "remove", id = id })
        else
            write_line({ op = "set", id = id, element = item.element })
        end
    end
end

local function queue(id, element)
    pending[tostring(id)] = { remove = element == nil, element = element }
    if now_ms() - last_flush >= FLUSH_WINDOW_MS then
        flush()
    else
        schedule_flush()
    end
end

-- ---------------------------------------------------------------------------
-- Environment
-- ---------------------------------------------------------------------------

local function inputs()
    local raw = process.env.UNIFY_WORKFLOW_INPUTS
    if raw == nil or raw == "" then
        return {}
    end
    local success, value = pcall(serde.decode, "json", raw)
    if success and type(value) == "table" then
        return value
    end
    return {}
end

local function run_dir()
    return process.env.UNIFY_WORKFLOW_RUN_DIR or ""
end

local function workflow_dir()
    return process.env.UNIFY_WORKFLOW_DIR or ""
end

-- ---------------------------------------------------------------------------
-- Coercion helpers
-- ---------------------------------------------------------------------------

local function as_text(value, limit)
    if limit == nil then
        limit = MAX_TEXT_CHARS
    end
    if value == nil then
        return ""
    end
    local text = tostring(value)
    if #text > limit then
        return string.sub(text, 1, limit)
    end
    return text
end

local function as_number(value, default)
    local number = tonumber(value)
    if number == nil or number ~= number or number == math.huge or number == -math.huge then
        return default
    end
    return number
end

local function clamp(value, low, high)
    local number = as_number(value, low)
    if number < low then
        return low
    end
    if number > high then
        return high
    end
    return number
end

local function as_list(value)
    if value == nil then
        return {}
    end
    if type(value) ~= "table" then
        return { value }
    end
    return value
end

local function as_state(value, fallback)
    if ITEM_STATES[value] then
        return value
    end
    return fallback or "pending"
end

local function as_source(value)
    if type(value) == "string" and #value > 0 then
        return value
    end
    return nil
end

local function make_step(label, state, detail, children)
    local item = { label = as_text(label), state = as_state(state) }
    if detail ~= nil then
        item.detail = as_text(detail)
    end
    if children ~= nil then
        item.children = children
    end
    return item
end

-- ---------------------------------------------------------------------------
-- Low-level operations
-- ---------------------------------------------------------------------------

local function set(id, element)
    if type(element) ~= "table" or not ELEMENT_TYPES[element.type] then
        return
    end
    queue(id, element)
end

local function remove(id)
    queue(id, nil)
end

local function hide_log()
    write_line({ op = "log", hidden = true })
end

local function show_log()
    write_line({ op = "log", hidden = false })
end

local function result(ok, summary, outputs)
    flush()
    local message = { op = "result", ok = ok and true or false, summary = tostring(summary) }
    if outputs ~= nil then
        message.outputs = outputs
    end
    write_line(message)
end

-- ---------------------------------------------------------------------------
-- Steps
-- ---------------------------------------------------------------------------

local function new_steps(id, labels, parent, parent_index)
    local state = {
        id = tostring(id),
        parent = parent,
        parent_index = parent_index,
        items = {},
    }
    local limit = parent == nil and MAX_STEPS or MAX_SUB_STEPS
    for index, label in ipairs(as_list(labels)) do
        if index > limit then
            break
        end
        table.insert(state.items, make_step(label))
    end

    local function emit()
        if state.parent ~= nil then
            local parent_item = state.parent.state.items[state.parent_index]
            if parent_item ~= nil then
                parent_item.children = state.items
            end
            state.parent.emit()
            return
        end
        set(state.id, { type = "steps", items = state.items })
    end

    local steps = { state = state, emit = emit }

    local function item(index)
        local position = tonumber(index)
        if position == nil then
            return nil
        end
        return state.items[math.floor(position) + 1]
    end

    function steps.start(index)
        local target = item(index)
        if target ~= nil then
            target.state = "active"
            emit()
        end
    end

    function steps.done(index, detail)
        local target = item(index)
        if target ~= nil then
            target.state = "done"
            if detail ~= nil then
                target.detail = as_text(detail)
            end
            emit()
        end
    end

    function steps.fail(index, detail)
        local target = item(index)
        if target ~= nil then
            target.state = "failed"
            if detail ~= nil then
                target.detail = as_text(detail)
            end
            emit()
        end
    end

    function steps.skip(index)
        local target = item(index)
        if target ~= nil then
            target.state = "skipped"
            emit()
        end
    end

    function steps.sub(index, labels_table)
        local target = item(index)
        if target == nil then
            return new_steps(state.id .. "-sub", {})
        end
        return new_steps(state.id, labels_table, steps, math.floor(tonumber(index)))
    end

    emit()
    return steps
end

local function Steps(id, labels)
    return new_steps(id, labels)
end

-- ---------------------------------------------------------------------------
-- Progress
-- ---------------------------------------------------------------------------

local function Progress(id, label, max_value)
    if max_value == nil then
        max_value = 100
    end
    local state = {
        id = tostring(id),
        label = as_text(label),
        rate = nil,
        eta = nil,
        value = 0,
        segments = nil,
        max = 100,
    }

    if type(max_value) == "table" then
        local segments = {}
        for index, segment_label in ipairs(max_value) do
            if index > MAX_STEPS then
                break
            end
            table.insert(segments, { label = as_text(segment_label), state = "pending" })
        end
        state.segments = segments
        state.max = math.max(1, #segments)
    else
        state.max = clamp(max_value, 1, 1e12)
    end

    local function emit()
        local element = {
            type = "progress",
            label = state.label,
            value = state.value,
            max = state.max,
        }
        if state.segments ~= nil then
            element.segments = state.segments
        end
        if state.rate ~= nil then
            element.rate = state.rate
        end
        if state.eta ~= nil then
            element.eta = state.eta
        end
        set(state.id, element)
    end

    local progress = { state = state }

    function progress.update(value, rate, eta)
        state.value = clamp(value, 0, state.max)
        if rate ~= nil then
            state.rate = as_text(rate)
        end
        if eta ~= nil then
            state.eta = as_text(eta)
        end
        emit()
    end

    function progress.stage(index)
        local position = tonumber(index)
        if position == nil then
            return
        end
        if state.segments == nil then
            progress.update(position)
            return
        end
        for segment_index, segment in ipairs(state.segments) do
            if segment_index - 1 < position then
                segment.state = "done"
            elseif segment_index - 1 == position then
                segment.state = "active"
            else
                segment.state = "pending"
            end
        end
        state.value = clamp(position, 0, state.max)
        emit()
    end

    emit()
    return progress
end

-- ---------------------------------------------------------------------------
-- Items
-- ---------------------------------------------------------------------------

local function Items(id, names)
    local state = { id = tostring(id), items = {} }

    local function append(name)
        if #state.items >= MAX_QUEUE_ITEMS then
            return nil
        end
        local item = { name = as_text(name), state = "pending" }
        table.insert(state.items, item)
        return item
    end

    for _, name in ipairs(as_list(names)) do
        append(name)
    end

    local function find(name)
        local wanted = as_text(name)
        for _, item in ipairs(state.items) do
            if item.name == wanted then
                return item
            end
        end
        return append(wanted)
    end

    local function emit()
        local done = 0
        local failed = 0
        for _, item in ipairs(state.items) do
            if item.state == "done" then
                done += 1
            elseif item.state == "failed" then
                failed += 1
            end
        end
        local summary = string.format("%d / %d done", done, #state.items)
        if failed > 0 then
            summary ..= string.format(" \u{00b7} %d failed", failed)
        end
        set(state.id, {
            type = "items",
            summary = summary,
            done = done,
            total = #state.items,
            items = state.items,
        })
    end

    local items = { state = state }

    function items.add(name)
        append(name)
        emit()
    end

    function items.start(name)
        local item = find(name)
        if item ~= nil then
            item.state = "active"
            item.progress = nil
            emit()
        end
    end

    function items.progress(name, value)
        local item = find(name)
        if item ~= nil then
            item.state = "active"
            item.progress = clamp(value, 0, 1)
            emit()
        end
    end

    function items.done(name, value)
        local item = find(name)
        if item ~= nil then
            item.state = "done"
            item.progress = nil
            if value ~= nil then
                item.value = as_text(value)
            end
            emit()
        end
    end

    function items.fail(name, value)
        local item = find(name)
        if item ~= nil then
            item.state = "failed"
            item.progress = nil
            if value ~= nil then
                item.value = as_text(value)
            end
            emit()
        end
    end

    emit()
    return items
end

-- ---------------------------------------------------------------------------
-- Chart
-- ---------------------------------------------------------------------------

local function Chart(id, label, series_names, unit, target)
    local state = {
        id = tostring(id),
        label = as_text(label),
        unit = unit ~= nil and as_text(unit) or nil,
        target = target ~= nil and as_number(target, 0) or nil,
        value = nil,
        series = {},
    }
    for index, name in ipairs(as_list(series_names)) do
        if index > MAX_CHART_SERIES then
            break
        end
        table.insert(state.series, { name = as_text(name), points = {} })
    end

    local function emit()
        local element = { type = "chart", label = state.label, series = state.series }
        if state.unit ~= nil then
            element.unit = state.unit
        end
        if state.target ~= nil then
            element.target = state.target
        end
        if state.value ~= nil then
            element.value = state.value
        end
        set(state.id, element)
    end

    local chart = { state = state }

    function chart.add(series, y)
        local target_series = nil
        if type(series) == "number" then
            target_series = state.series[math.floor(series) + 1]
        else
            for _, item in ipairs(state.series) do
                if item.name == as_text(series) then
                    target_series = item
                    break
                end
            end
        end
        local value = as_number(y, nil)
        if target_series == nil or value == nil then
            return
        end
        table.insert(target_series.points, value)
        while #target_series.points > MAX_CHART_POINTS do
            table.remove(target_series.points, 1)
        end
        state.value = as_text(y)
        emit()
    end

    emit()
    return chart
end

-- ---------------------------------------------------------------------------
-- One-call helpers
-- ---------------------------------------------------------------------------

local function text(id, value)
    set(id, { type = "text", text = as_text(value) })
end

local function preview(id, src, caption, meta, live, live_label)
    local source = as_source(src)
    if source == nil then
        return
    end
    local element = { type = "preview", src = source }
    if caption ~= nil then
        element.caption = as_text(caption)
    end
    if meta ~= nil then
        element.meta = as_text(meta)
    end
    if live then
        element.live = true
        element.liveLabel = live_label ~= nil and as_text(live_label) or "Live"
    end
    set(id, element)
end

local function gallery(id, srcs, captions)
    local items = {}
    local labels = as_list(captions)
    for index, src in ipairs(as_list(srcs)) do
        if index > MAX_GALLERY_ITEMS then
            break
        end
        local source = as_source(src)
        if source ~= nil then
            local item = { src = source }
            if labels[index] ~= nil then
                item.caption = as_text(labels[index])
            end
            table.insert(items, item)
        end
    end
    if #items == 0 then
        return
    end
    set(id, { type = "gallery", items = items })
end

local function candidates(id, entries, label)
    local items = {}
    for index, entry in ipairs(as_list(entries)) do
        if index > MAX_CANDIDATE_ITEMS then
            break
        end
        local value = entry
        if type(entry) == "string" then
            value = { src = entry }
        end
        if type(value) == "table" then
            local source = as_source(value.src)
            if source ~= nil then
                local item = {
                    src = source,
                    state = CANDIDATE_STATES[value.state] and value.state or "candidate",
                }
                if value.score ~= nil then
                    item.score = as_text(value.score)
                end
                table.insert(items, item)
            end
        end
    end
    if #items == 0 then
        return
    end
    local element = { type = "candidates", items = items }
    if label ~= nil then
        element.label = as_text(label)
    end
    set(id, element)
end

local function compare(id, before, after, mode, before_label, after_label, caption)
    local before_source = as_source(before)
    local after_source = as_source(after)
    if before_source == nil or after_source == nil then
        return
    end
    local element = { type = "compare", before = before_source, after = after_source }
    if COMPARE_MODES[mode] then
        element.mode = mode
    end
    if before_label ~= nil then
        element.beforeLabel = as_text(before_label)
    end
    if after_label ~= nil then
        element.afterLabel = as_text(after_label)
    end
    if caption ~= nil then
        element.caption = as_text(caption)
    end
    set(id, element)
end

local function stats(id, entries)
    local list = entries
    if type(list) == "table" and list[1] == nil then
        local converted = {}
        for label, value in pairs(list) do
            table.insert(converted, { label = label, value = value })
        end
        list = converted
    end
    local items = {}
    for index, entry in ipairs(as_list(list)) do
        if index > MAX_STAT_ITEMS then
            break
        end
        if type(entry) == "table" and entry.label ~= nil then
            local item = { label = as_text(entry.label), value = as_text(entry.value or "") }
            if entry.delta ~= nil then
                item.delta = as_text(entry.delta)
            end
            if DELTA_TONES[entry.tone] then
                item.tone = entry.tone
            end
            if type(entry.trend) == "table" then
                local points = {}
                for _, point in ipairs(entry.trend) do
                    table.insert(points, as_number(point, 0))
                end
                while #points > MAX_TREND_POINTS do
                    table.remove(points, 1)
                end
                item.trend = points
            end
            table.insert(items, item)
        end
    end
    if #items == 0 then
        return
    end
    set(id, { type = "stats", items = items })
end

local function notice(id, tone, value, until_ms)
    local element = {
        type = "notice",
        tone = TONES[tone] and tone or "info",
        text = as_text(value),
    }
    if until_ms ~= nil then
        local timestamp = as_number(until_ms, 0)
        if timestamp > 0 then
            element.until = math.floor(timestamp)
        end
    end
    set(id, element)
end

local function table_element(id, columns, rows)
    local clean_columns = {}
    for index, column in ipairs(as_list(columns)) do
        if index > MAX_TABLE_COLUMNS then
            break
        end
        table.insert(clean_columns, as_text(column))
    end
    if #clean_columns == 0 then
        return
    end
    local clean_rows = {}
    for index, row in ipairs(as_list(rows)) do
        if index > MAX_TABLE_ROWS then
            break
        end
        if type(row) == "table" then
            local cells = {}
            for _, cell in ipairs(row) do
                if type(cell) == "table" then
                    table.insert(cells, {
                        text = as_text(cell.text or ""),
                        state = as_state(cell.state),
                    })
                else
                    table.insert(cells, as_text(cell))
                end
            end
            table.insert(clean_rows, cells)
        end
    end
    set(id, { type = "table", columns = clean_columns, rows = clean_rows })
end

local function properties(id, entries)
    local list = entries
    if type(list) == "table" and list[1] == nil then
        local converted = {}
        for key, value in pairs(list) do
            table.insert(converted, { key = key, value = value })
        end
        list = converted
    end
    local items = {}
    for index, entry in ipairs(as_list(list)) do
        if index > MAX_PROPERTY_ITEMS then
            break
        end
        if type(entry) == "table" and entry.key ~= nil then
            local item = { key = as_text(entry.key), value = as_text(entry.value or "") }
            if entry.copy then
                item.copy = true
            end
            table.insert(items, item)
        end
    end
    if #items == 0 then
        return
    end
    set(id, { type = "properties", items = items })
end

local function code(id, value, path, language, diff, additions, deletions)
    local lines = {}
    for line in string.gmatch(as_text(value, 1000000) .. "\n", "([^\n]*)\n") do
        table.insert(lines, line)
        if #lines >= MAX_CODE_LINES then
            break
        end
    end
    local element = { type = "code", text = table.concat(lines, "\n") }
    if path ~= nil then
        element.path = as_text(path)
    end
    if language ~= nil then
        element.language = as_text(language)
    end
    if diff then
        element.diff = true
        if additions ~= nil then
            element.additions = math.floor(clamp(additions, 0, 1000000))
        end
        if deletions ~= nil then
            element.deletions = math.floor(clamp(deletions, 0, 1000000))
        end
    end
    set(id, element)
end

local function files(id, entries)
    local items = {}
    for index, entry in ipairs(as_list(entries)) do
        if index > MAX_FILE_ITEMS then
            break
        end
        local value = entry
        if type(entry) == "string" then
            value = { path = entry }
        end
        if type(value) == "table" then
            local source = as_source(value.path)
            if source ~= nil then
                local item = { path = source }
                if value.size ~= nil then
                    item.size = math.floor(clamp(value.size, 0, 1e15))
                end
                table.insert(items, item)
            end
        end
    end
    if #items == 0 then
        return
    end
    set(id, { type = "files", items = items })
end

local function row(id, left, right)
    if type(left) ~= "table" or type(right) ~= "table" then
        return
    end
    if not ROW_TYPES[left.type] or not ROW_TYPES[right.type] then
        return
    end
    set(id, { type = "row", items = { left, right } })
end

return {
    inputs = inputs,
    run_dir = run_dir,
    workflow_dir = workflow_dir,
    set = set,
    remove = remove,
    hide_log = hide_log,
    show_log = show_log,
    result = result,
    flush = flush,
    Steps = Steps,
    Progress = Progress,
    Items = Items,
    Chart = Chart,
    text = text,
    preview = preview,
    gallery = gallery,
    candidates = candidates,
    compare = compare,
    stats = stats,
    notice = notice,
    table = table_element,
    properties = properties,
    code = code,
    files = files,
    row = row,
}
