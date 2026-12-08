# Unify Workflows helper for Windows PowerShell 5.1+ (and PowerShell 7).
#
# A workflow prints one JSON line per UI change:
#
#   ::unify::{"op":"set","id":"progress","element":{...}}
#
# Import this module, then call the helpers. PowerShell already owns a few
# names (`set`, `compare`), so call them module-qualified in scripts:
#
#   Import-Module (Join-Path $env:UNIFY_WORKFLOW_HELPERS 'UnifyWorkflow.psm1') -Force
#   $steps = UnifyWorkflow\Steps -Id 'steps' -Labels @('Load', 'Render')
#   $steps.start(0)
#   UnifyWorkflow\result -Ok $true -Summary 'Rendered 3 frames'
#
# Pending elements flush when the 100 ms window opens and on result(). If a
# script ends without result(), call `Complete-UnifyWorkflow` first.

$script:Pending = [ordered]@{}
$script:LastFlush = [DateTime]::UtcNow

$script:ItemStates = @('pending', 'active', 'done', 'failed', 'skipped', 'cancelled')
$script:Tones = @('info', 'success', 'warning', 'error', 'waiting')
$script:CandidateStates = @('running', 'candidate', 'best', 'rejected')
$script:DeltaTones = @('ok', 'error', 'neutral')
$script:RowTypes = @('preview', 'compare', 'chart', 'stats', 'notice', 'text', 'properties', 'files')

try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
    # Older hosts may refuse; JSON still writes with the current encoding.
}

# ---------------------------------------------------------------------------
# Output and coalescing
# ---------------------------------------------------------------------------

function _UnifyEmit {
    param($Message)
    try {
        $json = ConvertTo-Json -InputObject $Message -Depth 30 -Compress
        [Console]::Out.WriteLine('::unify::' + $json)
        [Console]::Out.Flush()
    } catch {
        # UI helpers never kill the workflow.
    }
}

function _UnifyFlush {
    if ($script:Pending.Count -eq 0) {
        return
    }
    $queued = @($script:Pending.GetEnumerator())
    $script:Pending = [ordered]@{}
    $script:LastFlush = [DateTime]::UtcNow
    foreach ($entry in $queued) {
        if ($null -eq $entry.Value) {
            _UnifyEmit ([ordered]@{ op = 'remove'; id = [string]$entry.Key })
        } else {
            _UnifyEmit ([ordered]@{ op = 'set'; id = [string]$entry.Key; element = $entry.Value })
        }
    }
}

function Complete-UnifyWorkflow {
    # Emit every pending element now (result also calls this).
    _UnifyFlush
}

function _UnifySet {
    param([string]$Id, $Element)
    if ($null -eq $Element) {
        return
    }
    $script:Pending[$Id] = $Element
    $elapsed = ([DateTime]::UtcNow - $script:LastFlush).TotalMilliseconds
    if ($elapsed -ge 100) {
        _UnifyFlush
    }
}

# ---------------------------------------------------------------------------
# Environment
# ---------------------------------------------------------------------------

function inputs {
    if ([string]::IsNullOrEmpty($env:UNIFY_WORKFLOW_INPUTS)) {
        [Console]::Out.WriteLine('{}')
    } else {
        [Console]::Out.WriteLine($env:UNIFY_WORKFLOW_INPUTS)
    }
    [Console]::Out.Flush()
}

function run_dir {
    return [string]$env:UNIFY_WORKFLOW_RUN_DIR
}

function workflow_dir {
    return [string]$env:UNIFY_WORKFLOW_DIR
}

# ---------------------------------------------------------------------------
# Low-level operations
# ---------------------------------------------------------------------------

function set {
    param([string]$Id, $Element)
    if ($null -eq $Element) {
        return
    }
    $type = $null
    if ($Element -is [System.Collections.IDictionary]) {
        $type = $Element['type']
    } else {
        $type = $Element.type
    }
    if ($null -eq $type) {
        return
    }
    _UnifySet -Id $Id -Element $Element
}

function remove {
    param([string]$Id)
    $script:Pending[$Id] = $null
    $elapsed = ([DateTime]::UtcNow - $script:LastFlush).TotalMilliseconds
    if ($elapsed -ge 100) {
        _UnifyFlush
    }
}

function hide_log {
    _UnifyEmit ([ordered]@{ op = 'log'; hidden = $true })
}

