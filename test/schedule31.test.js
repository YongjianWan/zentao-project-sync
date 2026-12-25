import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture, sampleRow } from '../dev/fixture31.js';
import { exportHandoff } from '../scripts/transaction.js';
const date = (d) => '2027-08-' + d;
const h = (d, s = '08:00:00') => date(d) + ' ' + s;
function native(uid, from, to, fields = {}) {
  return sampleRow(uid, {
    start: date(from),
    finish: date(to),
    work: 8,
    remaining: 8,
    percent: 0,
    workPercent: 0,
    nativeStart: h(from),
    nativeFinish: h(to, '17:00:00'),
    actualStart: '',
    actualFinish: '',
    baselineFinish: h(to, '17:00:00'),
    hasBaseline: true,
    resourceAccount: 'chen',
    nativeAssignments: 1,
    nativeResources: [{ uid: 2 }],
    ...fields,
  });
}
async function build(t, opts = {}) {
  const f = fixture(t, [
    native(1, 18, 20, { name: '开发' }),
    native(2, 23, 23, { name: '联调测试', predecessors: [1] }),
    native(3, 23, 23, { name: '并行准备' }),
    native(4, 30, 31, { name: '交付清单', manual: true }),
  ]);
  await f.publish();
  const a = f.tasks[0];
  Object.assign(a, {
    realStarted: h(19),
    finishedDate: h(23, '17:00:00'),
    status: 'done',
    finishedBy: 'chen',
    consumed: '8',
    left: '0',
    progress: '100',
  });
  f.compute = (v) => {
    const [x, b] = v.rows;
    if (!x.actualFinish) return;
    const day = opts.day || 24;
    Object.assign(b, {
      start: date(day),
      finish: date(day),
      nativeStart: h(day),
      nativeFinish: h(day, '17:00:00'),
    });
  };
  return f;
}
async function decide(f, p, side) {
  const choices = { [p.schedule.code]: side };
  const accepted = await f.check(choices);
  assert.ok(accepted.canApply, JSON.stringify(accepted.items));
  return f.commit(accepted, choices);
}
test('实际晚开工晚完成，不会改开发原预计；接受后只推未开工的后续明细，平行、手动不动', async (t) => {
  const f = await build(t);
  const unchanged = fs.readFileSync(f.file);
  const p = await f.check();
  assert.deepEqual(fs.readFileSync(f.file), unchanged);
  assert.equal(p.canApply, false);
  assert.deepEqual(
    p.schedule.changes.map((c) => c.id),
    ['102']
  );
  assert.equal(p.schedule.changes[0].after.finish, date(24));
  assert.ok(p.delays.some((d) => d.id === '101' && d.days === 3 && d.planDays === 3));
  const r = await decide(f, p, 'project');
  assert.equal(r.updated, 1);
  assert.deepEqual(
    f.tasks.map((r) => r.deadline),
    [date(20), date(24), date(23), date(31)]
  );
  assert.equal(r.rows[0].start, date(19));
  assert.equal(r.rows[0].finish, date(23));
  assert.equal(r.rows[0].planStart, date(18));
  assert.equal(r.rows[0].planFinish, date(20));
  const repeat = await f.check();
  assert.ok(!repeat.canApply && !repeat.blocked && !repeat.schedule);
});
test('先接收实绩，待下发日期在再次检查、交接与下一次批准中均不丢失', async (t) => {
  const f = await build(t);
  const r = await decide(f, await f.check(), 'skip');
  assert.equal(r.updated, 0);
  assert.equal(r.pendingSchedule, 1);
  assert.equal(f.tasks[1].deadline, date(23));
  assert.equal(f.rows()[1].finish, date(24));
  assert.equal(f.rows()[1].planFinish, date(23));
  const handoff = JSON.parse((await exportHandoff(f.context())).toString('utf8'));
  assert.deepEqual(handoff.data.bindings['102'].schedule.after, { start: date(24), finish: date(24) });
  const q = await f.check();
  assert.ok(q.schedule);
  const choice = { [q.schedule.code]: 'skip' };
  const no = await f.check(choice);
  assert.equal(no.canApply, false);
  const next = await decide(f, q, 'project');
  assert.equal(next.updated, 1);
  assert.equal(f.tasks[0].deadline, date(20));
  assert.equal(f.tasks[1].deadline, date(24));
  assert.equal(f.rows()[1].planFinish, date(24));
  assert.equal((await f.check()).canApply, false);
});
test('延期跨出当前执行时允许只接收事实，不得越界发排期', async (t) => {
  const f = await build(t);
  f.executions[0].end = date(23);
  const p = await f.check();
  assert.ok(p.schedule && !p.schedule.canPublish);
  assert.equal((await f.check({ [p.schedule.code]: 'project' })).canApply, false);
  const r = await decide(f, p, 'skip');
  assert.equal(r.updated, 0);
  assert.equal(r.rows[0].finish, date(23));
  assert.equal(f.tasks[0].deadline, date(20));
  const again = await f.check();
  assert.ok(again.schedule && !again.schedule.canPublish, '未处理排期仍保留');
  f.executions[0].end = date(31);
  const reopened = await f.check();
  assert.ok(reopened.schedule?.canPublish);
  await decide(f, reopened, 'project');
  assert.equal(f.tasks[1].deadline, date(24));
});
test('延期待发布时禅道另行改期，恢复为双端冲突，不能用旧批准覆盖', async (t) => {
  const f = await build(t);
  await decide(f, await f.check(), 'skip');
  const q = await f.check();
  Object.assign(f.tasks[1], { estStarted: date(25), deadline: date(25) });
  const p = await f.check({ [q.schedule.code]: 'project' });
  assert.equal(p.canApply, false);
  assert.ok(p.items.some((i) => i.kind === 'conflict'));
  assert.equal(f.tasks[1].deadline, date(25));
});
test('经理调整至22后到23实际完成，保留原20基线，区别两种日差', async (t) => {
  const f = await build(t);
  Object.assign(f.tasks[0], {
    status: 'wait',
    finishedDate: '',
    finishedBy: '',
    realStarted: '',
    consumed: '0',
    left: '8',
    progress: '0',
  });
  f.modify((rs) => {
    rs[0].finish = date(22);
    rs[0].nativeFinish = h(22, '17:00:00');
  });
  const q = await f.check();
  assert.ok(q.canApply);
  await f.commit(q);
  assert.equal(f.tasks[0].deadline, date(22));
  Object.assign(f.tasks[0], {
    status: 'done',
    finishedDate: h(23, '17:00:00'),
    finishedBy: 'chen',
    realStarted: h(19),
    consumed: '8',
    left: '0',
    progress: '100',
  });
  const r = await decide(f, await f.check(), 'project');
  const d = r.delays.find((c) => c.id === '101');
  assert.equal(d.days, 3);
  assert.equal(d.planDays, 1);
  assert.equal(r.rows[0].planFinish, date(22));
  assert.equal(r.rows[0].finish, date(23));
});
test('实际发生变化时已确认的试算结果过期，不能先改线上再提示', async (t) => {
  const f = await build(t);
  const review = await f.check();
  const choices = { [review.schedule.code]: 'project' };
  const p = await f.check(choices);
  f.tasks[0].finishedDate = h(24, '17:00:00');
  await assert.rejects(f.commit(p, choices), /变化|核对/);
  assert.equal(f.tasks[1].deadline, date(23));
  assert.equal(f.rows()[0].actual, 0);
});

