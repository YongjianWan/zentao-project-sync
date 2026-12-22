/** 本地隔离联调。实际 Project 读写和合序服务，模拟禅道和原生文件选择。 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as bridge from '../scripts/office.js';
import { ROOT } from '../scripts/config.js';
import { launch } from './fixture31-workspace.js';

if (process.platform !== 'win32' || process.argv.length !== 2) throw Error('仅限 Windows 本机无参数验证');
const clean = [];
await bridge.assertReady();
try {
  const x = await launch({ after: cb => clean.push(cb) }, true, bridge);
  const files = ['A','B','C'].map(key => path.join(x.root, 'QA-' + key + '.mpp'));
  for (const file of files) {
    x.nextFile = file;
    const setup = await x.ok('plan/create', {confirm:true});
    assert.ok(setup.opened && setup.directoryCount === 5);
  }
  console.log('PASS 3 independent native Project templates');
  const script = fs.readFileSync(path.join(ROOT,'dev/office-31-switch.ps1'),'utf8');
  const binary = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  execFileSync(binary, ['-NoLogo','-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-Command',script], {
    cwd: ROOT, windowsHide: true, timeout: 90000, stdio: 'inherit',
    env: {...process.env, TEMP:path.dirname(x.root),TMP:path.dirname(x.root),HEXU_SWITCH_QA:x.root},
  });
  for (let n = 0; n < 20; n++) {
    try { await bridge.assertReady(); break; }
    catch (e) { if (n === 19) throw e; await delay(200); }
  }
  const cases = [];
  for (const file of files) {
    x.candidate = file;
    await x.ok('file', {discover:true});
    const {draft} = await x.ok('project/preview');
    assert.ok(draft.canApply, draft.issues.join(' '));
    const post = await x.ok('project/commit', {confirm:true,token:draft.token});
    assert.equal(post.result.created,1);
    const saved = {id:post.project.id, row:post.result.rows[0], file, bytes:fs.readFileSync(file)};
    cases.push(saved);
    console.log('PASS isolated publish', path.basename(file), saved.id, saved.row.id);
  }
  const writes = x.writes.length;
  for (const i of [0,1,2,0]) {
    const target = cases[i];
    const view = await x.ok('select', {projectId:target.id});
    assert.equal(view.filePath,target.file);
    assert.equal(view.projects.filter(p=>p.localPlan.state==='linked').length,3);
    const {rows} = await x.ok('inspect');
    assert.equal(rows[0].id,target.row.id);
    assert.equal(rows[0].name, 'Verify ' + 'ABC'[i]);
    const {preview} = await x.ok('preview');
    assert.ok(!preview.canApply && !preview.counts.create && !preview.counts.push && !preview.counts.issue);
    console.log('PASS reopened and verified',path.basename(target.file),rows[0].id);
  }
  x.candidate = files[1];
  assert.equal((await x.call('file')).http,409);
  assert.equal((await x.ok('state')).filePath,files[0]);
  assert.equal(x.writes.length,writes);
  for (const c of cases) assert.ok(fs.readFileSync(c.file).equals(c.bytes));
  console.log('PASS 3 real MPP files, 4 switches, rejected wrong file, zero extra writes');
} finally {
  for (const fn of clean.reverse()) await fn();
}
