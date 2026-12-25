# 合序 · Project 桌面读写桥。由 office.js 传入本机私有副本与结构化参数。
# 仅可由 Windows PowerShell 5.1 在隔离实例中运行，所有动态数据都从标准输入解析。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$phase = '启动 Project'
$m = [Type]::Missing
$mutex = $null
$owned = $false
$started = $false
$app = $null
$fields = [ordered]@{
    id='Text1'; key='Text2'; stamp='Text3'; type='Text4'; owner='Text5'; status='Text6'; assignee='Text7'
    realStarted='Text8'; finishedDate='Text9'; estimate='Number1'; consumed='Number2'; left='Number3'; progress='Number4'
}
# Project 的 Text1...Text6 字段编号不连续。按原生编号校验别名，避免误写其他项目已有字段。
$aliases = @(
    @(188743731,'禅道编号'), @(188743734,'合序标识'), @(188743737,'合序批次'),
    @(188743740,'业务类型'), @(188743743,'计划负责人'), @(188743746,'执行状态'),
    @(188743747,'当前处理人'), @(188743748,'禅道实际开始'), @(188743749,'禅道实际完成'),
    @(188743767,'估算小时'), @(188743768,'已耗小时'), @(188743769,'剩余小时'), @(188743770,'执行进度')
)
$extensions = @(
    @(188744006,'外部单位'), @(188744007,'交付进度'), @(188743986,'外部估算小时'), @(205521140,'合序人员标识'),
    @(188744008,'禅道预计开始'), @(188744009,'禅道截止')
)
$schema31 = $false
$scheduleChecks = @{}
$caller = $null
$registered = $false
$savedDigest = $null

