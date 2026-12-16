#Requires -Version 5.1
# 仅供 browser-flow.js 调用，输入限定在本次合成任务验证的临时目录内。
param([ValidateSet('edit','reopen')][string]$Phase)
$ErrorActionPreference='Stop'
if ($env:SYNC_FIXTURE_NAME -notmatch '^独立验证 & [a-zA-Z0-9_-]{6}$') { throw '验证目录无效' }
$dir=Join-Path (Split-Path -Parent $PSScriptRoot) ('dist\review\'+$env:SYNC_FIXTURE_NAME)
$src=Join-Path $dir $(if($Phase -eq 'edit'){'office-source.xml'}else{'office-merged.xml'})
$dst=Join-Path $dir $(if($Phase -eq 'edit'){'office-edited.xml'}else{'office-reopened.xml'})
if ((Test-Path -LiteralPath $dst) -or !(Test-Path -LiteralPath $src)) { throw '临时文件不符合要求' }
if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { throw '已有 Project 进程，不操作。' }
$app=New-Object -ComObject MSProject.Application
try {
    $app.Visible=$false
    $app.DisplayAlerts=$false
    $m=[Type]::Missing
    if (!$app.FileOpenEx($src,$true,$m,$m,$m,$m,$m,$m,$m,'MSProject.XML')) {throw '打开失败'}
    $one=$app.ActiveProject.Tasks.Item(1)
    if($one.Text1 -ne '101'){throw '首行任务 ID 与合成样本不同。'}
    if($Phase -eq 'edit'){
        $one.Name='实际编辑与核对'
        $one.Notes='Only in Project'
    }else{
        if($one.Name -ne '实际编辑与核对' -or $one.Notes -notmatch 'Only in Project'){throw '本地改动丢失'}
        if($app.ActiveProject.Tasks.Item(2).Assignments.Item(1).ResourceName -ne 'dev1'){throw '未保留禅道改派'}
    }
    if(!$app.FileSaveAs($dst,0,$m,$m,$m,$m,$m,$m,$m,'MSProject.XML')){throw '另存失败'}
}finally{
    try{[void]$app.Quit(0)}finally{[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)}
}