function show_log {
    _UnifyEmit ([ordered]@{ op = 'log'; hidden = $false })
}

function result {
    param([bool]$Ok, [string]$Summary, $Outputs = $null)
    _UnifyFlush
    $message = [ordered]@{ op = 'result'; ok = $Ok; summary = $Summary }
    if ($null -ne $Outputs) {
        $message.outputs = $Outputs
    }
    _UnifyEmit $message
}

# ---------------------------------------------------------------------------
# Value helpers
# ---------------------------------------------------------------------------

function _UnifyTextValue {
    param($Value, [int]$Limit = 2000)
    if ($null -eq $Value) {
        return ''
    }
    $text = [string]$Value
    if ($text.Length -gt $Limit) {
        return $text.Substring(0, $Limit)
    }
    return $text
}

function _UnifyNumber {
    param($Value, [double]$Default = 0)
    if ($null -eq $Value) {
        return $Default
    }
    $number = 0.0
    if ([double]::TryParse([string]$Value, [ref]$number)) {
        return $number
    }
    return $Default
}

function _UnifyClamp {
    param($Value, [double]$Low, [double]$High)
    $number = _UnifyNumber -Value $Value -Default $Low
    if ($number -lt $Low) {
        return $Low
    }
    if ($number -gt $High) {
        return $High
    }
    return $number
}

function _UnifyState {
    param($Value, [string]$Default = 'pending')
    if ($script:ItemStates -contains $Value) {
        return $Value
    }
    return $Default
}

function _UnifySource {
    param($Value)
    if ($Value -is [string] -and $Value.Length -gt 0) {
        return $Value
    }
    return $null
}

function _UnifyStepHashtable {
    param($Label, [string]$State = 'pending', $Detail = $null, $Children = $null)
    $item = [ordered]@{ label = _UnifyTextValue $Label; state = _UnifyState $State }
    if ($null -ne $Detail) {
        $item.detail = _UnifyTextValue $Detail
    }
    if ($null -ne $Children) {
        $item.children = @($Children)
    }
    return $item
}

# ---------------------------------------------------------------------------
# Steps
# ---------------------------------------------------------------------------

function _UnifyEmitSteps {
    param($State)
    $element = [ordered]@{ type = 'steps'; items = @($State.Items) }
    if ($null -ne $State.Parent) {
        $parent = $State.Parent
        $parent.Items[$State.ParentIndex].children = @($State.Items)
        $element = [ordered]@{ type = 'steps'; items = @($parent.Items) }
        _UnifySet -Id $State.Id -Element $element
        return
    }
    _UnifySet -Id $State.Id -Element $element
}

function _UnifyStepItem {
    param($State, $Index)
    $position = [int](_UnifyNumber -Value $Index -Default -1)
    if ($position -lt 0 -or $position -ge $State.Items.Count) {
        return $null
    }
    return $State.Items[$position]
}

function _UnifyStepUpdate {
    param($State, $Index, [string]$Kind, $Detail = $null)
    $item = _UnifyStepItem -State $State -Index $Index
    if ($null -eq $item) {
        return
    }
    switch ($Kind) {
        'start' { $item.state = 'active' }
        'done' { $item.state = 'done' }
        'fail' { $item.state = 'failed' }
        'skip' { $item.state = 'skipped' }
    }
    if ($null -ne $Detail) {
        $item.detail = _UnifyTextValue $Detail
    }
    _UnifyEmitSteps -State $State
}

function _UnifyStepsSub {
    param($State, $Index, $Labels)
    $position = [int](_UnifyNumber -Value $Index -Default -1)
    if ($position -lt 0 -or $position -ge $State.Items.Count) {
        return $null
    }
    $childState = @{
        Id = $State.Id
        Parent = $State
        ParentIndex = $position
        Items = [System.Collections.ArrayList]::new()
    }
    foreach ($label in @($Labels)) {
        if ($childState.Items.Count -ge 12) {
            break
        }
        [void]$childState.Items.Add((_UnifyStepHashtable -Label $label))
    }
    _UnifyEmitSteps -State $childState
    return _UnifyNewStepsObject -State $childState
}