function Stop-OfficePlan([string]$Reason) { throw ('HS|' + $Reason) }
function Assert-OfficeRequest {
    if (!$caller -or $caller.HasExited -or
        [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge [long]$request.control.deadline) {
        Stop-OfficePlan 'Project 处理超时或宿主已退出，已停止处理本轮副本。'
    }
}
function Get-OfficeDigest([string]$File) {
    $stream = [IO.File]::OpenRead($File)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose(); $stream.Dispose() }
}
function Test-PrivateFolder {
    $folder = [IO.Path]::GetDirectoryName($workFile)
    $marker = [IO.Path]::Combine($folder,'.hexu-run')
    if ($folder -ne [Environment]::CurrentDirectory -or
        ($request.control.nonce -cnotmatch '^[0-9a-f-]{36}$') -or
        ([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint) -or
        ([IO.File]::GetAttributes($marker) -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    return ([IO.FileInfo]::new($marker).Length -eq 36 -and [IO.File]::ReadAllText($marker) -ceq $request.control.nonce)
}
function Release-AbandonedCopy {
    # 仅宿主已退出时接管本轮副本。不能扫描 TEMP，也不猜测其他进程的文件归属。
    $folder=[IO.Path]::GetDirectoryName($workFile)
    $expected=@{'working.mpp'=$request.control.source; 'bridge.ps1'=$request.control.script}
    if ($savedDigest) { $expected['working.mpp']=$savedDigest }
    for ($attempt=0; $attempt -lt 6; $attempt++) {
        try {
            if (!(Test-PrivateFolder)) { return }
            foreach ($name in @('working.mpp','bridge.ps1')) {
                $file = [IO.Path]::Combine($folder,$name)
                if (![IO.File]::Exists($file)) { continue }
                if (([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) -or
                    (Get-OfficeDigest $file) -cne $expected[$name]) { return }
                [IO.File]::Delete($file)
            }
            [IO.File]::Delete([IO.Path]::Combine($folder,'.hexu-run'))
            [Environment]::CurrentDirectory = [IO.Path]::GetDirectoryName($folder)
            [IO.Directory]::Delete($folder,$false)
            return
        } catch { Start-Sleep -Milliseconds (150 * ($attempt+1)) }
    }
}
function Trace-OfficeStep([string]$Point) {
    if ($env:HS_OFFICE_DEV -eq '1') { [Console]::Error.WriteLine('Project ' + $Point) }
}

# Only fixed phases and counts cross the progress channel. Never emit names or paths.
function Report-TemplateProgress([string]$Step, [int]$Count) {
    if (!$script:reportTemplate) { return }
    if ($Count -eq 0 -or $Count -eq $script:directoryCount -or ($Count % 25) -eq 0) {
        [Console]::Error.WriteLine(('HEXU_PROGRESS {0} {1}' -f $Step,$Count))
    }
}

# 某些 Project 16 构建在关闭全部文件、销毁最后一个主窗口后仍阻塞在 Quit。
# 仅跟踪本次 COM 新建的隐藏自动化进程。在业务文件已关闭后才登记一次性窗口标识。
# 未能证明归属、存在窗口或副本仍被占用时，保持普通退出流程，绝不按程序名结束应用。
function New-ExitWitness {
    if ($app.Projects.Count -or $app.Visible) { return }
    $processes = @(Get-Process -Name WINPROJ -ErrorAction SilentlyContinue)
    if ($processes.Count -ne 1 -or $processes[0].StartTime.ToUniversalTime() -lt $createdAfter) { return }
    $instance=$processes[0]
    $command=(Get-CimInstance Win32_Process -Filter ('ProcessId = '+$instance.Id)).CommandLine
    if (!$command -or $command -notmatch '(?i)\s[-/]Embedding\s*$') { return }
    $tag = 'Hexu-Private-' + [Guid]::NewGuid().ToString('N')
    $title = $app.Caption
    try {
        if ($app.Projects.Count -or $app.Visible) { return }
        $app.Caption=$tag
        if ($app.Caption -cne $tag) { return }
        return [HexuPrivateExit]::Match($instance,$tag,$workFile)
    } finally { $app.Caption=$title }
}
function Initialize-OfficeWitness {
    Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public sealed class HexuPrivateExit {
    private delegate bool Visit(IntPtr h,IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit callback,IntPtr arg);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder b,int n);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder b,int n);
    private Process child;
    private IntPtr main;
    private string file;
    private volatile bool recovered;
    private ManualResetEvent finished=new ManualResetEvent(false);
    public static HexuPrivateExit Match(Process process,string label,string file) {
        if(process.HasExited || process.Handle==IntPtr.Zero || process.MainWindowHandle!=IntPtr.Zero ||
           !String.Equals(process.ProcessName,"WINPROJ",StringComparison.OrdinalIgnoreCase)) return null;
        var w=new HexuPrivateExit{child=process,file=file};
        return w.Inspect(label) && w.main!=IntPtr.Zero ? w : null;
    }
    private bool Inspect(string label) {
        var ok=true;
        var complete=EnumWindows((h,param)=>{
            uint pid; GetWindowThreadProcessId(h,out pid);
            if(pid!=child.Id) return true;
            var name=new StringBuilder(256);
            GetClassName(h,name,256);
            if(IsWindowVisible(h) || name.Length==0 || name.ToString()=="#32770") ok=false;
            if(name.ToString().StartsWith("JWinproj",StringComparison.OrdinalIgnoreCase)) {
                if(label==null || main!=IntPtr.Zero) ok=false;
                else {
                    GetWindowText(h,name,256);
                    if(!name.ToString().Contains(label)) ok=false;
                    else main=h;
                }
            }
            return true;
        },IntPtr.Zero);
        return ok && complete;
    }
    private bool Detached() {
        if(child.HasExited || IsWindow(main)) return false;
        child.Refresh();
        return child.MainWindowHandle==IntPtr.Zero && Inspect(null);
    }
    public void AwaitQuit() {
        ThreadPool.QueueUserWorkItem(_=>{
            try {
                if(child.WaitForExit(12000) || !Detached()) return;
                // 再确认一次，且必须能独占打开本轮私有文件。保有原进程句柄，避免 PID 重用。
                using(var copy=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.None)) {
                    if(child.WaitForExit(1000) || !Detached()) return;
                    child.Kill();
                    recovered=child.WaitForExit(3500);
                }
            } catch { /* 任何核验失败都不能重试退出其他进程。 */ }
            finally {finished.Set();}
        });
    }
    public bool Confirmed() { return finished.WaitOne(5000) && recovered; }
}
"@
}
function Get-PlanDate($Value) {
    if ($Value -is [datetime]) { return $Value.ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture) }
    return ''
}
function ConvertTo-PlanTime([string]$DateText, $Previous, [int]$DefaultHour) {
    $day = [datetime]::ParseExact($DateText, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    if ($Previous -is [datetime]) { return $day.Add($Previous.TimeOfDay) }
    return $day.AddHours($DefaultHour)
}
function Test-Ownership {
    Assert-OfficeRequest
    if ($app.Visible -or $app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $workFile) {
        Stop-OfficePlan 'Project 活动文件已切换。请关闭其他窗口后重试。'
    }
}
function Open-PrivateCopy([bool]$ReadOnly) {
    Assert-OfficeRequest
    # NoAuto 禁止 Auto_Open，pjDoNotOpenPool 禁止打开共享资源池。
    if (!$app.FileOpenEx($workFile,$ReadOnly,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) {
        Stop-OfficePlan 'Project 无法打开这份计划。请先在桌面版检查文件格式、加密及保护状态。'
    }
    Test-Ownership
    $plan = $app.ActiveProject
    $script:hasDateReview=($app.CustomFieldGetName(188744010) -ceq '交期核对' -and !$app.CustomFieldGetFormula(188744010))
    if ($plan.Subprojects.Count -gt 0 -or $plan.ServerPath -or ($plan.ResourcePoolName -and $plan.ResourcePoolName -ne $plan.FullName)) {
        Stop-OfficePlan '请使用独立的本机 MPP。含外部子项目或 Project Server 关联的计划不能安全处理。'
    }
    foreach ($alias in $aliases) {
        if ($app.CustomFieldGetName($alias[0]) -cne $alias[1] -or $app.CustomFieldGetFormula($alias[0])) {
            Stop-OfficePlan ('未找到标准列「' + $alias[1] + '」或该列已设公式。请使用合序标准模板，勿覆盖已有自定义字段。')
        }
    }
    # 3.0.1 模板可继续同步，但已有的同编号自定义列不属于合序。
    $script:schema31 = $true
    foreach ($alias in $extensions) {
        if ($app.CustomFieldGetName($alias[0]) -cne $alias[1] -or $app.CustomFieldGetFormula($alias[0])) {
            $script:schema31 = $false
        }
    }
}

function Read-OfficeResources {
    $script:byResource = @{}
    $script:byAccount = @{}
    $all = [Collections.Generic.List[object]]::new()
    foreach ($r in $app.ActiveProject.Resources) {
        Assert-OfficeRequest
        if ($null -eq $r) { continue }
        $uid = [int]$r.UniqueID
        $account = ''
        $site = ''
        if ($schema31 -and $r.Text30) {
            if ([string]$r.Text30 -cnotmatch '^HS31\|([0-9a-f]{64})\|([^|\x00-\x1f\x7f]+)$' -or [int]$r.Type -ne 0) {
                Stop-OfficePlan ('资源 UID ' + $uid + ' 的人员标识无效，请在资源表核实账号和来源站点。')
            }
            $site = $Matches[1]
            $account = $Matches[2]
            if ($byAccount.ContainsKey($account)) { Stop-OfficePlan '同一人员标识出现多次，请核实资源表，不能按姓名合并。' }
            $byAccount[$account] = $r
        }
        $record = [pscustomobject]@{
            uid=$uid; name=[string]$r.Name; account=$account; siteKey=$site; managed=[bool]$account
            maxUnits=[double]$r.MaxUnits; overallocated=[bool]$r.Overallocated; calendar=[string]$r.BaseCalendar
        }
        $byResource[$uid] = $record
        $all.Add($record)
        if ($script:reportTemplate) { Report-TemplateProgress 'read' $all.Count }
    }
    return $all.ToArray()
}

function Sync-OfficeDirectory($Directory, $Resources) {
    if (!$schema31) { Stop-OfficePlan '当前主计划没有完整的 3.1 人员列。请从新版标准模板编制，原文件保留不动。' }
    $script:phase = '更新本机 Project 资源目录'
    $usedNames = @{}
    foreach ($r in $Resources) {
        if ($r.managed -and $r.siteKey -cne $Directory.siteKey) {
            Stop-OfficePlan '人员目录来自其他禅道站点，请返回原站点核对。'
        }
        $usedNames[$r.name] = $r.account
    }
    $table = $app.ActiveProject.Resources
    $written = 0
    Report-TemplateProgress 'write' 0
    foreach ($person in $Directory.users) {
        Assert-OfficeRequest
        $account = [string]$person.account
        $identity = 'HS31|' + $Directory.siteKey + '|' + $account
        $display = [string]$person.realname
        # Project 的资源名称以系统列表分隔符分隔分配，方括号还用于表示单位。
        $display = $display.Replace(',','，').Replace(';','；').Replace('[','【').Replace(']','】')
        $name = $account
        if ($display -and $display -cne $account -and ($display.Length + $account.Length + 3) -le 255) {
            $name = $display + ' (' + $account + ')'
        }
        if ($usedNames.ContainsKey($name) -and $usedNames[$name] -cne $account) {
            Stop-OfficePlan ('资源名称「' + $name + '」与已有人员冲突，请在资源表核实，不能按姓名覆盖。')
        }
        $existing = $byAccount[$account]
        if ($existing) {
            if ([string]$existing.Text30 -cne $identity) { Stop-OfficePlan '账号身份或来源站点与原资源不符。' }
            if ([string]$existing.Name -cne $name) { $existing.Name = $name }
        } else {
            $existing = $table.Add($name)
            $existing.Text30 = $identity
            $byAccount[$account] = $existing
        }
        if ([string]$existing.Name -cne $name -or [string]$existing.Text30 -cne $identity) {
            Stop-OfficePlan ('目录账号「' + $account + '」未能在资源表中准确保存。')
        }
        $usedNames[$name] = $account
        if ($script:reportTemplate) {
            $written++
            Report-TemplateProgress 'write' $written
        }
    }
}

function Set-OfficeAssignment($Task, $Changes, $Prior) {
    if (!$Changes.resourceAccount) { return }
    $r = $byAccount[[string]$Changes.resourceAccount]
    $uid = [int]$Task.UniqueID
    $script:phase = '设置任务 UID ' + $uid + ' 的资源'
    if (!$schema31 -or !$r -or $Task.Summary -or $Task.Milestone -or !$Task.Active -or
        $Prior.nativeRisk -or $Task.Assignments.Count -gt 1 -or [double]$Task.ActualWork -gt 0 -or
        $Task.ActualStart -is [datetime] -or $Task.ActualFinish -is [datetime] -or [double]$Task.Cost -gt 0) {
        Stop-OfficePlan ('任务 UID ' + $uid + ' 已有实际记录、成本、复杂分配或非执行明细，不能自动更换资源。')
    }
    $work = [double]$Task.Work
    if ($Task.Assignments.Count) {
        $a = $Task.Assignments.Item(1)
        if (!$Prior.resourceAccount -or [double]$a.ActualWork -gt 0 -or $a.ActualStart -is [datetime]) {
            Stop-OfficePlan ('任务 UID ' + $uid + ' 的原分配未经核实或已有报工。请核对资源和历史记录。')
        }
        if ($a.ResourceUniqueID -ne $r.UniqueID) { $a.ResourceID = [int]$r.ID }
    } else {
        $a = $Task.Assignments.Add($m,[int]$r.ID)
    }
    # 无执行反馈时保持原工时。尚未安排工时的计划取 Number1，只算内部投入。
    # 明细有经过核实的执行数据时，下方 Set-NativeExecution 按绝对值写回。
    if (!$Changes.native) {
        if ($work -le 0) { $work = [double]$Task.Number1 * 60.0 }
        if ($work -le 0) { Stop-OfficePlan ('任务 UID ' + $uid + ' 缺少内部估算，不能把全部工期记入个人工时。') }
        if ([math]::Abs([double]$Task.Work - $work) -gt 0.00001) { $Task.Work = $work }
    }
}

function Clear-SummaryLoad($Task) {
    $uid = [int]$Task.UniqueID
    $script:phase = '核实汇总任务 UID ' + $uid + ' 的原生分配'
    if (!$Task.Summary -or $Task.Assignments.Count -ne 1 -or !$Task.Active -or $Task.Milestone) {
        Stop-OfficePlan ('任务 UID ' + $uid + ' 不是可释放的单人汇总分配。')
    }
    $a = $Task.Assignments.Item(1)
    if ([double]$a.ActualWork -gt 0 -or $a.ActualStart -is [datetime] -or $a.ActualFinish -is [datetime] -or
        [int]$a.Resource.Type -ne 0 -or [double]$a.ActualWorkProtected -gt 0 -or [double]$a.Cost -gt 0 -or
        [double]$a.OvertimeWork -gt 0 -or [int]$a.WorkContour -ne 0 -or [double]$Task.FixedCost -gt 0) {
        Stop-OfficePlan ('任务 UID ' + $uid + ' 的父行分配已有实际记录、成本或复杂工时，无法无损转为汇总。')
    }
    # 保留原分配、原 UID 和比较基准。汇总行调零时须暂时采用自动排程。
    $manual = [bool]$Task.Manual
    if ($manual) { $Task.Manual = $false }
    $a.Units = 0
    if ($manual) { $Task.Manual = $true }
    if ([double]$a.Work -ne 0 -or $Task.Milestone) { Stop-OfficePlan '父任务无法安全转为汇总。请核对原有资源分配。' }
}


function Get-PlanTimestamp($Value) {
    if ($Value -is [datetime]) { return $Value.ToString('yyyy-MM-dd HH:mm:ss',[Globalization.CultureInfo]::InvariantCulture) }
    return ''
}
function ConvertTo-WallTime([string]$Value) {
    return [datetime]::ParseExact($Value,'yyyy-MM-dd HH:mm:ss',[Globalization.CultureInfo]::InvariantCulture)
}
function Add-ExecutionFields($Row,$Task) {
    $Row['schema31'] = $schema31
    $Row['taskType'] = @('fixedUnits','fixedDuration','fixedWork')[[int]$Task.Type]
    $Row['constraintType'] = [int]$Task.ConstraintType
    $Row['constraintDate'] = Get-PlanTimestamp $Task.ConstraintDate
    $Row['overallocated'] = [bool]$Task.Overallocated
    $Row['actual'] = [double]$Task.ActualWork / 60.0
    $Row['remaining'] = [double]$Task.RemainingWork / 60.0
    $Row['work'] = [double]$Task.Work / 60.0
    $Row['percent'] = [double]$Task.PercentComplete
    $Row['workPercent'] = [double]$Task.PercentWorkComplete
    $Row['nativeStart'] = Get-PlanTimestamp $Task.Start
    $Row['nativeFinish'] = Get-PlanTimestamp $Task.Finish
    $Row['actualStart'] = Get-PlanTimestamp $Task.ActualStart
    $Row['actualFinish'] = Get-PlanTimestamp $Task.ActualFinish
    $Row['actualDurationHours'] = [double]$Task.ActualDuration / 60.0
    $Row['remainingDurationHours'] = [double]$Task.RemainingDuration / 60.0
    $Row['manual'] = [bool]$Task.Manual
    $Row['active'] = [bool]$Task.Active
    $Row['baselineStart'] = Get-PlanTimestamp $Task.BaselineStart
    $Row['baselineFinish'] = Get-PlanTimestamp $Task.BaselineFinish
    $Row['baselineWork'] = [double]$Task.BaselineWork / 60.0
    $Row['hasBaseline'] = [bool]($Row.baselineStart -or $Row.baselineFinish)
    $Row['calendar'] = [string]$Task.Calendar
    $assignments = [Collections.Generic.List[object]]::new()
    foreach ($a in $Task.Assignments) {
        if ($null -eq $a) { continue }
        $assignments.Add([pscustomobject]@{
            uid=[int]$a.ResourceUniqueID; assignmentUid=[int]$a.UniqueID; units=[double]$a.Units
            work=([double]$a.Work/60.0);actual=([double]$a.ActualWork/60.0);remaining=([double]$a.RemainingWork/60.0)
            baselineWork=([double]$a.BaselineWork/60.0); baselineStart=(Get-PlanTimestamp $a.BaselineStart); baselineFinish=(Get-PlanTimestamp $a.BaselineFinish)
        })
        if ([int]$a.WorkContour -ne 0 -or [int]$a.Resource.Type -ne 0 -or [double]$a.ActualWorkProtected -gt 0) {
            $Row['nativeRisk'] = '原生资源含非均匀分布、材料、成本或受保护实际值，请核实分配明细后再同步。'
        }
    }
    $Row['nativeAssignments'] = $assignments.Count
    $Row['nativeResources'] = $assignments.ToArray()
    $Row['resourceAccount'] = ''
    $Row['resourceName'] = ''
    if ($assignments.Count -eq 1) {
        $r = $byResource[$assignments[0].uid]
        $Row['resourceName'] = [string]$r.name
        $Row['resourceAccount'] = [string]$r.account
        if (!$Row.owner -and $r.account) { $Row['owner'] = $r.account }
    }
    if (!$Row.summary) {
        $complex = !$Row.active -or [double]$Task.OvertimeWork -gt 0 -or
            [double]$Task.Cost -gt 0 -or [double]$Task.ActualWorkProtected -gt 0
        # 顺序接力时每项资源可产生一段。签名和上次绑定仍须匹配，多余的拆分不得续写。
        if ($assignments.Count -gt 1 -and $Task.SplitParts.Count -le $assignments.Count -and
            !$complex -and !$Row.nativeRisk -and $schema31 -and
            !$Row.manual -and !$Task.EffortDriven -and $Row.taskType -eq 'fixedDuration' -and !$Row.vendor) {
            $shape = [Collections.Generic.List[string]]::new()
            foreach ($segment in $Task.SplitParts) {
                $shape.Add('S|' + (Get-PlanTimestamp $segment.Start) + '|' + (Get-PlanTimestamp $segment.Finish))
            }
            foreach ($a in $Task.Assignments) {
                $shape.Add('A|' + $a.UniqueID + '|' + (Get-PlanTimestamp $a.Start) + '|' +
                    (Get-PlanTimestamp $a.Finish) + '|' + [string]$a.Delay)
            }
            $Row['allocationSafe'] = $true
            $Row['allocationShape'] = ($shape -join ';')
        }
        if ($complex -or $Task.SplitParts.Count -gt 1 -or $assignments.Count -gt 1) {
            $Row['nativeRisk'] = '请先核对非活动任务、多资源、拆分工时、加班、成本或受保护记录，不能自动覆盖。'
        }
        if ($Row.nativeRisk -or ($assignments.Count -gt 0 -and ($Row.actual -gt 0 -or ($Row.baselineWork -gt 0 -and !$schema31)))) {
            $Row['splitRisk'] = '原任务含实际资源分配、比较基准工时或成本等历史，请先核对分配归属，避免重复计时。'
        }
    }
}
function Read-ProjectSummary {
    $t = $app.ActiveProject.ProjectSummaryTask
    $info = [ordered]@{
        uid=0; parentUid=0; level=0; name=[string]$app.ActiveProject.Title
        start=(Get-PlanDate $t.Start);finish=(Get-PlanDate $t.Finish);summary=$true
        durationHours=([double]$t.Duration / 60.0)
        workingDays=$null
    }
    # Project 按项目日历给出真实工作分钟。一天的长度采用该文件的设置，
    # 不将自然日或固定八小时制代入。没有任务或缺失有效起止时保持空值。
    try {
        $p=$app.ActiveProject
        $hours=[double]$p.HoursPerDay
        if ($p.Tasks.Count -gt 0 -and $t.Start -is [datetime] -and $t.Finish -is [datetime] -and
            $t.Finish -ge $t.Start -and $hours -gt 0) {
            $minutes=$app.DateDifference($t.Start,$t.Finish,$p.Calendar)
            if ($null -ne $minutes -and [double]$minutes -ge 0) {
                $info['workingDays']=[math]::Round(([double]$minutes / ($hours*60.0)),6)
            }
        }
    } catch { Trace-OfficeStep 'calendar-days-unavailable' }
    Add-ExecutionFields $info $t
    return [pscustomobject]$info
}

function Read-PlanRows {
    Test-Ownership
    $resources = @(Read-OfficeResources)
    $tasks = $app.ActiveProject.Tasks
    $rows = [Collections.Generic.List[object]]::new()
    $parents = [int[]]::new(130)
    $previous = 0
    foreach ($t in $tasks) {
        # Project 允许空白分隔行，保留原行，不给空白行创建编号。
        Assert-OfficeRequest
        if ($null -eq $t) { continue }
        $uid = [int]$t.UniqueID
        $level = [int]$t.OutlineLevel
        if ($level -le 0 -or $level -gt 128 -or $level -gt $previous + 1 -or $uid -le 0) {
            Stop-OfficePlan '存在无效任务层级或标识。请在 Project 中展开全部任务并检查缩进。'
        }
        if ($t.ExternalTask -or $t.Subproject) { Stop-OfficePlan '计划含跨项目任务，请先检查外部依赖。' }
        $parentUid = $parents[$level-1]
        $previous = $level
        $parents[$level] = $uid
        $start = if ($t.IsStartValid) { Get-PlanDate $t.Start } else { '' }
        $finish = if ($t.IsFinishValid) { Get-PlanDate $t.Finish } else { '' }
        # 读取真实前置集合，避免从“4FS+1d,5SS”等本地化文本中猜测编号。
        $predecessors = [Collections.Generic.List[int]]::new()
        if ($t.UniqueIDPredecessors) {
            foreach ($linked in $t.PredecessorTasks) {
                if ($linked -and [int]$linked.UniqueID -gt 0) { $predecessors.Add([int]$linked.UniqueID) }
            }
        }
        $duration = if ($t.IsDurationValid) { [double]$t.Duration / 60.0 } else { $null }
        $row = [ordered]@{
            uid=$uid; parentUid=$parentUid; level=$level; name=[string]$t.Name
            start=$start; finish=$finish; summary=[bool]$t.Summary; milestone=[bool]$t.Milestone
            notes=[string]$t.Notes
            predecessors=$predecessors.ToArray(); durationHours=$duration
        }
        foreach ($key in $fields.Keys) {
            $field = $fields[$key]
            if ($field.StartsWith('Number')) { $row[$key] = [double]$t.$field }
            else { $row[$key] = [string]$t.$field }
        }
        $row['ownerText'] = $row.owner
        $row['vendor'] = ''
        $row['vendorHours'] = [double]0
        $row['vendorProgress'] = $null
        $row['planStart'] = ''
        $row['planFinish'] = ''
        if ($schema31) {
            $row['planStart'] = [string]$t.Text22
            $row['planFinish'] = [string]$t.Text23
            if($hasDateReview){$row['dateReview']=[string]$t.Text24}
            $row['vendor'] = [string]$t.Text20
            $row['vendorHours'] = [double]$t.Number10
            $value = ([string]$t.Text21).Trim()
            if ($value) {
                if ($value -notmatch '^\d{1,3}(\.\d+)?\s*[%％]?$' -or [double]($value -replace '[%％]$','') -gt 100) {
                    Stop-OfficePlan ('任务 UID ' + $uid + ' 的交付进度无效，请填 0 到 100 的百分数或留空。')
                }
                $row['vendorProgress'] = [double]($value -replace '[%％]$','')
            }
        }
        Add-ExecutionFields $row $t
        $rows.Add([pscustomobject]$row)
    }
    return [pscustomobject]@{rows=$rows.ToArray(); version=[string]$app.Version; projectSummary=(Read-ProjectSummary); resources=$resources; schema31=$schema31}
}

function Get-TaskMinutes($Task, [datetime]$Start, [datetime]$Finish) {
    $calendar = $app.ActiveProject.Calendar
    foreach ($candidate in $app.ActiveProject.BaseCalendars) {
        if ($candidate.Name -eq $Task.Calendar) { $calendar = $candidate; break }
    }
    return [int]$app.DateDifference($Start,$Finish,$calendar)
}

function Set-PlanFields($Task, $Changes, [bool]$NewRow) {
    $updates = $Changes.PSObject.Properties
    # 禅道计划镜像只在对应别名存在时由已核实的反馈写入。与实际、基准及重算日期互不代填。
    if ($null -ne $updates['planStart'] -or $null -ne $updates['planFinish']) {
        if (!$schema31) { Stop-OfficePlan '当前计划未启用预计日期镜像，不能覆盖其他自定义字段。' }
        if ($null -ne $updates['planStart']) { $Task.Text22 = [string]$Changes.planStart }
        if ($null -ne $updates['planFinish']) { $Task.Text23 = [string]$Changes.planFinish }
    }
    if ($null -ne $updates['vendor'] -or $null -ne $updates['vendorHours'] -or $null -ne $updates['vendorProgress']) {
        if (!$schema31) { Stop-OfficePlan '当前计划未启用 3.1 外部交付列，不能覆盖其他自定义字段。' }
        if ($null -ne $updates['vendor']) { $Task.Text20 = [string]$Changes.vendor }
        if ($null -ne $updates['vendorHours']) { $Task.Number10 = [double]$Changes.vendorHours }
        if ($null -ne $updates['vendorProgress']) {
            if ($null -eq $Changes.vendorProgress) { $Task.Text21 = '' }
            else { $Task.Text21 = ([double]$Changes.vendorProgress).ToString('R',[Globalization.CultureInfo]::InvariantCulture) }
        }
    }
    if (!$NewRow -and $null -ne $updates['name'] -and $Task.Name -cne $Changes.name) { $Task.Name = [string]$Changes.name }
    if ($null -ne $updates['start'] -or $null -ne $updates['finish']) {
        if ($Task.Summary) { Stop-OfficePlan '汇总日期由子任务决定，请调整子任务的日期。' }
        $oldStart = $Task.Start
        $oldFinish = $Task.Finish
        $newStart = if ($null -ne $updates['start']) {
            ConvertTo-PlanTime $Changes.start $(if (!$NewRow) { $oldStart }) 8
        } else { $oldStart }
        $newFinish = if ($null -ne $updates['finish']) {
            ConvertTo-PlanTime $Changes.finish $(if (!$NewRow) { $oldFinish }) 17
        } else { $oldFinish }
        if ($newStart -isnot [datetime] -or $newFinish -isnot [datetime] -or $newFinish -lt $newStart) {
            Stop-OfficePlan '任务起止时间无效，请检查计划日期与原有工作时段。'
        }
        $external = $schema31 -and ([string]$Task.Text20).Trim() -and !$Task.Manual -and [int]$Task.Type -eq 1
        $oldRemaining = [double]$Task.RemainingWork
        if ($external -and $Task.ActualStart -is [datetime] -and ($newStart -ne $oldStart -or $Task.ActualFinish -is [datetime])) {
            Stop-OfficePlan '不能调整已有实际开始或已经完成的外部跟进记录，请核对交付期与真实起止。'
        }
        if (!$Task.Manual -and $schema31 -and !$Task.Milestone -and ($Task.ActualStart -isnot [datetime] -or $external)) {
            # 自动排程的 Start / Finish 是相互约束的计算值。逐个设置会把三天变成
            # 截止日当天的一天，还会平白新增完成限制。按任务或项目日历求工期。
            $minutes = Get-TaskMinutes $Task $newStart $newFinish
            if ($minutes -le 0) { Stop-OfficePlan '所选任务时段没有工作时间，请核对项目日历。' }
            if ([int]$Task.Duration -ne $minutes) { $Task.Duration = $minutes }
            if ($Task.Start -ne $newStart) {
                if (!$NewRow -and [int]$Task.ConstraintType -in @(2,3)) { Stop-OfficePlan '任务已有固定日期限制，请在 Project 核对。' }
                $Task.Start = $newStart
            }
            # 延长供应商交付期时，Project 可能把整段新增时间算给内部人员。
            # 已有反馈由下方按禅道绝对值重放，只改日期则恢复原剩余，不新增跟进工时。
            if ($external -and !$NewRow -and !$Changes.native -and [math]::Abs([double]$Task.RemainingWork-$oldRemaining) -gt 0.00001) {
                if ($Task.Assignments.Count -gt 1) { Stop-OfficePlan '外部任务有多个内部资源，无法自动分摊改期后的跟进工时。' }
                $Task.RemainingWork = $oldRemaining
            }
        } else {
            if ($oldStart -ne $newStart -or !$Task.IsStartValid) { $Task.Start = $newStart }
            if ($Task.Finish -ne $newFinish -or !$Task.IsFinishValid) { $Task.Finish = $newFinish }
        }
    }
    foreach ($key in $fields.Keys) {
        if ($null -eq $updates[$key]) { continue }
        $property = $fields[$key]
        $value = $updates[$key].Value
        if ($property.StartsWith('Number')) {
            if ([double]$Task.$property -ne [double]$value) { $Task.$property = [double]$value }
        } elseif ([string]$Task.$property -cne [string]$value) {
            if (($key -eq 'id' -or $key -eq 'key') -and $Task.$property) {
                Stop-OfficePlan '已绑定的任务编号或永久标识不能修改。请恢复原计划。'
            }
            $Task.$property = [string]$value
        }
    }
    if ($NewRow -and $Changes.notes) { $Task.Notes = [string]$Changes.notes }
}


# 从 Project 的实际工作日历取下一段工作的起点，跨午休、下班和周末时不能直接加自然小时。
function Get-NextWorkingMinute([datetime]$After, $Calendar) {
    $next = [datetime]$app.DateAdd($After,1,$Calendar)
    return $next.AddMinutes(-1)
}

# 核实逐人逐日投入。pjAssignmentTimescaledActualWork=10、pjTimescaleDays=4，返回分钟。
# 只查日志涵盖的区间。合计还必须与整条分配一致，区间外即使有一天历史也不能漏过。
function Test-AssignmentDays($Assignment, $Part, [bool]$Before) {
    $expected = @{}
    foreach ($day in $Part.days) { $expected[[string]$day.date] = [double]$day.hours * 60 }
    if (!$expected.Count) {
        if ([double]$Assignment.ActualWork -gt 0) { Stop-OfficePlan '【工时归属】原资源已有未能核实的投入。' }
        return
    }
    $dates = @($expected.Keys | Sort-Object)
    $start = ConvertTo-PlanTime $dates[0] $null 0
    $finish = (ConvertTo-PlanTime $dates[-1] $null 0).AddDays(1).AddMinutes(-1)
    $sum = [double]0
    foreach ($cell in $Assignment.TimeScaleData($start,$finish,10,4,1)) {
        $minutes = [double]$cell.Value
        if (!$minutes) { continue }
        $date = Get-PlanDate $cell.StartDate
        $limit = [double]$expected[$date]
        if (!$limit -or $minutes -gt ($limit+0.5) -or (!$Before -and [math]::Abs($minutes-$limit) -gt 0.5)) {
            Stop-OfficePlan '【工时归属】Project 每日投入与报工日期或小时不一致。请核实补录、日历或手工分配。'
        }
        $expected.Remove($date)
        $sum += $minutes
    }
    if ((!$Before -and $expected.Count) -or [math]::Abs($sum-[double]$Assignment.ActualWork) -gt 0.5) {
        Stop-OfficePlan '【工时归属】未能完整核实该资源的逐日实际工时。'
    }
}

function Set-AssignedExecution($Task,$Native,$Prior) {
    $script:phase = '【工时归属】重算任务 UID ' + $Task.UniqueID + ' 的人员投入'
    if (!$schema31 -or !$Prior.id -or $Prior.vendor -or $Task.Text20 -or $Task.Manual -or
        [int]$Task.Type -ne 1 -or $Task.EffortDriven -or ($Prior.nativeRisk -and !$Prior.allocationSafe) -or
        [double]$Task.Cost -gt 0 -or [double]$Task.ActualWorkProtected -gt 0 -or
        ($Prior.actualStart -and $Prior.actualStart -ne $Native.realStarted) -or
        ($Prior.actualFinish -and $Prior.actualFinish -ne $Native.finishedDate)) {
        Stop-OfficePlan '【工时归属】当前分配有历史时刻、成本或排程保护，不能按人重写。'
    }
    $calendar = $app.ActiveProject.Calendar
    foreach ($candidate in $app.ActiveProject.BaseCalendars) {
        if ($candidate.Name -eq $Task.Calendar) { $calendar = $candidate; break }
    }
    $wanted=@{}
    $sequence=@{}
    foreach ($part in $Native.allocations) {
        $res = $byAccount[[string]$part.account]
        $identity = 'HS31|' + $request.directory.siteKey + '|' + $part.account
        if (!$res -or [string]$res.Text30 -cne $identity -or [double]$res.MaxUnits -lt 1) {
            Stop-OfficePlan '【工时归属】未能确认分配账号或资源最大单位，请核对人员及可用时间。'
        }
        $wanted[[int]$res.UniqueID]=$part
        $sequence[[string]$part.account]=$sequence.Count
    }
    $assigned=@{}
    foreach ($a in $Task.Assignments) {
        $uid=[int]$a.ResourceUniqueID
        $part=$wanted[$uid]
        if (!$part -or [double]$a.Units -ne 1 -or [double]$a.ActualWork -gt ([double]$part.actual*60+0.5) -or [double]$a.Cost -gt 0 -or
            [double]$a.ActualWorkProtected -gt 0 -or [int]$a.WorkContour -ne 0 -or [double]$a.OvertimeWork -gt 0) {
            Stop-OfficePlan '【工时归属】原分配存在特殊投入比例、成本或无法核实的工时，不自动改动。'
        }
        if ([double]$a.ActualWork -gt 0) { Test-AssignmentDays $a $part $true }
        $assigned[$uid]=$a
    }
    # 同一天保留来源顺序，不凭账号字典序重排实际投入。
    $orderByDay = @{Expression={if ($_.days.Count) { @($_.days.date | Sort-Object)[0] } else {'9999-12-31'}}}
    $ordered = @($Native.allocations | Sort-Object $orderByDay,@{Expression={$sequence[[string]$_.account]}})
    $when = ConvertTo-WallTime $Native.realStarted
    $cursor = $when
    # 临时按固定单位排程，避免把接手人的开始偏移量叠加到整个任务的工期。
    # 绝不删除原分配；旧 UID、基准、日期约束和每个人的累计工时均在保存重开后复核。
    $Task.Type=0
    $Task.EffortDriven=$false
    foreach ($part in $ordered) {
        $res=$byAccount[[string]$part.account]
        $uid=[int]$res.UniqueID
        if (!$assigned[$uid]) {
            $new=$Task.Assignments.Add($m,[int]$res.ID)
            if ([double]$new.Units -ne 1) { $new.Units=[double]1 }
            $assigned[$uid]=$new
        }
    }
    foreach ($part in $ordered) {
        $a=$assigned[[int]$byAccount[[string]$part.account].UniqueID]
        $minutes=([double]$part.actual+[double]$part.remaining)*60
        if ([math]::Abs([double]$a.Work-$minutes) -gt 0.00001) { $a.Work=[double]$minutes }
    }
    [void]$app.CalculateProject()
    foreach ($part in $ordered) {
        $a=$assigned[[int]$byAccount[[string]$part.account].UniqueID]
        $anchor=$cursor
        if ($part.days.Count) {
            $day=@($part.days.date | Sort-Object)[0]
            $startDay=ConvertTo-PlanTime $day $null 0
            if ($startDay -gt $anchor) { $anchor=$startDay }
        }
        $minutes=[double]$part.actual*60
        $from=Get-NextWorkingMinute $anchor $calendar
        if ($a.ActualStart -is [datetime]) { $from=$a.ActualStart }
        else {
            # 日志只提供日期。末人尚未开始时，按任务真实结束与 Project 日历排布日内工时。
            if ($Native.finishedDate -and $part.account -ceq $ordered[-1].account -and $minutes -gt 0) {
                $end = ConvertTo-WallTime $Native.finishedDate
                if ([datetime]$app.DateAdd($from,$minutes,$calendar) -lt $end) {
                    $from = [datetime]$app.DateSubtract($end,$minutes,$calendar)
                }
            }
            if ($a.Start -ne $from) { $a.Start=$from }
        }
        if ($minutes -gt 0) { $cursor=[datetime]$app.DateAdd($from,$minutes,$calendar) }
    }
    [void]$app.CalculateProject()
    $Task.Type=1
    $Task.EffortDriven=$false
    foreach ($part in $ordered) {
        $a=$assigned[[int]$byAccount[[string]$part.account].UniqueID]
        $actual=[double]$part.actual*60
        $remaining=[double]$part.remaining*60
        if ([math]::Abs([double]$a.ActualWork-$actual) -gt 0.00001) { $a.ActualWork=$actual }
        if ([math]::Abs([double]$a.RemainingWork-$remaining) -gt 0.00001) { $a.RemainingWork=$remaining }
    }
}

# 原生总额写入仅限普通明细。由 Project 按实际工期重算 PercentComplete，
# 不以执行进度或 PercentWorkComplete 代填。时间按站点当地时刻解析，不做 UTC 偏移。
function Set-NativeExecution($Task,$Native,$Prior) {
    if ($null -eq $Native -or $Native.splitConfirmed) { return }
    $uid = [int]$Task.UniqueID
    $script:phase = '更新第 ' + $Task.ID + ' 行的原生工时与实际日期'
    if ($Task.Summary -or $Task.Milestone -or !$Task.Active) {
        Stop-OfficePlan ('任务 UID ' + $uid + ' 不是活动明细。工时只能写入最末级执行任务。')
    }
    if ($Native.allocations) {
        Set-AssignedExecution $Task $Native $Prior
        return
    }
    if ($Prior.nativeRisk) { Stop-OfficePlan ('任务 UID ' + $uid + '。' + $Prior.nativeRisk) }
    $a = [double]$Native.consumed * 60.0
    $l = [double]$Native.left * 60.0
    $total = [double]($a+$l)
    $oldA = [double]$Task.ActualWork
    $oldStart = $Task.ActualStart
    $oldFinish = $Task.ActualFinish
    $wasDone = ($oldFinish -is [datetime])
    $done = ($Native.status -eq 'done' -or ($Native.status -eq 'closed' -and $Native.finishedDate))
    $hasResources = $Task.Assignments.Count -gt 0
    if ($oldA -gt $a+0.5) {
        Stop-OfficePlan ('任务 UID ' + $uid + ' 的原生已耗高于禅道，请核对历史消耗后再同步。')
    }
    if ($oldStart -is [datetime] -and !$Native.realStarted) {
        Stop-OfficePlan ('任务 UID ' + $uid + ' 的实际开始未获禅道确认，不能清除本机历史。')
    }
    if (!$Native.realStarted) {
        if ($hasResources -and $total -eq 0 -and [double]$Task.Work -gt 0) {
            Stop-OfficePlan ('任务 UID ' + $uid + ' 的原生资源归零可能将任务改成里程碑，请先处理资源分配。')
        }
        if ([math]::Abs([double]$Task.RemainingWork - $l) -gt 0.00001) { $Task.RemainingWork=[double]$l }
        return
    }
    $when = ConvertTo-WallTime $Native.realStarted
    # 外部交付只有一条任务。跟进人首次报工的时刻是内部实际开始，不能当作供应商
    # 刚刚开工。取已应用经理本次改期后的有效截止，不从镜像或基准倒推日期。
    $fixedDuration = !$Task.Manual -and [int]$Task.Type -eq 1
    $external = $schema31 -and ([string]$Task.Text20).Trim() -and $fixedDuration
    $fixedAssignment = $fixedDuration -and $hasResources
    $expected = $Task.Finish
    if ($done) { $expected = ConvertTo-WallTime $Native.finishedDate }
    $hold = $expected -is [datetime] -and $expected -gt $when -and
        (($done -and ($external -or $fixedAssignment)) -or ($external -and !$wasDone -and $l -gt 0))
    if ($hold -or $fixedAssignment) {
        $scheduleChecks[$uid]=@{
            finish=$(if ($hold) {Get-PlanTimestamp $expected} else {''}); constraintType=[int]$Task.ConstraintType
            constraintDate=(Get-PlanTimestamp $Task.ConstraintDate)
        }
    }
    $correctStart = ($oldStart -is [datetime] -and [math]::Abs(($oldStart-$when).TotalSeconds) -gt 5)
    $correctFinish = ($wasDone -and $done -and [math]::Abs(($oldFinish-(ConvertTo-WallTime $Native.finishedDate)).TotalSeconds) -gt 5)
    if (($correctStart -or $correctFinish) -and (!$Native.historyConfirmed -or $hasResources -or [double]$Task.Cost -gt 0)) {
        Stop-OfficePlan ('任务 UID ' + $uid + ' 的原生实际时刻与线上记录不同。请先核对原有工时归属并确认。')
    }
    if ($done) {
        $end = ConvertTo-WallTime $Native.finishedDate
        # 旧进度若比真实完工时间跨度长，Project 会把完成时间推迟。在无资源、
        # 无分段的隔离副本中先解除旧工期约束，再按真实累计值重建，保存后复核。
        if (!$hasResources -and $oldA -gt 0) { $Task.ActualWork = [double]0 }
        if ($hold -and !$wasDone) {
            # 有资源的固定工期明细先用真实起止计算工作分钟，再恢复已核实的工时。
            # 先写 Finish 会新增日期限制。若工期尚未对齐就写 ActualFinish，Project 将
            # 按旧工期折算已耗，再补工时会把真实完成时刻推到下一工作时段。
            $minutes = Get-TaskMinutes $Task $when $end
            if ($minutes -le 0) { Stop-OfficePlan ('任务 UID ' + $uid + ' 的真实起止之间没有有效工作时间，请核对项目或资源日历。') }
            if ([int]$Task.Duration -ne $minutes) { $Task.Duration = $minutes }
        } elseif ($hasResources -and !$wasDone -and $end -ge $when -and $Task.Finish -ne $end) {
            $Task.Finish = $end
        }
        if ([math]::Abs([double]$Task.Work - $total) -gt 0.00001) { $Task.Work = [double]$total }
        $Task.ActualStart = $when
        $Task.ActualFinish = $end
        $Task.ActualWork = [double]$a
        $Task.RemainingWork = [double]0
        # 手动排期可能把午休结束的 13:00 自动归到 12:00。对已完成明细使用
        # 同一真实结束时刻校正手动排程，保持日历不变，读回仍不一致则拒绝。
        if ($Task.Manual -and $Task.ActualFinish -is [datetime] -and
            [math]::Abs(($Task.ActualFinish-$end).TotalSeconds) -gt 5) {
            $format = if ($end.Second -eq 0) { 'yyyy/MM/dd HH:mm' } else { 'yyyy/MM/dd HH:mm:ss' }
            $Task.FinishText = $end.ToString($format,[Globalization.CultureInfo]::InvariantCulture)
        }
    } else {
        # 激活由正的剩余工时触发，禁止向 Project 写占位的 NA 或当天日期。
        if ($wasDone) {
            if ($l -le 0) { Stop-OfficePlan ('任务 UID ' + $uid + ' 缺少激活后的正剩余工时。') }
            $Task.RemainingWork = [double]$l
        }
        if ($oldStart -isnot [datetime] -or [math]::Abs(($oldStart-$when).TotalSeconds) -gt 5) { $Task.ActualStart=$when }
        if ($hold -and $Task.Finish -ne $expected) {
            # 调整固定工期的剩余跨度，不写 Finish 限制，不按工时完成率推算交付。
            $minutes = Get-TaskMinutes $Task $when $expected
            if ($minutes -le 0) { Stop-OfficePlan ('任务 UID ' + $uid + ' 的跟进开始至原截止之间没有工作时间，请核对交付期和日历。') }
            if ([int]$Task.Duration -ne $minutes) { $Task.Duration = $minutes }
        }
        if ([math]::Abs([double]$Task.Work-$total) -gt 0.00001) { $Task.Work = [double]$total }
        if ([math]::Abs([double]$Task.ActualWork-$a) -gt 0.00001) { $Task.ActualWork = [double]$a }
        if ([math]::Abs([double]$Task.RemainingWork-$l) -gt 0.00001) { $Task.RemainingWork = [double]$l }
    }
}

# 交期摘要仅为可读的上次核对结果；日期计算和同步不读取它。
function Get-DeadlineSummary($Task) {
    if ($Task.Summary -or $Task.Milestone -or $Task.Text4 -eq '管理' -or $Task.Text6 -eq '已取消') { return '' }
    $culture=[Globalization.CultureInfo]::InvariantCulture
    $planned=$null
    if ($Task.Text23 -match '^\d{4}-\d{2}-\d{2}$') {
        $planned=[datetime]::ParseExact($Task.Text23,'yyyy-MM-dd',$culture)
    }
    $fixed=$Task.BaselineFinish
    $hasBase=$fixed -is [datetime]
    if (!$planned -and !$hasBase) { return '没有可核实的原定日期' }
    $ref=if ($planned) { $planned.Date } else { $fixed.Date }
    $actual=$Task.Text9 -match '^\d{4}-\d{2}-\d{2}'
    if ($actual) {
        $date=[datetime]::ParseExact($Task.Text9.Substring(0,10),'yyyy-MM-dd',$culture)
        $label='实际'
    } elseif ($Task.Text6 -eq '已关闭') {return '已关闭，未记录完工'}
    elseif ($Task.Finish -is [datetime]) {
        $date=$Task.Finish.Date
        $label='预计'
    } else {return '当前日期待核实'}
    $unit=if ($ref.Year -eq $date.Year) { 'M/d' } else { 'yyyy/M/d' }
    $tag=if ($planned) { '截止' } else { '基准' }
    $a=$ref.ToString($unit,$culture)
    $b=$date.ToString($unit,$culture)
    $late=[int]($date-$ref).Days
    if ($late -gt 0) { $delta='晚'+$late+'天' }
    elseif ($late -lt 0) { $delta='早'+(-$late)+'天' }
    else { $delta='按期' }
    if ($hasBase -and $planned -and $fixed.Date -ne $ref) {
        $diff=[int]($date-$fixed.Date).Days
        $compare=if ($diff -gt 0) {'较基准晚'+$diff+'天'} elseif ($diff -lt 0) {'较基准早'+(-$diff)+'天'} else {'与基准同日'}
        return ($tag+$a+' '+$label+$b+' '+$delta+' / '+$compare)
    }
    if ($late -eq 0 -and !$actual) {return ($tag+$a)}
    return ($tag+$a+' '+$label+$b+' '+$delta)
}

function Update-PrivateCopy($Request) {
    $initial = Read-PlanRows
    if ($Request.includePrior) { $script:priorRows = $initial.rows; $script:priorResources = $initial.resources }
    if ($Request.prepare -and (!$schema31 -or $initial.rows.Count -or $initial.resources.Count)) {
        Stop-OfficePlan '请使用空白的 3.1 标准模板编制新主计划，不能复制原有任务或人员身份。'
    }
    if ($Request.prepare -and $Request.reportProgress) {
        $script:reportTemplate=$true
        $script:directoryCount=$Request.directory.users.Count
    }
    if ($Request.directory) { Sync-OfficeDirectory $Request.directory $initial.resources }
    $tasks = $app.ActiveProject.Tasks
    $uidMap = @{}
    $idMap = @{}
    $original = @{}
    $protected = @{}
    $native = @{}
    foreach ($row in $initial.rows) { $original[[int]$row.uid] = $row }
    foreach ($t in $tasks) {
        if ($null -eq $t) { continue }
        $uid = [int]$t.UniqueID
        $uidMap[$uid] = $t
        $id = [string]$t.Text1
        if ($id) {
            if ($idMap.ContainsKey($id)) { Stop-OfficePlan '禅道编号重复，请恢复原绑定。' }
            $idMap[$id] = $t
        }
        $protected[$uid] = @([string]$t.UniqueIDPredecessors, [string]$t.Calendar,
            [string]$t.BaselineStart, [string]$t.BaselineFinish, [string]$t.BaselineWork)
    }
    foreach ($edit in $Request.updates) {
        Assert-OfficeRequest
        $t = $uidMap[[int]$edit.uid]
        if (!$t) { Stop-OfficePlan '未找到被更新的任务。请重新核对原计划。' }
        $script:phase = '更新第 ' + $t.ID + ' 行'
        Set-PlanFields $t $edit.fields $false
        Set-OfficeAssignment $t $edit.fields $original[[int]$edit.uid]
        if ($edit.fields.releaseSummary) { Clear-SummaryLoad $t }
        if ($edit.fields.native) { $native[[int]$t.UniqueID]=$edit.fields.native }
        if ($edit.fields.id) {
            $id = [string]$edit.fields.id
            if ($idMap.ContainsKey($id) -and $idMap[$id].UniqueID -ne $t.UniqueID) { Stop-OfficePlan '任务编号重复，已停止。' }
            $idMap[$id] = $t
        }
    }

    # 以父编号组织新任务，逐棵树插到原有子树末尾。行序号会变化，已有 UID 不变。
    $children = @{}
    $newIds = @{}
    foreach ($child in $Request.additions) {
        $id = [string]$child.id
        $parent = [string]$child.parentId
        if ($newIds.ContainsKey($id) -or $idMap.ContainsKey($id)) { Stop-OfficePlan '新增子任务的禅道编号重复。' }
        $newIds[$id] = $true
        if (!$children.ContainsKey($parent)) { $children[$parent] = [Collections.Generic.List[object]]::new() }
        $children[$parent].Add($child)
    }
    $touched = @{}
    foreach ($parent in @($children.Keys)) {
        if (!$idMap.ContainsKey($parent) -or $newIds.ContainsKey($parent)) { continue }
        $root = $idMap[$parent]
        $first = $original[[int]$root.UniqueID]
        $confirmed = $native[[int]$root.UniqueID].splitConfirmed
        $history = ($first.actual -gt 0 -or $first.percent -gt 0 -or $first.actualStart)
        if (!$first.summary -and ($first.splitRisk -or $first.milestone -or
             ($history -and (!$confirmed -or $first.nativeAssignments -or !$first.actualStart -or $first.actualFinish)))) {
            Stop-OfficePlan ('任务 #' + $parent + ' 已有实际工时、进度或复杂分配，无法安全转换为汇总任务。')
        }
        $position = [int]$root.ID + 1
        $level = [int]$root.OutlineLevel + 1
        while ($position -le $tasks.Count) {
            $next = $tasks.Item($position)
            if ($null -ne $next -and $next.OutlineLevel -lt $level) { break }
            $position++
        }
        $stack = [Collections.Generic.Stack[object]]::new()
        $stack.Push(@{parent=$parent;level=$level;index=0})
        while ($stack.Count) {
            Assert-OfficeRequest
            $node = $stack.Pop()
            $siblings = $children[$node.parent]
            if ($node.index -ge $siblings.Count) { continue }
            if ($node.level -gt 128) { Stop-OfficePlan '禅道子任务层级过深。' }
            $child = $siblings[$node.index]
            $id = [string]$child.id
            if ($touched.ContainsKey($id)) { Stop-OfficePlan '子任务间存在循环引用。' }
            $script:phase = '插入子任务 #' + $id
            if ($position -gt $tasks.Count) { $created = $tasks.Add([string]$child.name) }
            else { $created = $tasks.Add([string]$child.name, [int]$position) }
            $created.OutlineLevel = [int16]$node.level
            $created.Manual = (!$schema31 -or [bool]$app.ActiveProject.NewTasksCreatedAsManual)
            Set-PlanFields $created $child $true
            Set-OfficeAssignment $created $child $null
            if ($child.native) { $native[[int]$created.UniqueID]=$child.native }
            if ([string]$created.OutlineParent.Text1 -cne [string]$node.parent) { Stop-OfficePlan '子任务未能回到指定父行。' }
            $idMap[$id] = $created
            $touched[$id] = $true
            $position++
            $node.index++
            $stack.Push($node)
            if ($children.ContainsKey($id)) { $stack.Push(@{parent=$id;level=($node.level+1);index=0}) }
        }
        if (!$first.summary -and $first.nativeAssignments -eq 1) {
            Clear-SummaryLoad $root
        }
    }
    if ($touched.Count -ne $newIds.Count) { Stop-OfficePlan '找不到可验证的父任务。请检查原始绑定、父子关系或循环引用。' }
    Test-Ownership
    if ($native.Count) {
        foreach ($t in $tasks) {
            Assert-OfficeRequest
            if ($null -eq $t) { continue }
            $uid = [int]$t.UniqueID
            if ($native.ContainsKey($uid)) {
                if ($native[$uid].splitConfirmed -and !$t.Summary) { Stop-OfficePlan '已确认的拆分未生成明细，请核对父任务。' }
                if ($native[$uid].allocations) { $script:allocationUid=$uid }
                Set-NativeExecution $t $native[$uid] $original[$uid]
                $script:allocationUid=$null
            }
        }
        [void]$app.CalculateProject()
    }
    if ($schema31 -and $app.CustomFieldGetName(188744010) -ceq '交期核对' -and !$app.CustomFieldGetFormula(188744010)) {
        foreach ($item in $Request.updates) {
            if ($null -eq $item.fields.planFinish) {continue}
            $bound=$uidMap[[int]$item.uid]
            if ($bound.Text1) {$bound.Text24=Get-DeadlineSummary $bound}
        }
        foreach ($item in $Request.additions) {
            $bound=$idMap[[string]$item.id]
            if ($bound -and $bound.Text1) {$bound.Text24=Get-DeadlineSummary $bound}
        }
    }
    $script:phase = '保存并重新打开计划副本'
    Report-TemplateProgress 'save' 0
    Test-Ownership
    if (!$app.FileSave()) { Stop-OfficePlan '副本保存失败。请检查磁盘空间和读写权限。' }
    if ($app.Visible -or $app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $workFile) {
        Stop-OfficePlan '保存时 Project 活动文件已切换，请关闭其他窗口后重试。'
    }
    [void]$app.FileCloseEx(0,$true)
    $script:savedDigest = Get-OfficeDigest $workFile
    Open-PrivateCopy $true
    $script:phase = '复核前置关系、比较基准与日历'
    foreach ($t in $app.ActiveProject.Tasks) {
        if ($null -eq $t) { continue }
        $old = $protected[[int]$t.UniqueID]
        if ($null -eq $old) { continue }
        $parts = $native[[int]$t.UniqueID].allocations
        if ($parts) {
            $script:allocationUid=[int]$t.UniqueID
            $script:phase='【工时归属】核实个人报工日期'
            $byIdentity=@{}
            foreach ($entry in $parts) { $byIdentity['HS31|' + $Request.directory.siteKey + '|' + $entry.account]=$entry }
            foreach ($a in $t.Assignments) {
                $part=$byIdentity[[string]$a.Resource.Text30]
                if (!$part) { Stop-OfficePlan '【工时归属】重开后出现未核实的分配账号。' }
                Test-AssignmentDays $a $part $false
            }
            $script:allocationUid=$null
            $script:phase='复核前置关系、比较基准与日历'
        }
        $now = @([string]$t.UniqueIDPredecessors, [string]$t.Calendar,
            [string]$t.BaselineStart, [string]$t.BaselineFinish, [string]$t.BaselineWork)
        for ($i=0; $i -lt $old.Count; $i++) {
            if ($old[$i] -cne $now[$i]) { Stop-OfficePlan ('第 ' + $t.ID + ' 行的前置关系、日历或比较基准发生额外变化。主计划已保留。') }
        }
    }
    Report-TemplateProgress 'read' 0
    $final = Read-PlanRows
    Report-TemplateProgress 'check' 0
    foreach ($row in $final.rows) {
        $uid=[int]$row.uid
        $check=$scheduleChecks[$uid]
        if ($check -and (($check.finish -and $row.nativeFinish -ne $check.finish) -or $row.constraintType -ne $check.constraintType -or
            $row.constraintDate -ne $check.constraintDate)) {
            Stop-OfficePlan ('任务 UID ' + $uid + ' 的报工改变了已核实的完成时刻或日期限制。请检查资源日历、前置关系与剩余工时。')
        }
        if (!$native[$uid].splitConfirmed) { continue }
        $before=$original[$uid]
        # Project 汇总开始可能包含未开始子行的计划时间。历史归属用真实执行明细的
        # 最早实际开始和累计总额验证，不能将摘要日期当作原始报工证据。
        $inside = $false
        $firstStart = ''
        $sum = [double]0
        $rest = [double]0
        foreach ($child in $final.rows) {
            if ($child.uid -eq $uid) { $inside=$true; continue }
            if (!$inside) { continue }
            if ($child.level -le $row.level) { break }
            if ($child.summary) { continue }
            $sum += [double]$child.actual
            $rest += [double]$child.remaining
            if ($child.actualStart -and (!$firstStart -or $child.actualStart -lt $firstStart)) { $firstStart=$child.actualStart }
        }
        if (!$before -or $before.summary -or !$row.summary -or $before.nativeAssignments -or
            ($sum + (1/120)) -lt $before.actual -or !$firstStart -or !$before.actualStart -or
            [math]::Abs($sum-$row.actual) -gt (1/120) -or [math]::Abs($rest-$row.remaining) -gt (1/120) -or
            [math]::Abs(((ConvertTo-WallTime $firstStart)-(ConvertTo-WallTime $before.actualStart)).TotalSeconds) -gt 5) {
            Stop-OfficePlan ('任务 UID ' + $uid + ' 的历史开始或累计工时未完整转入明细，保留原计划。')
        }
    }
    return $final
}

try {
    if (![type]::GetTypeFromProgID('MSProject.Application')) { Stop-OfficePlan '未检测到桌面版 Microsoft Project，请安装并启动一次后重试。' }
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $workFile = [IO.Path]::GetFullPath($request.file)
    if ([IO.Path]::GetFileName($workFile) -ne 'working.mpp' -or [IO.Path]::GetFileName([IO.Path]::GetDirectoryName($workFile)) -notmatch '^hexu-office-[A-Za-z0-9_-]+$') {
        Stop-OfficePlan '计划副本路径无效。'
    }
    if (!(Test-PrivateFolder)) { Stop-OfficePlan '无法确认本轮临时目录。' }
    $registered=$true
    # 持有调用方进程句柄，不把复用的 PID 当作仍在等待的宿主。
    $caller=Get-Process -Id ([int]$request.control.host) -ErrorAction SilentlyContinue
    if ($caller -and ($caller.Handle -eq [IntPtr]::Zero -or
        ([DateTimeOffset]$caller.StartTime).ToUnixTimeMilliseconds() -gt [long]$request.control.started)) {
        $caller=$null
    }
    Assert-OfficeRequest
    $mutex = [Threading.Mutex]::new($false,'Local\HeXu.Project.Office.3')
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { Stop-OfficePlan '另一个窗口正在读取 Project，请稍后再试。' }
    for ($i=0; $i -lt 8 -and (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 200 }
    if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { Stop-OfficePlan '请先保存计划并退出桌面版 Project，再点击重新核对。' }
    Add-Type -AssemblyName System.Windows.Forms
    $canObserve=$false
    try { Initialize-OfficeWitness; $canObserve=$true } catch { Trace-OfficeStep 'no-witness' }
    if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { Stop-OfficePlan '请先保存计划并退出桌面版 Project，再点击重新核对。' }
    Assert-OfficeRequest
    $createdAfter=[DateTime]::UtcNow
    $app = New-Object -ComObject MSProject.Application
    if ($app.Projects.Count -ne 0 -or $app.Visible) { Stop-OfficePlan '检测到现有 Project 窗口。请保存并退出后重试。' }
    $started = $true
    $app.DisplayAlerts = $false
    $app.AutomationSecurity = 3
    if ([int]$app.AutomationSecurity -ne 3) { Stop-OfficePlan '未能关闭 Project 宏，请核对本机策略。' }
    $app.ScreenUpdating = $false
    $phase = '检查 Project 模板和文件保护'
    Open-PrivateCopy (!$request.write)
    $phase = '读取计划中的任务'
    if ($request.write) { $result = Update-PrivateCopy $request }
    else { $result = Read-PlanRows }
    $result = @{ok=$true; rows=$result.rows; version=$result.version; projectSummary=$result.projectSummary; resources=$result.resources; schema31=$result.schema31}
    if ($request.includePrior) { $result['priorRows']=$priorRows; $result['priorResources']=$priorResources }
} catch {
    $message = $_.Exception.Message
    if ($message.StartsWith('HS|')) { $message = $message.Substring(3) }
    else {
        if ($env:HS_OFFICE_DEV -eq '1') { [Console]::Error.WriteLine($message + ' ' + $_.ScriptStackTrace) }
        $message = '无法' + $phase + '。请使用标准模板并确认已退出 Project，文件未加密且可编辑。'
    }
    $result = @{ok=$false; error=$message}
    if ($script:allocationUid) { $result['allocationUid']=$script:allocationUid }
} finally {
    if ($null -ne $app) {
        try {
            if ($started) {
                Trace-OfficeStep 'close'
                if (!$app.Visible -and $app.Projects.Count -eq 1 -and $app.ActiveProject.FullName -eq $workFile) { [void]$app.FileCloseEx(0,$true) }
                if ($app.Projects.Count -eq 0 -and !$app.Visible) {
                    # Project 的异步文件关闭及 COM 回调可能比 FileCloseEx 晚。
                    # 处理单线程消息，再复核当前状态，避免紧接着退出时挂起。
                    Trace-OfficeStep 'release'
                    for ($q=0;$q -lt 2;$q++) {
                        [GC]::Collect()
                        [GC]::WaitForPendingFinalizers()
                        [System.Windows.Forms.Application]::DoEvents()
                        Start-Sleep -Milliseconds 170
                    }
                    $witness=$null
                    if ($canObserve) {
                        try { $witness=New-ExitWitness } catch { Trace-OfficeStep 'no-match' }
                    }
                    if ($app.Projects.Count -eq 0 -and !$app.Visible) {
                        if ($null -ne $witness) { $witness.AwaitQuit(); Trace-OfficeStep 'witnessed' }
                        Trace-OfficeStep 'quit'
                        try { [void]$app.Quit(0) }
                        catch {
                            if (!$witness -or !$witness.Confirmed()) { throw }
                            Trace-OfficeStep 'detached-exit-completed'
                        }
                        Trace-OfficeStep 'quit-return'
                    } else { $app.DisplayAlerts=$true; $app.ScreenUpdating=$true }
                }
                else { $app.DisplayAlerts = $true; $app.ScreenUpdating = $true }
            }
        } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
        Trace-OfficeStep 'released'
    }
    if ($owned) { [void]$mutex.ReleaseMutex() }
    if ($null -ne $mutex) { $mutex.Dispose() }
    if ($savedDigest) { $result['savedDigest']=$savedDigest }
    if ($registered -and (!$caller -or $caller.HasExited)) { Release-AbandonedCopy }
    if ($caller) { $caller.Dispose() }
}
[Console]::Out.Write(($result | ConvertTo-Json -Compress -Depth 8))
