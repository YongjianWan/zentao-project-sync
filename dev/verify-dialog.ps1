# 仅点击本轮隔离测试 EXE 自己打开的选择框，不操作其他窗口。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class HexuDialogAction {
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
}
"@
$path = [System.IO.Path]::GetFullPath($env:HEXU_TEST_PLAN)
$root = [System.IO.Path]::GetFullPath($env:HEXU_TEST_ROOT) + '\'
if (!$path.StartsWith($root,[StringComparison]::OrdinalIgnoreCase) -or !(Test-Path -LiteralPath $path -PathType Leaf) -or [IO.Path]::GetExtension($path) -ne '.mpp') { throw 'Invalid test plan' }
$owner = [int]$env:HEXU_TEST_OWNER
function Get-WindowField([System.Windows.Automation.AutomationElement]$Window,[string]$Id){
    $cond=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $Id)
    return $Window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$cond)
}
$retry=$env:HEXU_RECHECK_ONLY -eq '1'
$end = (Get-Date).AddSeconds($(if($retry){3}else{12}))
do {
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $owner AND Name = 'powershell.exe'"
    foreach($process in $children){
       $pidTest = [int]$process.ProcessId
       $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$pidTest)
       $wins = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$cond)
       foreach($win in $wins){
          $windowClass=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')
          $w=$win.FindFirst([System.Windows.Automation.TreeScope]::Subtree,$windowClass)
          if (!$w -or $w.Current.Name -ne '选择已保存并关闭的 Project 主计划') {continue}
          $editId=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'1148')
          $editType=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
          $edit=$w.FindFirst([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.AndCondition]::new($editId,$editType))
          $ok=Get-WindowField $w '1'
          if(!$edit -or !$ok -or !$edit.Current.IsEnabled -or !$ok.Current.IsEnabled){continue}
          Start-Sleep -Milliseconds 950
          $inputPattern=$edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
          # 系统切换到指定目录时会缩短文本或重选文件。始终重新填入本轮受控的绝对路径并逐字核验。
          $edit.SetFocus()
          $h=[IntPtr]$edit.Current.NativeWindowHandle
          if($h -eq [IntPtr]::Zero -or $edit.Current.ProcessId -ne $pidTest){throw 'Unconfirmed dialog'}
          [void][HexuDialogAction]::SendMessage($h,177,[IntPtr]0,[IntPtr](-1))
          foreach($c in $path.ToCharArray()){[void][HexuDialogAction]::SendMessage($h,258,[IntPtr][int]$c,[IntPtr]1)}
          Start-Sleep -Milliseconds 300
          if($inputPattern.Current.Value -ne $path){ throw 'Plan selection mismatch' }
          Start-Sleep -Milliseconds 350
          if($inputPattern.Current.Value -ne $path){throw 'Plan selection changed'}
          [void][HexuDialogAction]::PostMessage($h,256,[IntPtr]13,[IntPtr]1)
          [void][HexuDialogAction]::PostMessage($h,257,[IntPtr]13,[IntPtr]1)
          # 首次激活前系统可能只确认路径补全。仅在同一选择框、同一测试路径下复核并再次点打开。
          Start-Sleep -Milliseconds 1000
          try {
              if($w.Current.Name -eq '选择已保存并关闭的 Project 主计划' -and $inputPattern.Current.Value -eq $path -and $ok.Current.IsEnabled){
                  $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
              }
          } catch [System.Windows.Automation.ElementNotAvailableException] { }
          Write-Output 'selected'
          exit 0
       }
    }
    if($retry -and !$children){exit 0}
    Start-Sleep -Milliseconds 200
}while((Get-Date) -lt $end)
throw 'No matching isolated file dialog'
