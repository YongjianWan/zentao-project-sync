/**
 * 运行 node dev/office-31.js。仅使用随包 MPP 和本脚本创建的虚构项目，串行独占本机 Project。
 * 另见 test/office31.test.js 校验边界，dev/office-native301.js 核实历史进度用例。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assertReady, readPlan, prepareTemplate, previewPlan, writePlan } from '../scripts/office.js';
import { initialProgress } from '../scripts/native-progress.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const blank = path.join(root, 'templates', '标准项目计划.mpp');
const sample = path.join(root, 'templates', '示例项目计划.mpp');
const qa = path.resolve(root, '..', 'film/v3/qa/office31');
if (process.platform !== 'win32' || process.argv.length !== 2)
  throw new Error('请在 Windows 本机执行，不传入业务文件。');
fs.mkdirSync(qa, { recursive: true });
const dir = fs.mkdtempSync(path.join(qa, 'suite-'));
const file = (name) => path.join(dir, name + '.mpp');
const digest = (name) => createHash('sha256').update(fs.readFileSync(name)).digest('hex');
const originals = [digest(blank), digest(sample)];
const user = (id, realname) => ({ account: 'person-' + id, realname });
const directory = {
  siteKey: 'a'.repeat(64),
  users: [user('a', '张工'), user('b', '张工'), user('c', '李工')],
};
const records = [];
console.log(dir);
async function check(name, fn) {
  const start = performance.now();
  const info = await fn();
  records.push({ name, ms: Math.round(performance.now() - start), ...info });
  console.log(name, records.at(-1).ms + ' ms');
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(records, null, 2));
}
const patch = (fields, uid = 1) => ({ updates: [{ uid, fields }] });
const pending = (left) => ({ status: 'wait', consumed: 0, left, realStarted: '', finishedDate: '' });
const summaryValues = (row) => ({
  id: row.id,
  uid: row.uid,
  owner: row.owner,
  work: row.work,
  actual: row.actual,
  remaining: row.remaining,
  baselineWork: row.baselineWork,
  resource: row.nativeResources[0],
  start: row.start,
  finish: row.finish,
  baselineFinish: row.baselineFinish,
  actualStart: row.actualStart,
  actualFinish: row.actualFinish,
  planStart: row.planStart,
  planFinish: row.planFinish,
  constraintType: row.constraintType,
  constraintDate: row.constraintDate,
  durationHours: row.durationHours,
});
await assertReady();
await check('准备空白模板、同名账号、隔离输入', async () => {
  const prepared = await prepareTemplate(blank, file('prepared'), directory);
  assert.equal(prepared.schema31, true);
  assert.deepEqual(prepared.rows, []);
  assert.deepEqual(
    prepared.resources.map((r) => [r.uid, r.name, r.account, r.managed]),
    [
      [1, '张工 (person-a)', 'person-a', true],
      [2, '张工 (person-b)', 'person-b', true],
      [3, '李工 (person-c)', 'person-c', true],
    ]
  );
  assert.ok(prepared.resources.every((r) => r.siteKey === directory.siteKey));
  const binary = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = fs.readFileSync(path.join(root, 'dev/office-31-fixture.ps1'), 'utf8').replace(/^\uFEFF/, '');
  await assertReady();
  execFileSync(
    binary,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', script],
    {
      cwd: root,
      windowsHide: true,
      timeout: 180000,
      env: { ...process.env, HS_OFFICE_31: path.basename(dir) },
    }
  );
  return { version: prepared.version, rows: prepared.rows.length, resources: prepared.resources };
});
const refreshed = { ...directory, users: [user('a', '张甲'), user('b', '张乙'), user('d', '蒋工')] };
const mirrors = { planStart: '2027-08-18', planFinish: '2027-08-20' };
const beforePublish = await readPlan(file('picked'));
const selected = beforePublish.rows[0];
assert.equal(selected.work, 24);
assert.equal(selected.estimate, 2);
assert.equal(selected.ownerText, '');
assert.equal(selected.nativeAssignments, 1);
const initial = initialProgress(selected, { estimate: selected.estimate });
assert.equal(initial.target?.left, 2);
const publish = {
  ...patch({
    id: '501',
    key: 'fixture-501',
    stamp: '31',
    vendorHours: 24,
    vendorProgress: null,
    ...mirrors,
    native: initial.target,
  }),
  directory: refreshed,
};
const picked = digest(file('picked'));
let submitted;
await check('三日外协跟进仅两小时，预演与保存一致，保留手动排程和资源日历', async () => {
  const preview = await previewPlan(file('picked'), publish);
  assert.equal(digest(file('picked')), picked);
  submitted = await writePlan(file('picked'), file('published'), publish);
  assert.equal(digest(file('picked')), picked);
  assert.deepEqual(preview, submitted);
  const { rows, resources } = submitted,
    [a, b, c] = rows;
  assert.equal(a.manual, false);
  assert.equal(a.taskType, 'fixedDuration');
  assert.equal(a.vendor, '星港集成');
  assert.equal(a.vendorHours, 24);
  assert.equal(a.durationHours, 24);
  assert.equal(a.work, 2);
  assert.equal(a.nativeResources[0].work, 2);
  assert.equal(a.owner, 'person-a');
  assert.equal(a.ownerText, '');
  assert.equal(a.vendorProgress, null);
  assert.equal(a.resourceName, '张甲 (person-a)');
  assert.equal(a.resourceAccount, a.owner);
  assert.equal(c.manual, true);
  assert.equal(c.finish, '2027-08-31');
  assert.equal(b.start, '2027-08-23');
  assert.equal(a.planStart, mirrors.planStart);
  assert.equal(a.planFinish, mirrors.planFinish);
  assert.equal(resources[1].maxUnits, 0.5);
  assert.equal(resources[1].calendar, '验证个人日历');
  assert.equal(resources[1].uid, 2);
  assert.equal(resources[2].account, 'person-c');
  assert.equal(resources[3].account, 'person-d');
  return {
    supplier: a.vendorHours,
    beforeWork: selected.work,
    estimate: selected.estimate,
    task: summaryValues(a),
    manualFinish: c.finish,
    resources,
  };
});
const active = {
  status: 'doing',
  consumed: 1,
  left: 1,
  realStarted: '2027-08-19 08:00:00',
  finishedDate: '',
};
await check('内部报工 1/1 不推算外部交付进度，重复写入不累计', async () => {
  const changes = patch({
    progress: 50,
    consumed: 1,
    left: 1,
    realStarted: active.realStarted,
    native: active,
  });
  const first = await writePlan(file('published'), file('progress'), changes);
  const repeat = await previewPlan(file('progress'), changes);
  const row = first.rows[0];
  assert.deepEqual(repeat.rows, first.rows);
  assert.equal(row.actual, 1);
  assert.equal(row.remaining, 1);
  assert.equal(row.workPercent, 50);
  assert.equal(row.vendorProgress, null);
  assert.equal(row.nativeResources[0].actual, 1);
  assert.equal(row.actualStart, active.realStarted);
  assert.equal(row.nativeFinish, submitted.rows[0].nativeFinish);
  assert.equal(row.durationHours, 16);
  assert.equal(row.vendorHours, 24);
  assert.equal(row.planFinish, mirrors.planFinish);
  assert.equal(row.constraintType, submitted.rows[0].constraintType);
  assert.equal(row.constraintDate, submitted.rows[0].constraintDate);
  assert.equal(first.rows[1].nativeStart, submitted.rows[1].nativeStart);
  return {
    task: summaryValues(row),
    vendorProgress: row.vendorProgress,
    workPercent: row.workPercent,
    successor: first.rows[1].start,
  };
});
await check('外部单位已主动延期时，跟进人报工不再延长新的交付期', async () => {
  const later = await previewPlan(
    file('published'),
    patch({ finish: '2027-08-23', planFinish: '2027-08-23', native: active })
  );
  const [a, b] = later.rows;
  assert.equal(a.finish, '2027-08-23');
  assert.equal(a.planFinish, '2027-08-23');
  assert.equal(a.actualStart, active.realStarted);
  assert.equal(a.actual, 1);
  assert.equal(a.remaining, 1);
  assert.equal(a.constraintType, submitted.rows[0].constraintType);
  assert.equal(a.constraintDate, submitted.rows[0].constraintDate);
  assert.equal(b.start, '2027-08-24');
  return { task: summaryValues(a), successor: b.start };
});
await check('首次报工后只延长外部交付期，不新增内部工时和日期限制', async () => {
  const revised = await previewPlan(
    file('progress'),
    patch({ finish: '2027-08-23', planFinish: '2027-08-23' })
  );
  const [a, b] = revised.rows;
  assert.equal(a.finish, '2027-08-23');
  assert.equal(a.planFinish, '2027-08-23');
  assert.equal(a.actualStart, active.realStarted);
  assert.deepEqual([a.work, a.actual, a.remaining], [2, 1, 1]);
  assert.equal(a.constraintType, submitted.rows[0].constraintType);
  assert.equal(a.constraintDate, submitted.rows[0].constraintDate);
  assert.equal(b.start, '2027-08-24');
  return { task: summaryValues(a), successor: b.start };
});
await check('晚三自然日，后续工作晚一个工作日，保留基准和手动行', async () => {
  const done = { ...active, status: 'done', consumed: 2, left: 0, finishedDate: '2027-08-23 17:00:00' };
  const after = await writePlan(
    file('progress'),
    file('done'),
    patch({
      progress: 100,
      consumed: 2,
      left: 0,
      finishedDate: done.finishedDate,
      native: done,
      vendorProgress: 100,
    })
  );
  const [a, b, c] = after.rows;
  assert.equal(a.actualFinish, done.finishedDate);
  assert.equal(a.constraintType, submitted.rows[0].constraintType);
  assert.equal(a.constraintDate, submitted.rows[0].constraintDate);
  assert.equal(a.baselineFinish, '2027-08-20 17:00:00');
  assert.equal(a.planStart, mirrors.planStart);
  assert.equal(a.planFinish, mirrors.planFinish);
  assert.equal(a.actualStart, active.realStarted);
  assert.equal(a.finish, '2027-08-23');
  assert.equal(a.realStarted, active.realStarted);
  assert.equal(a.finishedDate, done.finishedDate);
  assert.equal(a.vendorProgress, 100);
  assert.equal(a.actual, 2);
  assert.equal(b.start, '2027-08-24');
  assert.equal(c.finish, '2027-08-31');
  assert.equal(after.projectSummary.finish, submitted.projectSummary.finish);
  return { task: summaryValues(a), successor: b.start, projectFinish: after.projectSummary.finish };
});
await check('截止调整到二十二日，批准基准和实际日期不跟随镜像改变', async () => {
  const x = await writePlan(file('done'), file('revised'), patch({ planFinish: '2027-08-22' }));
  const a = x.rows[0];
  assert.equal(a.planFinish, '2027-08-22');
  assert.equal(a.baselineFinish, '2027-08-20 17:00:00');
  assert.equal(a.actualFinish, '2027-08-23 17:00:00');
  assert.equal(a.finish, '2027-08-23');
  return { task: summaryValues(a) };
});
await check('改派保持分配编号与基准，允许交付进度为零', async () => {
  const x = await writePlan(file('base'), file('reassigned'), {
    ...patch({ resourceAccount: 'person-c', owner: 'person-c', vendor: '外部单位甲', vendorProgress: 0 }),
    directory,
  });
  const row = x.rows[0];
  assert.equal(row.resourceAccount, 'person-c');
  assert.equal(row.nativeResources[0].baselineWork, 2);
  assert.equal(row.vendorProgress, 0);
  return { task: summaryValues(row) };
});
const child = (id, owner) => ({
  id,
  parentId: '401',
  name: '交付 ' + id,
  owner,
  resourceAccount: owner,
  estimate: 1,
  type: '开发',
  vendor: '供应方',
  schema31: true,
  vendorHours: 12,
  vendorProgress: null,
  key: 'fixture-' + id,
  stamp: '31',
  native: pending(1),
  start: '2027-08-18',
  finish: '2027-08-20',
  ...mirrors,
});
for (const source of ['base', 'summary']) {
  await check(
    source === 'base' ? '禅道拆分回到原父项' : '经理在 Project 拆分，原父项分配不重复计入',
    async () => {
      const edits =
        source === 'base'
          ? { directory, additions: [child('402', 'person-a'), child('403', 'person-c')] }
          : patch({ releaseSummary: true });
      const x = await writePlan(file(source), file(source + '-split'), edits);
      const [parent, a, b] = x.rows;
      assert.equal(parent.summary, true);
      assert.equal(parent.work, 2);
      assert.equal(parent.baselineWork, 2);
      assert.equal(parent.nativeResources[0].baselineWork, 2);
      assert.equal(parent.nativeResources[0].units, 0);
      assert.equal(parent.nativeResources[0].work, 0);
      assert.equal(a.parentUid, parent.uid);
      assert.equal(b.parentUid, parent.uid);
      assert.deepEqual([a.work, b.work, a.durationHours, b.durationHours], [1, 1, 24, 24]);
      assert.deepEqual([a.owner, b.owner], ['person-a', 'person-c']);
      return { rows: x.rows.map(summaryValues) };
    }
  );
}
for (const [source, edits, message, reason] of [
  [
    'progress',
    { ...patch({ resourceAccount: 'person-b' }), directory: refreshed },
    /实际记录/,
    '有实际工时的原分配',
  ],
  ['private', { ...patch({ resourceAccount: 'person-b' }), directory }, /未经核实/, '手工创建的原生资源'],
  ['multi', patch({ releaseSummary: true }), /单人汇总/, '多人父项'],
  ['cost', patch({ releaseSummary: true }), /成本/, '含成本的父项'],
  ['picked', { directory: { ...directory, siteKey: 'b'.repeat(64) } }, /其他禅道站点/, '其他站点的目录'],
  ['legacy', patch({ vendor: '示例单位' }), /自定义字段/, '旧模板自定义列'],
  ['legacy', patch(mirrors), /自定义字段/, '旧模板其他日期列'],
]) {
  await check('拒绝覆盖' + reason, async () => {
    const before = digest(file(source));
    await assert.rejects(writePlan(file(source), file('blocked'), edits), message);
    assert.equal(digest(file(source)), before);
    assert.ok(!fs.existsSync(file('blocked')));
  });
}
await check('旧版自定义列不充当供应商或身份，旧业务字段仍可同步', async () => {
  const x = await writePlan(file('legacy'), file('compatible'), patch({ owner: 'person-b' }));
  assert.equal(x.schema31, false);
  assert.equal(x.rows[0].owner, 'person-b');
  assert.equal(x.rows[0].vendor, '');
  assert.equal(x.rows[0].vendorProgress, null);
  assert.equal(x.rows[0].vendorHours, 0);
  assert.ok(x.resources.every((r) => !r.managed));
});
await check('示例可读取，模板字节未改动', async () => {
  const x = await readPlan(sample);
  assert.equal(x.rows.length, 14);
  assert.equal(x.rows[3].durationHours, 24);
  assert.equal(x.rows[5].durationHours, 32);
  assert.ok(x.rows.every((r) => !r.id && !r.key && !r.stamp && !r.manual));
  assert.deepEqual([digest(blank), digest(sample)], originals);
  await assertReady();
  return { sha256: originals };
});
console.log('Microsoft Project 实测完成', records.length);
