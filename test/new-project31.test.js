import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sampleRow as row, fixture } from '../dev/fixture31.js';
import { siteTitle } from '../scripts/plan-fields.js';
import { delaysFor } from '../scripts/schedule.js';
import { provisionState } from '../scripts/project-start.js';

const child = (uid, name, owner, extra = {}) =>
  row(uid, { name, owner, parentUid: 1, level: 2, estimate: 1, ...extra });
const external = () => row(1, { name: '接口开发', vendor: '外部团队', estimate: 2 });
const date = (d) => '2027-08-' + d;
const err = (http, msg = '模拟拒绝') => Object.assign(new Error(msg), { http });
const apply = async (f, answers = {}) => {
  const p = await f.check(answers);
  assert.ok(p.canApply, JSON.stringify(p.items.filter((i) => i.kind !== 'same')));
  return f.commit(p, answers);
};
const untouched = async (f) => {
  const p = await f.check();
  assert.equal(p.canApply, false, JSON.stringify(p.items));
  assert.equal(p.blocked, false);
  assert.equal(p.counts.issue, 0, JSON.stringify(p.items));
  assert.equal(p.counts.push + p.counts.pull + p.counts.create + p.counts.split, 0);
};
test('空站点从主计划发布，全目录可选，只给项目经理和实际参与人员建团队', async (t) => {
  const f = fixture(t, [
    external(),
    row(2, { owner: 'xu' }),
    row(3, { type: '管理', owner: 'lin' }),
    row(4, { milestone: true }),
  ]);
  const before = fs.readFileSync(f.file);
  const p = await f.preview();
  assert.equal(p.draft.directoryCount, 5);
  assert.deepEqual(
    p.draft.members.map((m) => m.account),
    ['chen', 'pm', 'xu']
  );
  assert.equal(p.draft.counts.create, 2);
  assert.equal(p.draft.counts.external, 1);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(before, fs.readFileSync(f.file));
  const r = await f.release(p);
  assert.equal(r.result.created, 2);
  assert.equal(r.result.provision.members, 3);
  assert.deepEqual(f.projectTeam['31'], ['pm', 'chen', 'xu']);
  assert.deepEqual(f.executionTeam['200'], ['pm', 'chen', 'xu']);
  assert.equal(f.tasks[0].name, siteTitle(external()));
  assert.equal(f.tasks[0].estimate, '2');
  assert.equal(f.rows()[0].vendorHours, 24);
  assert.equal(f.rows()[0].resourceAccount, 'chen');
  assert.equal(f.rows()[0].planFinish, date(20));
  assert.equal(f.rows()[0].left, 2);
  assert.equal(f.rows()[0].name, '接口开发');
  assert.equal(provisionState(f).complete, true);
  await assert.rejects(f.release(p), /改变|变化|修改|完成/);
  await untouched(f);
});

