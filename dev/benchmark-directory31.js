/**
 * node dev/benchmark-directory31.js [受信任的基线源码根目录]
 * 同一进程、同一个模拟 Office 与目录，测试 makePlan 的完整调用。
 * 每次新建隔离目录，均从无缓存开始，包含模板落盘、目录创建和模拟 MPP 写入。
 * 不测网络和 Microsoft Project COM，不能据此推断现场端到端速度或故障率。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { makePlan } from '../scripts/project-start.js';
import { fixture } from './fixture31.js';

const sources = [['current', makePlan]];
if (process.argv[2]) {
  const base = pathToFileURL(path.resolve(process.argv[2], 'scripts/project-start.js'));
  sources.unshift(['base', (await import(base.href)).makePlan]);
}
const template = fs.readFileSync(new URL('../templates/标准项目计划.mpp', import.meta.url));

async function measure(fn, users, wrongLast = false) {
  const clean = [];
  const ctx = fixture({ after: action => clean.push(action) });
  ctx.users = users;
  const target = path.join(ctx.root, '目录验证.mpp');
  if (wrongLast) {
    const prepare = ctx.office.prepareTemplate;
    ctx.office.prepareTemplate = async (...args) => {
      const plan = await prepare(...args);
      plan.resources.at(-1).account = 'unexpected';
      return plan;
    };
  }
  try {
    if (wrongLast) {
      await assert.rejects(fn(ctx, template, target), /资源目录未能完整核实/);
      return;
    }
    const start = performance.now();
    const result = await fn(ctx, template, target);
    const ms = performance.now() - start;
    assert.equal(result.directoryCount, users.length);
    const plan = await ctx.office.readPlan(target);
    assert.equal(plan.resources.length, users.length);
    assert.deepEqual(plan.resources.map(r => r.account), users.map(u => u.account));
    assert.deepEqual(ctx.writes, []);
    return { ms, digest: createHash('sha256').update(fs.readFileSync(target)).digest('hex') };
  } finally {
    for (const finish of clean.reverse()) await finish();
  }
}

console.log(JSON.stringify({ node: process.version, platform: process.platform, warmup: 1, runs: 7,
  scope: 'makePlan with simulated Office, cold file cache, no network or COM' }));
for (const count of [500, 10000, 20000]) {
  const users = Array.from({length:count}, (_, i) => ({
    account: 'member' + String(i).padStart(6, '0'),
    realname: '同名员工' + (i % 37),
  }));
  const times = Object.fromEntries(sources.map(([name]) => [name, []]));
  let digest;
  for (let round = 0; round <= 7; round++) {
    for (const [name, fn] of round % 2 ? [...sources].reverse() : sources) {
      const result = await measure(fn, users);
      digest ??= result.digest;
      assert.equal(result.digest, digest);
      if (round) times[name].push(result.ms);
    }
  }
  for (const [,fn] of sources) await measure(fn, users, true);
  const medianMs = Object.fromEntries(Object.entries(times).map(([k,v]) =>
    [k, Number(v.sort((a,b) => a - b)[3].toFixed(3))]));
  console.log(JSON.stringify({ count, medianMs,
    ...(medianMs.base && { speedup: Number((medianMs.base / medianMs.current).toFixed(2)) }),
    digest, rejectedLastMismatch: true }));
}
