import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareTemplate, previewPlan, writePlan } from '../scripts/office.js';

// 用不存在的源文件区分参数校验和后续的磁盘访问。测试不启动 Project。
const source = fileURLToPath(new URL('./__missing31__.mpp', import.meta.url));
const target = fileURLToPath(new URL('./__not_created31__.mpp', import.meta.url));
const blank = fileURLToPath(new URL('../templates/标准项目计划.mpp', import.meta.url));
const sample = fileURLToPath(new URL('../templates/示例项目计划.mpp', import.meta.url));
const directory = {
  siteKey: 'a'.repeat(64),
  users: [
    { account: 'person-a', realname: '同名' },
    { account: 'person-b', realname: '同名' },
  ],
};
const edit = (fields) => ({ updates: [{ uid: 1, fields }] });

test('新模板同时保留预计、实际、外部交付和人员字段', () => {
  for (const file of [blank, sample]) {
    const raw = fs.readFileSync(file);
    for (const name of [
      '禅道预计开始',
      '禅道截止',
      '禅道实际开始',
      '禅道实际完成',
      '外部单位',
      '外部估算小时',
      '交付进度',
      '合序人员标识',
    ])
      assert.ok(raw.includes(Buffer.from(name, 'utf16le')), name);
  }
});
test('空白模板准备不允许覆盖、错误站点、空目录、重复账号或不可保存的账号', async () => {
  await assert.rejects(prepareTemplate(blank, blank, directory), /已存在/);
  await assert.rejects(prepareTemplate(blank, sample, directory), /已存在/);
  for (const item of [
    null,
    {},
    { ...directory, siteKey: 'https://invalid' },
    { ...directory, users: [] },
    { ...directory, users: [...directory.users, { account: 'Person-A' }] },
    ...['', ' ', ' a', 'a|b', 'a,b', 'a[b]', 'a;b', 'a\nb', 'closed', 'a'.repeat(181)].map((account) => ({
      ...directory,
      users: [{ account }],
    })),
    { ...directory, users: [{ account: 'person-a', realname: '\u202e样本' }] },
  ])
    await assert.rejects(prepareTemplate(source, target, item), /目录|账号|姓名/);
  await assert.rejects(prepareTemplate(source, target, directory), /找不到/);
  assert.ok(!fs.existsSync(target));
});
test('预演、保存都必须引用本次目录里的准确账号，禁止直写原生资源对象', async () => {
  for (const value of [
    edit({ resourceAccount: 'person-a' }),
    { ...edit({ resourceAccount: 'person-c' }), directory },
    { ...edit({ resourceAccount: 'Person-A' }), directory },
    { ...edit({ resourceAccount: '同名' }), directory },
    { ...edit({ resourceName: '同名' }), directory },
    edit({ nativeResources: [] }),
    edit({ schema31: true }),
    edit({ ownerText: 'person-a' }),
    edit({ releaseSummary: false }),
    edit({ releaseSummary: true, resourceAccount: 'person-a' }),
    edit({ releaseSummary: true, native: { splitConfirmed: true } }),
    { additions: [{ releaseSummary: true }] },
  ]) {
    await assert.rejects(previewPlan(source, value), /账号|写入|释放父项/);
    await assert.rejects(writePlan(source, target, value), /账号|写入|释放父项/);
  }
});
test('外部进度允许未知或零，预计日期镜像接受空字符串和有效日期', async () => {
  for (const entry of [
    { vendorProgress: -1 },
    { vendorProgress: 101 },
    { vendorProgress: Infinity },
    { vendorProgress: '50' },
    { vendorHours: -1 },
    { vendorHours: '24' },
    { vendor: null },
    { planStart: '2026-02-29' },
    { planFinish: '2027-08-23 17:00:00' },
    { planStart: null },
    { planFinish: 42 },
  ])
    await assert.rejects(previewPlan(source, edit(entry)), /进度|工时|日期|文本列/);
  for (const f of [
    { vendor: '单位甲', vendorProgress: null, vendorHours: 24 },
    { vendorProgress: 0 },
    { vendorProgress: 10.5 },
    { vendorProgress: 100 },
    { planStart: '', planFinish: '' },
    { planStart: '2028-02-29', planFinish: '2028-03-03' },
    { resourceAccount: 'person-b' },
    { releaseSummary: true },
  ])
    await assert.rejects(writePlan(source, target, { ...edit(f), directory }), /找不到/);
  assert.ok(!fs.existsSync(target));
});

