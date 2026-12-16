#Requires -Version 5.1
# 在仓库根目录运行 powershell.exe -NoProfile -File dev/project-roundtrip.ps1
# 两次真实 Project 另存均使用独立的合成数据。禅道修改只发生在 Node 进程内存中。
$ErrorActionPreference = 'Stop'
if ($args.Count) { throw '此测试不接受路径、账号或其他参数。' }
if ($env:OS -ne 'Windows_NT' -or ![type]::GetTypeFromProgID('MSProject.Application')) {
    throw '未找到 Windows 桌面版 Microsoft Project，未执行真机测试。'
}
if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) {
    throw '检测到已打开的 Project，未操作。请在退出 Project 后再复测。'
}
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source

# 通过标准输入执行，JS 代码保持 ASCII 以兼容 Windows PowerShell 5.1 的管道编码。
$fixture = @'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildMSPDI, readMSPDI } from './scripts/mspdi.js';
import { mergeMSPDI } from './scripts/merge.js';
import { compare, local } from './scripts/planner.js';

const [mode, folder] = process.argv.slice(2);
const read = file => fs.readFileSync(path.join(folder, file), 'utf8');
const write = (file, xml) => fs.writeFileSync(path.join(folder, file), xml, { flag: 'wx' });
function parse(file) {
  const doc = readMSPDI(read(file));
  assert.ok(doc.validation.ok && doc.syncId, file + ' failed validation');
  doc.tasks = doc.tasks.filter(t => t.zentaoID);
  return doc;
}
const execution = { id: '21', project: 7, name: 'XML test', begin: '2026-12-01', end: '2026-12-31' };
const base = { id: '105', name: '\u7814\u53d1 & \u9a8c\u8bc1', estStarted: '2026-12-07', parent: '0',
  deadline: '2026-12-09', estimate: 8, consumed: 2, left: 6, progress: 25, assignedTo: 'dev1', status: 'doing' };
const waiting = { ...base, id: '106', name: '\u8bc4\u5ba1', estStarted: '2026-12-10',
  deadline: '2026-12-10', consumed: 0, progress: 0, left: 8, assignedTo: '', status: 'wait' };
const unscheduled = { ...waiting, id: '107', name: '\u5f85\u5b9a', estStarted: '', deadline: '', estimate: 0, left: 0 };
const initial = [base, waiting, unscheduled];
const added = { ...waiting, id: '108', name: 'Remote task', assignedTo: 'dev2' };
const changed = [{ ...base, assignedTo: 'dev2' }, waiting, unscheduled, added];
const renamed = '\u8054\u8c03 & \u590d\u6d4b';
const note = 'Project-only note & 42';

function compareToServer(before, after, oldRows, current) {
  assert.equal(after.syncId, before.syncId);
  const state = { syncId: before.syncId, tasks: {} };
  for (const row of oldRows) {
    const t = before.tasks.find(ft => ft.zentaoID === row.id);
    state.tasks[row.id] = { ...row, uid: t.uid, local: local(t) };
  }
  return compare({ tasks: after.tasks, state, current, execution, today: '2026-12-16' });
}

function sameFileFields(before, after) {
  assert.equal(after.syncId, before.syncId);
  assert.equal(after.tasks.length, before.tasks.length);
  for (const row of before.tasks) {
    const got = after.tasks.find(t => t.zentaoID === row.zentaoID);
    assert.ok(got, 'Missing synced task');
    for (const k of ['uid', 'syncId', 'name', 'originalName', 'start', 'finish', 'workMin',
        'actualWorkMin', 'remainingWorkMin', 'percentComplete', 'assignedTo']) {
      assert.equal(got[k], row[k], 'Task #' + row.zentaoID + ': ' + k);
    }
  }
}
function checkNote(doc) {
  const row = doc.tasks.find(t => t.zentaoID === '105');
  assert.ok(doc.project.tasks.find(t => t.uid === row.uid).notes.includes(note), 'Missing local note');
}

