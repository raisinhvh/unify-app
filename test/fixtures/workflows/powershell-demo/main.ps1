# Demo workflow: exercises most card elements. Runtime: Windows PowerShell 5.1+.

Import-Module (Join-Path $env:UNIFY_WORKFLOW_HELPERS 'UnifyWorkflow.psm1') -Force

$Png = [byte[]]@(
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 252, 207, 192, 80,
    15, 0, 4, 133, 1, 128, 132, 169, 140, 33, 0, 0, 0, 0, 73,
    69, 78, 68, 174, 66, 96, 130
)

$Args = $env:UNIFY_WORKFLOW_INPUTS | ConvertFrom-Json
$Title = 'PowerShell demo'
if ($null -ne $Args.title) {
    $Title = [string]$Args.title
}
$FrameCount = 3
if ($null -ne $Args.frames) {
    $FrameCount = [Math]::Max(1, [Math]::Min([int]$Args.frames, 3))
}
$RunDir = UnifyWorkflow\run_dir
if (-not (Test-Path $RunDir)) {
    [void](New-Item -ItemType Directory -Path $RunDir)
}

function Write-Png {
    param([string]$Path)
    [System.IO.File]::WriteAllBytes($Path, $Png)
}

$Before = Join-Path $RunDir 'before.png'
$After = Join-Path $RunDir 'after.png'
Write-Png $Before
Write-Png $After
$Frames = @(for ($index = 1; $index -le $FrameCount; $index += 1) {
    $path = Join-Path $RunDir ('frame-{0}.png' -f $index)
    Write-Png $path
    $path
})

UnifyWorkflow\text -Id 'text' -Value ($Title + ': building a tiny contact sheet.')
UnifyWorkflow\hide_log

$Steps = UnifyWorkflow\Steps -Id 'steps' -Labels @('Prepare', 'Render', 'Finish')
$Sub = $Steps.sub(1, @('Encode', 'Composite'))
$Steps.start(0)
Start-Sleep -Milliseconds 100
$Steps.done(0, '0.1 s')
$Steps.start(1)
$Sub.start(0)
Start-Sleep -Milliseconds 50
$Sub.done(0, 'png')
$Sub.start(1)
$Sub.fail(1, 'demo failure')
$Steps.fail(1, '1 of 2 failed')
$Steps.start(2)
$Steps.skip(2)

$Bar = UnifyWorkflow\Progress -Id 'progress' -Label 'Rendering frames' -Max $FrameCount
for ($index = 1; $index -le $FrameCount; $index += 1) {
    $eta = '{0:N2}s' -f (($FrameCount - $index) * 0.05)
    $Bar.update($index, '20/s', $eta)
    Start-Sleep -Milliseconds 50
}

$Stages = UnifyWorkflow\Progress -Id 'stages' -Label 'Pipeline' -Max @('Load', 'Render', 'Save')
for ($index = 0; $index -lt 3; $index += 1) {
    $Stages.stage($index)
    Start-Sleep -Milliseconds 50
}

$Items = UnifyWorkflow\Items -Id 'items' -Names @('alpha', 'beta', 'gamma')
$Items.start('alpha')
$Items.progress('alpha', 0.6)
$Items.done('alpha', '0.2 s')
$Items.start('beta')
Start-Sleep -Milliseconds 50
$Items.fail('beta', 'exploded')
$Items.start('gamma')
$Items.progress('gamma', 0.4)

$Chart = UnifyWorkflow\Chart -Id 'chart' -Label 'Throughput' -SeriesNames @('in', 'out') -Unit 'MB/s' -Target 10
for ($index = 0; $index -lt 5; $index += 1) {
    $Chart.add('in', $index * 2)
    $Chart.add('out', $index + 1)
    Start-Sleep -Milliseconds 20
}

UnifyWorkflow\preview -Id 'preview' -Src $Frames[0] -Caption 'Frame 1' -Meta '512 x 512' -Live -LiveLabel 'Live'
UnifyWorkflow\gallery -Id 'gallery' -Srcs $Frames -Captions @(for ($index = 1; $index -le $FrameCount; $index += 1) { 'Frame ' + $index })
UnifyWorkflow\candidates -Id 'candidates' -Label 'Picks' -Entries @(
    [ordered]@{ src = $Frames[0]; score = '0.92'; state = 'best' },
    [ordered]@{ src = $Frames[$FrameCount - 1]; score = '0.71'; state = 'candidate' }
)
UnifyWorkflow\compare -Id 'compare' -Before $Before -After $After -Mode 'slider' -BeforeLabel 'Before' -AfterLabel 'After' -Caption 'Placeholder pair'
UnifyWorkflow\stats -Id 'stats' -Entries @(
    [ordered]@{ label = 'Frames'; value = "$FrameCount"; delta = '+0'; tone = 'neutral'; trend = @(1, 2, 3) },
    [ordered]@{ label = 'Failed'; value = '1'; delta = '+1'; tone = 'error' }
)
$Until = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 5000
UnifyWorkflow\notice -Id 'notice' -Tone 'waiting' -Value 'Demo cooldown' -Until $Until
UnifyWorkflow\table -Id 'table' -Columns @('Name', 'State', 'Time') -Rows @(
    @('alpha', [ordered]@{ text = 'done'; state = 'done' }, '0.2 s'),
    @('beta', [ordered]@{ text = 'failed'; state = 'failed' }, '0.1 s')
)
UnifyWorkflow\properties -Id 'properties' -Entries @(
    [ordered]@{ key = 'Runtime'; value = 'powershell'; copy = $true },
    [ordered]@{ key = 'Frames'; value = "$FrameCount" }
)
UnifyWorkflow\code -Id 'code' -Value "Write-Host 'demo'`n# second line" -Path 'demo.ps1' -Language 'powershell'
UnifyWorkflow\files -Id 'files' -Entries @($Before, $After)
UnifyWorkflow\row -Id 'row' -Left ([ordered]@{ type = 'text'; text = 'Left cell' }) -Right ([ordered]@{ type = 'properties'; items = @([ordered]@{ key = 'k'; value = 'v' }) })
UnifyWorkflow\set -Id 'scratch' -Element ([ordered]@{ type = 'text'; text = 'temporary' })
UnifyWorkflow\remove -Id 'scratch'

UnifyWorkflow\result -Ok $true -Summary ('{0}: {1} frame(s) written' -f $Title, $FrameCount) -Outputs @{
    frames = $FrameCount
    output = $After
}