test('初次发布不按名字认领同名项目，不把未知绑定当作空计划', async (t) => {
  const f = fixture(t);
  f.projects.push({ name: '联合交付', id: '233' });
  assert.ok((await f.preview()).draft.issues.some((s) => s.includes('同名项目')));
  f.modify((r) => (r[0].id = '89'));
  await assert.rejects(f.preview(), /已有绑定/);
  assert.equal(f.writes.length, 0);
});
test('同名人员用真实账号区分，负责人和显式资源冲突时不代选', async (t) => {
  const f = fixture(t, [row(1, { owner: '张三' })]);
  assert.match((await f.preview()).draft.issues.join(''), /重名/);
  f.modify((r) => Object.assign(r[0], { owner: 'xu', resourceAccount: 'chen' }));
  assert.match((await f.preview()).draft.issues.join(''), /不同账号/);
  f.modify((r) => Object.assign(r[0], { owner: '张三 (chen)', resourceAccount: 'chen' }));
  await f.publish();
  assert.equal(f.tasks[0].assignedTo, 'chen');
});
test('预览后名单变化和主文件修改均使令牌失效', async (t) => {
  const f = fixture(t);
  const p = await f.preview();
  f.users.push({ account: 'q', realname: '新成员' });
  await assert.rejects(f.release(p), /已变化/);
  const p2 = await f.preview();
  f.modify((rows) => (rows[0].name = '非预览值'));
  await assert.rejects(f.release(p2), /改变|变化/);
  assert.deepEqual(f.writes, []);
});
test('多阶段只将各自任务指派人加入执行，历史归属不变', async (t) => {
  const stage = (uid) => row(uid, { type: '', owner: '', summary: true, estimate: 0 });
  const f = fixture(t, [
    stage(1),
    child(2, '编制', 'chen'),
    stage(3),
    child(4, '实施', 'xu', { parentUid: 3 }),
  ]);
  await f.publish({ byStage: true });
  assert.equal(f.executions.length, 2);
  assert.equal(f.tasks.length, 2);
  assert.deepEqual(f.executionTeam['200'], ['pm', 'chen']);
  assert.deepEqual(f.executionTeam['201'], ['pm', 'xu']);
  assert.equal(f.tasks[1].execution, '201');
  await untouched(f);
});
test('确认后补充后来加入的成员，只给需要的执行加人，不重复', async (t) => {
  const f = fixture(t);
  await f.publish();
  f.modify((rows) => rows.push(row(2, { owner: 'lin' })));
  const p = await f.check();
  assert.deepEqual(p.staffing.added, ['lin']);
  assert.equal(f.projectTeam['31'].includes('lin'), false);
  await f.commit(p);
  assert.ok(f.projectTeam['31'].includes('lin'));
  assert.ok(f.executionTeam['200'].includes('lin'));
  await untouched(f);
});
test('建项目成功但执行创建被拒绝，重新核对后继续原项目，无第二次建项', async (t) => {
  const f = fixture(t);
  f.fail = (fn) => {
    if (fn === 'execution') throw err(403);
  };
  await assert.rejects(
    f.publish(),
    (e) => e.partial.projectId === '31' && e.partial.members === 2 && e.http === 403
  );
  assert.equal(f.projects.length, 1);
  assert.equal(f.tasks.length, 0);
  f.fail = null;
  const p = await f.preview();
  assert.ok(p.draft.resume.includes('#31'));
  await f.release(p);
  assert.equal(f.projects.length, 1);
  assert.equal(f.executions.length, 1);
  assert.equal(f.tasks.length, 1);
  await untouched(f);
});
for (const when of ['project', 'execution'])
  test('响应丢失需明确核对原编号，完全匹配也不静默认领 ' + when, async (t) => {
    const f = fixture(t);
    f.interrupt = (fn) => {
      if (fn === when) throw err(504, '已写后失联');
    };
    await assert.rejects(f.publish(), /未完成/);
    f.interrupt = null;
    const p = await f.preview();
    assert.equal(p.draft.canApply, false);
    assert.ok(p.draft.recovery);
    assert.equal((await f.preview({ recovery: 'old' })).draft.canApply, false);
    await f.publish({ recovery: p.draft.recovery.code });
    assert.equal(f.projects.length, 1);
    assert.equal(f.executions.length, 1);
    await untouched(f);
  });
test('无项目的预演不让部分有效的清单越过错误行提前建项目', async (t) => {
  const f = fixture(t, [row(1), row(2, { estimate: 0 })]);
  const p = await f.preview();
  assert.match(p.draft.issues.join(''), /工时/);
  await assert.rejects(f.release(p));
  assert.equal(f.writes.length, 0);
});
test('一条外协回传一笔报工，供应商进度未知不填 50%，交付后完成，激活后不沿用 100%', async (t) => {
  const f = fixture(t, [external()]);
  await f.publish();
  const task = f.tasks[0];
  Object.assign(task, {
    status: 'doing',
    consumed: '1',
    left: '1',
    progress: '50',
    realStarted: date(18) + ' 09:00:00',
  });
  const a = (await apply(f)).rows[0];
  assert.equal(a.progress, 50);
  assert.equal(a.vendorProgress, null);
  assert.equal(a.consumed, 1);
  assert.equal(a.vendorHours, 24);
  f.modify((rows) => (rows[0].vendorProgress = 60));
  Object.assign(task, {
    status: 'done',
    consumed: '2',
    left: '0',
    progress: '100',
    finishedBy: 'chen',
    finishedDate: date(20) + ' 16:00:00',
  });
  const b = (await apply(f)).rows[0];
  assert.equal(b.vendorProgress, 100);
  Object.assign(task, { status: 'doing', finishedDate: '', finishedBy: '', left: '1', progress: '67' });
  const c = (await apply(f)).rows[0];
  assert.equal(c.vendorProgress, null);
  assert.equal(c.consumed, 2);
  await untouched(f);
});
test('同时协调 10 家的原生分配不含外部估算，同一事项只有一个编号', async (t) => {
  const f = fixture(
    t,
    Array.from({ length: 10 }, (_, i) =>
      row(i + 1, { name: '配合交付', vendor: '服务商' + i, estimate: 0.5 })
    )
  );
  await f.publish();
  assert.equal(f.tasks.length, 10);
  assert.equal(
    f.rows().reduce((n, r) => n + r.vendorHours, 0),
    240
  );
  assert.equal(
    f.tasks.reduce((n, r) => n + Number(r.estimate), 0),
    5
  );
  assert.ok(f.tasks.every((t) => t.assignedTo === 'chen'));
  await untouched(f);
});