function _UnifyNewStepsObject {
    param($State)
    $object = [pscustomobject]@{ __state = $State }
    $object | Add-Member -MemberType ScriptMethod -Name start -Value {
        param($Index)
        _UnifyStepUpdate -State $this.__state -Index $Index -Kind 'start'
    }
    $object | Add-Member -MemberType ScriptMethod -Name done -Value {
        param($Index, $Detail)
        _UnifyStepUpdate -State $this.__state -Index $Index -Kind 'done' -Detail $Detail
    }
    $object | Add-Member -MemberType ScriptMethod -Name fail -Value {
        param($Index, $Detail)
        _UnifyStepUpdate -State $this.__state -Index $Index -Kind 'fail' -Detail $Detail
    }
    $object | Add-Member -MemberType ScriptMethod -Name skip -Value {
        param($Index)
        _UnifyStepUpdate -State $this.__state -Index $Index -Kind 'skip'
    }
    $object | Add-Member -MemberType ScriptMethod -Name sub -Value {
        param($Index, $Labels)
        return _UnifyStepsSub -State $this.__state -Index $Index -Labels $Labels
    }
    return $object
}

function Steps {
    param([string]$Id, $Labels)
    $state = @{
        Id = $Id
        Parent = $null
        ParentIndex = -1
        Items = [System.Collections.ArrayList]::new()
    }
    foreach ($label in @($Labels)) {
        if ($state.Items.Count -ge 20) {
            break
        }
        [void]$state.Items.Add((_UnifyStepHashtable -Label $label))
    }
    _UnifyEmitSteps -State $state
    return _UnifyNewStepsObject -State $state
}

# ---------------------------------------------------------------------------
# Progress
# ---------------------------------------------------------------------------

function _UnifyEmitProgress {
    param($State)
    $element = [ordered]@{
        type = 'progress'
        label = $State.Label
        value = $State.Value
        max = $State.Max
    }
    if ($null -ne $State.Segments) {
        $element.segments = @($State.Segments)
    }
    if ($null -ne $State.Rate) {
        $element.rate = $State.Rate
    }
    if ($null -ne $State.Eta) {
        $element.eta = $State.Eta
    }
    _UnifySet -Id $State.Id -Element $element
}

function _UnifyProgressUpdate {
    param($State, $Value, $Rate = $null, $Eta = $null)
    $State.Value = _UnifyClamp -Value $Value -Low 0 -High $State.Max
    if ($null -ne $Rate) {
        $State.Rate = _UnifyTextValue $Rate
    }
    if ($null -ne $Eta) {
        $State.Eta = _UnifyTextValue $Eta
    }
    _UnifyEmitProgress -State $State
}

function _UnifyProgressStage {
    param($State, $Index)
    $position = [int](_UnifyNumber -Value $Index -Default 0)
    if ($null -eq $State.Segments) {
        _UnifyProgressUpdate -State $State -Value $position
        return
    }
    for ($i = 0; $i -lt $State.Segments.Count; $i += 1) {
        if ($i -lt $position) {
            $State.Segments[$i].state = 'done'
        } elseif ($i -eq $position) {
            $State.Segments[$i].state = 'active'
        } else {
            $State.Segments[$i].state = 'pending'
        }
    }
    $State.Value = _UnifyClamp -Value $position -Low 0 -High $State.Max
    _UnifyEmitProgress -State $State
}

function Progress {
    param([string]$Id, [string]$Label, $Max = 100)
    $state = @{
        Id = $Id
        Label = _UnifyTextValue $Label
        Rate = $null
        Eta = $null
        Value = 0
        Max = 100
        Segments = $null
    }
    if ($Max -is [array]) {
        $labels = @($Max) | Select-Object -First 20
        $segments = [System.Collections.ArrayList]::new()
        foreach ($segmentLabel in $labels) {
            [void]$segments.Add([ordered]@{ label = _UnifyTextValue $segmentLabel; state = 'pending' })
        }
        $state.Segments = $segments
        $state.Max = [Math]::Max(1, $segments.Count)
    } else {
        $state.Max = _UnifyClamp -Value $Max -Low 1 -High 1000000000000
    }
    _UnifyEmitProgress -State $state

    $object = [pscustomobject]@{ __state = $state }
    $object | Add-Member -MemberType ScriptMethod -Name update -Value {
        param($Value, $Rate, $Eta)
        _UnifyProgressUpdate -State $this.__state -Value $Value -Rate $Rate -Eta $Eta
    }
    $object | Add-Member -MemberType ScriptMethod -Name stage -Value {
        param($Index)
        _UnifyProgressStage -State $this.__state -Index $Index
    }
    return $object
}

