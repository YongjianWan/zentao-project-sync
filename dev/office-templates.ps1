# 仅生成空白模板与虚构示例。每次使用新的隔离目录，不接收用户的项目路径。
# Windows PowerShell 5.1，用 UTF-8 读取此文件。实际发布由维护者从隔离目录选择验收通过的文件。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($args.Count -or !(Test-Path -LiteralPath '.\scripts\office-bridge.ps1')) { throw '请在仓库根目录运行，不能传递文件路径。' }
if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { throw '请先保存并退出 Project。' }
$directory = Join-Path (Get-Location) ('..\film\v3\qa\office31\templates-' + [guid]::NewGuid().ToString('N'))
$directory = [IO.Path]::GetFullPath($directory)
[void][IO.Directory]::CreateDirectory($directory)
$directory
$m = [Type]::Missing

function Get-OfficeColor([string]$Hex) {
    return [Convert]::ToInt32($Hex.Substring(4,2) + $Hex.Substring(2,2) + $Hex.Substring(0,2),16)
}

function Initialize-PlanTable($Plan) {
    $spec = @(
        @(188743731,'禅道编号'), @(188743734,'合序标识'), @(188743737,'合序批次'),
        @(188743740,'业务类型'), @(188743743,'计划负责人'), @(188743746,'执行状态'),
        @(188743747,'当前处理人'), @(188743748,'禅道实际开始'), @(188743749,'禅道实际完成'),
        @(188743767,'估算小时'), @(188743768,'已耗小时'), @(188743769,'剩余小时'), @(188743770,'执行进度'),
        @(188744006,'外部单位'), @(188744007,'交付进度'), @(188743986,'外部估算小时'), @(205521140,'合序人员标识'),
        @(188744008,'禅道预计开始'), @(188744009,'禅道截止'), @(188744010,'交期核对')
    )
    foreach ($entry in $spec) {
        if (!$app.CustomFieldRename($entry[0],$entry[1])) { throw ('无法创建自定义列 ' + $entry[1]) }
    }
    [void]$app.CustomFieldProperties(188743740,2,10)
    foreach ($kind in @('开发','测试','设计','研究','讨论','界面','事务','其他','管理')) {
        [void]$app.CustomFieldValueListAdd(188743740,$kind)
    }
    [void]$app.CustomFieldValueList(188743740,$false,$m,$false,$false,$false,0)
    # 只调整文件本身的“项”表，不创建或编辑全局模板中的视图。
    $table = $Plan.TaskTables.Item($Plan.CurrentTable)
    $columns = $table.TableFields
    for ($pos = $columns.Count; $pos -gt 2; $pos--) { [void]$columns.Item($pos).Delete() }
    if ([int]$columns.Item(1).Field -ne 188743703) { throw '本机甘特图视图的第一列不是任务 ID。' }
    $columns.Item(2).Field = 188743885
    $columns.Item(2).Width = 3
    $layout = @(
        @(188743694,0,29,'任务名称'), @(188743740,1,10,'业务类型'), @(188743729,0,21,'内部执行或跟进人'),
        @(188744965,1,13,'当前开始'), @(188744966,1,13,'当前完成'), @(188743767,1,12,'内部估算 (h)'),
        @(188744010,0,28,'上次交期核对 (自然日)'),
        @(188743727,1,10,'前置任务'), @(188744006,0,16,'外部单位'), @(188743986,1,12,'外部估算 (h)'),
        @(188744007,1,13,'交付进度 (%)'), @(188743743,1,14,'计划负责人账号'),
        @(188743731,1,12,'禅道 ID'), @(188743746,1,12,'执行状态'),
        @(188743747,1,13,'当前处理人'), @(188743768,1,11,'已耗 (h)'), @(188743769,1,11,'剩余 (h)'),
        @(188743770,1,13,'内部进度 (%)'),
        @(188744008,1,15,'禅道预计开始'), @(188744009,1,15,'禅道截止'),
        @(188743748,1,24,'禅道实际开始'), @(188743749,1,24,'禅道实际完成'),
        @(188744960,1,10,'模式'), @(188744967,2,11,'工期'),
        @(188743680,2,13,'工时'), @(188743682,2,13,'实际工时'), @(188743684,2,13,'剩余工时'),
        @(188743713,2,14,'工时完成率'), @(188743712,2,14,'工期完成率'),
        @(188743721,1,15,'原生实际开始'), @(188743722,1,15,'原生实际完成'),
        @(188744979,1,15,'基准开始'), @(188744980,1,15,'基准完成'), @(188743681,2,13,'基准工时'),
        @(188743726,2,13,'完成时间差'), @(188743683,2,13,'工时差异')
    )
    foreach ($entry in $layout) { [void]$columns.Add($entry[0],$entry[1],$entry[2],$entry[3],$entry[1]) }
    $table.DateFormat = 20
    $table.RowHeight = 2
    $table.AdjustHeaderRowHeight = $true
    [void]$table.Apply()
    # 在简体中文 Project 16 桌面版按实际甘特视图验证表头、里程碑、汇总行。
    [void]$app.TextStyles32Ex(0,'Microsoft YaHei UI',10,$false,$false,$false,(Get-OfficeColor '27364B'))
    [void]$app.TextStyles32Ex(8,'Microsoft YaHei UI',9,$true,$false,$false,(Get-OfficeColor '006955'),(Get-OfficeColor 'E9F9F4'),1)
    [void]$app.TextStyles32Ex(9,'Microsoft YaHei UI',10,$true,$false,$false,(Get-OfficeColor '174596'),(Get-OfficeColor 'E9F1FF'),1)
    [void]$app.TextStyles32Ex(1,'Microsoft YaHei UI',9,$true,$false,$false,(Get-OfficeColor '1E365E'),(Get-OfficeColor 'EDF2FA'),1)
    [void]$app.GanttBarSize(12)
    [void]$app.FilePageSetupPage($m,$false,$m,1,1,8)
    [void]$app.FilePageSetupView($m,$false,$true,$false,$false,$true)
    [void]$app.FilePageSetupLegend($m,$m,0)
    [void]$app.FilePageSetupHeader($m,1,'&B&14 &[Project Title]')
    [void]$app.FilePageSetupFooter($m,0,'合序    /    工程技术项目计划')
    [void]$app.FilePageSetupFooter($m,1,'')
    [void]$app.FilePageSetupFooter($m,2,'&[Page] / &[Pages]')
}

