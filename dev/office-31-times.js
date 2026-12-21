/** Microsoft Project 实测。原始日期与 dev/studio-fixture.js 的 team() 一致，无站点与用户文件。 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReady, readPlan, previewPlan, writePlan } from '../scripts/office.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const sample = path.join(root, 'templates', '示例项目计划.mpp');
const qa = path.resolve(root, '../film/v3/qa/office31');
if (process.platform !== 'win32' || process.argv.length !== 2)
  throw new Error('请在装有 Project 的 Windows 上无参数执行。');
await assertReady();
fs.mkdirSync(qa, { recursive: true });
const dir = fs.mkdtempSync(path.join(qa, 'internal-'));
console.log(dir);
const file = (name) => path.join(dir, name + '.mpp');
const hash = (name) => createHash('sha256').update(fs.readFileSync(name)).digest('hex');
const original = hash(sample);
const directory = {
  siteKey: 'c'.repeat(64),
  users: ['chen', 'lin', 'xu'].map((account) => ({ account, realname: account })),
};
const wait = (left) => ({ status: 'wait', consumed: 0, left, realStarted: '', finishedDate: '' });
const begin = '2027-01-18 09:00:00',
  end = '2027-01-19 16:30:00';
const active = { status: 'doing', consumed: 3, left: 5, realStarted: begin, finishedDate: '' };
const closed = { ...active, status: 'closed', closedReason: 'done', consumed: 8, left: 0, finishedDate: end };
const reopened = { ...active, consumed: 8, left: 2 };
const patch = (native, uid = 9) => ({
  uid,
  fields: {
    realStarted: native.realStarted,
    finishedDate: native.finishedDate,
    consumed: native.consumed,
    left: native.left,
    progress: Math.round((100 * native.consumed) / (native.consumed + native.left)),
    status: native.status === 'closed' ? '已关闭' : '进行中',
    native,
  },
});
const child = (id, name, resourceAccount, type, start, finish, estimate) => ({
  parentId: '802',
  id,
  name,
  resourceAccount,
  owner: resourceAccount,
  type,
  start,
  finish,
  estimate,
  planStart: start,
  planFinish: finish,
  key: 'child-' + id,
  stamp: 'team',
  status: '待开始',
  native: wait(estimate),
});
const source = await readPlan(sample);
const assigned = source.rows.filter((r) => r.estimate > 0);
assert.equal(assigned.length, 8);
const published = await writePlan(sample, file('published'), {
  directory,
  updates: assigned.map((r, i) => ({
    uid: r.uid,
    fields: {
      resourceAccount: r.owner,
      id: String(801 + i),
      stamp: 'initial',
      key: 'fixture-' + r.uid,
      planStart: r.start,
      planFinish: r.finish,
      status: '待开始',
      native: wait(r.estimate),
    },
  })),
});
const origin = published.rows.find((r) => r.uid === 9);
assert.equal(origin.id, '805');
assert.equal(origin.taskType, 'fixedDuration');
assert.equal(origin.nativeAssignments, 1);
const records = [];
const check = (stage, result, state) => {
  const row = result.rows.find((r) => r.uid === 9);
  assert.equal(row.actualStart, begin);
  assert.equal(row.actualFinish, state.finishedDate);
  assert.equal(row.actual, state.consumed);
  assert.equal(row.remaining, state.left);
  assert.equal(row.nativeResources[0].actual, state.consumed);
  assert.equal(row.nativeResources[0].remaining, state.left);
  assert.equal(row.nativeResources[0].assignmentUid, origin.nativeResources[0].assignmentUid);
  for (const key of [
    'id',
    'resourceAccount',
    'baselineStart',
    'baselineFinish',
    'baselineWork',
    'constraintType',
    'constraintDate',
    'planStart',
    'planFinish',
    'taskType',
    'manual',
    'calendar',
  ])
    assert.equal(row[key], origin[key], key);
  if (state.finishedDate) {
    assert.equal(row.nativeFinish, end);
    assert.equal(row.durationHours, 14.5);
    assert.equal(row.percent, 100);
    assert.equal(row.workPercent, 100);
  } else assert.equal(row.percent < 100, true);
  records.push({
    stage,
    uid: row.uid,
    id: row.id,
    actual: row.actual,
    remaining: row.remaining,
    actualStart: row.actualStart,
    actualFinish: row.actualFinish,
    baselineStart: row.baselineStart,
    baselineFinish: row.baselineFinish,
    planStart: row.planStart,
    planFinish: row.planFinish,
    constraintType: row.constraintType,
    constraintDate: row.constraintDate,
    dateReview: row.dateReview,
    durationHours: row.durationHours,
    assignment: row.nativeResources[0],
  });
  fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(records, null, 2));
  console.log(stage, row.actualStart, row.actualFinish, row.actual, row.remaining, row.constraintType);
};
const batch = {
  directory,
  updates: [
    patch(closed),
    patch({ ...active, realStarted: '2027-01-04 09:00:00' }, 3),
    { uid: 5, fields: { name: '完善登录页的错误提示' } },
  ],
  additions: [
    child('809', '处理登录请求', 'chen', '开发', '2027-01-06', '2027-01-07', 10),
    child('810', '验证身份令牌', 'lin', '测试', '2027-01-08', '2027-01-08', 6),
  ],
};
const forecast = await previewPlan(file('published'), batch);
check('预演含拆分、进行中和关闭', forecast, closed);
const done = await writePlan(file('published'), file('closed'), batch);
check('提交后重开', done, closed);
assert.deepEqual(forecast.rows, done.rows);
assert.equal(done.rows.length, 16);
assert.equal(done.rows.filter((r) => r.parentUid === 4).length, 2);
assert.equal(done.rows.find((r) => r.uid === 3).actualStart, '2027-01-04 09:00:00');
const resumed = await writePlan(file('closed'), file('resumed'), { updates: [patch(reopened)] });
check('完成后激活', resumed, reopened);
const open = await writePlan(file('published'), file('active'), { updates: [patch(active)] });
check('首次报工', open, active);
const finished = await writePlan(file('active'), file('completed'), { updates: [patch(closed)] });
check('已有实际工时后完成', finished, closed);
assert.equal(hash(sample), original);
await assertReady();
console.log('固定工期的真实开始、完成、工时、分配编号、预计日期、约束及基准均已核实。');
