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

function Stop-OfficePlan([string]$Reason) { throw ('HS|' + $Reason) }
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
    if ($app.Projects.Count -ne 1 -or $app.ActiveProject.FullName -ne $workFile) {
        Stop-OfficePlan 'Project 活动文件已切换。请关闭其他窗口后重试。'
    }
}
function Open-PrivateCopy([bool]$ReadOnly) {
    # NoAuto 禁止 Auto_Open，pjDoNotOpenPool 禁止打开共享资源池。
    if (!$app.FileOpenEx($workFile,$ReadOnly,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) {
        Stop-OfficePlan 'Project 无法打开这份计划。请先在桌面版检查文件格式、加密及保护状态。'
    }
    Test-Ownership
    $plan = $app.ActiveProject
    if ($plan.Subprojects.Count -gt 0 -or $plan.ServerPath -or ($plan.ResourcePoolName -and $plan.ResourcePoolName -ne $plan.FullName)) {
        Stop-OfficePlan '请使用独立的本机 MPP。含外部子项目或 Project Server 关联的计划不能安全处理。'
    }
    foreach ($alias in $aliases) {
        if ($app.CustomFieldGetName($alias[0]) -cne $alias[1] -or $app.CustomFieldGetFormula($alias[0])) {
            Stop-OfficePlan ('未找到标准列「' + $alias[1] + '」或该列已设公式。请使用合序标准模板，勿覆盖已有自定义字段。')
        }
    }
}

function Read-PlanRows {
    Test-Ownership
    $tasks = $app.ActiveProject.Tasks
    $rows = [Collections.Generic.List[object]]::new()
    $parents = [int[]]::new(130)
    $previous = 0
    foreach ($t in $tasks) {
        # Project 允许空白分隔行，保留原行，不给空白行创建编号。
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
            notes=[string]$t.Notes; actual=([double]$t.ActualWork / 60.0); percent=[double]$t.PercentComplete
            nativeAssignments=[int]$t.Assignments.Count; predecessors=$predecessors.ToArray(); durationHours=$duration
        }
        foreach ($key in $fields.Keys) {
            $field = $fields[$key]
            if ($field.StartsWith('Number')) { $row[$key] = [double]$t.$field }
            else { $row[$key] = [string]$t.$field }
        }
        if (!$row.summary -and $row.nativeAssignments) {
            if ($row.nativeAssignments -gt 1 -or [double]$t.ActualWork -gt 0 -or [double]$t.BaselineWork -gt 0 -or
                [double]$t.Cost -gt 0 -or [double]$t.OvertimeWork -gt 0 -or $t.SplitParts.Count -gt 1) {
                $row['splitRisk'] = '父任务含多资源、分段工时、比较基准工时或成本。请在 Project 核实原分配，再接收禅道子任务。'
            }
        }
        $rows.Add([pscustomobject]$row)
    }
    return [pscustomobject]@{rows=$rows.ToArray(); version=[string]$app.Version}
}

