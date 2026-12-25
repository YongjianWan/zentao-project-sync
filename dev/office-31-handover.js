/** 真实 Windows Project + 隔离站点。只接受本脚本现场生成的空模板和虚构任务。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as office from '../scripts/office.js';
import { ROOT } from '../scripts/config.js';
import { launch } from './fixture31-workspace.js';

if (process.platform !== 'win32' || process.argv.length !== 2) throw Error('仅允许 Windows 本机无参数验证');
const clean = [];
// 本机模拟站点与测试端共用事件循环，等待 Project 时仍须处理连接的正常关闭。
const run = promisify(execFile);
await office.assertReady();
try {
  const x = await launch({ after: fn => clean.push(fn) }, true, office);
  const file = path.join(x.root, 'QA-H.mpp');
  x.nextFile = file;
  await x.ok('plan/create', { confirm: true });
  await office.assertReady();
  const source = fs.readFileSync(path.join(ROOT, 'dev/office-31-switch.ps1'), 'utf8');
  await run(
    path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-Command',source],
    { cwd: ROOT, windowsHide: true, timeout: 120000,
      env: { ...process.env, HEXU_SWITCH_QA: x.root, HEXU_TEST_HANDOVER: '1' } }
  );
  x.candidate = file;
  await x.ok('file', { discover: true });
  const { draft } = await x.ok('project/preview');
  assert.ok(draft.canApply, draft.issues.join(' '));
  const { result } = await x.ok('project/commit', { confirm: true, token: draft.token });
  const ids = result.rows.map(r => r.id);
  assert.equal(ids.length, 5);
  const [prior, transfer, direct, vendor] = ids.map(id => x.tasks.find(t => t.id === id));
  const writes = x.writes.length;
  const start = '2027-08-18 08:00:00', end = '2027-08-19 10:00:00';
  const active = { status: 'doing', consumed: '8', left: '2', realStarted: start, progress: '80' };
  const done = { ...active, status: 'done', consumed: '10', left: '0', finishedBy: 'xu',
    finishedDate: end, assignedTo: 'pm', progress: '100' };
  x.siteApi.listTaskEfforts = async id => {
    const t = x.tasks.find(row => row.id === id);
    return [
      { id: '1', account: 'chen', date: start.slice(0,10), consumed: t === vendor ? 1 : 8,
        left: t === vendor ? 1 : 2, work: '模拟' },
      ...(t.status === 'done' ? [{ id: '2', account: 'xu', date: end.slice(0,10),
        consumed: 2, left: 0, work: '模拟' }] : []),
    ];
  };
  async function apply(count) {
    let { preview } = await x.ok('preview');
    const owners = preview.items.filter(i => i.field === 'owner' && i.code);
    assert.equal(owners.length, count);
    if (count) {
      const choices = Object.fromEntries(owners.map(i => [i.code, 'zentao']));
      preview = (await x.ok('preview', { choices })).preview;
    }
    assert.ok(preview.canApply, JSON.stringify(preview.items));
    if (count) {
      assert.equal(preview.effortReviews.filter(e => e.state === 'ready').length, 3, JSON.stringify(preview.effortReviews));
      assert.equal(preview.effortReviews.find(e => e.id === vendor.id).state, 'protected');
    }
    await x.ok('commit', { token: preview.token, confirm: true });
    // 新进程读取磁盘，排除同进程内存缓存。
    const { stdout } = await run(process.execPath, ['--input-type=module','-e',
      "import {readPlan} from './scripts/office.js'; console.log(JSON.stringify(await readPlan(process.argv[1])))", file],
    { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 270000 });
    const reopened = JSON.parse(stdout);
    assert.deepEqual(reopened.rows.map(r => r.id), ids);
    assert.deepEqual(reopened.rows[4].predecessors, [3,4]);
    assert.equal(reopened.rows[4].nativeStart, result.rows[4].nativeStart);
    for (const r of reopened.rows) {
      assert.equal(r.baselineFinish, result.rows[r.uid-1].baselineFinish);
      assert.equal(r.baselineWork, result.rows[r.uid-1].baselineWork);
    }
    return reopened;
  }
  function verify(data, finished) {
    const accounts = new Map(data.resources.map(r => [r.uid,r.account]));
    for (const row of data.rows.slice(0,3)) {
      const completed = finished || row.id === direct.id;
      assert.equal(row.ownerText, 'xu');
      assert.deepEqual(row.nativeResources.map(r => [accounts.get(r.uid),r.actual,r.remaining]).sort(),
        [['chen',8,0], ['xu',completed ? 2 : 0,completed ? 0 : 2]]);
      assert.equal(row.percent, completed ? 100 : 80);
      assert.equal(row.actualFinish, completed ? end : '');
    }
    const v = data.rows[3];
    assert.deepEqual([v.vendorHours,v.vendorProgress,v.durationHours,v.actual,v.resourceAccount,v.consumed],
      [24,30,24,0,'chen',1]);
    assert.equal(v.nativeFinish, result.rows[3].nativeFinish);
  }
  Object.assign(prior, active);
  assert.equal((await apply(0)).rows[0].actual, 8);
  console.log('PASS existing 8h');
  prior.assignedTo = 'xu';
  Object.assign(transfer, active, { assignedTo: 'xu' });
  Object.assign(direct, done);
  Object.assign(vendor, active, { consumed:'1', left:'1', progress:'50', assignedTo:'xu' });
  verify(await apply(4), false);
  console.log('PASS previous, unsynced, finished, vendor and dependent dates');
  Object.assign(prior, done);
  Object.assign(transfer, done);
  verify(await apply(0), true);
  const before = fs.readFileSync(file);
  const { preview } = await x.ok('preview');
  assert.equal(preview.canApply, false);
  assert.equal(preview.counts.push + preview.counts.pull + preview.counts.conflict, 0);
  assert.equal(x.writes.length, writes);
  assert.ok(before.equals(fs.readFileSync(file)));
  console.log('PASS three routes at 100%, unchanged on repeat, no extra remote writes');
} finally {
  for (const fn of clean.reverse()) await fn();
}
