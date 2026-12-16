/**
 * 只验证预演决策，不发网络请求、不读用户配置或真实项目文件。
 * 快照使用字符串 ID、小时数，Project 行使用数字 UID、分钟数。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { compare } from '../scripts/planner.js';

const execution = { id: '21', project: 7, name: '排期演练', begin: '2026-12-01', end: '2026-12-31' };
const syncId = 'fixture-batch';
const today = '2026-12-16';
const users = ['dev1', 'dev2'].map((account) => ({ account }));
const task = {
  id: '105',
  execution: '21',
  name: '研发与验证',
  parent: '0',
  isParent: '0',
  estStarted: '2026-12-07',
  deadline: '2026-12-09',
  realStarted: '2026-12-07 09:00:00',
  status: 'doing',
  assignedTo: 'dev1',
  estimate: '8',
  consumed: '2',
  left: '6',
  progress: '25',
  pri: '3',
};
const waiting = { status: 'wait', realStarted: '', consumed: '0', left: '8', progress: '0' };
const done = { status: 'done', consumed: '8', left: '0', progress: '100' };
const unlinked = {
  uid: 12,
  zentaoID: null,
  name: '补充核验',
  originalName: '',
  syncId: '',
  summary: false,
  start: '2026-12-11',
  finish: '2026-12-14',
  outlineLevel: 1,
  assignedTo: 'dev2',
  workMin: 240,
  remainingWorkMin: 240,
  actualWorkMin: 0,
  percentComplete: 0,
};
const incoming = {
  ...task,
  ...waiting,
  id: '111',
  name: unlinked.name,
  estimate: '4',
  left: '4',
  estStarted: unlinked.start,
  deadline: unlinked.finish,
  assignedTo: unlinked.assignedTo,
};

function scenario({
  base = {},
  previous = {},
  file = {},
  server = {},
  options = {},
  addRows = [],
  addTasks = [],
} = {}) {
  const b = { ...task, ...base };
  const local = {
    name: b.name,
    estStarted: b.estStarted,
    deadline: b.deadline,
    assignedTo: b.assignedTo === 'closed' ? '' : b.assignedTo,
    estimate: Number(b.estimate),
    consumed: Number(b.consumed),
    left: Number(b.left),
    progress: Number(b.progress),
    ...previous,
  };
  const state = { syncId, tasks: { [b.id]: { ...b, uid: 1, local } } };
  const row = {
    uid: 1,
    zentaoID: b.id,
    syncId,
    originalName: b.name,
    name: local.name,
    outlineLevel: 1,
    start: local.estStarted,
    finish: local.deadline,
    workMin: local.estimate * 60,
    remainingWorkMin: local.left * 60,
    actualWorkMin: local.consumed * 60,
    percentComplete: local.progress,
    percentWorkComplete: local.progress,
    assignedTo: local.assignedTo,
    ...file,
  };
  return {
    tasks: [row, ...addRows],
    state,
    current: [{ ...b, ...server }, ...addTasks],
    execution,
    options,
    users,
    today,
  };
}
const plan = (spec) => compare(scenario(spec));
const writes = (p) => p.changes.filter((c) => c.action || Object.keys(c.push).length);
const pulls = (p) => p.changes.filter((c) => Object.keys(c.pull).length);
function noWrite(p) {
  assert.deepEqual(writes(p), []);
  assert.deepEqual(p.creates, []);
}
function blocked(p, key) {
  assert.ok(
    p.issues.some((i) => i.field === key),
    '应明确告知未同步字段 ' + key
  );
  for (const c of p.changes) {
    assert.ok(!Object.hasOwn(c.push, key));
    assert.ok(!Object.hasOwn(c.pull, key));
  }
}

test('基线不变时重复预演无操作，输入不被污染', () => {
  const input = scenario();
  const before = structuredClone(input);
  const result = compare(input);
  assert.deepEqual(result, compare(input));
  assert.deepEqual(input, before);
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.issues, []);
  noWrite(result);
});

test('同一任务不同字段允许两向合并，只有明确改过的字段进入对应方向', () => {
  const p = plan({ file: { name: '一轮验收', assignedTo: 'dev2' }, server: { deadline: '2026-12-11' } });
  assert.deepEqual(p.issues, []);
  assert.deepEqual(p.changes[0].push, { name: '一轮验收', assignedTo: 'dev2' });
  assert.deepEqual(p.changes[0].pull, { deadline: '2026-12-11' });
  assert.equal(p.changes[0].action, undefined);
});

test('上轮双方取值不同，本轮无新修改时不反推旧差异', () => {
  const p = plan({ previous: { estimate: 7, progress: 20, deadline: '2026-12-10' } });
  noWrite(p);
  assert.deepEqual(p.changes, []);
});

test('Project 另存后的内置重算不改禅道估算、周末进度及待定日期', () => {
  const cases = [
    { base: { estimate: '7' }, file: { workMin: 480 } },
    { file: { percentComplete: 8, percentWorkComplete: 25 } },
    { base: { estStarted: '', deadline: '' }, file: { start: execution.begin, finish: execution.begin } },
    {
      base: { estimate: '7.33', consumed: '1.5', left: '5.83' },
      file: { workMin: 440, remainingWorkMin: 350 },
    },
  ];
  for (const spec of cases) {
    const p = plan(spec);
    noWrite(p);
    assert.deepEqual(p.changes, []);
  }
});

test('自动重算保护不吞掉明确重估与真实日期变更', () => {
  const p = plan({
    base: { estStarted: '', deadline: '' },
    file: { workMin: 570, start: '2026-12-17', finish: '2026-12-17' },
  });
  assert.deepEqual(p.changes[0].push, { estimate: 9.5, estStarted: '2026-12-17', deadline: '2026-12-17' });
});

test('两边改成同一日期与同一人，仅登记已一致字段', () => {
  const p = plan({
    file: { finish: '2026-12-11', assignedTo: 'dev2' },
    server: { deadline: '2026-12-11', assignedTo: 'dev2' },
  });
  noWrite(p);
  assert.deepEqual(pulls(p), []);
  assert.deepEqual(new Set(p.changes[0].agreed), new Set(['deadline', 'assignedTo']));
  assert.deepEqual(p.issues, []);
});

test('同一字段冲突时给出三方值，其他可独立改动的字段继续同步', () => {
  const p = plan({ file: { finish: '2026-12-11', name: '补齐验收' }, server: { deadline: '2026-12-14' } });
  blocked(p, 'deadline');
  const conflict = p.issues.find((i) => i.field === 'deadline');
  assert.deepEqual(
    [conflict.id, conflict.base, conflict.file, conflict.zentao],
    ['105', '2026-12-09', '2026-12-11', '2026-12-14']
  );
  assert.deepEqual(p.changes[0].push, { name: '补齐验收' });
});

test('冲突解决按任务和字段分别选取两端，重复、拼错与过期选择均拒绝', () => {
  const spec = {
    file: { finish: '2026-12-11', name: '排期版名称' },
    server: { deadline: '2026-12-14', name: '禅道版名称' },
  };
  const p = plan({ ...spec, options: { resolve: '105.deadline=zentao,105.name=project' } });
  assert.deepEqual(p.changes[0].pull, { deadline: '2026-12-14' });
  assert.deepEqual(p.changes[0].push, { name: '排期版名称' });
  assert.deepEqual(p.issues, []);
  for (const resolve of [
    '105.name=project,105.name=zentao',
    '105.name=both',
    '105.module=project',
    '105.assignedTo=project',
    '555.deadline=project',
  ]) {
    assert.throws(() => plan({ ...spec, options: { resolve } }), /选择|差异|冲突/);
  }
});

test('过期的冲突选择不能变成强制覆盖单边新值的命令', () => {
  assert.throws(() =>
    plan({ server: { deadline: '2026-12-14' }, options: { resolve: '105.deadline=project' } })
  );
  assert.throws(() => plan({ file: { finish: '2026-12-14' }, options: { resolve: '105.deadline=zentao' } }));
});

test('用户选择以 Project 为准也不能回退已消耗或越过终态改派', () => {
  const hours = plan({
    file: { actualWorkMin: 180 },
    server: { consumed: '4' },
    options: { resolve: '105.consumed=project' },
  });
  noWrite(hours);
  blocked(hours, 'consumed');
  const closed = plan({
    file: { assignedTo: 'dev2' },
    server: { status: 'closed', assignedTo: 'closed' },
    options: { resolve: '105.assignedTo=project' },
  });
  noWrite(closed);
  blocked(closed, 'assignedTo');
});

test('只拉时不写禅道，只推时不改 Project，也不擅自处理两边的冲突', () => {
  const spec = {
    file: { name: '项目内改名', finish: '2026-12-11' },
    server: { deadline: '2026-12-14', assignedTo: 'dev2' },
    addTasks: [incoming],
  };
  const pull = plan({ ...spec, options: { direction: 'pull' } });
  noWrite(pull);
  assert.deepEqual(pull.changes[0].pull, { assignedTo: 'dev2' });
  assert.deepEqual(pull.additions, [incoming]);
  blocked(pull, 'deadline');
  const push = plan({ ...spec, options: { direction: 'push' } });
  assert.deepEqual(push.changes[0].push, { name: '项目内改名' });
  assert.deepEqual(push.additions, []);
  assert.deepEqual(pulls(push), []);
  blocked(push, 'deadline');
  assert.throws(() => plan({ options: { direction: 'auto' } }), /direction/);
});

test('待开始任务增加消耗后使用开始动作，剩余与实际工时不重复 PUT', () => {
  const p = plan({ base: waiting, file: { actualWorkMin: 120, remainingWorkMin: 360, percentComplete: 25 } });
  assert.equal(p.changes.length, 1);
  const { kind, body } = p.changes[0].action;
  assert.equal(kind, 'start');
  assert.deepEqual([body.consumed, body.left, body.realStarted.slice(0, 10)], [2, 6, today]);
  assert.deepEqual(p.changes[0].push, {});
});

test('完成动作只计本次增量，同时满足开始时不重复下发状态动作', () => {
  for (const base of [{}, waiting]) {
    const p = plan({ base, file: { actualWorkMin: 480, remainingWorkMin: 0, percentComplete: 100 } });
    const c = p.changes[0];
    assert.equal(c.action.kind, 'finish');
    assert.equal(c.action.body.consumed, 8);
    assert.equal(c.action.body.currentConsumed, base.status === 'wait' ? 8 : 6);
    assert.equal(c.action.body.finishedDate.slice(0, 10), today);
    assert.deepEqual(c.push, {});
  }
});

test('从待开始直接完成时优先保留 Project 的实际起止时间，不挪用预计日期', () => {
  const actualStart = '2026-12-08 10:10:00',
    actualFinish = '2026-12-10 15:30:00';
  const file = { actualStart, actualFinish, actualWorkMin: 480, remainingWorkMin: 0, percentComplete: 100 };
  const p = plan({ base: waiting, file });
  const { body } = p.changes[0].action;
  assert.equal(body.realStarted, actualStart);
  assert.equal(body.finishedDate, actualFinish);
});

test('改成百分之百但没有新增消耗，或仍有剩余工时，不编造完成记录', () => {
  for (const file of [
    { percentComplete: 100, remainingWorkMin: 0 },
    { percentComplete: 100, actualWorkMin: 180 },
  ]) {
    const p = plan({ file });
    noWrite(p);
    blocked(p, 'progress');
  }
});

test('已完成任务恢复时必须有有效指派和正剩余，激活请求携带新指派', () => {
  const file = { remainingWorkMin: 120, percentComplete: 80 };
  const p = plan({ base: done, file: { ...file, assignedTo: 'dev2' } });
  assert.deepEqual(p.changes[0].action, { kind: 'activate', body: { left: 2, assignedTo: 'dev2' } });
  assert.deepEqual(p.changes[0].push, {});
  for (const spec of [
    { base: { ...done, assignedTo: '' }, file },
    { base: done, file: { percentComplete: 75 } },
  ]) {
    const denied = plan(spec);
    noWrite(denied);
    assert.ok(denied.issues.length);
  }
});

test('仅在禅道完成时应拉取新工时和状态，不重发完成动作', () => {
  const p = plan({ server: done });
  noWrite(p);
  assert.deepEqual(p.changes[0].pull, { consumed: 8, left: 0, progress: 100 });
  assert.ok(p.changes[0].agreed.includes('status'));
});

test('状态改变、消耗冲突或剩余列缺失时禁止完成，不能用动作绕过字段拒绝', () => {
  const complete = { percentComplete: 100, actualWorkMin: 480, remainingWorkMin: 0 };
  for (const spec of [
    { file: complete, server: { status: 'pause' } },
    { file: complete, server: { consumed: '3' } },
    { file: { ...complete, remainingWorkMin: null } },
    { file: { ...complete, assignedTo: '未知用户' } },
    { file: { ...complete, finish: '2026-12-11' }, server: { deadline: '2026-12-14' } },
  ]) {
    const p = plan(spec);
    noWrite(p);
    assert.ok(p.issues.length);
  }
});

test('仅改派时不改日期或工时，只有已知账号和明确撤销才可写', () => {
  for (const assignedTo of ['dev2', '']) {
    const p = plan({ file: { assignedTo } });
    assert.deepEqual(p.changes[0].push, { assignedTo });
    assert.equal(p.changes[0].action, undefined);
  }
  for (const assignedTo of ['不存在的显示名', null]) {
    const p = plan({ file: { assignedTo } });
    blocked(p, 'assignedTo');
    noWrite(p);
  }
});

test('消耗不能减少，单改中间百分比不写，缺少列不能被当作零', () => {
  for (const [field, file] of [
    ['consumed', { actualWorkMin: 90 }],
    ['progress', { percentComplete: 70, percentWorkComplete: 70 }],
    ['consumed', { actualWorkMin: null }],
    ['left', { remainingWorkMin: null }],
    ['estimate', { workMin: null }],
    ['progress', { percentComplete: null }],
    ['estStarted', { start: null }],
    ['deadline', { finish: null }],
  ]) {
    const p = plan({ file });
    noWrite(p);
    blocked(p, field);
  }
});

test('待定日期保留空值，单端清空、原先无日期和另一端新增日期分别判定', () => {
  assert.deepEqual(plan({ base: { estStarted: '', deadline: '' } }).changes, []);
  const clear = plan({ file: { start: '' }, server: { deadline: '' } });
  assert.deepEqual(clear.changes[0].push, { estStarted: '' });
  assert.deepEqual(clear.changes[0].pull, { deadline: '' });
  const first = plan({ base: { estStarted: '', deadline: '' }, server: { deadline: '2026-12-23' } });
  assert.deepEqual(first.changes[0].pull, { deadline: '2026-12-23' });
});

test('合并后的日期不可倒挂，也不能向禅道提交迭代外日期', () => {
  for (const spec of [
    { file: { start: '2026-11-30' } },
    { file: { finish: '2027-01-01' } },
    { file: { start: '2026-12-09' }, server: { deadline: '2026-12-08' } },
  ]) {
    const p = plan(spec);
    noWrite(p);
    assert.deepEqual(pulls(p), []);
    assert.ok(p.issues.length);
  }
});

test('已关闭、已取消不接受消耗、剩余、进度和改派，closed 占位不产生假变化', () => {
  for (const status of ['closed', 'cancel']) {
    const base = { ...done, status, assignedTo: 'closed' };
    assert.deepEqual(plan({ base }).changes, []);
    const p = plan({
      base,
      file: { assignedTo: 'dev2', actualWorkMin: 540, remainingWorkMin: 60, percentComplete: 90 },
    });
    noWrite(p);
    for (const key of ['assignedTo', 'consumed', 'left', 'progress']) blocked(p, key);
  }
});

test('汇总任务不写自动汇总的工时和工期，名称仍能同步', () => {
  const p = plan({
    file: { summary: true, name: '汇总变更', start: '2026-12-01', actualWorkMin: 780, remainingWorkMin: 0 },
  });
  assert.deepEqual(p.changes[0].push, { name: '汇总变更' });
  assert.equal(p.changes[0].action, undefined);
});

test('文件缺行、禅道未返回任务都提示人工确认，绝不推断删除或自动重建', () => {
  for (const missing of ['current', 'tasks']) {
    const input = scenario();
    input[missing] = [];
    const p = compare(input);
    noWrite(p);
    assert.deepEqual(p.additions, []);
    assert.ok(p.issues.some((i) => i.id === '105' && i.field === 'task'));
  }
});

test('拒绝串用批次、替换 UID 和重复禅道 ID', () => {
  for (const file of [{ syncId: 'old' }, { uid: 11 }, { zentaoID: '999' }]) {
    assert.throws(() => plan({ file }), /批次|UID|ID/);
  }
  const input = scenario();
  input.tasks.push({ ...input.tasks[0], uid: 2 });
  assert.throws(() => compare(input), /批次|UID|ID|重复/);
});

test('无 ID 行默认只保留在文件，明确选择 UID 和任务类型才生成新建请求', () => {
  const spec = { addRows: [unlinked, { ...unlinked, uid: 13, name: '稍后处理' }] };
  noWrite(plan(spec));
  const p = plan({ ...spec, options: { create: '12', type: 'devel' } });
  assert.deepEqual(p.creates, [
    {
      uid: 12,
      body: {
        executionID: 21,
        name: unlinked.name,
        type: 'devel',
        estimate: 4,
        estStarted: unlinked.start,
        deadline: unlinked.finish,
        assignedTo: 'dev2',
      },
    },
  ]);
  assert.ok(p.notes.some((n) => n.id === 'UID 13'));
});

test('无效授权组合、已关联行、未知 UID 或同名任务不能发起新建', () => {
  const create = { create: '12', type: 'devel' };
  for (const options of [
    { create: '12' },
    { type: 'devel' },
    { ...create, direction: 'pull' },
    { ...create, link: '12:111' },
    { ...create, create: '1' },
    { ...create, create: '222' },
  ])
    assert.throws(() => plan({ addRows: [unlinked], options }));
  assert.throws(() => plan({ addRows: [unlinked], options: create, addTasks: [incoming] }), /同名/);
  assert.throws(
    () => plan({ addRows: [unlinked, { ...unlinked, uid: 13 }], options: { ...create, create: '12,13' } }),
    /同名/
  );
});

test('新建只接收顶层未开始、单人、未超期、预计工时与剩余一致的任务', () => {
  for (const patch of [
    { summary: true },
    { multiAssigned: true },
    { isNull: true },
    { outlineLevel: 2 },
    { percentComplete: 25 },
    { actualWorkMin: 60 },
    { remainingWorkMin: 120 },
    { assignedTo: '未知人员' },
    { finish: '2027-01-01' },
    { name: '' },
    { workMin: null },
  ]) {
    assert.throws(() =>
      plan({ addRows: [{ ...unlinked, ...patch }], options: { create: '12', type: 'devel' } })
    );
  }
});

test('新建前拒绝残留关联标记或缺少工时、完成度、分配信息的行', () => {
  for (const patch of [
    { originalName: '曾经关联过' },
    { actualWorkMin: null },
    { remainingWorkMin: null },
    { percentComplete: null },
    { assignedTo: null },
  ]) {
    assert.throws(
      () => plan({ addRows: [{ ...unlinked, ...patch }], options: { create: '12', type: 'devel' } }),
      '应拒绝：' + JSON.stringify(patch)
    );
  }
});

test('显式关联只绑定当前迭代内同名未关联任务，避免重复创建和重复拉入', () => {
  const spec = { addRows: [unlinked], addTasks: [incoming] };
  const p = plan({ ...spec, options: { link: '12:111' } });
  noWrite(p);
  assert.deepEqual(p.links, [{ uid: 12, id: '111', name: incoming.name }]);
  assert.deepEqual(p.additions, []);
  for (const link of ['12:105', '12:112', '12:111,12:111', '1:111']) {
    assert.throws(() => plan({ ...spec, options: { link } }));
  }
  assert.throws(() => plan({ ...spec, options: { link: '12:111', direction: 'push' } }));
  assert.throws(() =>
    plan({ ...spec, addRows: [{ ...unlinked, name: '别的工作' }], options: { link: '12:111' } })
  );
  assert.throws(() =>
    plan({ ...spec, addRows: [{ ...unlinked, originalName: '曾经关联过' }], options: { link: '12:111' } })
  );
});
test('实际完成不得早于实际开始，包括待开始直接完成的记录', () => {
  const p = plan({
    file: {
      actualWorkMin: 480,
      remainingWorkMin: 0,
      percentComplete: 100,
      actualFinish: '2026-12-05 10:00:00',
    },
  });
  noWrite(p);
  blocked(p, 'consumed');
});
test('Project 自动改写已完成工期百分比且工时完成度仍为 100，不误报激活', () => {
  const p = plan({
    base: done,
    file: { percentComplete: 58, percentWorkComplete: 100, actualStart: '2026-12-07 08:00:00' },
  });
  assert.equal(p.changes.length, 0);
  assert.equal(p.issues.length, 0);
  assert.ok(p.notes.length);
});