test('暂缓后任务暂停，再恢复，仍明确选择是否下发原重算日期', async (t) => {
  const f = await build(t);
  await decide(f, await f.check(), 'skip');
  f.tasks[1].status = 'pause';
  const stopped = await f.check();
  assert.equal(stopped.counts.push, 0);
  assert.ok(stopped.canApply);
  await f.commit(stopped);
  f.tasks[1].status = 'wait';
  const resume = await f.check();
  assert.ok(resume.schedule);
  assert.equal(resume.canApply, false);
  assert.equal(resume.counts.push, 0);
  assert.equal(resume.schedule.changes[0].after.finish, date(24));
});
test('混合批次：接收事实时不把连带重算的新任务写上站点，下一次按更新后日期核对', async (t) => {
  const f = await build(t);
  const first = f.compute;
  f.modify((rows) => rows.push(native(5, 23, 23, { name: '追加下游用例', predecessors: [1] })));
  f.compute = (v, updates) => {
    first(v, updates);
    const n = v.rows.at(-1);
    if (v.rows[0].actualFinish)
      Object.assign(n, {
        start: date(24),
        finish: date(24),
        nativeStart: h(24),
        nativeFinish: h(24, '17:00:00'),
      });
  };
  const p = await f.check();
  assert.equal(p.schedule.changes.length, 2);
  assert.equal(p.rows.at(-1).finish, date(24));
  const r = await decide(f, p, 'skip');
  assert.equal(r.created, 0);
  assert.equal(f.tasks.length, 4);
  assert.equal(r.rows.at(-1).id, '');
  const pending = await f.check();
  assert.equal(pending.counts.create, 1);
  const final = await decide(f, pending, 'project');
  assert.equal(final.created, 1);
  assert.equal(f.tasks.at(-1).deadline, date(24));
});

