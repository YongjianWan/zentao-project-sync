/** 3.0 业务规则回归。只使用合成快照，绝不访问真实站点和主文件。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, executionFields } from '../scripts/rules.js';

const january = {
  id: '7',
  project: '1',
  name: '一月',
  status: 'doing',
  begin: '2027-01-01',
  end: '2027-01-31',
};
const february = {
  id: '8',
  project: '1',
  name: '二月',
  status: 'wait',
  begin: '2027-02-01',
  end: '2027-02-28',
};
const people = [
  { account: 'lin', realname: '林远' },
  { account: 'chen', realname: '陈意' },
  { account: 'xu', realname: '许嘉' },
];
const empty = {
  id: '',
  key: '',
  stamp: '',
  status: '',
  assignee: '',
  consumed: 0,
  left: 0,
  progress: 0,
  realStarted: '',
  finishedDate: '',
};
function row(uid = 1, patch = {}) {
  return {
    ...empty,
    uid,
    level: 1,
    parentUid: 0,
    name: '开发任务' + uid,
    start: '2027-01-04',
    finish: '2027-01-08',
    estimate: 16,
    owner: 'lin',
    type: '开发',
    summary: false,
    milestone: false,
    notes: '只在本地保留的备注',
    actual: 0,
    percent: 0,
    ...patch,
  };
}
function site(id = 101, patch = {}) {
  return {
    id: String(id),
    execution: '7',
    parent: '0',
    isParent: '0',
    type: 'devel',
    name: '开发任务' + (id - 100),
    estimate: '16',
    estStarted: '2027-01-04',
    deadline: '2027-01-08',
    assignedTo: 'lin',
    status: 'wait',
    consumed: '0',
    left: '16',
    progress: '0',
    realStarted: '',
    finishedDate: '',
    pri: '3',
    ...patch,
  };
}
function context(rows = [row()], current = [], patch = {}) {
  return {
    rows,
    current,
    users: people,
    executions: [january],
    base: { stamp: '', bindings: {} },
    mapping: {},
    choices: {},
    ...patch,
  };
}
function booked({
  file = {},
  server = {},
  previous = {},
  history = {},
  moreRows = [],
  moreTasks = [],
  patch = {},
} = {}) {
  const remote = site(101, history);
  const local = row(1, { ...executionFields(remote), id: '101', key: 'first', stamp: 'r1', ...previous });
  const rows = [{ ...local, ...file }, ...moreRows],
    current = [{ ...remote, ...server }, ...moreTasks];
  return context(rows, current, { base: { stamp: 'r1', bindings: { 101: { local, remote } } }, ...patch });
}
const preflight = (spec) => evaluate(booked(spec));
const of = (p, kind) => p.items.filter((i) => i.kind === kind);
const issue = (p) =>
  of(p, 'issue')
    .map((i) => i.reason)
    .join(' ');
function noEdits(p) {
  for (const key of ['creates', 'pushes', 'updates', 'additions']) assert.deepEqual(p[key], [], key);
}
const splitTasks = () => [
  site(102, { parent: '101', estimate: 4, left: 4, deadline: '2027-01-04', assignedTo: 'xu', type: 'design' }),
  site(103, {
    parent: '101',
    estimate: 8,
    left: 8,
    estStarted: '2027-01-05',
    deadline: '2027-01-07',
    assignedTo: 'chen',
  }),
  site(104, { parent: '101', estimate: 4, left: 4, estStarted: '2027-01-08', type: 'test' }),
];
const split = (patch = {}) =>
  booked({ server: { parent: '-1', isParent: '1' }, moreTasks: splitTasks(), ...patch });
const answer = (ctx, choice, first = evaluate(ctx)) =>
  evaluate({
    ...ctx,
    choices: Object.fromEntries(first.items.filter((i) => i.code).map((i) => [i.code, choice])),
  });

test('新项目按阶段映射执行，批量下发多类型及多层普通任务，管理、汇总和里程碑留在本地', () => {
  const ctx = context(
    [
      row(1, { summary: true }),
      row(2, { summary: true, level: 2, parentUid: 1 }),
      row(3, { level: 3, parentUid: 2, owner: '林远' }),
      row(4, { level: 3, parentUid: 2, type: '测试', owner: 'xu' }),
      row(5, { level: 2, parentUid: 1, type: '管理' }),
      row(6, { milestone: true }),
      row(7, { summary: true }),
      row(8, {
        level: 2,
        parentUid: 7,
        type: '界面',
        owner: 'chen',
        start: '2027-02-01',
        finish: '2027-02-28',
      }),
    ],
    [],
    { executions: [january, february], mapping: { 1: '7', 7: '8' } },
  );
  const pristine = structuredClone(ctx);
  const p = evaluate(ctx);
  assert.equal(issue(p), '');
  assert.equal(p.blocked, false);
  assert.deepEqual(
    p.creates.map((c) => [c.uid, c.body.executionID, c.body.type, c.body.assignedTo]),
    [
      [3, '7', 'devel', 'lin'],
      [4, '7', 'test', 'xu'],
      [8, '8', 'ui', 'chen'],
    ],
  );
  assert.deepEqual(
    of(p, 'local').map((i) => i.uid),
    [1, 2, 5, 6, 7],
  );
  assert.deepEqual(Object.keys(p.creates[0].body).sort(), [
    'assignedTo',
    'deadline',
    'estStarted',
    'estimate',
    'executionID',
    'name',
    'type',
  ]);
  assert.deepEqual(evaluate(ctx), p);
  assert.deepEqual(ctx, pristine);
});

test('单执行自动分配，标准类型映射及已有站点英文代号均可下发', () => {
  const mapping = {
    设计: 'design',
    开发: 'devel',
    测试: 'test',
    需求: 'request',
    研究: 'study',
    讨论: 'discuss',
    界面: 'ui',
    事务: 'affair',
    其他: 'misc',
    custom_test: 'custom_test',
  };
  const p = evaluate(context(Object.keys(mapping).map((type, i) => row(i + 1, { type }))));
  assert.deepEqual(
    p.creates.map((c) => c.body.type),
    Object.values(mapping),
  );
  assert.ok(p.creates.every((c) => c.body.executionID === '7'));
});

test('正常追加和已完成、进行中的紧急补录均先发布计划，不捏造执行工时或时间', () => {
  const p = preflight({
    moreRows: [row(2), row(3, { actual: 1.5, percent: 100 }), row(4, { actual: 2, percent: 25 })],
  });
  assert.deepEqual(
    p.creates.map((r) => r.uid),
    [2, 3, 4],
  );
  assert.deepEqual(
    of(p, 'warning').map((i) => i.uid),
    [3, 4],
  );
  assert.ok(of(p, 'warning').every((i) => /补报/.test(i.reason) && !i.code));
  for (const { body } of p.creates) {
    for (const field of ['consumed', 'left', 'progress', 'status', 'realStarted', 'finishedDate', 'desc']) {
      assert.equal(Object.hasOwn(body, field), false);
    }
  }
});

test('不完整的新任务逐项指出，独立任务仍可下发，不拿缺失字段当作零', () => {
  const invalid = [
    { owner: '' },
    { owner: '未知' },
    { owner: 'lin,chen' },
    { type: '' },
    { type: '坏类型' },
    { type: 'bad type' },
    { name: ' ' },
    { name: '很'.repeat(256) },
    { name: '行\n换行' },
    { name: '错\u202e号' },
    { estimate: '' },
    { estimate: -1 },
    { estimate: 0 },
    { estimate: Infinity },
    { estimate: null },
    { start: '2027-01-10' },
    { start: '2026-12-31' },
    { finish: '2027-02-01' },
    { finish: '2027-01-32' },
    { finish: '' },
    { percent: 101 },
    { actual: -1 },
    { assignee: '已有反馈' },
    { status: '已完成' },
    { left: 10 },
    { progress: 5 },
  ];
  const p = evaluate(context([...invalid.map((x, i) => row(i + 10, x)), row(2)]));
  assert.equal(p.blocked, false);
  assert.deepEqual(
    p.creates.map((c) => c.uid),
    [2],
  );
  assert.equal(of(p, 'issue').length, invalid.length);
});

test('负责人重名使用明确账号，未选择或不可见、关闭的执行不允许新建', () => {
  const ctx = context([row(1, { owner: '林远' }), row(2, { owner: 'lin' })], [], {
    users: people.concat({ account: 'someone', realname: '林远' }),
  });
  const p = evaluate(ctx);
  assert.match(issue(p), /重名/);
  assert.deepEqual(
    p.creates.map((c) => c.uid),
    [2],
  );
  for (const patch of [
    { executions: [] },
    { executions: [january, february] },
    { mapping: { 1: '888' } },
    { executions: [{ ...january, status: 'closed' }] },
    { executions: [{ ...january, status: 'suspended' }] },
  ]) {
    const plan = evaluate(context([row()], [], patch));
    noEdits(plan);
    assert.ok(issue(plan));
  }
});

test('同一执行内重名不自动关联或重复建立，跨执行重名允许发布', () => {
  for (const ctx of [
    context([row(1, { name: 'Ａｐｉ' }), row(2, { name: 'Api ' })]),
    context([row()], [site()]),
    booked({ moreRows: [row(2, { name: '开发任务1' })] }),
  ]) {
    const p = evaluate(ctx);
    noEdits(p);
    assert.match(issue(p), /同名/);
  }
  const ctx = context([row(), row(2, { name: '开发任务1', start: '2027-02-01', finish: '2027-02-28' })], [], {
    executions: [january, february],
    mapping: { 1: '7', 2: '8' },
  });
  assert.equal(evaluate(ctx).creates.length, 2);
});

test('任一发布标识被删改、复用或缺少已发布行，本批不得写任一端', () => {
  const cases = [
    { file: { id: '999' } },
    { file: { id: '00101' } },
    { file: { key: '改号' } },
    { file: { stamp: '旧版本' } },
    { file: { id: '', stamp: '', key: '' } },
    { file: { uid: 100 } },
    { file: { uid: 0 } },
    { moreRows: [row(2, { key: '历史标识' })] },
    { moreRows: [row(2, { id: '101', key: 'first', stamp: 'r1' })] },
    { moreRows: [row(1)] },
    { moreTasks: [site(101)] },
    { patch: { rows: [row(2)] } },
    { patch: { base: { stamp: '', bindings: {} } } },
  ];
  for (const spec of cases) {
    const ctx = booked(spec);
    ctx.rows.push(row(777));
    const p = evaluate(ctx);
    assert.equal(p.blocked, true);
    noEdits(p);
    assert.ok(issue(p));
  }
});

test('层级跳级、孤立、自指、UID 复用及上级非汇总时拒绝预演', () => {
  for (const rows of [
    [row(1, { parentUid: 1 })],
    [row(1, { level: 2, parentUid: 1 })],
    [row(), row(2, { level: 2, parentUid: 1 })],
    [row(1, { summary: true }), row(2, { level: 3, parentUid: 1 })],
    [row(1, { summary: true }), row(2, { summary: true }), row(3, { level: 2, parentUid: 1 })],
  ]) {
    const p = evaluate(context(rows));
    noEdits(p);
    assert.equal(p.blocked, true);
  }
});

test('未决归属、类型异常、不可见任务和已发布行改作本地管理时保留基线', () => {
  for (const spec of [
    { patch: { current: [] } },
    { server: { execution: '8' } },
    { patch: { executions: [january, february], mapping: { 1: '8' } } },
    { file: { type: '管理' } },
    { file: { milestone: true } },
    { file: { type: '测试' } },
    { server: { type: 'test' } },
    { server: { parent: '333' } },
    { server: { isParent: '1', parent: '-1' } },
  ]) {
    const p = preflight(spec);
    noEdits(p);
    assert.deepEqual(p.deferredIds, ['101']);
    assert.ok(issue(p));
  }
});

test('按字段三方比对，同一任务上的独立排期和执行更新可以并行', () => {
  const ctx = booked({
    file: { name: '正式名称', estimate: 14 },
    server: {
      deadline: '2027-01-10',
      progress: '38',
      status: 'doing',
      consumed: '3',
      left: '5',
      assignedTo: 'chen',
      realStarted: '2027-01-05 09:00:00',
    },
  });
  const first = evaluate(ctx);
  assert.ok(first.blocked);
  assert.equal(of(first, 'conflict')[0].projectAction, 'keep');
  const p = answer(ctx, 'project', first);
  assert.equal(issue(p), '');
  assert.deepEqual(p.pushes, [{ uid: 1, id: '101', body: { name: '正式名称', estimate: 14 } }]);
  assert.deepEqual(p.updates, [
    {
      uid: 1,
      fields: {
        finish: '2027-01-10',
        status: '进行中',
        consumed: 3,
        left: 5,
        progress: 38,
        assignee: 'chen',
        realStarted: '2027-01-05 09:00:00',
      },
    },
  ]);
  assert.equal(p.updates[0].fields.owner, undefined);
  const same = preflight({
    file: { name: '同改', finish: '2027-01-10' },
    server: { name: '同改', deadline: '2027-01-10' },
  });
  noEdits(same);
  assert.deepEqual(same.acknowledged, ['101']);
  const unchanged = preflight({ previous: { finish: '2027-01-10', estimate: 14 } });
  noEdits(unchanged);
  assert.deepEqual(unchanged.acknowledged, []);
});

test('双改冲突按字段处理，刻意跳过保留整行，取舍只对当前差异有效', () => {
  const ctx = booked({
    file: { finish: '2027-01-11', name: '计划名' },
    server: { deadline: '2027-01-12', name: '执行名' },
    moreRows: [row(2)],
  });
  const p = evaluate(ctx),
    c = of(p, 'conflict');
  assert.equal(c.length, 2);
  assert.equal(p.blocked, true);
  const name = c.find((i) => i.field === 'name'),
    date = c.find((i) => i.field === 'finish');
  assert.deepEqual([date.base, date.project, date.zentao], ['2027-01-08', '2027-01-11', '2027-01-12']);
  ctx.choices = { [name.code]: 'project', [date.code]: 'zentao' };
  const selected = evaluate(ctx);
  assert.equal(selected.blocked, false);
  assert.deepEqual(selected.pushes[0].body, { name: '计划名' });
  assert.deepEqual(selected.updates[0].fields, { finish: '2027-01-12' });
  const again = answer(ctx, 'skip', p);
  assert.equal(again.blocked, false);
  assert.deepEqual(again.deferredIds, ['101']);
  assert.equal(again.creates.length, 1);
  assert.equal(again.updates.length + again.pushes.length, 0);
  ctx.current[0].deadline = '2027-01-15';
  assert.equal(evaluate(ctx).blocked, true);
  ctx.current[0].deadline = '2027-01-08';
  assert.deepEqual(evaluate(ctx).pushes[0].body, { name: '计划名', deadline: '2027-01-11' });
});

test('交叉改期造成开始晚于结束或越界时禁止更新整行', () => {
  for (const changes of [
    { file: { start: '2027-01-07' }, server: { deadline: '2027-01-05' } },
    { server: { estStarted: '2027-01-07' }, file: { finish: '2027-01-05' } },
    { file: { finish: '2027-01-32' } },
    { file: { finish: '2027-02-01' } },
    { server: { deadline: '' } },
    { server: { deadline: '2027-02-28' } },
  ]) {
    const p = preflight(changes);
    noEdits(p);
    assert.ok(issue(p));
  }
});

test('关闭、取消和待验收任务不会被改派或复用，当前处理人和计划责任人独立', () => {
  for (const status of ['done', 'closed', 'cancel']) {
    const ctx = booked({
      file: { owner: 'xu', name: '新工作' },
      server: { status, assignedTo: status === 'done' ? 'chen' : 'closed' },
    });
    const initial = evaluate(ctx);
    assert.equal(initial.blocked, true);
    assert.equal(of(initial, 'conflict')[0].options.includes('zentao'), false);
    const p = answer(ctx, 'project', initial);
    assert.deepEqual(p.pushes, []);
    assert.equal(p.updates[0].fields.owner, undefined);
    assert.equal(p.updates[0].fields.assignee, status === 'done' ? 'chen' : '');
    assert.ok(of(p, 'warning').length);
  }
  const assigned = preflight({ file: { owner: '陈意' } });
  assert.deepEqual(assigned.pushes[0].body, { assignedTo: 'chen' });
  assert.deepEqual(assigned.updates[0].fields, { assignee: 'chen' });
  const conflict = booked({ file: { owner: '陈意' }, server: { assignedTo: 'xu' } });
  assert.equal(evaluate(conflict).blocked, true);
  assert.deepEqual(answer(conflict, 'project').pushes[0].body, { assignedTo: 'chen' });
  const keep = answer(conflict, 'zentao');
  assert.equal(keep.pushes.length, 0);
  assert.deepEqual(keep.updates[0].fields, { owner: 'xu', assignee: 'xu' });
});

test('任务暂停、继续、完成、激活、取消及关闭反馈专列均来自禅道，手改完成度不发送动作', () => {
  for (const [status, label] of Object.entries({
    wait: '待开始',
    doing: '进行中',
    pause: '已暂停',
    done: '已完成',
    cancel: '已取消',
    closed: '已关闭',
  })) {
    const ctx = booked({
      file: { status: '擅自改动', progress: 100, consumed: 100, percent: 100 },
      server: { status },
    });
    const p = answer(ctx, 'project');
    assert.deepEqual(p.pushes, []);
    assert.deepEqual(p.updates[0].fields, { status: label, progress: 0, consumed: 0 });
  }
  assert.equal(
    executionFields(site(101, { status: 'doing', progress: '', consumed: '999', left: '1' })).progress,
    99,
  );
  assert.equal(executionFields(site(101, { progress: '38%' })).progress, 38);
  assert.equal(executionFields(site(101, { progress: '', status: 'done', left: 0 })).progress, 100);
  assert.equal(executionFields(site(101, { progress: '', status: 'done', consumed: 2, left: 6 })).progress, 25);
});

test('失真执行记录不得写入，保留原历史', () => {
  for (const server of [
    { consumed: '-1' },
    { left: null },
    { consumed: '' },
    { status: 'invalid' },
    { progress: '101%' },
    { assignedTo: undefined },
    { realStarted: '2027-01-01 24:99:99' },
    { realStarted: '2027-01-05 09:00:00', finishedDate: '2027-01-04 17:00:00' },
  ]) {
    const p = preflight({ file: { name: '待写回' }, server });
    noEdits(p);
    assert.ok(issue(p));
  }
  const lower = preflight({ history: { consumed: '4' }, server: { consumed: '1' } });
  noEdits(lower);
  assert.match(issue(lower), /历史/);
});

test('一拆三只回到已绑定父项，保留原编号及估算，复核不再新增或重复累计', () => {
  const ctx = split();
  const p = evaluate(ctx);
  assert.equal(p.blocked, false);
  assert.equal(issue(p), '');
  assert.deepEqual(
    p.additions.map((a) => [a.id, a.parentId, a.type, a.owner, a.level]),
    [
      ['102', '101', '设计', 'xu', 2],
      ['103', '101', '开发', 'chen', 2],
      ['104', '101', '测试', 'lin', 2],
    ],
  );
  assert.equal(
    p.additions.reduce((n, t) => n + t.estimate, 0),
    16,
  );
  assert.deepEqual(p.updates, []);
  assert.deepEqual(p.pushes, []);
  const newRows = [
    { ...ctx.rows[0], summary: true, stamp: 'r2' },
    ...p.additions.map((a, index) => ({ ...a, uid: index + 2, key: 'child-' + index, stamp: 'r2' })),
  ];
  const base = { stamp: 'r2', bindings: {} };
  for (const r of newRows) {
    base.bindings[r.id] = { local: { ...r }, remote: { ...ctx.current.find((t) => t.id === r.id) } };
  }
  const after = context(newRows, ctx.current, { base });
  const again = evaluate(after);
  noEdits(again);
  assert.equal(of(again, 'same').length, 4);
  assert.equal(again.acknowledged.length + again.deferredIds.length, 0);
  // 后续的汇总父行因日历自动重排时不把新日期或子项工时当作计划变更发回。
  after.rows[0].finish = '2027-01-15';
  after.current[0].estimate = 20;
  const recalc = evaluate(after);
  noEdits(recalc);
  assert.equal(issue(recalc), '');
});

test('乱序的孙任务按父链排序，合计只取末级排期和工时', () => {
  const tasks = splitTasks();
  tasks[1].isParent = '1';
  const details = [
    site(105, { parent: '103', estimate: 5, left: 5, deadline: '2027-01-06' }),
    site(106, { parent: '103', estimate: 3, left: 3, deadline: '2027-01-07' }),
  ];
  const ctx = split({ moreTasks: [...details, ...tasks] });
  const p = evaluate(ctx);
  assert.equal(p.blocked, false);
  assert.equal(of(p, 'warning').length, 0);
  assert.deepEqual(
    p.additions.map((a) => [a.id, a.parentId, a.level]),
    [
      ['102', '101', 2],
      ['103', '101', 2],
      ['104', '101', 2],
      ['105', '103', 3],
      ['106', '103', 3],
    ],
  );
  assert.equal(p.additions[1].summary, true);
  assert.equal(
    p.additions.filter((t) => !t.summary).reduce((n, t) => n + t.estimate, 0),
    16,
  );
  details[0].deadline = '2027-01-12';
  const late = evaluate(ctx);
  assert.equal(late.blocked, true);
  assert.match(of(late, 'warning')[0].reason, /2027-01-12/);
});

test('拆分导致延期、提前开工或估算增加，单独确认风险后才生成追加行，过期确认失效', () => {
  const ctx = split();
  ctx.current[1].estStarted = '2027-01-03';
  ctx.current[2].estimate = 10;
  ctx.current[3].deadline = '2027-01-11';
  const first = evaluate(ctx),
    warning = of(first, 'warning')[0];
  noEdits(first);
  assert.equal(first.blocked, true);
  assert.ok(warning.code);
  assert.match(warning.reason, /18 小时/);
  assert.match(warning.reason, /2027-01-11/);
  assert.match(warning.reason, /更早/);
  const accepted = answer(ctx, 'accept', first);
  assert.equal(accepted.blocked, false);
  assert.equal(accepted.additions.length, 3);
  const skipped = answer(ctx, 'skip', first);
  noEdits(skipped);
  assert.deepEqual(skipped.deferredIds, ['101']);
  ctx.current[3].deadline = '2027-01-12';
  assert.equal(answer(ctx, 'accept', first).blocked, true);
});

test('父任务已有历史消耗，未核实则不插入，已全部归入明细也需人工确认', () => {
  const ctx = split({ history: { consumed: '5', left: '11', progress: '31', status: 'doing' } });
  const missing = evaluate(ctx);
  noEdits(missing);
  assert.match(issue(missing), /历史/);
  ctx.current[2].consumed = 5;
  ctx.current[2].left = 3;
  const first = evaluate(ctx);
  assert.equal(first.blocked, true);
  assert.match(of(first, 'warning')[0].reason, /5 小时/);
  const ok = answer(ctx, 'accept');
  assert.equal(ok.additions.length, 3);
  assert.equal(
    ok.additions.reduce((n, a) => n + a.consumed, 0),
    5,
  );
  assert.deepEqual(ok.pushes, []);
  ctx.current[2].consumed = 7;
  const invalid = evaluate(ctx);
  noEdits(invalid);
  assert.match(issue(invalid), /不一致/);
});

test('原生工时或成本危险、日期同时改变、不可见或跨执行的子任务阻止整个父项转换', () => {
  for (const patch of [
    { file: { actual: 1 } },
    { file: { percent: 12 } },
    { file: { splitRisk: '有成本基准' } },
    { file: { finish: '2027-01-12' } },
    { file: { estimate: 18 } },
    { file: { summary: true } },
  ]) {
    const p = evaluate(split(patch));
    noEdits(p);
    assert.ok(issue(p));
    assert.deepEqual(p.deferredIds, ['101']);
  }
  for (const change of [
    { execution: '8' },
    { deadline: '' },
    { deadline: '2027-02-02' },
    { type: '' },
    { name: '' },
    { consumed: -1 },
    { estimate: null },
    { status: 'custom' },
    { isParent: '1' },
  ]) {
    const ctx = split();
    Object.assign(ctx.current[2], change);
    const p = evaluate(ctx);
    noEdits(p);
    assert.ok(issue(p));
    assert.deepEqual(p.deferredIds, ['101']);
  }
});

test('独立、孤儿、循环及错误层级不得通过匹配相似名称回到主计划', () => {
  const p = preflight({
    moreTasks: [
      site(102, { name: '开发任务1' }),
      site(103, { parent: '102' }),
      site(104, { parent: '888' }),
      site(105, { parent: '106' }),
      site(106, { parent: '105' }),
      site(107, { parent: '107' }),
      site(108, { parent: undefined }),
    ],
  });
  noEdits(p);
  assert.equal(of(p, 'issue').length, 7);
  assert.match(issue(p), /未绑定/);
  assert.match(issue(p), /成环/);
  assert.match(issue(p), /不可见/);
  const pending = preflight({ file: { summary: true }, moreRows: [row(2, { level: 2, parentUid: 1 })] });
  noEdits(pending);
  assert.equal(of(pending, 'issue').find((i) => i.uid === 2).parentId, '101');
});

test('已经完成的子任务，当前验收人不会自动成为计划责任人', () => {
  const ctx = split();
  Object.assign(ctx.current[1], { status: 'done', assignedTo: 'chen', progress: 100, left: 0 });
  ctx.current[0].left = 12;
  const first = evaluate(ctx);
  assert.match(of(first, 'warning')[0].reason, /完成人/);
  const p = answer(ctx, 'accept', first);
  assert.equal(p.additions[0].owner, '');
  assert.equal(p.additions[0].assignee, 'chen');
});

test('当前负责人改为同一人的姓名时不覆盖他人的执行指派', () => {
  const p = preflight({ history: { assignedTo: 'chen' }, file: { owner: '林远' } });
  noEdits(p);
  assert.deepEqual(p.acknowledged, ['101']);
});

test('接口或文件返回损坏数据时停止预演，绝不将异常行改为可下发任务', () => {
  for (const patch of [
    { rows: [null] },
    { rows: [row(1, { id: [] })] },
    { base: { bindings: [] } },
    { current: [null] },
    { current: [site(101, { execution: '007' })] },
    { executions: [null] },
    { executions: [january, january] },
    { executions: [{ ...january, begin: '2027-02-31' }] },
    { choices: [] },
  ]) {
    const p = evaluate({ ...context(), ...patch });
    assert.equal(p.blocked, true);
    noEdits(p);
  }
});

test('500 行计划两次预演完全相同，仅例外需要人处理，其余可成批发布', () => {
  const rows = [],
    mapping = {};
  for (let i = 0; i < 10; i++) {
    const uid = 1 + 50 * i;
    rows.push(row(uid, { summary: true }));
    mapping[uid] = i % 2 ? '8' : '7';
    for (let j = 1; j < 50; j++) {
      rows.push(
        row(uid + j, {
          level: 2,
          parentUid: uid,
          start: i % 2 ? '2027-02-01' : '2027-01-01',
          finish: i % 2 ? '2027-02-28' : '2027-01-31',
          type: j % 3 === 0 ? '测试' : '开发',
          owner: j === 11 ? '未知' : 'lin',
          milestone: j === 49,
        }),
      );
    }
  }
  const ctx = context(rows, [], { executions: [january, february], mapping });
  const p = evaluate(ctx);
  assert.deepEqual(evaluate(ctx), p);
  assert.equal(p.items.length, 500);
  assert.equal(p.creates.length, 470);
  assert.equal(of(p, 'local').length, 20);
  assert.equal(of(p, 'issue').length, 10);
  assert.equal(new Set(p.creates.map((c) => c.uid)).size, 470);
  assert.equal(p.blocked, false);
});

test('阶段被错误改派时不把同阶段的新增任务错发，另一个阶段可以正常发布', () => {
  const top = row(10, { summary: true });
  const draft = row(2, { level: 2, parentUid: 10, start: '2027-02-02', finish: '2027-02-03' });
  const ctx = booked({
    previous: { level: 2, parentUid: 10 },
    moreRows: [draft, row(3)],
    patch: { executions: [january, february], mapping: { 10: '8', 3: '7' } },
  });
  ctx.rows.unshift(top);
  const p = evaluate(ctx);
  assert.deepEqual(
    p.creates.map((c) => c.uid),
    [3],
  );
  assert.deepEqual(
    of(p, 'issue').map((i) => i.uid),
    [1, 2],
  );
  assert.match(issue(p), /阶段/);
  assert.deepEqual(p.deferredIds, ['101']);
});

test('旧的已绑定子任务改挂或不可见时，不以不完整的合计覆盖原父项', () => {
  for (const mode of ['missing', 'moved']) {
    const ctx = booked({
      history: { parent: '-1', isParent: '1' },
      previous: { summary: true },
      moreTasks: [splitTasks()[0]],
    });
    const prev = splitTasks()[1];
    const child = row(3, {
      id: '103',
      key: 'child',
      stamp: 'r1',
      level: 2,
      parentUid: 1,
      name: prev.name,
      ...executionFields(prev),
    });
    ctx.rows.push({ ...child });
    ctx.base.bindings['103'] = { local: child, remote: prev };
    if (mode === 'moved') ctx.current.push({ ...prev, parent: '123' });
    const p = evaluate(ctx);
    noEdits(p);
    assert.deepEqual(p.deferredIds, ['101', '103']);
    assert.match(issue(p), /上级/);
  }
});

test('昨日反馈与今日用户碰巧填成同一消耗时更新核对记录，防止下次回退', () => {
  const p = preflight({ file: { consumed: 6 }, server: { consumed: '6' } });
  noEdits(p);
  assert.deepEqual(p.acknowledged, ['101']);
});

test('1,024 种独立改名、改期、改估算、改派和冲突解决组合在模拟合并后均可收敛', () => {
  const properties = [
    ['name', 'name', '计划工作', '站点工作'],
    ['start', 'estStarted', '2027-01-05', '2027-01-06'],
    ['finish', 'deadline', '2027-01-12', '2027-01-15'],
    ['estimate', 'estimate', 20, 12],
    ['owner', 'assignedTo', 'chen', 'xu'],
  ];
  for (let mask = 0; mask < 4 ** properties.length; mask++) {
    const file = {},
      server = {};
    for (let idx = 0; idx < properties.length; idx++) {
      const [local, remote, project, zentao] = properties[idx];
      const action = (mask >> (idx * 2)) & 3;
      if (action & 1) file[local] = project;
      if (action & 2) server[remote] = zentao;
    }
    const ctx = booked({ file, server });
    const original = structuredClone(ctx);
    const first = evaluate(ctx);
    const choices = Object.fromEntries(
      of(first, 'conflict').map((c, i) => [c.code, (i + mask) % 2 ? 'project' : 'zentao']),
    );
    const p = evaluate({ ...ctx, choices });
    assert.equal(p.blocked, false);
    assert.equal(issue(p), '');
    assert.deepEqual(ctx, original);
    const remote = { ...ctx.current[0], ...p.pushes[0]?.body };
    const local = { ...ctx.rows[0], ...p.updates[0]?.fields, ...executionFields(remote), stamp: 'r2' };
    const base = { stamp: 'r2', bindings: { 101: { local: { ...local }, remote: { ...remote } } } };
    const next = evaluate(context([local], [remote], { base }));
    noEdits(next);
    assert.equal(issue(next), '');
    assert.equal(next.blocked, false);
    assert.deepEqual(next.acknowledged, []);
    for (const [field, siteField] of properties.slice(0, -1)) {
      assert.equal(String(local[field]), String(remote[siteField]));
    }
    assert.equal(local.assignee, remote.assignedTo);
    const owner = of(first, 'conflict').find((i) => i.field === 'owner');
    assert.equal(
      local.owner,
      owner && choices[owner.code] === 'zentao' ? ctx.current[0].assignedTo : ctx.rows[0].owner,
    );
  }
});

test('单个原生资源转汇总前必须确认调零分配，多资源暂不拆分', () => {
  const ctx = split({ file: { nativeAssignments: 1 } });
  const p = evaluate(ctx);
  noEdits(p);
  assert.ok(p.blocked);
  assert.match(of(p, 'warning')[0].reason, /资源分配将调为 0/);
  assert.equal(answer(ctx, 'accept', p).additions.length, 3);
  ctx.rows[0].nativeAssignments = 2;
  const blocked = answer(ctx, 'accept', p);
  noEdits(blocked);
  assert.match(issue(blocked), /资源分配/);
  for (const file of [{ actual: null }, { percent: undefined }]) {
    const invalid = evaluate(split({ file }));
    noEdits(invalid);
    assert.match(issue(invalid), /无法核实/);
  }
});

test('旧任务的未估算占位值允许单端补齐，不把新清空的估算当作零覆盖另一端', () => {
  const unestimated = { history: { estimate: 0 }, previous: { estimate: 0 } };
  const push = preflight({ ...unestimated, file: { estimate: 4 } });
  const pull = preflight({ ...unestimated, server: { estimate: 4 } });
  assert.deepEqual(push.pushes[0].body, { estimate: 4 });
  assert.deepEqual(pull.updates[0].fields, { estimate: 4 });
  for (const bad of [{ file: { estimate: 0 } }, { server: { estimate: 0 } }]) {
    const p = preflight(bad);
    noEdits(p);
    assert.match(issue(p), /大于零/);
  }
});

test('禅道取消时清空排期，仍可回填取消状态并保留原计划承诺', () => {
  const p = preflight({ server: { status: 'cancel', estStarted: '', deadline: '', estimate: 0 } });
  assert.equal(issue(p), '');
  assert.deepEqual(p.updates[0].fields, { status: '已取消' });
  assert.deepEqual(
    p.heldFields.map((i) => i.field),
    ['start', 'finish', 'estimate'],
  );
});

test('拆分时封闭父项与仍在进行的子项不能混用，缺少指派的子项需提醒', () => {
  const closed = split({ server: { status: 'closed', assignedTo: 'closed', parent: '-1', isParent: '1' } });
  const p = evaluate(closed);
  noEdits(p);
  assert.match(issue(p), /父任务已结束/);
  const fresh = split();
  fresh.current[1].assignedTo = '';
  const first = evaluate(fresh);
  assert.ok(first.blocked);
  assert.match(of(first, 'warning')[0].reason, /未指派/);
  assert.equal(answer(fresh, 'accept', first).additions[0].owner, '');
});

test('终态或暂停后的执行反馈正常回流，待处理的计划变动不随批次遗失', () => {
  for (const status of ['pause', 'done', 'closed', 'cancel']) {
    const ctx = booked({
      file: { name: '本地名字', start: '2027-01-03', finish: '2027-01-10', estimate: 20, owner: '离职账号' },
      server: { status, name: '远程名字', assignedTo: status === 'closed' ? 'closed' : 'chen' },
    });
    const initial = evaluate(ctx);
    assert.equal(initial.blocked, true);
    const p = answer(ctx, 'project', initial);
    assert.deepEqual(p.pushes, []);
    assert.deepEqual(p.deferredIds, []);
    assert.deepEqual(
      p.heldFields.map((i) => i.field),
      ['name', 'start', 'finish', 'estimate'],
    );
    assert.equal(p.updates[0].fields.assignee, status === 'closed' ? '' : 'chen');
    assert.ok(p.updates[0].fields.status);
    assert.equal(p.updates[0].fields.name, undefined);
  }
});

test('历史上的真实时间不能凭缺失响应清空，重新激活允许正常清除完成时间并复核待办', () => {
  const history = { status: 'done', realStarted: '2027-01-04 08:00:00', finishedDate: '2027-01-08 17:00:00' };
  for (const missing of [{ realStarted: null }, { finishedDate: '' }]) {
    const p = preflight({ history, server: { status: 'closed', ...missing } });
    noEdits(p);
    assert.match(issue(p), /避免清空历史/);
  }
  const reopened = booked({
    history,
    server: { status: 'doing', finishedDate: '' },
    file: { name: '待核验改名' },
  });
  const p = evaluate(reopened);
  assert.ok(p.blocked);
  assert.match(of(p, 'warning')[0].reason, /重新激活/);
  const confirmed = answer(reopened, 'accept', p);
  assert.deepEqual(confirmed.updates[0].fields, { status: '进行中', finishedDate: '' });
  assert.deepEqual(confirmed.pushes[0].body, { name: '待核验改名' });
  assert.equal(issue(confirmed), '');
});
