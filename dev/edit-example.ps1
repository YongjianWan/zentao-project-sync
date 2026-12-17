# 仅对本轮验证目录内已发布的示例副本模拟项目经理在 Project 中亲自编辑。
$ErrorActionPreference = 'Stop'
if ($env:HEXU_EDIT_RUN -notmatch '^api-[-_a-zA-Z0-9]{6}$') { throw 'Invalid test run' }
$dir = Join-Path (Get-Location) ('dist\hexu-review\'+$env:HEXU_EDIT_RUN)
$inputPath = Join-Path $dir '项目 1 & 安全测试.mpp'
if (!(Test-Path -LiteralPath $inputPath -PathType Leaf)) {throw 'Missing QA copy'}
if(Get-Process -Name WINPROJ -ErrorAction SilentlyContinue){throw '已有 Project 窗口'}
$m=[Type]::Missing
$app=New-Object -ComObject MSProject.Application
try {
    if($app.Projects.Count -gt 0){throw '发现其他计划，不能接管'}
    $app.Visible=$false
    $app.DisplayAlerts=$false
    $app.AutomationSecurity=3
    $app.ScreenUpdating=$false
    if (!$app.FileOpenEx($inputPath,$false,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) {throw 'Open failure'}
    $plan=$app.ActiveProject
    if($plan.FullName -ne $inputPath -or $app.Projects.Count -ne 1 -or $plan.Tasks.Count -ne 16){throw 'Not synthetic fixture'}
    $row=$plan.Tasks.UniqueID(5)
    if($row.Text1 -ne '803'){throw 'Wrong sample'}
    $row.Name='优化登录异常提示与重试'
    $row.Finish=[datetime]::new(2027,1,11,17,0,0)
    $new=$plan.Tasks.Add('补录 · 联调紧急处置',16)
    $new.Manual=$true
    $new.OutlineLevel=2
    $new.Start=[datetime]::new(2027,1,28,8,0,0)
    $new.Finish=[datetime]::new(2027,1,28,10,0,0)
    $new.Text4='开发'
    $new.Text5='lin'
    $new.Number1=2
    $new.PercentComplete=100
    $new.Notes='现场已处理，保留演示记录'
    if($app.ActiveProject.FullName -ne $inputPath){throw 'Active document changed'}
    [void]$app.FileSave()
    [void]$app.FileCloseEx(0,$true)
} finally {
    if($app.Projects.Count -eq 0 -or ($app.Projects.Count -eq 1 -and $app.ActiveProject.FullName -eq $inputPath)){[void]$app.Quit(0)}
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
}
