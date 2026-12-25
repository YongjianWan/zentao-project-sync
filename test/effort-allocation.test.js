/** 模拟禅道日志和 Project 副本，验证核对、提交与二次同步。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, sampleRow } from '../dev/fixture31.js';
import { commit, exportHandoff, prepare } from '../scripts/transaction.js';

const start = '2027-08-18 08:00:00';
const end = '2027-08-19 10:00:00';
const note = '测试日志正文不能进入预览或交接';
const entry = (id, account, date, consumed, left) => ({ id, account, date, consumed, left, work: note });
const first = () => entry('71', 'chen', '2027-08-18', 8, 2);
const second = () => entry('72', 'xu', '2027-08-19', 2, 0);
const doing = {
  status: 'doing', consumed: '8', left: '2', progress: '80', realStarted: start,
  finishedBy: '', finishedDate: '', assignedTo: 'xu',
};
const done = {
  ...doing, status: 'done', consumed: '10', left: '0', progress: '100',
  finishedBy: 'xu', finishedDate: end, assignedTo: 'pm',
};
async function setup(t, props = {}) {
  const r = sampleRow(1, {
    active: true, ownerText: 'chen', taskType: 'fixedDuration', constraintType: 0,
    start: start.slice(0, 10), finish: end.slice(0, 10), nativeStart: start, nativeFinish: end,
    hasBaseline: true, baselineStart: start, baselineFinish: end, baselineWork: 10,
    estimate: 10, durationHours: 10, work: 10, remaining: 10, workPercent: 0,
    actualStart: '', actualFinish: '', resourceAccount: 'chen', nativeAssignments: 1,
    nativeResources: [{
      uid: 2, assignmentUid: 501, units: 1, work: 10, actual: 0, remaining: 10,
      baselineStart: start, baselineFinish: end, baselineWork: 10,
    }],
    ...props,
  });
  const f = fixture(t, [r]);
  await f.publish();
  f.logs = [first()];
  f.siteApi.listTaskEfforts = async (id) => {
    assert.equal(String(id), f.tasks[0].id);
    return structuredClone(f.logs);
  };
  return f;
}
async function select(f, side = 'zentao') {
  const p = await f.check();
  const code = p.items.find((i) => i.field === 'owner' && i.code)?.code;
  assert.ok(code, JSON.stringify(p.items));
  const choices = { [code]: side };
  const preview = await f.check(choices);
  assert.ok(!JSON.stringify(preview).includes(note));
  return { preview, choices };
}
const distribution = (row) =>
  row.nativeResources.map(({ uid, actual, remaining }) => [uid, actual, remaining]).sort((a, b) => a[0] - b[0]);
function checkReview(preview, expected) {
  const review = preview.effortReviews?.find((r) => r.id === '101');
  assert.equal(review?.state, 'ready', JSON.stringify(preview.items));
  assert.deepEqual(
    review.people.map(({ account, actual, remaining }) => [account, actual, remaining]).sort(),
    expected
  );
  assert.equal(preview.canApply, true);
  assert.equal(preview.counts.push, 0);
}
async function completed(f, reference) {
  const [row] = f.rows();
  assert.deepEqual(distribution(row), [[2, 8, 0], [3, 2, 0]]);
  assert.equal(row.owner, 'xu');
  assert.equal(row.resourceAccount, '');
  assert.deepEqual([row.actual, row.remaining, row.percent, row.actualStart, row.actualFinish], [10, 0, 100, start, end]);
  assert.deepEqual([row.id, row.key, row.baselineFinish], [reference.id, reference.key, end]);
  const a = row.nativeResources.find((resource) => resource.uid === 2);
  assert.deepEqual([a.assignmentUid, a.baselineWork], [501, 10]);
  const bytes = fs.readFileSync(f.file);
  const repeat = await f.check();
  assert.equal(repeat.canApply, false, JSON.stringify(repeat.items));
  assert.equal(repeat.counts.conflict + repeat.counts.issue + repeat.counts.warning, 0);
  assert.deepEqual(fs.readFileSync(f.file), bytes);
  assert.equal(f.tasks[0].assignedTo, 'pm');
  assert.ok(!(await exportHandoff(f.context())).toString().includes(note));
}

for (const previous of [false, true]) {
  test(`甲的 8 小时${previous ? '已' : '尚未'}同步，乙接手剩余 2 小时并完成，重复核对不累计`, async (t) => {
    const f = await setup(t);
    const [reference] = f.rows();
    if (previous) {
      Object.assign(f.tasks[0], doing, { assignedTo: 'chen' });
      await f.commit(await f.check());
      assert.equal(f.rows()[0].actual, 8);
    }
    const writes = f.writes.length;
    Object.assign(f.tasks[0], doing);
    const { preview, choices } = await select(f);
    checkReview(preview, [['chen', 8, 0], ['xu', 0, 2]]);
    await f.commit(preview, choices);
    const [transfer] = f.rows();
    assert.equal(transfer.owner, 'xu');
    assert.deepEqual(distribution(transfer), [[2, 8, 0], [3, 0, 2]]);
    assert.equal((await f.check()).canApply, false);
    Object.assign(f.tasks[0], done);
    f.logs.push(second());
    const finish = await f.check();
    checkReview(finish, [['chen', 8, 0], ['xu', 2, 0]]);
    await f.commit(finish);
    await completed(f, reference);
    assert.equal(f.writes.length, writes);
  });
}

test('完工后首次核对，两人三笔含小数、顺序无关，验收人不分摊工时', async (t) => {
  const f = await setup(t);
  const [reference] = f.rows();
  Object.assign(f.tasks[0], done);
  f.logs = [second(), { ...first(), consumed: 1.25, left: 8.75 }, { ...first(), id: '73', consumed: 6.75 }];
  let allocations;
  f.compute = (_, edits) => { allocations = edits.find((e) => e.uid === 1)?.fields.native?.allocations; };
  const { preview, choices } = await select(f);
  checkReview(preview, [['chen', 8, 0], ['xu', 2, 0]]);
  f.logs.reverse();
  await f.commit(preview, choices);
  assert.deepEqual(allocations.find((e) => e.account === 'chen').days, [{ date: '2027-08-18', hours: 8 }]);
  assert.deepEqual(allocations.find((e) => e.account === 'xu').days, [{ date: '2027-08-19', hours: 2 }]);
  await completed(f, reference);
});

test('保留计划人不反向改派，剩余由禅道当前执行人承担', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const writes = f.writes.length;
  const { preview, choices } = await select(f, 'project');
  checkReview(preview, [['chen', 8, 0], ['xu', 0, 2]]);
  await f.commit(preview, choices);
  const [row] = f.rows();
  assert.equal(row.owner, 'chen');
  assert.equal(f.tasks[0].assignedTo, 'xu');
  assert.deepEqual(distribution(row), [[2, 8, 0], [3, 0, 2]]);
  assert.equal(f.writes.length, writes);
  assert.equal((await f.check()).canApply, false);
});

test('本次跳过不会提交人员或工时，原文件不动，下次仍需核对', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const before = fs.readFileSync(f.file);
  const { preview } = await select(f, 'skip');
  assert.equal(preview.canApply, false);
  assert.ok(!preview.token);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.ok((await f.check()).items.some((i) => i.field === 'owner' && i.code));
});

test('预览后日志换人，任务已耗合计不变也必须停止提交', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const { preview, choices } = await select(f);
  checkReview(preview, [['chen', 8, 0], ['xu', 0, 2]]);
  const before = fs.readFileSync(f.file), writes = f.writes.length;
  f.logs[0].account = 'lin';
  await assert.rejects(f.commit(preview, choices), (e) => e.http === 409);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal(f.writes.length, writes);
});

async function protect(f) {
  const [before] = f.rows();
  const { preview, choices } = await select(f);
  const review = preview.effortReviews?.find((r) => r.id === before.id);
  assert.equal(review?.state, 'protected', JSON.stringify(preview.items));
  assert.ok(review.reason);
  assert.ok(preview.items.some((i) => i.kind === 'warning'));
  assert.ok(preview.canApply, '仍能同步人员和执行反馈');
  const result = await f.commit(preview, choices);
  const [row] = f.rows();
  assert.equal(row.owner, 'xu');
  assert.equal(row.consumed, Number(f.tasks[0].consumed));
  assert.equal(row.left, Number(f.tasks[0].left));
  assert.ok(result.issues.length);
  for (const field of ['resourceAccount', 'nativeResources', 'actual', 'remaining', 'actualStart', 'actualFinish']) {
    assert.deepEqual(row[field], before[field], field);
  }
  return { review, row };
}

for (const [scenario, load] of [
  ['无权读取', () => { throw Object.assign(new Error(note), { http: 403 }); }],
  ['日志消耗不足', () => [{ ...first(), consumed: 7 }]],
  ['相同编号重复返回，即使合计正确', () => Array(2).fill({ ...first(), consumed: 4 })],
  ['报工人已不在人员目录', () => [{ ...first(), account: 'former' }]],
  ['记录人是重名姓名，不能代替账号', () => [{ ...first(), account: '张三' }]],
]) {
  test(`${scenario}，采纳新负责人后保留原资源及原生工时`, async (t) => {
    const f = await setup(t);
    Object.assign(f.tasks[0], doing);
    f.siteApi.listTaskEfforts = async () => load();
    await protect(f);
    const again = await f.check();
    assert.equal(again.canApply, false);
    assert.ok(!JSON.stringify(again).includes(note));
    assert.ok(again.items.some((i) => i.kind === 'warning'), '归属未决，不能在下次核对中消失');
  });
}

test('日志接口登录失效要停止，不降级为缺权提示继续提交', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const before = fs.readFileSync(f.file);
  f.siteApi.listTaskEfforts = async () => { throw Object.assign(new Error('登录已失效'), { http: 401 }); };
  await assert.rejects(select(f), (e) => e.http === 401);
  assert.deepEqual(fs.readFileSync(f.file), before);
});

test('外协 3 天、跟进 2 小时，跟进人接力不按内部投入缩短交付期或推算交付进度', async (t) => {
  const finish = '2027-08-20 17:00:00';
  const f = await setup(t, {
    vendor: '外协商', vendorHours: 24, vendorProgress: 30, estimate: 2, work: 2, remaining: 2,
    durationHours: 24, nativeFinish: finish, finish: finish.slice(0, 10), baselineFinish: finish, baselineWork: 2,
    nativeResources: [{
      uid: 2, assignmentUid: 501, units: 1, work: 2, actual: 0, remaining: 2,
      baselineWork: 2, baselineStart: start, baselineFinish: finish,
    }],
  });
  Object.assign(f.tasks[0], doing, { consumed: '1.5', left: '0.5', progress: '75' });
  f.logs = [{ ...first(), consumed: 1, left: 1 }, { ...second(), consumed: 0.5, left: 0.5 }];
  const { row, review } = await protect(f);
  assert.deepEqual(review.people.map((r) => [r.account, r.actual]).sort(), [['chen', 1], ['xu', 0.5]]);
  assert.deepEqual([row.vendor, row.vendorHours, row.vendorProgress], ['外协商', 24, 30]);
  assert.deepEqual([row.nativeFinish, row.durationHours, row.baselineFinish], [finish, 24, finish]);
  assert.equal(f.tasks.length, 1);
});

test('Project 手工添加多资源，即使两个人都是目录成员也不得当作合序已核实的接力', async (t) => {
  const f = await setup(t);
  f.modify(([r]) => {
    r.resourceAccount = '';
    r.nativeAssignments = 2;
    r.nativeRisk = '请先核对多资源，不能自动覆盖。';
    r.allocationSafe = true;
    r.nativeResources[0].remaining = r.nativeResources[0].work = 6;
    r.nativeResources.push({ uid: 3, assignmentUid: 999, actual: 0, remaining: 4, work: 4, units: 1 });
  });
  Object.assign(f.tasks[0], doing);
  await protect(f);
});

test('明细可核对但 Office 试算无法安全表达，降级前不动原件，也不误报已分摊', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const previewPlan = f.office.previewPlan;
  let attempts = 0;
  f.office.previewPlan = async (file, edits) => {
    if (edits.updates.some((u) => u.fields.native?.allocations)) {
      attempts++;
      throw Object.assign(new Error('【工时归属】日历不一致'), { allocation: true });
    }
    return previewPlan(file, edits);
  };
  await protect(f);
  assert.ok(attempts > 0);
});

test('无已耗时改派、单人正常报工，维持原始流程且不逐项查询日志', async (t) => {
  const f = await setup(t);
  let calls = 0;
  f.siteApi.listTaskEfforts = async () => { calls++; return []; };
  f.tasks[0].assignedTo = 'xu';
  const { preview, choices } = await select(f);
  await f.commit(preview, choices);
  assert.equal(f.rows()[0].resourceAccount, 'xu');
  Object.assign(f.tasks[0], doing);
  const plain = await f.check();
  assert.equal(plain.canApply, true);
  await f.commit(plain);
  assert.equal(f.rows()[0].actual, 8);
  assert.equal(calls, 0);
});

test('同批只有一条分配无法按日恢复时，其他任务仍可按人回填', async (t) => {
  const f = fixture(t, [1, 2].map(uid => sampleRow(uid, {
    ownerText: 'chen', active: true, taskType: 'fixedDuration',
    estimate: 10, work: 10, remaining: 10, workPercent: 0, resourceAccount: 'chen',
    nativeAssignments: 1, nativeResources: [{ uid: 2, assignmentUid: 300 + uid,
      units: 1, work: 10, actual: 0, remaining: 10 }],
  })));
  await f.publish();
  for (const task of f.tasks) Object.assign(task, doing);
  f.siteApi.listTaskEfforts = async id => [{ ...first(), id }];
  const preview = f.office.previewPlan;
  f.office.previewPlan = async (file, edits) => {
    if (edits.updates.some(u => u.uid === 2 && u.fields.native?.allocations))
      throw Object.assign(new Error('工作日历不一致'), { allocation: true, allocationUid: 2 });
    return preview(file, edits);
  };
  const p = await f.check();
  const choices = Object.fromEntries(p.items.filter(i => i.field === 'owner' && i.code).map(i => [i.code, 'zentao']));
  const q = await f.check(choices);
  assert.deepEqual(q.effortReviews.map(r => r.state), ['ready', 'protected']);
  assert.ok(q.canApply);
  await f.commit(q, choices);
  assert.deepEqual(distribution(f.rows()[0]), [[2, 8, 0], [3, 0, 2]]);
  assert.deepEqual(distribution(f.rows()[1]), [[2, 0, 10]]);
  assert.equal(f.rows()[1].consumed, 8);
});

test('执行人曾改派又转回甲，且指派时间已变化，按日志保留乙投入', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing, { assignedTo:'chen', assignedDate:'2027-08-18 16:00:00' });
  f.logs = [{...first(), account:'xu'}];
  const preview = await f.check();
  checkReview(preview, [['chen', 0, 2], ['xu', 8, 0]]);
  await f.commit(preview);
  assert.deepEqual(distribution(f.rows()[0]), [[2, 0, 2], [3, 8, 0]]);
});

test('历史已同步 8 小时，修订日志不能将既有投入整笔改挂给另一个人', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing, { assignedTo: 'chen' });
  await f.commit(await f.check());
  assert.equal(f.rows()[0].actual, 8);
  f.tasks[0].assignedTo = 'xu';
  f.logs[0].account = 'xu';
  const { row } = await protect(f);
  assert.equal(row.actual, 8);
  assert.equal(row.resourceAccount, 'chen');
});

test('缺权时只接收人员与执行反馈，后续恢复读取可重新分配且无须再次选择负责人', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const read = f.siteApi.listTaskEfforts;
  f.siteApi.listTaskEfforts = async () => { throw Object.assign(new Error(note), { http: 403 }); };
  await protect(f);
  f.siteApi.listTaskEfforts = read;
  const retry = await f.check();
  checkReview(retry, [['chen', 8, 0], ['xu', 0, 2]]);
  await f.commit(retry);
  assert.deepEqual(distribution(f.rows()[0]), [[2, 8, 0], [3, 0, 2]]);
});

test('已同步的接力分配被手工替换后，即使任务总量没变也要保护', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const { preview, choices } = await select(f);
  await f.commit(preview, choices);
  f.modify(([r]) => { r.nativeResources[0].assignmentUid = 811; });
  const [manual] = f.rows();
  Object.assign(f.tasks[0], done);
  f.logs.push(second());
  const finish = await f.check();
  assert.equal(finish.effortReviews?.[0]?.state, 'protected');
  await f.commit(finish);
  const [after] = f.rows();
  assert.deepEqual(after.nativeResources, manual.nativeResources);
  assert.deepEqual([after.consumed, after.actual, after.remaining], [10, 8, 2]);
});

test('本轮写完副本后日志被改动，核实失败不能替换主计划，再检查可以安全重试', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const { preview, choices } = await select(f);
  const before = fs.readFileSync(f.file), writes = f.writes.length;
  const write = f.office.writePlan;
  f.office.writePlan = async (...args) => {
    const saved = await write(...args);
    f.logs[0].date = '2027-08-19';
    return saved;
  };
  await assert.rejects(f.commit(preview, choices), (e) => e.http === 409 && /报工|工时/.test(e.message));
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal(f.writes.length, writes);
  f.office.writePlan = write;
  f.logs = [first()];
  const retry = await select(f);
  await f.commit(retry.preview, retry.choices);
  assert.deepEqual(distribution(f.rows()[0]), [[2, 8, 0], [3, 0, 2]]);
});

test('接力后换项目经理接管，交接时不携带日志正文，接管后可按新增报工完成原分配', async (t) => {
  const f = await setup(t);
  Object.assign(f.tasks[0], doing);
  const { preview, choices } = await select(f);
  await f.commit(preview, choices);
  const handoff = await exportHandoff(f.context());
  assert.ok(!handoff.toString().includes(note));
  const receiving = {
    ...f.context(), owner: 'lin', dir: path.join(f.root, 'receive'), file: path.join(f.root, '接管.mpp'), handoff,
  };
  fs.copyFileSync(f.file, receiving.file, fs.constants.COPYFILE_EXCL);
  const check = await prepare(receiving);
  const accept = check.items.find((i) => i.code?.startsWith('tx.handoff.'));
  assert.ok(accept && !check.canApply);
  receiving.choices = { [accept.code]: 'accept' };
  const receive = await prepare(receiving);
  await commit(receiving, receive.token);
  delete receiving.handoff;
  receiving.choices = {};
  const transferred = (await f.office.readPlan(receiving.file)).rows[0];
  assert.deepEqual(distribution(transferred), [[2, 8, 0], [3, 0, 2]]);
  Object.assign(f.tasks[0], done);
  f.logs.push(second());
  const finish = await prepare(receiving);
  checkReview(finish, [['chen', 8, 0], ['xu', 2, 0]]);
  await commit(receiving, finish.token);
  const saved = (await f.office.readPlan(receiving.file)).rows[0];
  assert.deepEqual(distribution(saved), [[2, 8, 0], [3, 2, 0]]);
  assert.equal(saved.key, transferred.key);
  assert.equal(saved.percent, 100);
  assert.equal((await prepare(receiving)).canApply, false);
  assert.deepEqual(distribution(f.rows()[0]), [[2, 8, 0], [3, 0, 2]]);
});
