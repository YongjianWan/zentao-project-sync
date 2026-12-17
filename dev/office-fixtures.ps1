# 测试用合成计划。只使用仓库模板和 Node 生成的空目录。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($env:HEXU_OFFICE_FIXTURE -notmatch '^native-[a-zA-Z0-9_-]{6}$') { throw '隔离目录无效。' }
$dir = Join-Path (Get-Location) ('dist\office-qa\' + $env:HEXU_OFFICE_FIXTURE)
if (!(Test-Path -LiteralPath $dir -PathType Container)) { throw '请通过 dev/office-verify.js 调用。' }
$source = Join-Path (Get-Location) 'templates\示例项目计划.mpp'
$blank = Join-Path (Get-Location) 'templates\标准项目计划.mpp'
$m = [Type]::Missing
if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { throw '已有 Project 窗口，请先保存并退出。' }
function Open-Fixture([string]$Path) {
    if (!$app.FileOpenEx($Path,$true,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) { throw '无法打开样例。' }
}
function Save-Fixture([string]$Name) {
    $path = Join-Path $dir ($Name + '.mpp')
    if ((Test-Path -LiteralPath $path) -or !$app.FileSaveAs($path,0)) { throw '目标已存在或创建失败。' }
    [void]$app.FileCloseEx(0,$true)
}
$app = New-Object -ComObject MSProject.Application
try {
    $app.Visible=$false
    $app.DisplayAlerts=$false
    $app.AutomationSecurity=3
    $app.ScreenUpdating=$false
    if ($env:HEXU_OFFICE_ACTION -eq 'create') {
        Open-Fixture $source
        $plan=$app.ActiveProject
        $row=$plan.Tasks.Item(4)
        $row.ResourceNames='chen'
        $row.Work=960
        $row.Text10='局部标签：不受合序管理'
        $row.Notes='原计划备注 & <业务> 保持不变'
        $plan.Tasks.Item(5).ResourceNames='lin,xu'
        $plan.Tasks.Item(6).PercentComplete=50
        $plan.Tasks.Item(6).ActualWork=120
        $empty=$plan.Tasks.Add('日期待定')
        $empty.OutlineLevel=1
        $empty.Manual=$true
        $empty.StartText='待定'
        $empty.FinishText='待定'
        Save-Fixture 'resources'
        Open-Fixture $source
        [void]$app.CustomFieldRename(188743731,'既有其他用途')
        Save-Fixture 'foreign'
        if ($env:HEXU_OFFICE_LARGE -eq '1') {
            Open-Fixture $blank
            $plan=$app.ActiveProject
            $plan.ProjectStart=[datetime]::new(2027,1,4,8,0,0)
            for ($i=0;$i -lt 500;$i++) {
                $n=$i+1
                $task=$plan.Tasks.Add(('工单联调 ' + $n))
                if ($i % 50 -eq 0) {
                    $task.OutlineLevel=1
                    $task.Manual=$false
                    $task.Name='模块 ' + $n
                } else {
                    $task.OutlineLevel=2
                    $task.Manual=$true
                    $task.Start=[datetime]::new(2027,1,4,8,0,0)
                    $task.Finish=[datetime]::new(2027,1,5,17,0,0)
                    $task.Text4='开发'
                    $task.Text5='chen'
                    $task.Number1=8
                }
            }
            Save-Fixture 'large'
        }
    } elseif ($env:HEXU_OFFICE_ACTION -eq 'inspect') {
        $samples = @()
        foreach ($name in @('resources','children','repeat')) {
            Open-Fixture (Join-Path $dir ($name+'.mpp'))
            $plan=$app.ActiveProject
            $rows=[Collections.Generic.List[object]]::new()
            foreach($row in $plan.Tasks) {
                if (!$row) { continue }
                $rows.Add([pscustomobject]@{
                    uid=[int]$row.UniqueID;level=[int]$row.OutlineLevel;summary=[bool]$row.Summary
                    id=[string]$row.Text1;pred=[string]$row.UniqueIDPredecessors
                    date=[string]$row.BaselineFinish;label=[string]$row.Text10
                    owner=[string]$row.Text5;notes=[string]$row.Notes;hours=[double]$row.Work/60
                    assignments=[int]$row.Assignments.Count;estimated=[double]$row.Number1
                })
            }
            $samples+=@([pscustomobject]@{name=$name;rows=$rows.ToArray()})
            [void]$app.FileCloseEx(0,$true)
        }
        [Console]::Out.Write(($samples | ConvertTo-Json -Depth 6 -Compress))
    } else { throw '测试阶段不受支持。' }
} finally {
    try { [void]$app.Quit(0) } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
}