function Add-PlanRow([string]$Name, [int]$Level, [string]$Kind, [string]$Owner, [int]$Estimate, [int]$First, [int]$Last, [string]$Predecessors, [string]$Notes) {
    $row = $plan.Tasks.Add($Name)
    $row.OutlineLevel = $Level
    if ($Kind -eq '阶段') {
        $row.Manual = $false
    } else {
        $row.Manual = $false
        if ($Predecessors) { $row.Predecessors = $Predecessors }
        if ($Kind -eq '里程碑') {
            $row.Duration = 0
            $row.Start = [datetime]::new(2027,1,$First,8,0,0)
            $row.Milestone = $true
        } else {
            $start = [datetime]::new(2027,1,$First,8,0,0)
            $finish = [datetime]::new(2027,1,$Last,17,0,0)
            $row.Duration = [int]$app.DateDifference($start,$finish,$plan.Calendar)
            if ($row.Start -ne $start) { $row.Start = $start }
            if ($row.Start -ne $start -or $row.Finish -ne $finish) { throw ('示例日历异常 ' + $Name) }
            $row.Text4 = $Kind
            $row.Text5 = $Owner
            $row.Number1 = $Estimate
        }
    }
    if ($Notes) { $row.Notes = $Notes }
}

function Add-SampleRows() {
    Add-PlanRow '一期 · 统一登录' 1 '阶段' '' 0 0 0 '' '阶段对应一期迭代。计划交付用户登录与权限验证。'
    Add-PlanRow '项目启动会' 2 '管理' 'lin' 0 4 4 '' '核对交付目标与验收联系人。管理事项留在 Project。'
    Add-PlanRow '梳理登录与找回密码流程' 2 '设计' 'lin' 8 4 5 '' '交付交互流程，覆盖账号锁定和找回密码。'
    Add-PlanRow '开发登录与认证接口' 2 '开发' 'chen' 16 6 8 '3' '交付认证接口和接口说明。需支持登录、退出及令牌过期。'
    Add-PlanRow '完成登录页与错误提示' 2 '开发' 'lin' 16 6 8 '3' '覆盖错误密码、网络中断、账号锁定三种反馈。'
    Add-PlanRow '验证登录、退出与权限边界' 2 '测试' 'xu' 16 11 14 '4,5' '形成回归记录，明确每个角色的可见范围。'
    Add-PlanRow '登录能力验收' 2 '里程碑' '' 0 15 15 '6' '在试用环境完成验收。'
    Add-PlanRow '二期 · 服务工单' 1 '阶段' '' 0 0 0 '' '阶段对应二期迭代。计划交付工单创建、派发和处理结果。'
    Add-PlanRow '梳理工单角色与流转规则' 2 '设计' 'lin' 8 18 19 '' '说明发起、退回、完成与关闭条件。'
    Add-PlanRow '实现工单创建和派发' 2 '开发' 'chen' 24 20 22 '9' '工单仅允许当前租户内的有效账号接收。'
    Add-PlanRow '完成工单详情与处理记录' 2 '开发' 'lin' 20 20 22 '9' '按时间展示变更人、处理结果和责任人。'
    Add-PlanRow '回归工单全流程' 2 '测试' 'xu' 16 25 27 '10,11' '验证工单按配置流转，历史记录完整。'
    Add-PlanRow '准备交付清单' 2 '管理' 'lin' 0 28 28 '12' '确认部署手册、培训安排和交接记录。'
    Add-PlanRow '服务平台交付' 2 '里程碑' '' 0 29 29 '13' '形成验收记录。'
    [void]$app.BaselineSave($true,0,0,$false,$false,$false)
    [void]$app.SelectTaskField(1,$app.FieldConstantToFieldName(188743694),$false)
}