if (mode === 'export') {
  const { xml, validation } = buildMSPDI({ execution, tasks: initial, syncId: randomUUID() });
  assert.ok(validation.ok);
  write('source.xml', xml);
} else if (mode === 'merge') {
  const source = parse('source.xml');
  assert.equal(source.tasks.length, 3);
  sameFileFields(source, parse('saved.xml'));
  const edited = parse('edited.xml');
  checkNote(edited);
  const plan = compareToServer(source, edited, initial, changed);
  for (const k of ['issues', 'creates', 'links']) assert.deepEqual(plan[k], []);
  assert.deepEqual(plan.additions, [added]);
  const expected = [
    { id: '105', push: { name: renamed }, pull: { assignedTo: 'dev2' } },
    { id: '106', push: { estStarted: '2026-12-11', deadline: '2026-12-11' }, pull: {} }
  ];
  assert.deepEqual(plan.changes.map(({id, push, pull}) => ({id, push, pull})), expected);
  assert.ok(plan.changes.every(c => !c.action));
  const updates = plan.changes.filter(c => Object.keys(c.pull).length).map(c => ({ id: c.id, fields: c.pull }));
  const xml = mergeMSPDI(read('edited.xml'), { execution, updates, additions: plan.additions, syncId: randomUUID() });
  write('merged.xml', xml);
  const merged = parse('merged.xml');
  assert.notEqual(merged.syncId, source.syncId);
  checkNote(merged);
  const server = changed.map(row => ({ ...row, ...plan.changes.find(c => c.id === row.id)?.push }));
  write('simulated-server.json', JSON.stringify(server));
} else if (mode === 'verify') {
  const server = JSON.parse(read('simulated-server.json'));
  const merged = parse('merged.xml'), final = parse('reopened.xml');
  assert.equal(final.tasks.length, 4);
  sameFileFields(merged, final);
  checkNote(final);
  for (const row of server) {
    const got = local(final.tasks.find(t => t.zentaoID === row.id));
    for (const [k, v] of Object.entries(got)) assert.equal(v, row[k], 'Server mismatch #' + row.id + ': ' + k);
  }
  const repeat = compareToServer(merged, final, server, server);
  for (const k of ['changes', 'issues', 'additions', 'creates', 'links']) assert.deepEqual(repeat[k], []);
} else throw new Error('Unknown stage');
'@

function Invoke-ProjectFixture([string]$Stage) {
    $fixture | & $node --input-type=module - $Stage $directory
    if ($LASTEXITCODE -ne 0) { throw '样本数据或比对结果异常' }
}
function Open-ProjectFixture([string]$Name) {
    $file = Join-Path $directory $Name
    if (!$app.FileOpenEx($file, $true, $m, $m, $m, $m, $m, $m, $m, 'MSProject.XML')) {
        throw '打开失败'
    }
}
function Save-ProjectFixture([string]$Name) {
    $file = Join-Path $directory $Name
    if ((Test-Path -LiteralPath $file) -or !$app.FileSaveAs($file, 0, $m, $m, $m, $m, $m, $m, $m, 'MSProject.XML')) {
        throw '目标已存在或另存失败'
    }
}

$phase = '导出合成数据'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $directory = Join-Path (Get-Location).Path ('dist\qa\project-' + [guid]::NewGuid().ToString('N'))
    [void](New-Item -ItemType Directory -Path $directory)
    Invoke-ProjectFixture 'export'
    $phase = '打开并另存文件'
    if (Get-Process -Name WINPROJ -ErrorAction SilentlyContinue) { throw 'Project 已打开' }
    $app = New-Object -ComObject MSProject.Application
    try {
        $app.Visible = $false
        $app.DisplayAlerts = $false
        $version = $app.Version
        $m = [Type]::Missing
        Open-ProjectFixture 'source.xml'
        Save-ProjectFixture 'saved.xml'
        $phase = '在 Project 编辑名称、备注和排期'
        $app.ActiveProject.Tasks.Item(1).Name = '联调 & 复测'
        $app.ActiveProject.Tasks.Item(1).Notes = 'Project-only note & 42'
        $app.ActiveProject.Tasks.Item(2).Start = [datetime]::new(2026, 12, 11, 8, 0, 0)
        $app.ActiveProject.Tasks.Item(2).Finish = [datetime]::new(2026, 12, 11, 17, 0, 0)
        Save-ProjectFixture 'edited.xml'
        [void]$app.FileCloseEx(0)
        $phase = '核验原始另存结果并模拟禅道改派、新增和双向合并'
        Invoke-ProjectFixture 'merge'
        $phase = '用 Project 打开合并结果并再次另存'
        Open-ProjectFixture 'merged.xml'
        Save-ProjectFixture 'reopened.xml'
    } finally {
        try { $app.Quit(0) } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
    }
    $phase = '核对合并后的四条任务并再次预演'
    Invoke-ProjectFixture 'verify'
    Write-Output "Project $version 真机验证通过。原始三条任务另存一致。编辑名称、日期和备注后，预演仅向模拟禅道写入名称和日期。改派及新增已合入，重开四条任务保留本地备注，二次预演无差异。"
} catch {
    throw "Project 真机验证未通过，失败阶段为「$phase」。请检查本机 Project 和本次 dist/qa 下的合成样本。"
} finally {
    Pop-Location
}