test('外部父任务首发拆分，父号与分工真实绑定，子项继承单位且工时不相加两次', async (t) => {
  const parent = { ...external(), summary: true, estimate: 0, owner: '' };
  const f = fixture(t, [parent, child(2, '接口设计', 'chen'), child(3, '接口验证', 'xu')]);
  const p = await f.preview();
  assert.equal(p.draft.counts.children, 2);
  const result = await f.release(p);
  assert.equal(result.result.created, 3);
  assert.deepEqual(
    f.tasks.map((r) => r.parent),
    ['0', '101', '101']
  );
  assert.deepEqual(
    f.tasks.map((r) => r.assignedTo),
    ['pm', 'chen', 'xu']
  );
  assert.equal(f.tasks[0].estimate, '2');
  assert.equal(f.rows()[0].left, 2);
  assert.ok(f.rows().every((r) => r.vendor === '外部团队'));
  assert.deepEqual(
    f.rows().map((r) => r.id),
    ['101', '102', '103']
  );
  assert.deepEqual(
    f.rows().map((r) => r.parentUid),
    [0, 1, 1]
  );
  await untouched(f);
});
test('已发布任务从 Project 拆给两人，随后追加子项；原 ID、已绑定子项和工时合计不变形', async (t) => {
  const f = fixture(t, [external()]);
  await f.publish();
  const root = f.rows()[0];
  f.modify((r) => {
    r[0].summary = true;
    r.push(child(2, '接口设计', 'chen'), child(3, '接口验收', 'xu'));
  });
  const p = await f.check();
  assert.equal(p.counts.create, 2);
  assert.ok(p.canApply, JSON.stringify(p.items));
  const r = await f.commit(p);
  assert.equal(r.created, 2);
  assert.equal(r.rows[0].key, root.key);
  assert.equal(r.rows[0].id, root.id);
  assert.equal(f.tasks[1].parent, '101');
  assert.equal(f.tasks[2].parent, '101');
  assert.equal(f.tasks[2].assignedTo, 'xu');
  await untouched(f);
  f.modify((r) => r.push(child(4, '补充测试', 'lin')));
  const risk = await f.check();
  const warning = risk.items.find((r) => r.field === 'split' && r.code);
  assert.ok(warning);
  assert.equal(risk.canApply, false);
  await apply(f, { [warning.code]: 'accept' });
  assert.equal(f.tasks.length, 4);
  assert.equal(f.rows()[0].left, 3);
  await untouched(f);
});
test('原任务已有历史时阻断直接接口拆分，保护原始工时，不产生半组', async (t) => {
  const f = fixture(t, [external()]);
  await f.publish();
  Object.assign(f.tasks[0], {
    consumed: '1',
    left: '1',
    progress: '50',
    status: 'doing',
    realStarted: date(18) + ' 08:00:00',
  });
  f.modify((r) => {
    r[0].summary = true;
    r.push(child(2, '拆分甲', 'chen'), child(3, '拆分乙', 'xu'));
  });
  const p = await f.check();
  assert.ok(!p.canApply && p.blocked);
  assert.match(JSON.stringify(p.items), /已有实际工时|已有执行历史/);
  assert.equal(f.tasks.length, 1);
  assert.equal(f.tasks[0].consumed, '1');
});
test('双端同时新增子任务不得按名字误合并', async (t) => {
  const f = fixture(t, [external()]);
  await f.publish();
  await f.api.createTask({
    name: '核对接口',
    executionID: '200',
    parent: '101',
    estimate: 2,
    assignedTo: 'chen',
    type: 'test',
    estStarted: date(18),
    deadline: date(20),
  });
  f.modify((r) => {
    r[0].summary = true;
    r.push(child(2, '核对接口', 'chen'));
  });
  const p = await f.check();
  assert.equal(p.canApply, false);
  assert.equal(p.counts.create, 0);
  assert.ok(p.blocked);
});
test('已发布外部任务在禅道拆分，子项回原父行，继承单位，单人可以分头跟进', async (t) => {
  const f = fixture(t, [external()]);
  await f.publish();
  for (const who of ['chen', 'xu'])
    await f.api.createTask({
      name: '交付-' + who,
      executionID: '200',
      parent: '101',
      estimate: 1,
      assignedTo: who,
      type: 'test',
      estStarted: date(18),
      deadline: date(20),
    });
  const r = await apply(f);
  assert.equal(r.added, 2);
  assert.equal(f.tasks.length, 3);
  assert.ok(r.rows[0].summary);
  assert.equal(r.rows[2].vendor, external().vendor);
  assert.equal(r.rows[2].resourceAccount, 'xu');
  await untouched(f);
});
test('实际晚 3 个自然日与计划调整晚 1 日分别展示，缺基线按禅道当前承诺，无依据不推断', () => {
  const late = row(1, {
    baselineFinish: date(20) + ' 17:00:00',
    planFinish: date(22),
    finish: date(23),
    actualFinish: date(23) + ' 11:00:00',
    status: '已完成',
  });
  const a = delaysFor([late])[0];
  assert.deepEqual([a.days, a.planDays, a.reference], [3, 1, 'baseline']);
  const b = delaysFor([{ ...late, baselineFinish: '' }])[0];
  assert.deepEqual([b.days, b.reference], [1, 'plan']);
  assert.deepEqual(delaysFor([{ ...late, baselineFinish: '', planFinish: '' }]), []);
  const c = delaysFor([row(1, { finish: date(23), baselineFinish: date(20) })], date(19));
  assert.equal(c[0].kind, 'forecast');
  assert.equal(c[0].days, 3);
  const d = delaysFor([row(1, { finish: date(20) })], date(21));
  assert.equal(d[0].kind, 'overdue');
  assert.equal(d[0].days, 1);
});
test('确认过的计划日期修改双向一致。双方异值需选择，实际工时不能更改原始预计', async (t) => {
  const f = fixture(t, [external(), row(2, { finish: date(31) })]);
  await f.publish();
  f.tasks[0].deadline = date(22);
  let r = await apply(f);
  assert.equal(r.rows[0].finish, date(22));
  assert.equal(r.rows[0].planFinish, date(22));
  f.modify((r) => (r[0].finish = date(24)));
  f.tasks[0].deadline = date(23);
  const p = await f.check();
  assert.ok(!p.canApply && p.items.find((i) => i.kind === 'conflict'));
  const code = p.items.find((i) => i.field === 'finish').code;
  await apply(f, { [code]: 'project' });
  assert.equal(f.tasks[0].deadline, date(24));
  assert.equal(f.rows()[0].planFinish, date(24));
  await untouched(f);
});

