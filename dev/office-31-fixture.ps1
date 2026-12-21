# 只在 office-31.js 创建的隔离目录下从空白样本创建虚构用例。
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($env:HS_OFFICE_31 -notmatch '^suite-[A-Za-z0-9_-]{6}$') { throw '请从 dev/office-31.js 运行。' }
$dir = [IO.Path]::GetFullPath((Join-Path (Get-Location) ('..\film\v3\qa\office31\' + $env:HS_OFFICE_31)))
if (!(Test-Path -LiteralPath $dir -PathType Container) -or (Get-Item -LiteralPath $dir).LinkType) { throw '验证目录不存在。' }
if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { throw 'Project 正在运行。' }
$m=[Type]::Missing
$owned=$false
$workFile=$null
function Close-TestPlan {
    if ($app.Projects.Count -eq 1 -and $app.ActiveProject.FullName -eq $workFile) { [void]$app.FileCloseEx(0,$true) }
}
function New-CheckPlan($Name) {
    $script:workFile=Join-Path $dir ($Name + '.mpp')
    [IO.File]::Copy((Join-Path $dir 'prepared.mpp'),$workFile,$false)
    if (!$app.FileOpenEx($workFile,$false,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) { throw '无法打开测试副本。' }
    if ($app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $workFile) { throw '文件被切换。' }
    $script:plan=$app.ActiveProject
    $plan.ProjectStart=[datetime]::new(2027,8,18,8,0,0)
    if ($plan.NewTasksCreatedAsManual -or [int]$plan.DefaultTaskType -ne 1 -or $plan.DefaultEffortDriven) { throw '模板默认值异常。' }
}
function Save-TestPlan {
    if ($app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $workFile) { throw '文件被切换。' }
    if (!$app.FileSave()) { throw '文件保存失败。' }
    Close-TestPlan
}
function Add-CheckRow([string]$Name,[int]$Level,[int]$Resource) {
    $t=$plan.Tasks.Add($Name)
    $t.OutlineLevel=[int16]$Level
    $t.Duration=1440
    $t.Number1=2
    $t.Text4='开发'
    if ($Resource) { [void]$t.Assignments.Add($m,[int]$plan.Resources.Item($Resource).ID) }
    return $t
}
$app=New-Object -ComObject MSProject.Application
try {
    if ($app.Projects.Count -or $app.Visible) { throw 'Project 已打开。' }
    $owned=$true
    $app.AutomationSecurity=3
    $app.DisplayAlerts=$false
    $app.ScreenUpdating=$false
    if ($env:HS_OFFICE_JOIN -eq '1') {
        New-CheckPlan 'join'
        $rid=@{}
        foreach ($res in $plan.Resources) {
            if ($res.Text30 -cmatch '^HS31\|[0-9a-f]{64}\|(pm31|chen|xu)$') { $rid[$Matches[1]]=[int]$res.ID }
        }
        if ($rid.Count -ne 3 -or $plan.Tasks.Count) { throw '联调仅适用含 pm31、chen、xu 的空白测试主计划。' }
        $a=Add-CheckRow '外部接口' 1 $rid['chen']
        $a.Text20='星港集成'
        $a.Work=[double]120
        $a.Notes='外部约定三个工作日，内部合计跟进两小时。'
        $b=Add-CheckRow '系统测试' 1 $rid['xu']
        $b.Text4='测试'
        $b.Duration=480
        $b.Number1=8
        $b.Work=[double]480
        $b.Predecessors='1'
        $c=Add-CheckRow '交付准备' 1 $rid['pm31']
        $c.Manual=$true
        $c.Start=[datetime]::new(2027,8,30,8,0,0)
        $c.Finish=[datetime]::new(2027,8,31,17,0,0)
        $c.Text4='事务'
        $c.Work=[double]120
        [void]$app.BaselineSave($true,0,0,$false,$false,$false)
        Save-TestPlan
        return
    }
    New-CheckPlan 'picked'
    $a=Add-CheckRow '外部接口' 1 1
    $a.Text20='星港集成'
    $a.Text10='不属于合序的原有字段'
    $a.Notes='独立验收'
    $b=Add-CheckRow '系统测试' 1 0
    $b.Duration=480
    $b.Predecessors='1'
    $c=Add-CheckRow '手动交付' 1 0
    $c.Manual=$true
    $c.Start=[datetime]::new(2027,8,30,8,0,0)
    $c.Finish=[datetime]::new(2027,8,31,17,0,0)
    $c.Text4='管理'
    $plan.Resources.Item(2).MaxUnits=0.5
    if (!$app.BaseCalendarCreate('验证个人日历',$plan.Calendar.Name)) { throw '测试日历未创建。' }
    $plan.Resources.Item(2).BaseCalendar='验证个人日历'
    [void]$app.BaselineSave($true,0,0,$false,$false,$false)
    Save-TestPlan
    foreach ($mode in @('base','summary','cost','multi')) {
        New-CheckPlan $mode
        $p=Add-CheckRow '父项' 1 1
        $p.Text1='401'
        $p.Text2='fixture-401'
        $p.Text3='31'
        $p.Work=[double]120
        if ($mode -eq 'cost') { $p.FixedCost=10 }
        if ($mode -eq 'multi') { [void]$p.Assignments.Add($m,[int]$plan.Resources.Item(3).ID) }
        [void]$app.BaselineSave($true,0,0,$false,$false,$false)
        if ($mode -ne 'base') {
            $a=Add-CheckRow '明细甲' 2 1
            $a.Work=[double]60
            $b=Add-CheckRow '明细乙' 2 3
            $b.Work=[double]60
        }
        Save-TestPlan
    }
    New-CheckPlan 'private'
    $r=$plan.Resources.Add('张工')
    $a=Add-CheckRow '人工指定' 1 4
    $a.Text5='person-a'
    Save-TestPlan
    New-CheckPlan 'legacy'
    [void]$app.CustomFieldRename(205521140,'已有资源标签')
    [void]$app.CustomFieldRename(188744006,'其他用途')
    $a=Add-CheckRow '原有版本' 1 0
    $a.Text20='专用值'
    $a.Text21='不是进度'
    $a.Text22='原用途甲'
    $a.Text23='原用途乙'
    $a.Number10=151
    $a.Text5='person-c'
    Save-TestPlan
} finally {
    try {
        if ($owned) {
            Close-TestPlan
            if (!$app.Projects.Count -and !$app.Visible) { [void]$app.Quit(0) }
            else { $app.DisplayAlerts=$true; $app.ScreenUpdating=$true }
        }
    } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
}