# ---------------------------------------------------------------------------
# Items
# ---------------------------------------------------------------------------

function _UnifyItemsSummary {
    param($State)
    $done = 0
    $failed = 0
    foreach ($item in $State.Items) {
        if ($item.state -eq 'done') {
            $done += 1
        } elseif ($item.state -eq 'failed') {
            $failed += 1
        }
    }
    $summary = '{0} / {1} done' -f $done, $State.Items.Count
    if ($failed -gt 0) {
        $failedLabel = ' {0} failed' -f $failed
        $summary = $summary + ' ' + [char]0x00B7 + $failedLabel
    }
    return @{ Done = $done; Failed = $failed; Summary = $summary }
}

function _UnifyEmitItems {
    param($State)
    $counts = _UnifyItemsSummary -State $State
    $element = [ordered]@{
        type = 'items'
        summary = $counts.Summary
        done = $counts.Done
        total = $State.Items.Count
        items = @($State.Items)
    }
    _UnifySet -Id $State.Id -Element $element
}

function _UnifyItemsFind {
    param($State, $Name)
    $wanted = _UnifyTextValue $Name
    foreach ($item in $State.Items) {
        if ($item.name -eq $wanted) {
            return $item
        }
    }
    if ($State.Items.Count -ge 200) {
        return $null
    }
    $item = [ordered]@{ name = $wanted; state = 'pending' }
    [void]$State.Items.Add($item)
    return $item
}

function _UnifyItemsUpdate {
    param($State, [string]$Kind, $Name, $Value = $null)
    $item = _UnifyItemsFind -State $State -Name $Name
    if ($null -eq $item) {
        return
    }
    switch ($Kind) {
        'add' { $item.state = 'pending' }
        'start' {
            $item.state = 'active'
            if ($item.Contains('progress')) {
                $item.Remove('progress')
            }
        }
        'progress' {
            $item.state = 'active'
            $item.progress = _UnifyClamp -Value $Value -Low 0 -High 1
        }
        'done' {
            $item.state = 'done'
            if ($item.Contains('progress')) {
                $item.Remove('progress')
            }
            if ($null -ne $Value) {
                $item.value = _UnifyTextValue $Value
            }
        }
        'fail' {
            $item.state = 'failed'
            if ($item.Contains('progress')) {
                $item.Remove('progress')
            }
            if ($null -ne $Value) {
                $item.value = _UnifyTextValue $Value
            }
        }
    }
    _UnifyEmitItems -State $State
}

function Items {
    param([string]$Id, $Names = $null)
    $state = @{
        Id = $Id
        Items = [System.Collections.ArrayList]::new()
    }
    foreach ($name in @($Names)) {
        if ($null -eq $name) {
            continue
        }
        $item = [ordered]@{ name = _UnifyTextValue $name; state = 'pending' }
        [void]$state.Items.Add($item)
    }
    _UnifyEmitItems -State $state

    $object = [pscustomobject]@{ __state = $state }
    $object | Add-Member -MemberType ScriptMethod -Name add -Value {
        param($Name)
        _UnifyItemsUpdate -State $this.__state -Kind 'add' -Name $Name
    }
    $object | Add-Member -MemberType ScriptMethod -Name start -Value {
        param($Name)
        _UnifyItemsUpdate -State $this.__state -Kind 'start' -Name $Name
    }
    $object | Add-Member -MemberType ScriptMethod -Name progress -Value {
        param($Name, $Value)
        _UnifyItemsUpdate -State $this.__state -Kind 'progress' -Name $Name -Value $Value
    }
    $object | Add-Member -MemberType ScriptMethod -Name done -Value {
        param($Name, $Value)
        _UnifyItemsUpdate -State $this.__state -Kind 'done' -Name $Name -Value $Value
    }
    $object | Add-Member -MemberType ScriptMethod -Name fail -Value {
        param($Name, $Value)
        _UnifyItemsUpdate -State $this.__state -Kind 'fail' -Name $Name -Value $Value
    }
    return $object
}

# ---------------------------------------------------------------------------
# Chart
# ---------------------------------------------------------------------------

