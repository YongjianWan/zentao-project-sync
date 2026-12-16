/**
 * 离线合成数据。XML 处理与资源查找分开计时，均不含网络、磁盘、Project 或禅道的耗时。
 * 资源对比仅覆盖每任务一个指派人的共同用例，索引方案包含建表成本。
 */
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { buildMSPDI, readMSPDI } from '../scripts/mspdi.js';
import { mergeMSPDI } from '../scripts/merge.js';

const execution = { id: '10', project: 1, name: '离线性能验证', begin: '2026-12-01', end: '2026-12-31' };

// 原版 747626f scripts/sync.js 的 resourceOfTask，逐任务查找分配和资源。
function scanResources(project) {
  return project.tasks.map(({ uid }) => {
    const a = project.assignments.find(x => x.taskUid === uid);
    return a ? project.resources.find(r => r.uid === a.resourceUid)?.name || '' : '';
  });
}

// 与 readMSPDI 相同的两级索引。此处只衡量查找，不含解析或重复条目校验。
function indexResources(project) {
  const names = new Map(project.resources.map(r => [r.uid, r.name]));
  const byTask = new Map(project.assignments.map(a => [a.taskUid, names.get(a.resourceUid)]));
  return project.tasks.map(t => byTask.get(t.uid) || '');
}

function timed(operation) {
  const start = performance.now();
  const value = operation();
  return [value, performance.now() - start];
}

function median(values) {
  const n = values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return Number(n.toFixed(3));
}

function run(count) {
  const users = Array.from({ length: 50 }, (_, i) => ({ account: 'sample-' + i, realname: '虚拟资源' + i }));
  const tasks = Array.from({ length: count }, (_, i) => ({
    id: String(i + 1), name: '模拟任务 ' + i, parent: 0, assignedTo: users[i % users.length].account,
    estStarted: '2026-12-01', deadline: '2026-12-03', estimate: 24, left: 24, consumed: 0, progress: 0,
  }));
  const updates = tasks.filter((_, i) => i % 10 === 0)
    .map(({ id }) => ({ id, fields: { deadline: '2026-12-04' } }));
  const [{ xml, validation }, build] = timed(() => buildMSPDI({ tasks, users, execution, syncId: 'benchmark-a' }));
  assert.equal(validation.ok, true);
  const [parsed, read] = timed(() => readMSPDI(xml));
  assert.equal(parsed.tasks.length, count);
  const [merged, merge] = timed(() => mergeMSPDI(xml, { updates, users, execution, syncId: 'benchmark-b' }));
  const [checked, check] = timed(() => readMSPDI(merged));
  assert.equal(checked.tasks.length, count);
  assert.equal(checked.validation.ok, true);
  assert.equal(checked.syncId, 'benchmark-b');
  assert.equal(checked.tasks.filter(t => t.finish === '2026-12-04').length, updates.length);
  const expected = tasks.map(t => t.assignedTo);
  assert.deepEqual(checked.tasks.map(t => t.assignedTo), expected);
  const scan = [], index = [];
  for (let i = 0; i < 9; i++) {
    for (const fn of i % 2 ? [scanResources, indexResources] : [indexResources, scanResources]) {
      const [result, elapsed] = timed(() => fn(parsed.project));
      assert.deepEqual(result, expected);
      if (i >= 2) (fn === scanResources ? scan : index).push(elapsed);
    }
  }
  return { count, bytes: Buffer.byteLength(xml), build, read, merge, check, scan: median(scan), index: median(index) };
}

console.log(`Node ${process.version}，${process.platform} ${process.arch}。仅离线合成数据，50 个资源、每 10 条更新一项截止日期。`);
console.log('单位 ms。XML 各阶段取 3 次中位数。资源查找每轮预热 2 次、交替测 7 次，中位数再取 3 轮中位数。');
console.log('扫描与索引仅比较资源查找，均校验全量结果。不可将局部差异解释为整体同步提速。');
run(30);
for (const count of [100, 1000, 5000, 10000]) {
  const rounds = Array.from({ length: 3 }, () => run(count));
  const results = { count, bytes: rounds[0].bytes };
  for (const field of ['build', 'read', 'merge', 'check', 'scan', 'index']) {
    results[field + 'Ms'] = median(rounds.map(row => row[field]));
  }
  console.log(JSON.stringify(results));
}