function Set-PlanFields($Task, $Changes, [bool]$NewRow) {
    $updates = $Changes.PSObject.Properties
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
        if ($oldStart -ne $newStart -or !$Task.IsStartValid) { $Task.Start = $newStart }
        if ($Task.Finish -ne $newFinish -or !$Task.IsFinishValid) { $Task.Finish = $newFinish }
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

function Update-PrivateCopy($Request) {
    $initial = Read-PlanRows
    $tasks = $app.ActiveProject.Tasks
    $uidMap = @{}
    $idMap = @{}
    $original = @{}
    $protected = @{}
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
        $t = $uidMap[[int]$edit.uid]
        if (!$t) { Stop-OfficePlan '未找到被更新的任务。请重新核对原计划。' }
        $script:phase = '更新第 ' + $t.ID + ' 行'
        Set-PlanFields $t $edit.fields $false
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
        if (!$first.summary -and ($first.actual -gt 0 -or $first.percent -gt 0 -or $first.splitRisk -or $first.milestone)) {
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
            $created.Manual = $true
            Set-PlanFields $created $child $true
            if ([string]$created.OutlineParent.Text1 -cne [string]$node.parent) { Stop-OfficePlan '子任务未能回到指定父行。' }
            $touched[$id] = $true
            $position++
            $node.index++
            $stack.Push($node)
            if ($children.ContainsKey($id)) { $stack.Push(@{parent=$id;level=($node.level+1);index=0}) }
        }
        if (!$first.summary -and $first.nativeAssignments -eq 1) {
            # 只有已经展示并确认的简单单人分配才到这里。先转为汇总再调整单位，
            # 否则 Project 会把零工时的叶子任务改为零工期里程碑。
            $manual = [bool]$root.Manual
            if ($manual) { $root.Manual = $false }
            $assignment = $root.Assignments.Item(1)
            $assignment.Units = 0
            if ($manual) { $root.Manual = $true }
            if ([double]$assignment.Work -ne 0 -or $root.Milestone) { Stop-OfficePlan '父任务无法安全转为汇总。请核对原有资源分配。' }
        }
    }
    if ($touched.Count -ne $newIds.Count) { Stop-OfficePlan '找不到可验证的父任务。请检查原始绑定、父子关系或循环引用。' }
    Test-Ownership
    $script:phase = '保存并重新打开计划副本'
    if (!$app.FileSave()) { Stop-OfficePlan '副本保存失败。请检查磁盘空间和读写权限。' }
    [void]$app.FileCloseEx(0,$true)
    Open-PrivateCopy $true
    $script:phase = '复核前置关系、比较基准与日历'
    foreach ($t in $app.ActiveProject.Tasks) {
        if ($null -eq $t) { continue }
        $old = $protected[[int]$t.UniqueID]
        if ($null -eq $old) { continue }
        $now = @([string]$t.UniqueIDPredecessors, [string]$t.Calendar,
            [string]$t.BaselineStart, [string]$t.BaselineFinish, [string]$t.BaselineWork)
        for ($i=0; $i -lt $old.Count; $i++) {
            if ($old[$i] -cne $now[$i]) { Stop-OfficePlan ('第 ' + $t.ID + ' 行的前置关系、日历或比较基准发生额外变化。主计划已保留。') }
        }
    }
    return Read-PlanRows
}

try {
    if (![type]::GetTypeFromProgID('MSProject.Application')) { Stop-OfficePlan '未检测到桌面版 Microsoft Project，请安装并启动一次后重试。' }
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $workFile = [IO.Path]::GetFullPath($request.file)
    if ([IO.Path]::GetFileName($workFile) -ne 'working.mpp' -or [IO.Path]::GetFileName([IO.Path]::GetDirectoryName($workFile)) -notmatch '^hexu-office-[A-Za-z0-9_-]+$') {
        Stop-OfficePlan '计划副本路径无效。'
    }
    $mutex = [Threading.Mutex]::new($false,'Local\HeXu.Project.Office.3')
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { Stop-OfficePlan '另一个窗口正在读取 Project，请稍后再试。' }
    for ($i=0; $i -lt 8 -and (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 200 }
    if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { Stop-OfficePlan '请先保存计划并退出桌面版 Project，再点击重新核对。' }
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
    $result = @{ok=$true; rows=$result.rows; version=$result.version}
} catch {
    $message = $_.Exception.Message
    if ($message.StartsWith('HS|')) { $message = $message.Substring(3) }
    else {
        if ($env:HS_OFFICE_DEV -eq '1') { [Console]::Error.WriteLine($message + ' ' + $_.ScriptStackTrace) }
        $message = '无法' + $phase + '。请使用标准模板并确认已退出 Project，文件未加密且可编辑。'
    }
    $result = @{ok=$false; error=$message}
} finally {
    if ($null -ne $app) {
        try {
            if ($started) {
                if ($app.Projects.Count -eq 1 -and $app.ActiveProject.FullName -eq $workFile) { [void]$app.FileCloseEx(0,$true) }
                if ($app.Projects.Count -eq 0 -and !$app.Visible) { [void]$app.Quit(0) }
                else { $app.DisplayAlerts = $true; $app.ScreenUpdating = $true }
            }
        } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
    }
    if ($owned) { [void]$mutex.ReleaseMutex() }
    if ($null -ne $mutex) { $mutex.Dispose() }
}
[Console]::Out.Write(($result | ConvertTo-Json -Compress -Depth 8))