function _UnifyEmitChart {
    param($State)
    $element = [ordered]@{
        type = 'chart'
        label = $State.Label
        series = @($State.Series)
    }
    if ($null -ne $State.Unit) {
        $element.unit = $State.Unit
    }
    if ($null -ne $State.Target) {
        $element.target = $State.Target
    }
    if ($null -ne $State.Value) {
        $element.value = $State.Value
    }
    _UnifySet -Id $State.Id -Element $element
}

function _UnifyChartAdd {
    param($State, $Series, $Y)
    $target = $null
    if ($Series -is [int] -or $Series -is [long] -or $Series -is [double]) {
        $index = [int]$Series
        if ($index -ge 0 -and $index -lt $State.Series.Count) {
            $target = $State.Series[$index]
        }
    } else {
        $wanted = _UnifyTextValue $Series
        foreach ($item in $State.Series) {
            if ($item.name -eq $wanted) {
                $target = $item
                break
            }
        }
    }
    if ($null -eq $target) {
        return
    }
    $value = _UnifyNumber -Value $Y -Default ([double]::NaN)
    if ([double]::IsNaN($value)) {
        return
    }
    [void]$target.points.Add($value)
    while ($target.points.Count -gt 200) {
        $target.points.RemoveAt(0)
    }
    $State.Value = _UnifyTextValue $Y
    _UnifyEmitChart -State $State
}

function Chart {
    param([string]$Id, [string]$Label, $SeriesNames, $Unit = $null, $Target = $null)
    $state = @{
        Id = $Id
        Label = _UnifyTextValue $Label
        Unit = $null
        Target = $null
        Value = $null
        Series = [System.Collections.ArrayList]::new()
    }
    if ($null -ne $Unit) {
        $state.Unit = _UnifyTextValue $Unit
    }
    if ($null -ne $Target) {
        $state.Target = _UnifyNumber -Value $Target
    }
    $count = 0
    foreach ($name in @($SeriesNames)) {
        if ($count -ge 3) {
            break
        }
        [void]$state.Series.Add([ordered]@{
            name = _UnifyTextValue $name
            points = [System.Collections.ArrayList]::new()
        })
        $count += 1
    }
    _UnifyEmitChart -State $state

    $object = [pscustomobject]@{ __state = $state }
    $object | Add-Member -MemberType ScriptMethod -Name add -Value {
        param($Series, $Y)
        _UnifyChartAdd -State $this.__state -Series $Series -Y $Y
    }
    return $object
}

# ---------------------------------------------------------------------------
# One-call helpers
# ---------------------------------------------------------------------------

function text {
    param([string]$Id, $Value)
    _UnifySet -Id $Id -Element ([ordered]@{ type = 'text'; text = _UnifyTextValue $Value })
}

function preview {
    param([string]$Id, $Src, $Caption = $null, $Meta = $null, [switch]$Live, $LiveLabel = $null)
    $source = _UnifySource $Src
    if ($null -eq $source) {
        return
    }
    $element = [ordered]@{ type = 'preview'; src = $source }
    if ($null -ne $Caption) {
        $element.caption = _UnifyTextValue $Caption
    }
    if ($null -ne $Meta) {
        $element.meta = _UnifyTextValue $Meta
    }
    if ($Live) {
        $element.live = $true
        $element.liveLabel = 'Live'
        if ($null -ne $LiveLabel) {
            $element.liveLabel = _UnifyTextValue $LiveLabel
        }
    }
    _UnifySet -Id $Id -Element $element
}

function gallery {
    param([string]$Id, $Srcs, $Captions = $null)
    $labels = @($Captions)
    $items = [System.Collections.ArrayList]::new()
    $index = 0
    foreach ($src in @($Srcs)) {
        if ($index -ge 4) {
            break
        }
        $source = _UnifySource $src
        if ($null -ne $source) {
            $item = [ordered]@{ src = $source }
            if ($index -lt $labels.Count -and $null -ne $labels[$index]) {
                $item.caption = _UnifyTextValue $labels[$index]
            }
            [void]$items.Add($item)
        }
        $index += 1
    }
    if ($items.Count -eq 0) {
        return
    }
    _UnifySet -Id $Id -Element ([ordered]@{ type = 'gallery'; items = @($items) })
}