test('指派甲但乙完成，经理保留甲的计划时，乙的耗时不得算进甲的原生分配', async (t) => {
  const f = fixture(t, [native(1, 18, 20)]);
  await f.publish();
  Object.assign(f.tasks[0], {
    status: 'done',
    finishedBy: 'xu',
    realStarted: h(18),
    finishedDate: h(20, '17:00:00'),
    assignedTo: 'pm',
    consumed: '8',
    left: '0',
    progress: '100',
  });
  const p = await f.check();
  const code = p.items.find((i) => i.field === 'owner').code;
  const choices = { [code]: 'project' };
  const keep = await f.check(choices);
  assert.ok(keep.items.some((i) => /工时归属/.test(i.reason)));
  const r = await f.commit(keep, choices);
  assert.equal(r.rows[0].resourceAccount, 'chen');
  assert.equal(r.rows[0].actual, 0);
  assert.equal(r.rows[0].consumed, 8);
  assert.equal(r.rows[0].finishedBy, 'xu');
  const second = await f.check();
  assert.equal(second.canApply, false);
  assert.equal(second.counts.conflict, 0);
});
test('采纳实际完成人，逐笔明细证实 8 小时都由乙投入才回填乙的资源', async (t) => {
  const f = fixture(t, [native(1, 18, 20)]);
  await f.publish();
  f.siteApi.listTaskEfforts = async (id) => {
    assert.equal(String(id), f.tasks[0].id);
    return [{ id: '1', account: 'xu', date: date(18), consumed: 8, left: 0, work: '核实' }];
  };
  Object.assign(f.tasks[0], {
    status: 'done',
    finishedBy: 'xu',
    realStarted: h(18),
    finishedDate: h(20, '17:00:00'),
    assignedTo: 'pm',
    consumed: '8',
    left: '0',
    progress: '100',
  });
  const p = await f.check();
  const code = p.items.find((i) => i.field === 'owner').code;
  const choices = { [code]: 'zentao' };
  const take = await f.check(choices);
  const r = await f.commit(take, choices);
  assert.equal(r.rows[0].resourceAccount, 'xu');
  assert.equal(r.rows[0].actual, 8);
  assert.equal(r.rows[0].owner, 'xu');
  assert.equal(f.tasks[0].assignedTo, 'pm');
});
test('只知道乙完成，缺少报工明细时不能因为采纳完成人就把全部 8 小时转给乙', async (t) => {
  const f = fixture(t, [native(1, 18, 20)]);
  await f.publish();
  Object.assign(f.tasks[0], {
    status: 'done',
    finishedBy: 'xu',
    realStarted: h(18),
    finishedDate: h(20, '17:00:00'),
    assignedTo: 'pm',
    consumed: '8',
    left: '0',
    progress: '100',
  });
  const p = await f.check();
  const choices = { [p.items.find((i) => i.field === 'owner').code]: 'zentao' };
  const take = await f.check(choices);
  assert.ok(take.items.some((i) => i.kind === 'warning' && /工时/.test(i.reason)));
  const r = await f.commit(take, choices);
  assert.equal(r.rows[0].owner, 'xu');
  assert.equal(r.rows[0].resourceAccount, 'chen');
  assert.equal(r.rows[0].actual, 0);
  assert.equal(r.rows[0].actualFinish, '');
  assert.equal(r.rows[0].consumed, 8);
  assert.equal(f.tasks[0].assignedTo, 'pm');
});
test('同一文件相同写入内容复用试算，成员和线上记录有变仍须重新预演', async (t) => {
  const f = await build(t);
  const previewStore = {};
  const { prepare, commit } = await import('../scripts/transaction.js');
  let times = 0;
  const first = f.compute;
  f.compute = (...args) => {
    times++;
    first(...args);
  };
  const ctx = { ...f.context(), previewStore };
  const firstPass = await prepare(ctx);
  assert.equal(times, 1);
  ctx.choices = { [firstPass.schedule.code]: 'skip' };
  const accepted = await prepare(ctx);
  assert.equal(times, 1);
  f.tasks[0].consumed = '9';
  await assert.rejects(commit(ctx, accepted.token), /变化|核对/);
  assert.ok(times > 1);
});