test('按人回填核实目录、每人每天的投入及唯一剩余分配，禁止同时换掉原资源', async () => {
  const first = { account: 'person-a', actual: 8, remaining: 0, days: [{ date: '2027-08-16', hours: 8 }] };
  const next = { account: 'person-b', actual: 0, remaining: 2, days: [] };
  const base = {
    status: 'doing', consumed: 8, left: 2, realStarted: '2027-08-16 08:00:00', finishedDate: '',
    allocations: [first, next],
  };
  const patch = (native, more = {}) => ({ ...edit({ native, ...more }), directory });
  const done = {
    ...base, status: 'done', consumed: 10, left: 0, finishedDate: '2027-08-17 10:00:00',
    allocations: [first, { ...next, actual: 2, remaining: 0, days: [{ date: '2027-08-17', hours: 2 }] }],
  };
  const malformed = [
    null, [], {}, [first], [first, next, next], [{ ...first, account: 'Person-A' }, next],
    [{ ...first, account: '同名' }, next], [{ ...first, days: [] }, next],
    [{ ...first, actual: -1 }, next], [first, { ...next, remaining: Infinity }],
    [first, { ...next, actual: NaN }], [{ ...first, actual: '8' }, next],
    [{ ...first, remaining: 1 }, { ...next, remaining: 1 }], [first, { ...next, remaining: 1 }],
    [{ ...first, days: [{ date: '2027-08-16', hours: 4 }, { date: '2027-08-16', hours: 4 }] }, next],
    [{ ...first, days: [{ date: '2027-02-29', hours: 8 }] }, next],
    [{ ...first, days: [{ date: '2027-08-15', hours: 8 }] }, next],
    [{ ...first, days: [{ date: '2027-08-16', hours: 8, work: '不下发日志正文' }] }, next],
    [first, { ...next, resourceUid: 1 }],
  ];
  for (const change of [
    ...malformed.map((allocations) => patch({ ...base, allocations })),
    edit({ native: base }), patch({ ...base, consumed: 7 }),
    patch({ ...base, historyConfirmed: true }), patch(base, { resourceAccount: 'person-b' }),
    patch(base, { vendor: '外协' }), patch({ ...done, finishedDate: '2027-08-16 17:00:00' }),
    { additions: [{ native: base }], directory },
  ]) {
    for (const result of [() => previewPlan(source, change), () => writePlan(source, target, change)])
      await assert.rejects(result(), (e) => e.allocation === true && e.message.includes('工时归属'));
  }
  for (const entry of [patch(base, { owner: 'person-b' }), patch(done)]) {
    const before = structuredClone(entry);
    // 使用不存在的文件，确保合法分配通过参数校验且测试过程不会打开 Project。
    await assert.rejects(previewPlan(source, entry), /找不到主计划/);
    await assert.rejects(writePlan(source, target, entry), /找不到主计划/);
    assert.deepEqual(entry, before);
  }
  assert.ok(!fs.existsSync(target));
});

if (process.platform === 'win32') test('两人接力自动生成两段时可复核，额外拆分或受保护工时仍须保留', () => {
  // 只载入两个纯读取函数，测试对象不含 COM。避免运行桥的启动入口或打开任何计划。
  const source = String.raw`
    $ErrorActionPreference='Stop'
    $ProgressPreference='SilentlyContinue'
    $schema31=$true
    $tokens=$null
    $errors=$null
    $body=[IO.File]::ReadAllText((Join-Path (Get-Location) 'office-bridge.ps1'))
    $ast=[Management.Automation.Language.Parser]::ParseInput($body,[ref]$tokens,[ref]$errors)
    if($errors){throw 'parse'}
    foreach($fn in $ast.EndBlock.Statements) {
        if($fn -is [Management.Automation.Language.FunctionDefinitionAst] -and
            $fn.Name -in @('Get-PlanTimestamp','Add-ExecutionFields')) {
            . ([scriptblock]::Create($fn.Extent.Text))
        }
    }
    $start=[datetime]::new(2027,8,16,8,0,0)
    $a=@{UniqueID=11;ResourceUniqueID=1;Start=$start;Finish=$start.AddHours(9);Delay=0;Units=1}
    $b=@{UniqueID=12;ResourceUniqueID=2;Start=$start.AddDays(1);Finish=$start.AddHours(26);Delay=480;Units=1}
    $task=@{Type=1;Active=$true;Assignments=@($a,$b);SplitParts=@($a,$b)}
    function Read-Allocation {
        $row=[ordered]@{}
        Add-ExecutionFields $row $task
        return $row
    }
    $row=Read-Allocation
    if (!$row.allocationSafe -or !$row.nativeRisk -or !$row.allocationShape) {throw 'handover'}
    $b.Delay=540
    if ((Read-Allocation).allocationShape -eq $row.allocationShape) {throw 'delay'}
    $b.ActualWorkProtected=60
    if ((Read-Allocation).allocationSafe) {throw 'protected'}
    $b.ActualWorkProtected=0
    $task.SplitParts+=@($b)
    if ((Read-Allocation).allocationSafe) {throw 'manual split'}
    [Console]::Write('ok')
  `;
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = execFileSync(ps, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
    '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64'),
  ], { cwd: fileURLToPath(new URL('../scripts/', import.meta.url)), windowsHide: true, timeout: 20000, encoding: 'utf8' });
  assert.equal(result, 'ok');
});