function candidates {
    param([string]$Id, $Entries, $Label = $null)
    $items = [System.Collections.ArrayList]::new()
    $index = 0
    foreach ($entry in @($Entries)) {
        if ($index -ge 4) {
            break
        }
        $index += 1
        $source = $null
        $score = $null
        $stateName = 'candidate'
        if ($entry -is [string]) {
            $source = _UnifySource $entry
        } else {
            $source = _UnifySource $entry.src
            if ($null -ne $entry.score) {
                $score = _UnifyTextValue $entry.score
            }
            if ($script:CandidateStates -contains $entry.state) {
                $stateName = $entry.state
            }
        }
        if ($null -eq $source) {
            continue
        }
        $item = [ordered]@{ src = $source; state = $stateName }
        if ($null -ne $score) {
            $item.score = $score
        }
        [void]$items.Add($item)
    }
    if ($items.Count -eq 0) {
        return
    }
    $element = [ordered]@{ type = 'candidates'; items = @($items) }
    if ($null -ne $Label) {
        $element.label = _UnifyTextValue $Label
    }
    _UnifySet -Id $Id -Element $element
}

function compare {
    param(
        [string]$Id,
        $Before,
        $After,
        $Mode = $null,
        $BeforeLabel = $null,
        $AfterLabel = $null,
        $Caption = $null
    )
    $beforeSource = _UnifySource $Before
    $afterSource = _UnifySource $After
    if ($null -eq $beforeSource -or $null -eq $afterSource) {
        return
    }
    $element = [ordered]@{ type = 'compare'; before = $beforeSource; after = $afterSource }
    if ($Mode -eq 'slider' -or $Mode -eq 'side') {
        $element.mode = $Mode
    }
    if ($null -ne $BeforeLabel) {
        $element.beforeLabel = _UnifyTextValue $BeforeLabel
    }
    if ($null -ne $AfterLabel) {
        $element.afterLabel = _UnifyTextValue $AfterLabel
    }
    if ($null -ne $Caption) {
        $element.caption = _UnifyTextValue $Caption
    }
    _UnifySet -Id $Id -Element $element
}

function stats {
    param([string]$Id, $Entries)
    $list = @($Entries)
    if ($Entries -is [System.Collections.IDictionary]) {
        $list = @(foreach ($key in $Entries.Keys) {
            [ordered]@{ label = $key; value = $Entries[$key] }
        })
    }
    $items = [System.Collections.ArrayList]::new()
    foreach ($entry in $list) {
        if ($items.Count -ge 4) {
            break
        }
        if ($null -eq $entry -or $null -eq $entry.label) {
            continue
        }
        $item = [ordered]@{
            label = _UnifyTextValue $entry.label
            value = _UnifyTextValue $entry.value
        }
        if ($null -ne $entry.delta) {
            $item.delta = _UnifyTextValue $entry.delta
        }
        if ($script:DeltaTones -contains $entry.tone) {
            $item.tone = $entry.tone
        }
        if ($null -ne $entry.trend) {
            $trend = @($entry.trend)
            $start = [Math]::Max(0, $trend.Count - 40)
            $points = [System.Collections.ArrayList]::new()
            for ($i = $start; $i -lt $trend.Count; $i += 1) {
                [void]$points.Add((_UnifyNumber -Value $trend[$i]))
            }
            $item.trend = @($points)
        }
        [void]$items.Add($item)
    }
    if ($items.Count -eq 0) {
        return
    }
    _UnifySet -Id $Id -Element ([ordered]@{ type = 'stats'; items = @($items) })
}

function notice {
    param([string]$Id, [string]$Tone, $Value, $Until = $null)
    $toneName = 'info'
    if ($script:Tones -contains $Tone) {
        $toneName = $Tone
    }
    $element = [ordered]@{ type = 'notice'; tone = $toneName; text = _UnifyTextValue $Value }
    if ($null -ne $Until) {
        $timestamp = _UnifyNumber -Value $Until
        if ($timestamp -gt 0) {
            $element.until = [long]$timestamp
        }
    }
    _UnifySet -Id $Id -Element $element
}

