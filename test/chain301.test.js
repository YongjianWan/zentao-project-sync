import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, executionFields } from '../scripts/rules.js';
import { snapshot, completionEvidence } from '../scripts/zentao-rest.js';
import { inspectProgress, closeTime } from '../scripts/native-progress.js';
import { forecastNative, verifyForecast } from '../scripts/native-preview.js';

const people = ['chen', 'lin', 'xu'].map((account) => ({ account, realname: account }));
const site = (id, extra = {}) =>
  snapshot({
    id,
    name: '任务 ' + id,
    type: 'devel',
    assignedTo: 'chen',
    execution: 21,
    parent: 0,
    status: 'wait',
    consumed: 0,
    left: 16,
    estimate: 16,
    estStarted: '2026-12-15',
    deadline: '2026-12-18',
    pri: 3,
    ...extra,
  });
const start = '2026-12-17 09:00:00',
  end = '2026-12-17 13:00:00';
const finished = {
  status: 'done',
  realStarted: start,
  finishedDate: end,
  assignedTo: 'lin',
  finishedBy: 'xu',
  consumed: 4,
  left: 0,
};
function row(t, patch = {}) {
  return {
    uid: Number(t.id),
    id: t.id,
    key: 'u' + t.id,
    stamp: 'v1',
    parentUid: Number(t.parent),
    level: t.parent === '0' ? 1 : 2,
    name: t.name,
    owner: t.assignedTo,
    type: '开发',
    start: t.estStarted,
    finish: t.deadline,
    estimate: Number(t.estimate),
    summary: t.isParent === '1',
    milestone: false,
    actual: 0,
    remaining: Number(t.left),
    work: Number(t.left),
    nativeAssignments: 0,
    nativeResources: [],
    predecessors: [],
    workPercent: 0,
    percent: 0,
    actualStart: '',
    actualFinish: '',
    nativeStart: t.estStarted + ' 08:00:00',
    nativeFinish: t.deadline + ' 17:00:00',
    ...executionFields(t),
    ...patch,
  };
}
function inputs(before, after, edits = {}) {
  const bindings = Object.fromEntries(before.map((t) => [t.id, { local: row(t), remote: t }]));
  return {
    rows: before.map((t) => ({ ...bindings[t.id].local, ...edits[t.id] })),
    current: after,
    base: { bindings, stamp: 'v1' },
    users: people,
    executions: [{ id: 21, status: 'doing' }],
  };
}
const choose = (context, choice) => {
  const p = evaluate(context);
  return evaluate({
    ...context,
    choices: Object.fromEntries(p.items.filter((i) => i.code).map((i) => [i.code, choice])),
  });
};
const parent = () => site(1, { isParent: 1 });
const tree = () => [
  parent(),
  site(2, { parent: 1, assignedTo: 'xu', estimate: 4, left: 4 }),
  site(3, { parent: 1, estimate: 8, left: 8 }),
  site(4, { parent: 1, assignedTo: 'lin', estimate: 4, left: 4 }),
];
const half = () => {
  const a = tree();
  a[0] = site(1, { isParent: 1, status: 'doing', realStarted: start, consumed: 8, left: 8 });
  a[1] = site(2, { ...finished, parent: 1, estimate: 4 });
  a[2] = site(3, { status: 'doing', parent: 1, estimate: 8, consumed: 4, left: 4, realStarted: start });
  return a;
};
test('首次同步直达关闭，以完成证据核对计划人，只更新 Project，绝不指派给验收人', () => {
  const q = inputs(
    [site(1)],
    [site(1, { ...finished, status: 'closed', closedReason: 'done', assignedTo: 'closed', closedBy: 'lin' })]
  );
  const p = evaluate(q),
    decision = p.items.find((i) => i.field === 'owner');
  assert.ok(p.blocked);
  assert.equal(decision.finishedBy, 'xu');
  assert.equal(decision.closedBy, 'lin');
  assert.equal(decision.projectAction, 'keep');
  assert.equal(decision.status, '已关闭');
  const yes = choose(q, 'zentao');
  assert.deepEqual(yes.pushes, []);
  assert.equal(yes.updates[0].fields.owner, 'xu');
  assert.equal(yes.updates[0].fields.assignee, '');
  assert.equal(yes.updates[0].fields.native.consumed, 4);
  const no = choose(q, 'project');
  assert.equal(no.updates[0].fields.owner, undefined);
  const skip = choose(q, 'skip');
  assert.deepEqual(skip.updates, []);
  assert.deepEqual(skip.deferredIds, ['1']);
  const late = structuredClone(q);
  late.current[0].finishedBy = 'lin';
  late.choices = { [decision.code]: 'zentao' };
  assert.ok(evaluate(late).blocked);
});
test('完成历史必须有同一任务、同一操作人和明确证据，不能使用关闭动作和旧周期', () => {
  const t = site(1, { ...finished, finishedBy: '' }),
    a = {
      id: 12,
      action: 'finished',
      objectType: 'task',
      objectID: 1,
      actor: 'xu',
      date: '2026-12-17 13:00:01',
      history: [{ field: 'finishedBy', new: 'xu', old: '' }],
    };
  assert.equal(completionEvidence(t, [a]).finishedBy, 'xu');
  assert.equal(completionEvidence(t, [{ ...a, actor: 'lin' }]).finishedBy, '');
  assert.equal(completionEvidence(t, [{ ...a, objectID: 2 }]).finishedBy, '');
  assert.equal(completionEvidence(t, [{ ...a, action: 'closed' }]).finishedBy, '');
  assert.equal(completionEvidence(t, [a, { ...a, id: 13, action: 'activated' }]).finishedBy, '');
  assert.equal(completionEvidence({ ...t, finishedBy: 'chen' }, [a]).ownerEvidence, 'uncertain');
  assert.equal(snapshot({ ...t, mode: 'multi', finishedBy: 'xu' }).ownerEvidence, 'uncertain');
});
test('4+8+4 子任务按 ID 接入，只在明细写入实际工时，验收人不替换完成者', () => {
  const q = inputs([site(1)], half()),
    p = evaluate(q);
  assert.ok(!p.blocked);
  assert.equal(p.additions.length, 3);
  assert.deepEqual(
    p.additions.map((c) => [c.owner, c.native.consumed, c.native.left]),
    [
      ['xu', 4, 0],
      ['chen', 4, 4],
      ['lin', 0, 4],
    ]
  );
  assert.equal(p.updates[0].fields.native, undefined);
  const missing = choose({ ...q, current: q.current.slice(0, 3) }, 'accept');
  assert.equal(missing.additions.length, 0);
  assert.match(missing.items[0].reason, /有效剩余/);
});
test('暂缓子项时同一父项及其他明细不会提前推进，独立变更可继续', () => {
  const after = half();
  after[2].assignedTo = 'xu';
  const q = inputs([...tree(), site(5)], [...after, site(5, { name: '另一项' })]);
  const p = choose(q, 'skip');
  assert.deepEqual(
    p.updates.map((u) => u.uid),
    [5]
  );
  assert.deepEqual(p.deferredIds.sort(), ['1', '2', '3', '4']);
  assert.equal(p.pushes.length + p.additions.length, 0);
  const partial = structuredClone(q);
  partial.current[0].left = '12';
  const z = choose(partial, 'zentao');
  assert.deepEqual(
    z.updates.map((u) => u.uid),
    [5]
  );
  assert.ok(z.items.some((t) => t.kind === 'issue' && /明细/.test(t.reason)));
});
test('已有消耗时同名承接行与额外估算明确告警，保留已核实的编号和历史', () => {
  const used = site(1, { status: 'doing', consumed: 2, left: 14, realStarted: start });
  const after = tree();
  after[0] = { ...used, isParent: '1', estimate: '32', left: '30' };
  after.push({ ...used, id: '5', parent: '1' });
  const q = inputs([used], after);
  const p = evaluate(q);
  assert.match(p.items[0].reason, /同名子任务 #5/);
  assert.match(p.items[0].reason, /32 小时、剩余 30/);
  assert.equal(choose(q, 'skip').additions.length, 0);
  assert.deepEqual(
    choose(q, 'accept').additions.map((t) => t.id),
    ['2', '3', '4', '5']
  );
});
test('未开始改估算预演联动剩余，已开始只采纳成员报的剩余', () => {
  const p = evaluate(inputs([site(1)], [site(1)], { 1: { estimate: 12 } }));
  assert.deepEqual(p.pushes[0].body, { estimate: 12 });
  assert.equal(p.updates[0].fields.native.left, 12);
  assert.equal(p.updates[0].fields.left, 12);
  const doing = site(1, { status: 'doing', consumed: 3, left: 5, realStarted: start });
  const q = evaluate(inputs([site(1)], [doing], { 1: { estimate: 12 } }));
  assert.equal(q.updates[0].fields.native.left, 5);
});
test('取消、取消后关闭、重新激活与级联关闭不能捏造原生完工', () => {
  const a = row(site(4, { left: 4, estimate: 4 }));
  for (const status of ['cancel', 'closed']) {
    const t = site(4, { status, closedReason: 'cancel', left: 4, estimate: 4 });
    assert.equal(inspectProgress(a, t, a).target.left, 0);
    assert.equal(inspectProgress(a, t, a).target.finishedDate, '');
  }
  const canceled = { ...a, remaining: 0, work: 0 };
  const x = inspectProgress(canceled, site(4, { status: 'doing', left: 4, estimate: 4 }), canceled);
  assert.equal(x.target.left, 4);
  assert.equal(x.target.realStarted, '');
  const child = site(4, { status: 'closed', closedReason: 'done', left: 4, consumed: 4, realStarted: start });
  assert.equal(child.progress, '50');
  assert.equal(inspectProgress(a, child, a).target.finishedDate, '');
  const protect = inspectProgress(
    a,
    site(4, { status: 'cancel', consumed: 1, left: 3, realStarted: start }),
    a
  );
  assert.ok(protect.review && protect.protect && !protect.target);
  assert.ok(closeTime(start, '2026-12-17 09:00:05'));
  assert.ok(!closeTime(start, '2026-12-17 09:00:06'));
});
test('原生手工保护决定可落盘，证据不变时不重复要求确认', () => {
  const q = inputs([site(1)], [site(1)], { 1: { actual: 2, remaining: 14, percent: 13, actualStart: start } });
  assert.equal(evaluate(q).blocked, true);
  const accepted = choose(q, 'accept');
  assert.deepEqual(accepted.acknowledged, ['1']);
  q.base.bindings['1'].local = structuredClone(q.rows[0]);
  assert.equal(evaluate(q).blocked, false);
});
test('试算披露后续重排且需确认，保存后任何额外重算都不得替换主计划', async () => {
  const original = [row(site(1)), row(site(2))],
    out = structuredClone(original);
  out[0].finish = '2026-12-21';
  out[0].nativeFinish = '2026-12-21 17:00:00';
  out[1].nativeFinish = '2026-12-22 17:00:00';
  out[1].finish = '2026-12-22';
  const ctx = { office: { previewPlan: async () => ({ rows: out }) }, choices: {} },
    src = { sha: 's' },
    recover = { links: [] };
  const plan = () => ({
    updates: [{ uid: 1, fields: { finish: '2026-12-21' } }],
    additions: [],
    creates: [],
    items: [],
    deferredIds: [],
  });
  const q = plan(),
    trial = await forecastNative(ctx, src, 'test', original, q, recover);
  assert.ok(q.blocked);
  assert.equal(trial.view.risks, 2);
  assert.deepEqual(trial.view.changes[1].reasons, ['后续排程']);
  ctx.choices[q.items[0].code] = 'accept';
  const q2 = plan();
  const projection = await forecastNative(ctx, src, 'test', original, q2, recover);
  assert.ok(!q2.blocked);
  verifyForecast({ rows: out }, projection, original);
  out[1].remaining = 10;
  assert.throws(() => verifyForecast({ rows: out }, projection, original), /试算/);
});
