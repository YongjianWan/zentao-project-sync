# 仅由 office-native301.js 调用。使用空白模板生成虚构项目，不接收外部计划路径。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$dir = [IO.Path]::GetFullPath($env:HS_NATIVE_301)
if ([IO.Path]::GetFileName($dir) -notmatch '^native301-[A-Za-z0-9_-]{6}$') { throw '隔离验证目录无效' }
if ($env:HS_NATIVE_DO -notin @('setup','inspect')) { throw '验证阶段无效' }
if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { throw '有 Project 窗口正在运行。' }
$blank = Join-Path (Get-Location) 'templates\标准项目计划.mpp'
$m = [Type]::Missing
$owned = $false
function Open-Fixture($name,$readonly) {
    $path = Join-Path $dir ($name+'.mpp')
    if (!$readonly) { [IO.File]::Copy($blank,$path,$false) }
    if (!$app.FileOpenEx($path,$readonly,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) { throw '无法打开隔离夹具。' }
    if ($app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $path) { throw 'Project 窗口已切换。' }
}
function Close-Fixture {
    if ($app.Projects.Count -eq 1 -and $app.ActiveProject.FullName.StartsWith($dir + '\')) {
        [void]$app.FileCloseEx(0,$true)
    }
}
function Complete-Fixture {
    if ($app.Projects.Count -ne 1 -or !$app.ActiveProject.FullName.StartsWith($dir+'\')) { throw '文件已切换' }
    if (!$app.FileSave()) { throw '无法保存合成夹具。' }
    Close-Fixture
}
function New-PlanLine([string]$Name,[int]$Level) {
    $t=$app.ActiveProject.Tasks.Add($Name)
    $t.OutlineLevel=[int16]$Level
    $t.Manual=$true
    $t.Start=[datetime]::new(2026,12,15,8,0,0)
    $t.Finish=[datetime]::new(2026,12,18,17,0,0)
    return $t
}
function Get-Stamp($date) {
    if ($date -is [datetime]) { return $date.ToString('yyyy-MM-dd HH:mm:ss',[Globalization.CultureInfo]::InvariantCulture) }
    return ''
}
function Get-NativeState($t) {
    return [pscustomobject]@{
        uid=[int]$t.UniqueID; name=[string]$t.Name; id=[string]$t.Text1
        actual=([double]$t.ActualWork/60.0); remaining=([double]$t.RemainingWork/60.0)
        work=([double]$t.Work/60.0); percent=[int]$t.PercentComplete; workPercent=[int]$t.PercentWorkComplete
        actualStart=Get-Stamp $t.ActualStart; actualFinish=Get-Stamp $t.ActualFinish
        nativeStart=Get-Stamp $t.Start; nativeFinish=Get-Stamp $t.Finish
        baselineWork=([double]$t.BaselineWork/60.0); baselineStart=Get-Stamp $t.BaselineStart
        baselineFinish=Get-Stamp $t.BaselineFinish; baseline1Start=Get-Stamp $t.Baseline1Start
        manual=[bool]$t.Manual; milestone=[bool]$t.Milestone; predecessorUids=[string]$t.UniqueIDPredecessors
        assigned=[int]$t.Assignments.Count; note=[string]$t.Notes; localLabel=[string]$t.Text10
        calendar=[string]$t.Calendar
    }
}
function Export-NativeView([string]$Name) {
    # 仅在只读副本的当前视图展示原生列，不保存质量核对视图。
    $p=$app.ActiveProject
    $table=$p.TaskTables.Item($p.CurrentTable)
    $cols=$table.TableFields
    for ($i=$cols.Count;$i -gt 3;$i--) { [void]$cols.Item($i).Delete() }
    $cols.Item(3).Width=25
    $spec=@(
        @('pjTaskActualWork',12,'实际工时'),@('pjTaskRemainingWork',12,'剩余工时'),
        @('pjTaskPercentWorkComplete',14,'工时完成率'),@('pjTaskPercentComplete',14,'工期完成率'),
        @('pjTaskActualStart',21,'实际开始'),@('pjTaskActualFinish',21,'实际完成')
    )
    foreach ($item in $spec) {
        $field=[int][enum]::Parse([Microsoft.Office.Interop.MSProject.PjField],$item[0])
        [void]$cols.Add($field,1,$item[1],$item[2],1)
    }
    $table.DateFormat=0
    [void]$table.Apply()
    [void]$app.SetSplitBar(9)
    [void]$app.SelectRow(1,$false,($p.Tasks.Count-1))
    $path=Join-Path $dir ($Name+'.gif')
    if ((Test-Path -LiteralPath $path) -or !$app.EditCopyPicture($false,2,$true,[datetime]::new(2026,12,14),[datetime]::new(2026,12,27),$path,3)) { throw '甘特视图导出失败' }
}
$app = New-Object -ComObject MSProject.Application
try {
    if ($app.Projects.Count -ne 0 -or $app.Visible) { throw '必须使用新的隐藏 Project 实例' }
    $owned=$true
    $app.AutomationSecurity=3
    $app.DisplayAlerts=$false
    $app.ScreenUpdating=$false
    if ($env:HS_NATIVE_DO -eq 'setup') {
        Open-Fixture 'source' $false
        $p=$app.ActiveProject
        $p.Title='登录服务 · 隔离验证'
        $p.ProjectStart=[datetime]::new(2026,12,15,8,0,0)
        $stage=New-PlanLine '一期 · 身份认证' 1
        $stage.Manual=$false
        $parent=New-PlanLine '登录开发' 2
        $parent.Number1=16
        $parent.Text1='101'
        $parent.Text2='fixture-101'
        $parent.Text3='source'
        $parent.Text4='开发'
        $parent.Text5='lin'
        $parent.Text6='待开始'
        $parent.Text10='自定义标识不被占用'
        $parent.Notes='登录开发按 16 小时估算。'
        $parent.RemainingWork=[double]960
        $parent.Baseline1Start=$parent.Start
        $after=New-PlanLine '整体验收' 2
        $after.Predecessors='2'
        $after.Duration=0
        $after.Start=[datetime]::new(2026,12,23,17,0,0)
        $after.Milestone=$true
        $after.Notes='保留项目依赖与原计划的里程碑'
        [void]$app.BaselineSave($true,0,0,$false,$false,$false)
        Complete-Fixture
        Open-Fixture 'resources' $false
        $p=$app.ActiveProject
        $p.ProjectStart=[datetime]::new(2026,12,15,8,0,0)
        $a=New-PlanLine '单人计划' 1
        $a.ResourceNames='lin'
        $a.Work=[double]960
        $b=New-PlanLine '多人分配不自动改' 1
        $b.ResourceNames='chen,xu'
        $c=New-PlanLine '本机独立备注' 1
        $c.Text4='管理'
        $c.Text10='保留自定义值'
        $c.Notes='不参与进度同步'
        $d=New-PlanLine '成本受保护' 1
        $d.FixedCost=[double]50
        [void]$app.BaselineSave($true,0,0,$false,$false,$false)
        Complete-Fixture
    } else {
        $all=[ordered]@{}
        foreach ($file in @('source','login','afterCancel','active','closed','resumed','fromHistory','complete','resources','resourceResult','nested')) {
            Open-Fixture $file $true
            $p=$app.ActiveProject
            $rows=[Collections.Generic.List[object]]::new()
            foreach ($t in $p.Tasks) { if ($null -ne $t) { $rows.Add((Get-NativeState $t)) } }
            $all[$file]=[pscustomobject]@{project=(Get-NativeState $p.ProjectSummaryTask);rows=$rows.ToArray()}
            if ($file -in @('login','afterCancel','resumed','complete')) { Export-NativeView $file }
            Close-Fixture
        }
        [Console]::Out.Write(($all|ConvertTo-Json -Depth 8 -Compress))
    }
} finally {
    try {
        if ($owned) {
            Close-Fixture
            if ($app.Projects.Count -eq 0 -and !$app.Visible) { [void]$app.Quit(0) }
            else { $app.ScreenUpdating=$true;$app.DisplayAlerts=$true }
        }
    } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
}