test('建项已收到编号但详情不符，仅复核原编号；同名不同编号不提供错误认领', async (t) => {
  const f = fixture(t);
  f.interrupt = (stage) => {
    if (stage === 'project') throw Object.assign(err(409), { uncertain: true, id: '31' });
  };
  await assert.rejects(f.publish(), /未完成/);
  f.interrupt = null;
  const old = f.projects[0];
  f.projects = [{ ...old, id: '57', PM: 'chen' }];
  const wrong = await f.preview();
  assert.equal(wrong.draft.recovery, undefined);
  assert.equal(wrong.draft.canApply, false);
  f.projects = [{ ...old, PM: 'chen' }];
  const bad = await f.preview();
  assert.equal(bad.draft.recovery, undefined);
  assert.equal(bad.draft.canApply, false);
  f.projects = [old];
  const pending = await f.preview();
  assert.ok(pending.draft.recovery.code);
  await f.publish({ recovery: pending.draft.recovery.code });
  assert.equal(f.projects.length, 1);
});
test('首发中断在首个子项之前：核实已返回父编号后继续，不重建父项', async (t) => {
  const f = fixture(t, [
    { ...external(), summary: true, owner: '', estimate: 0 },
    child(2, '现场联调', 'chen'),
    child(3, '结果验收', 'xu'),
  ]);
  let sent = 0;
  f.fail = (k) => {
    if (k === 'task' && ++sent === 2) throw err(403);
  };
  await assert.rejects(f.publish(), /未完成/);
  assert.equal(f.tasks.length, 1);
  f.fail = null;
  const pending = await f.check();
  assert.equal(pending.counts.recover, 1);
  assert.equal(pending.counts.create, 2, JSON.stringify(pending.items));
  assert.equal(pending.canApply, true, JSON.stringify(pending.items));
  const r = await f.commit(pending);
  assert.equal(r.created, 2);
  assert.equal(r.recovered, 1);
  assert.equal(f.tasks.length, 3);
  assert.equal(f.tasks[1].parent, '101');
  await untouched(f);
});
test('首个子项已建，第二个子项返回失败时不重复建项及子项', async (t) => {
  const f = fixture(t, [
    { ...external(), summary: true },
    child(2, '现场联调', 'chen'),
    child(3, '结果验收', 'xu'),
  ]);
  let sent = 0;
  f.fail = (k) => {
    if (k === 'task' && ++sent === 3) throw err(403);
  };
  await assert.rejects(f.publish(), /未完成/);
  assert.equal(f.tasks.length, 2);
  f.fail = null;
  const pending = await f.check();
  assert.equal(pending.counts.create, 1, JSON.stringify(pending.items));
  const answers = Object.fromEntries(pending.items.filter((i) => i.code).map((i) => [i.code, 'accept']));
  const r = await apply(f, answers);
  assert.equal(r.recovered, 2);
  assert.equal(f.tasks.length, 3);
  assert.equal(f.tasks[2].parent, '101');
  await untouched(f);
});
test('已确认原生资源在目录离职、同名复用后不改派给同名新人', async (t) => {
  const f = fixture(t, [row(1, { owner: '王五', resourceAccount: 'lin', nativeAssignments: 1 })]);
  await f.publish();
  f.users = f.users.filter((u) => u.account !== 'lin');
  f.users.push({ account: 'newWang', realname: '王五' });
  const p = await f.check();
  assert.equal(p.counts.push, 0);
  assert.ok(p.items.some((i) => i.reason.includes('历史')));
  if (p.canApply) await f.commit(p);
  assert.equal(f.rows()[0].resourceAccount, 'lin');
  assert.equal(f.tasks[0].assignedTo, 'lin');
});
test('已分配但没有正式交付证据，保留负责人不等于同意交付100%', async (t) => {
  const f = fixture(t, [{ ...external(), vendorProgress: 60 }]);
  await f.publish();
  Object.assign(f.tasks[0], {
    status: 'closed',
    closedReason: 'done',
    closedBy: 'xu',
    assignedTo: 'closed',
    finishedBy: '',
    ownerEvidence: 'uncertain',
    left: '0',
    consumed: '2',
    progress: '100',
    realStarted: date(18) + ' 08:00:00',
    finishedDate: date(20) + ' 17:00:00',
  });
  const p = await f.check();
  const choice = p.items.find((i) => i.field === 'owner').code;
  const r = await apply(f, { [choice]: 'project' });
  assert.equal(r.rows[0].vendorProgress, 60);
  assert.match(JSON.stringify(r.issues), /交付进度/);
});

test('同一外部工作拆成两项并行跟进，原交付预算仅保留在父行，不能据工期翻倍', async (t) => {
  const f = fixture(t, [external()]);
  await f.publish();
  f.modify((rs) => {
    rs[0].summary = true;
    rs.push(child(2, '接口设计', 'chen'), child(3, '接口验收', 'xu'));
  });
  await apply(f);
  assert.deepEqual(
    f.rows().map((r) => r.vendorHours),
    [24, 0, 0]
  );
  assert.equal(
    f
      .rows()
      .filter((r) => !r.summary)
      .reduce((sum, r) => sum + r.estimate, 0),
    2
  );
  await untouched(f);
});
test('首发后不能通过删掉新模板字段把外部工作伪装为普通任务', async (t) => {
  const f = fixture(t, [external()]);
  await f.publish();
  f.modify((rs) => {
    rs[0].vendor = '';
    rs[0].schema31 = false;
    rs[0].name = '另一项';
  });
  const p = await f.check();
  assert.ok(p.items.some((i) => /不完整/.test(i.reason)));
  assert.equal(p.counts.push, 0);
});