function table {
    param([string]$Id, $Columns, $Rows)
    $cleanColumns = [System.Collections.ArrayList]::new()
    foreach ($column in @($Columns)) {
        if ($cleanColumns.Count -ge 4) {
            break
        }
        [void]$cleanColumns.Add((_UnifyTextValue $column))
    }
    if ($cleanColumns.Count -eq 0) {
        return
    }
    $cleanRows = [System.Collections.ArrayList]::new()
    foreach ($row in @($Rows)) {
        if ($cleanRows.Count -ge 50) {
            break
        }
        $cells = [System.Collections.ArrayList]::new()
        foreach ($cell in @($row)) {
            if ($cell -is [System.Collections.IDictionary] -or $cell -is [pscustomobject]) {
                $cellText = ''
                $cellState = 'pending'
                if ($null -ne $cell.text) {
                    $cellText = $cell.text
                }
                if ($null -ne $cell.state) {
                    $cellState = _UnifyState $cell.state
                }
                [void]$cells.Add([ordered]@{ text = _UnifyTextValue $cellText; state = $cellState })
            } else {
                [void]$cells.Add((_UnifyTextValue $cell))
            }
        }
        [void]$cleanRows.Add(@($cells))
    }
    _UnifySet -Id $Id -Element ([ordered]@{
        type = 'table'
        columns = @($cleanColumns)
        rows = @($cleanRows)
    })
}

function properties {
    param([string]$Id, $Entries)
    $list = @($Entries)
    if ($Entries -is [System.Collections.IDictionary]) {
        $list = @(foreach ($key in $Entries.Keys) {
            [ordered]@{ key = $key; value = $Entries[$key] }
        })
    }
    $items = [System.Collections.ArrayList]::new()
    foreach ($entry in $list) {
        if ($items.Count -ge 12) {
            break
        }
        if ($null -eq $entry -or $null -eq $entry.key) {
            continue
        }
        $item = [ordered]@{
            key = _UnifyTextValue $entry.key
            value = _UnifyTextValue $entry.value
        }
        if ($entry.copy) {
            $item.copy = $true
        }
        [void]$items.Add($item)
    }
    if ($items.Count -eq 0) {
        return
    }
    _UnifySet -Id $Id -Element ([ordered]@{ type = 'properties'; items = @($items) })
}

function code {
    param(
        [string]$Id,
        $Value,
        $Path = $null,
        $Language = $null,
        [switch]$Diff,
        $Additions = $null,
        $Deletions = $null
    )
    $lines = (_UnifyTextValue -Value $Value -Limit 1000000) -split "`n"
    if ($lines.Count -gt 40) {
        $lines = $lines[0..39]
    }
    $element = [ordered]@{ type = 'code'; text = ($lines -join "`n") }
    if ($null -ne $Path) {
        $element.path = _UnifyTextValue $Path
    }
    if ($null -ne $Language) {
        $element.language = _UnifyTextValue $Language
    }
    if ($Diff) {
        $element.diff = $true
        if ($null -ne $Additions) {
            $element.additions = [int](_UnifyClamp -Value $Additions -Low 0 -High 1000000)
        }
        if ($null -ne $Deletions) {
            $element.deletions = [int](_UnifyClamp -Value $Deletions -Low 0 -High 1000000)
        }
    }
    _UnifySet -Id $Id -Element $element
}

function files {
    param([string]$Id, $Entries)
    $items = [System.Collections.ArrayList]::new()
    foreach ($entry in @($Entries)) {
        if ($items.Count -ge 50) {
            break
        }
        $source = $null
        $size = $null
        if ($entry -is [string]) {
            $source = _UnifySource $entry
        } else {
            $source = _UnifySource $entry.path
            if ($null -ne $entry.size) {
                $size = [long](_UnifyClamp -Value $entry.size -Low 0 -High 1000000000000000)
            }
        }
        if ($null -eq $source) {
            continue
        }
        $item = [ordered]@{ path = $source }
        if ($null -ne $size) {
            $item.size = $size
        }
        [void]$items.Add($item)
    }
    if ($items.Count -eq 0) {
        return
    }
    _UnifySet -Id $Id -Element ([ordered]@{ type = 'files'; items = @($items) })
}

function row {
    param([string]$Id, $Left, $Right)
    if ($null -eq $Left -or $null -eq $Right) {
        return
    }
    if (-not ($script:RowTypes -contains $Left.type) -or -not ($script:RowTypes -contains $Right.type)) {
        return
    }
    _UnifySet -Id $Id -Element ([ordered]@{ type = 'row'; items = @($Left, $Right) })
}

Export-ModuleMember -Function *
