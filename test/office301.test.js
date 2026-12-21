import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { previewPlan, writePlan } from '../scripts/office.js';

// 刻意使用不存在的夹具路径，输入校验错误应发生在打开 Project 或写文件之前。
// 完整的 Project 真机断言在 dev/office-native301.js 单独串行运行。
const missing = fileURLToPath(new URL('./__no_input__.mpp', import.meta.url));
const target = fileURLToPath(new URL('./__no_output__.mpp', import.meta.url));
const native = {
  status: 'doing',
  consumed: 4,
  left: 4,
  realStarted: '2026-12-15 09:00:00',
  finishedDate: '',
};
const asPatch = (values) => ({ updates: [{ uid: 1, fields: { native: values } }] });

test('预演和保存均禁止用自定义百分比代替 Project 原生计算', async () => {
  for (const key of [
    'percent',
    'progress',
    'workPercent',
    'PercentComplete',
    'PhysicalPercentComplete',
    'manual',
    'active',
    'actualFinish',
    'nativeAssignments',
    'work',
  ]) {
    const patch = asPatch({ ...native, [key]: 50 });
    await assert.rejects(previewPlan(missing, patch), /禁止直接写百分比/);
    await assert.rejects(writePlan(missing, target, patch), /禁止直接写百分比/);
  }
  assert.ok(!fs.existsSync(target));
});

test('拒绝负值、无效状态、丢失的实际开始和错误时间区', async () => {
  for (const fields of [
    { consumed: NaN },
    { consumed: -1 },
    { left: Infinity },
    { left: '' },
    { status: 'closedBySomeone' },
    { realStarted: '2026-12-15' },
    { realStarted: '2026-12-15T09:00:00Z' },
    { realStarted: '2026-02-29 08:00:00' },
    { realStarted: '' },
    { realStarted: '2026-12-15 09:60:00' },
    { status: 'wait' },
    { status: 'pause', left: 0 },
  ])
    await assert.rejects(previewPlan(missing, asPatch({ ...native, ...fields })), /工时|状态|时刻|开始|完成/);
});

test('拒绝取消冒充完成，已完成须具备真实起止、零剩余和正确的关闭依据', async () => {
  const closed = {
    ...native,
    status: 'closed',
    closedReason: 'done',
    finishedDate: '2026-12-15 13:00:00',
    left: 0,
  };
  for (const change of [
    { closedReason: 'cancel' },
    { closedReason: 'cancelled' },
    { status: 'cancel' },
    { status: 'doing' },
    { finishedDate: '' },
    { finishedDate: native.realStarted },
    { finishedDate: '2026-12-14 15:00:00' },
    { left: 1 },
    { status: 'done', left: 1 },
    { status: 'pause', finishedDate: '', left: 0 },
  ])
    await assert.rejects(previewPlan(missing, asPatch({ ...closed, ...change })), /完成|冲突/);
});

test('拆分确认只适用于父行且不能与原生工时混写，历史更正必须明确确认', async () => {
  await assert.rejects(previewPlan(missing, asPatch({ ...native, splitConfirmed: true })), /拆分核实/);
  await assert.rejects(previewPlan(missing, asPatch({ ...native, historyConfirmed: 'yes' })), /历史时刻/);
  await assert.rejects(
    previewPlan(missing, { additions: [{ id: '131', parentId: '11', native: { splitConfirmed: true } }] }),
    /拆分核实/
  );
  await assert.rejects(
    previewPlan(missing, {
      additions: [{ id: '132', parentId: '11', native: { ...native, historyConfirmed: true } }],
    }),
    /历史时刻/
  );
});

test('受信的原生明细可进入副本检查，空白预演绑定不泄漏进业务对象', async () => {
  const plans = [
    { updates: [{ uid: 1, fields: { native: { splitConfirmed: true } } }] },
    asPatch(native),
    asPatch({ ...native, historyConfirmed: true }),
    asPatch({ ...native, status: 'pause' }),
    asPatch({ status: 'cancel', consumed: 0, left: 0, realStarted: '', finishedDate: '' }),
    asPatch({ status: 'wait', consumed: 0, left: 4.125, realStarted: '', finishedDate: '' }),
    asPatch({ status: 'doing', consumed: 0, left: 4, realStarted: '', finishedDate: '' }),
    asPatch({ status: 'pause', consumed: 0, left: 4, realStarted: '', finishedDate: '' }),
    {
      additions: [
        {
          id: '302',
          key: '',
          stamp: '',
          parentId: '101',
          name: '接口',
          start: '2026-12-15',
          finish: '2026-12-18',
          native,
        },
      ],
    },
  ];
  for (const patch of plans) {
    const before = structuredClone(patch);
    await assert.rejects(previewPlan(missing, patch), /找不到主计划/);
    assert.deepEqual(patch, before);
  }
});

test('退出保护限定在自己的空自动化实例且只在窗口已销毁时工作',()=>{
  const ps=fs.readFileSync(new URL('../scripts/office-bridge.ps1',import.meta.url),'utf8');
  for (const snippet of ['StartTime.ToUniversalTime() -lt $createdAfter','Embedding','Hexu-Private-',
    'if ($app.Projects.Count -eq 0 -and !$app.Visible)','GetWindowThreadProcessId',
    'process.Handle==IntPtr.Zero','IsWindowVisible(h)','IsWindow(main)','FileShare.None',
    'child.WaitForExit(12000) || !Detached()', 'child.WaitForExit(1000) || !Detached()']) assert.ok(ps.includes(snippet),snippet);
  assert.equal(ps.match(/child[.]Kill[(][)]/g)?.length,1);
  assert.doesNotMatch(ps,/Stop-Process|taskkill|GetProcessesByName|Process[.]GetProcessById/i);
});