$app = New-Object -ComObject MSProject.Application
$own = $false
try {
    if ($app.Visible -or $app.Projects.Count) { throw '检测到现有 Project 窗口。' }
    $own = $true
    $app.DisplayAlerts = $false
    $app.AutomationSecurity = 3
    foreach ($sample in @($false,$true)) {
        [void]$app.FileNew()
        $plan = $app.ActiveProject
        $baseName = if ($sample) { '示例项目计划' } else { '标准项目计划' }
        $path = Join-Path $directory ($baseName + '.mpp')
        $plan.RemoveFileProperties = $true
        $plan.Title = if ($sample) { '星港服务平台 · 项目计划（示例）' } else { '工程技术项目计划' }
        $plan.Author = '合序'
        $plan.ProjectNotes = '使用合序编制主计划时，请从资源列选择内部执行或跟进人，填写业务类型、日期和内部总工时。外部交付另填单位、外部估算及独立的交付进度。离线编制时可先填计划负责人账号。禅道 ID、执行状态与工时反馈由合序维护。'
        $plan.NewTasksCreatedAsManual = $false
        $plan.DefaultTaskType = 1
        $plan.DefaultEffortDriven = $false
        $plan.ManuallyScheduledTasksAutoRespectLinks = $false
        if ($sample) { $plan.ProjectStart = [datetime]::new(2027,1,4,8,0,0) }
        Initialize-PlanTable $plan
        if ($sample) { Add-SampleRows }
        [void]$app.SetSplitBar(9)
        if (!$app.FileSaveAs($path,0)) { throw 'MPP 保存失败' }
        # 发布物仅包含可编辑的 MPP。打印范围保留在项目内。
        [void]$app.FileCloseEx(0,$true)
        # 仅针对刚生成的分发模板。Office 的“删除个人信息”仍会在私有作者流里保留
        # 当前账户的 UTF-16 名称。等宽替换该完整名称，绝不对经理的业务文件执行。
        $raw = [IO.File]::ReadAllBytes($path)
        $uname = $env:UserName
        if ($uname.Length -ge 6) {
            $mask = 'Project Team'.PadRight($uname.Length,' ').Substring(0,$uname.Length)
            foreach ($encoding in @([Text.Encoding]::Unicode,[Text.Encoding]::ASCII)) {
                $bytes = $encoding.GetBytes($mask)
                $text = $encoding.GetString($raw)
                $scale = $encoding.GetByteCount('x')
                foreach ($entry in [regex]::Matches($text,[regex]::Escape($uname))) {
                    [Array]::Copy($bytes,0,$raw,($scale*$entry.Index),$bytes.Length)
                }
            }
            [IO.File]::WriteAllBytes($path,$raw)
        }
        if (!$app.FileOpenEx($path,$true,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)) { throw 'MPP 重开失败' }
        $plan = $app.ActiveProject
        if ($plan.Tasks.Count -ne $(if ($sample) {14} else {0})) { throw '任务数量不符' }
        $verified=$plan.TaskTables.Item($plan.CurrentTable).TableFields
        if ($verified.Count -ne 38) { throw ('列数不符 ' + $verified.Count) }
        if ($plan.NewTasksCreatedAsManual -or [int]$plan.DefaultTaskType -ne 1 -or $plan.DefaultEffortDriven) {
            throw '未保存自动排程、固定工期与非投入驱动。'
        }
        foreach ($field in @(188743729,188744006,188743986,188744007,188744008,188744009,188744010)) {
            if (@($verified | Where-Object { [int]$_.Field -eq $field }).Count -ne 1) {throw ('缺少新列 '+$field)}
        }
        # 手动计划支持的表将 BaselineStart/Finish 显示为原生 BaselineStartText/FinishText。
        foreach($field in @(188743680,188743682,188743684,188743713,188743712,188743721,188743722,188744979,188744980,188743681,188743726,188743683)) {
            if (@($verified | Where-Object { [int]$_.Field -eq $field }).Count -ne 1) {throw ('缺少原生列 '+$field)}
        }
        if ($app.CustomFieldValueListGetItem(188743740,0,9) -ne '管理') { throw '类型列表缺项' }
        if ($sample -and ([string]$plan.Tasks.Item(4).Text4 -ne '开发' -or [string]$plan.Tasks.Item(6).Predecessors -ne '4,5')) { throw '示例关系异常' }
        "$baseName   $($plan.Tasks.Count) 行   $($plan.CurrentTable)   $($plan.TaskTables.Item($plan.CurrentTable).TableFields.Count) 列"
        if ($sample) {
            [void]$app.SelectRow(1,$false,13)
            [void]$app.EditCopyPicture($false,2,$true,[datetime]::new(2027,1,2),[datetime]::new(2027,1,31),(Join-Path $directory 'preview.gif'),3)
        }
        [void]$app.FileCloseEx(0,$true)
        $raw = [IO.File]::ReadAllBytes($path)
        foreach ($enc in @([Text.Encoding]::Unicode,[Text.Encoding]::ASCII)) {
            $text = $enc.GetString($raw)
            if ($text.Contains($env:UserName) -or $text.Contains($env:USERPROFILE)) { throw '请检查文件属性中的本机用户名。' }
        }
    }
} catch {
    "Failure: $($_.Exception.Message) $($_.ScriptStackTrace)"
    throw
} finally {
    try {
        if ($own -and !$app.Visible -and $app.Projects.Count -le 1) {
            if ($app.Projects.Count -eq 0 -or $app.ActiveProject.Name -eq $plan.Name) { [void]$app.Quit(0) }
        }
    } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
}
