/**
 * 合序 3.0.1 实机验证，完全使用本机合成数据。禁止将业务文件作为参数传入。
 * 在装有桌面 Project 的 Windows 上运行 node dev/office-native301.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { assertReady, readPlan, previewPlan, writePlan } from '../scripts/office.js';

if (process.platform !== 'win32' || process.argv.length !== 2)
  throw new Error('本机验证仅可在 Windows 桌面版 Project 上运行，不接受路径参数。');
const root = fileURLToPath(new URL('..', import.meta.url));
const qa = path.resolve(process.env.HEXU_NATIVE_QA || path.join(root, 'dist', 'office-qa'));
fs.mkdirSync(qa, { recursive: true });
const dir = fs.mkdtempSync(path.join(qa, 'native301-'));
process.env.TEMP = dir;
process.env.TMP = dir;
console.log('隔离验证目录', dir);
const file = (name) => path.join(dir, name + '.mpp');
const digest = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const byId = (book, id) => book.rows.find((t) => t.id === id);
const byUid = (book, uid) => book.rows.find((t) => t.uid === uid);
const sample = path.join(root, 'templates', '示例项目计划.mpp');
const blank = path.join(root, 'templates', '标准项目计划.mpp');
const originals = [digest(blank), digest(sample)];
const metrics = {};
async function timed(name, action) {
  const begin = performance.now();
  const result = await action();
  metrics[name] = Math.round(performance.now() - begin);
  console.log(name, '通过', metrics[name] + ' ms');
  return result;
}
async function fixture(action) {
  await assertReady();
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = fs
    .readFileSync(path.join(root, 'dev', 'office-native301.ps1'), 'utf8')
    .replace(/^\uFEFF/, '');
  const output = execFileSync(
    ps,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', script],
    {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 180000,
      cwd: root,
      env: { ...process.env, HS_NATIVE_301: dir, HS_NATIVE_DO: action },
    }
  );
  return action === 'inspect' ? JSON.parse(output) : null;
}
const loaded = {};
const save = async (from, to, edits) => {
  const inFile = file(from);
  const hash = digest(inFile);
  loaded[to] = await timed(to, () => writePlan(inFile, file(to), edits));
  assert.equal(digest(inFile), hash, '源文件不得修改');
  return loaded[to];
};
const forbid = async (from, to, edits, error) => {
  const inFile = file(from);
  const hash = digest(inFile);
  await timed(to, () => assert.rejects(writePlan(inFile, file(to), edits), error));
  assert.equal(digest(inFile), hash);
  assert.ok(!fs.existsSync(file(to)));
};
const totals = (row, a, l, pwc) => {
  assert.ok(Math.abs(row.actual - a) <= 1 / 120 + 1e-8);
  assert.ok(Math.abs(row.remaining - l) <= 1 / 120 + 1e-8);
  assert.ok(Math.abs(row.work - a - l) <= 1 / 120 + 1e-8);
  assert.equal(row.workPercent, pwc);
};
const aggregate = (book, a, l, pwc) => {
  totals(byId(book, '101'), a, l, pwc);
  totals(byUid(book, 1), a, l, pwc);
  totals(book.projectSummary, a, l, pwc);
};
const begin = '2026-12-15 09:00:00',
  midday = '2026-12-15 13:00:00';
const statuses = {
  wait: '待开始',
  doing: '进行中',
  done: '已完成',
  pause: '已暂停',
  cancel: '已取消',
  closed: '已关闭',
};
const execution = (status, consumed, left, realStarted = '', finishedDate = '', closedReason = '') => {
  const c = status === 'cancel' || closedReason === 'cancel';
  return {
    status: statuses[status],
    consumed,
    left,
    realStarted,
    finishedDate,
    progress: finishedDate ? 100 : consumed ? Math.round((consumed * 100) / (consumed + left)) : 0,
    native: { status, consumed, left: c ? 0 : left, realStarted, finishedDate, closedReason },
  };
};
const child = (id, name, size, values, parentId = '101') => ({
  id,
  parentId,
  key: 'key-' + id,
  stamp: 'first',
  name,
  type: '开发',
  owner: 'lin',
  assignee: 'lin',
  start: '2026-12-15',
  finish: '2026-12-18',
  estimate: size,
  notes: '隔离样本 · ' + name,
  ...values,
});
const additions = [
  child('102', '登录页面开发', 4, execution('done', 4, 0, begin, midday)),
  child('103', '登录接口开发', 8, execution('doing', 4, 4, begin)),
  child('104', '前后端联调', 4, execution('wait', 0, 4)),
];
const split = {
  updates: [{ uid: 2, fields: { stamp: 'first', consumed: 8, left: 8, status: '进行中', progress: 50 } }],
  additions,
};
const run = (book, id, fields) => ({ updates: [{ uid: byId(book, id).uid, fields }] });
await timed('创建原生夹具', () => fixture('setup'));
const initial = (loaded.source = await readPlan(file('source')));
assert.equal(initial.rows.length, 3);
assert.equal(byId(initial, '101').baselineWork, 16);
assert.deepEqual(byUid(initial, 3).predecessors, [2]);
const sampleRows = await readPlan(sample);
const waiting = await timed('八条未开始明细试算', () =>
  previewPlan(sample, {
    updates: sampleRows.rows
      .filter((r) => r.estimate > 0)
      .map((r) => ({ uid: r.uid, fields: { native: execution('wait', 0, r.estimate).native } })),
  })
);
totals(waiting.projectSummary, 0, 124, 0);
for (const row of sampleRows.rows) {
  const after = byUid(waiting, row.uid);
  for (const key of [
    'nativeStart',
    'nativeFinish',
    'actualStart',
    'actualFinish',
    'manual',
    'milestone',
    'baselineStart',
    'baselineFinish',
    'baselineWork',
    'predecessors',
    'calendar',
    'nativeResources',
    'durationHours',
  ]) {
    assert.deepEqual(after[key], row[key], '首次发布额外改变 ' + key);
  }
}
assert.deepEqual((await readPlan(sample)).rows, sampleRows.rows, '试算不得覆盖读取缓存');
const originalDigest = digest(file('source'));
const preview = await timed('真实副本试算', () => previewPlan(file('source'), split));
assert.equal(digest(file('source')), originalDigest);
assert.deepEqual(await readPlan(file('source')), initial);
const login = await save('source', 'login', split);
assert.deepEqual(login, preview, '提交重开值应与预演一致');
for (const [id, a, l, pct] of [
  ['102', 4, 0, 100],
  ['103', 4, 4, 50],
  ['104', 0, 4, 0],
])
  totals(byId(login, id), a, l, pct);
assert.equal(byId(login, '102').actualStart, begin);
assert.equal(byId(login, '102').actualFinish, midday);
aggregate(login, 8, 8, 50);
assert.notEqual(
  login.projectSummary.percent,
  login.projectSummary.workPercent,
  '工期百分比必须来源于 Project 原生计算'
);
assert.deepEqual(byUid(login, 3).predecessors, [2]);
const repeated = await save('login', 'repeat', splitForRepeat());
function splitForRepeat() {
  return { updates: additions.map((r) => ({ uid: byId(login, r.id).uid, fields: { native: r.native } })) };
}
assert.deepEqual(repeated, login, '同一组绝对值重复执行不能再累计');
const afterCancel = await save('login', 'afterCancel', run(login, '104', execution('cancel', 0, 4)));
totals(byId(afterCancel, '104'), 0, 0, 0);
aggregate(afterCancel, 8, 4, 67);
assert.equal(byId(afterCancel, '104').actualFinish, '');
assert.equal(byId(afterCancel, '104').milestone, false);
assert.equal(byId(afterCancel, '104').left, 4, '原始反馈列保留禅道取消前的剩余');
const backToWork = await save(
  'afterCancel',
  'unstartedReopened',
  run(afterCancel, '104', execution('doing', 0, 4))
);
assert.equal(byId(backToWork, '104').actualStart, '');
assert.equal(byId(backToWork, '104').actualFinish, '');
aggregate(backToWork, 8, 8, 50);
const timestamp = '2026-12-17 21:54:36';
const active = await save('login', 'active', run(login, '104', execution('doing', 1, 3, timestamp)));
assert.equal(byId(active, '104').actualStart, timestamp);
totals(byId(active, '104'), 1, 3, 25);
const paused = await save('active', 'paused', run(active, '104', execution('pause', 1, 3, timestamp)));
assert.equal(byId(paused, '104').actualFinish, '');
totals(byId(paused, '104'), 1, 3, 25);
for (const [state, closed] of [
  ['cancel', ''],
  ['closed', 'cancel'],
]) {
  await forbid(
    'paused',
    'false-' + state,
    run(paused, '104', execution(state, 1, 3, timestamp, '', closed)),
    /自动标记为完成/
  );
}
const protectedCancel = await save(
  'paused',
  'protectedCancel',
  run(paused, '104', { status: '已取消', left: 3, consumed: 1 })
);
assert.equal(byId(protectedCancel, '104').actualFinish, '');
totals(byId(protectedCancel, '104'), 1, 3, 25);
const protectedClosed = await save(
  'protectedCancel',
  'protectedClosed',
  run(protectedCancel, '104', { status: '已关闭' })
);
assert.equal(byId(protectedClosed, '104').actualFinish, '');
totals(byId(protectedClosed, '104'), 1, 3, 25);
const closed = await save(
  'login',
  'closed',
  run(login, '103', execution('closed', 8, 0, begin, midday, 'done'))
);
assert.equal(byId(closed, '103').actualFinish, midday);
const resumed = await save('closed', 'resumed', run(closed, '103', execution('doing', 8, 4, begin)));
totals(byId(resumed, '103'), 8, 4, 67);
assert.equal(byId(resumed, '103').actualFinish, '');
assert.equal(byId(resumed, '103').actualStart, begin);
assert.ok(byId(resumed, '103').percent < 100);
await forbid('resumed', 'rollback', run(resumed, '103', execution('doing', 6, 6, begin)), /高于禅道/);
const corrected = execution('doing', 8, 4, '2026-12-15 10:00:00');
await forbid('resumed', 'uncorrected', run(resumed, '103', corrected), /核对原有工时/);
corrected.native.historyConfirmed = true;
const fixed = await save('resumed', 'corrected', run(resumed, '103', corrected));
assert.equal(byId(fixed, '103').actualStart, corrected.realStarted);
const fully = await save(
  'closed',
  'complete',
  run(closed, '104', execution('done', 4, 0, '2026-12-16 09:00:00', '2026-12-16 13:00:00'))
);
aggregate(fully, 16, 0, 100);
assert.equal(byId(fully, '101').percent, 100);
const history = await save('source', 'history', run(initial, '101', execution('doing', 4, 12, begin)));
totals(byId(history, '101'), 4, 12, 25);
await forbid('history', 'undecided', split, /无法安全转换/);
const accepted = structuredClone(split);
accepted.updates[0].fields.native = { splitConfirmed: true };
const historical = await save('history', 'fromHistory', accepted);
aggregate(historical, 8, 8, 50);
assert.equal(byId(historical, '101').baselineWork, 16);
const skipped = structuredClone(accepted);
skipped.additions = skipped.additions.slice(2);
await forbid('history', 'untraceable', skipped, /历史开始|累计工时/);
const deep = structuredClone(split);
delete deep.additions[0].native;
deep.additions.unshift(
  child('301', '绘制页面', 2, execution('done', 2, 0, begin, '2026-12-15 11:00:00'), '102'),
  child('302', '验证交互', 2, execution('done', 2, 0, '2026-12-15 11:00:00', midday), '102')
);
const nested = await save('source', 'nested', deep);
aggregate(nested, 8, 8, 50);
assert.equal(byId(nested, '302').parentUid, byId(nested, '102').uid);
const resources = (loaded.resources = await readPlan(file('resources')));
assert.equal(resources.rows[0].nativeAssignments, 1);
assert.equal(resources.rows[1].nativeAssignments, 2);
assert.ok(resources.rows[1].nativeRisk);
assert.ok(resources.rows[3].nativeRisk);
const resourceResult = await save('resources', 'resourceResult', {
  updates: [{ uid: 1, fields: { native: execution('doing', 4, 12, '2026-12-15 08:00:00').native } }],
});
totals(resourceResult.rows[0], 4, 12, 25);
assert.equal(resourceResult.rows[0].nativeResources[0].uid, resources.rows[0].nativeResources[0].uid);
assert.deepEqual(resourceResult.rows.slice(1), resources.rows.slice(1));
await forbid(
  'resources',
  'blockedResources',
  { updates: [{ uid: 2, fields: { native: execution('doing', 4, 4, begin).native } }] },
  /核对|资源/
);
const fractional = await save(
  'source',
  'fractional',
  run(initial, '101', execution('doing', 4.125, 3.875, begin))
);
totals(byId(fractional, '101'), 4.125, 3.875, 52);
const inspected = await timed('独立实例重新加载原生结果与甘特图', () => fixture('inspect'));
for (const [name, { project, rows }] of Object.entries(inspected)) {
  const result = loaded[name];
  for (const native of [project, ...rows]) {
    const expected = native.uid ? byUid(result, native.uid) : result.projectSummary;
    for (const field of [
      'actual',
      'remaining',
      'work',
      'percent',
      'workPercent',
      'actualStart',
      'actualFinish',
      'nativeStart',
      'nativeFinish',
      'manual',
      'baselineWork',
      'baselineStart',
      'baselineFinish',
      'calendar',
    ]) {
      assert.equal(native[field], expected[field], name + ' 原生重开不符 ' + native.uid + ' ' + field);
    }
  }
  if (!['resources', 'resourceResult'].includes(name)) {
    const ancestor = inspected.source.rows[1];
    const current = rows.find((t) => t.uid === 2);
    for (const key of [
      'baselineStart',
      'baselineFinish',
      'baselineWork',
      'baseline1Start',
      'note',
      'localLabel',
      'calendar',
      'id',
    ])
      assert.equal(current[key], ancestor[key], name + ' 保护列 ' + key);
    assert.equal(rows.find((t) => t.uid === 3).predecessorUids, '2');
  }
}
assert.deepEqual([digest(blank), digest(sample)], originals);
const evidence = {
  ok: true,
  version: initial.version,
  timesMs: metrics,
  records: inspected,
  templateDigest: originals,
};
fs.writeFileSync(path.join(dir, 'native301.json'), JSON.stringify(evidence, null, 2), { flag: 'wx' });
console.log('原生工作量、日期、状态、拆分、基准、前置、资源和独立重开验证通过。');
