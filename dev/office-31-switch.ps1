# 只填入本脚本配套测试新建的副本，不接触用户计划。
$ErrorActionPreference='Stop'
$dir=[IO.Path]::GetFullPath($env:HEXU_SWITCH_QA)
$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
if ([IO.Path]::GetDirectoryName($dir) -ne $temp -or [IO.Path]::GetFileName($dir) -notmatch '^hexu31-[a-zA-Z0-9_-]{6}$' -or (Get-Item -LiteralPath $dir).LinkType) {throw 'Unsupported test folder'}
if(Get-Process -Name WINPROJ -ErrorAction SilentlyContinue){throw 'Project is in use'}
$m=[Type]::Missing
$owned=$false
$app=New-Object -ComObject MSProject.Application
try {
  if ($app.Visible -or $app.Projects.Count) {throw 'Project is in use'}
  $owned=$true
  $app.AutomationSecurity=3
  $app.DisplayAlerts=$false
  $app.ScreenUpdating=$false
  $handover=$env:HEXU_TEST_HANDOVER -eq '1'
  $keys=if ($handover) { 'H' } else { 'A','B','C' }
  foreach ($key in $keys) {
    $file=Join-Path $dir ("QA-"+$key+".mpp")
    if ((Get-Item -LiteralPath $file).LinkType) {throw 'Unexpected test path'}
    if (!$app.FileOpenEx($file,$false,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) {throw 'Could not open fixture'}
    if ($app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $file) {throw 'Other file opened'}
    $plan=$app.ActiveProject
    if($plan.Tasks.Count -ne 0){throw 'Expected an empty plan'}
    $pm=@($plan.Resources | Where-Object {$_.Text30 -cmatch '^HS31\|[0-9a-f]{64}\|pm$'})
    if($pm.Count -ne 1){throw 'Expected one test manager'}
    $plan.ProjectStart=[datetime]::new(2027,8,18,8,0,0)
    if ($handover) {
      $person=@($plan.Resources | Where-Object {$_.Text30 -cmatch '^HS31\|[0-9a-f]{64}\|chen$'})
      if ($person.Count -ne 1) {throw 'Expected one test contributor'}
      foreach ($name in 'Previous','Transfer','Direct','Vendor') {
        $row=$plan.Tasks.Add($name)
        $row.Duration=600
        $row.Number1=10
        $row.Text4='开发'
        if ($name -eq 'Vendor') {
          $row.Duration=1440
          $row.Number1=2
          $row.Text20='交付单位'
          $row.Number10=24
          $row.Text21='30'
        }
        [void]$row.Assignments.Add($m,[int]$person[0].ID)
        $row.Work=[double]($row.Number1*60)
      }
      $row=$plan.Tasks.Add('Followup')
      $row.Duration=480
      $row.Number1=8
      $row.Text4='测试'
      $row.Predecessors='3,4'
      [void]$row.Assignments.Add($m,[int]$pm[0].ID)
      [void]$app.CalculateProject()
      [void]$app.BaselineSave($true,0,0,$false,$false,$false)
    } else {
      $row=$plan.Tasks.Add('Verify '+$key)
      $row.Duration=480
      $row.Number1=8
      $row.Text4='测试'
      [void]$row.Assignments.Add($m,[int]$pm[0].ID)
    }
    if($app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $file){throw 'File switched'}
    if(!$app.FileSave()){throw 'Cannot save the test plan'}
    [void]$app.FileCloseEx(0,$true)
  }
} finally {
  if ($owned -and $app.Projects.Count -eq 1 -and $app.ActiveProject.FullName -eq $file) { [void]$app.FileCloseEx(0,$true) }
  if ($owned -and !$app.Projects.Count) { [void]$app.Quit(0) }
  [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
}
