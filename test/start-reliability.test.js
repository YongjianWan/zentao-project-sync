/** 临时 MPP 替身与回环模拟站点，不接触业务主计划。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, publishFixture } from '../dev/fixture31-workspace.js';
import { fixture, sampleRow } from '../dev/fixture31.js';
import { makePlan, provisionState } from '../scripts/project-start.js';
import { sha } from '../scripts/storage.js';

function journalFile(x) {
  const folder = path.join(x.root, 'cache', 'new-projects', sha(x.site));
  const entries = fs.readdirSync(folder).filter(name => name.endsWith('.json'));
  assert.equal(entries.length, 1);
  return path.join(folder, entries[0]);
}
const record = file => JSON.parse(fs.readFileSync(file, 'utf8')).data;

test('新模板复用原路径时按任务重新识别，旧项目严禁恢复覆盖，移走的旧原件可以继续同步', async t => {
  const x = await launch(t, true);
  const a = await publishFixture(x, '复用文件名');
  const first = journalFile(x);
  const run = record(first).run;
  const before = (await x.ok('state')).restoreId;
  assert.ok(before);
  const moved = path.join(x.root, '原计划.mpp');
  fs.renameSync(a.file, moved);
  x.nextFile = a.file;
  await x.ok('plan/create', { confirm:true });
  x.fill([sampleRow(1, {name:'另一份计划的工作', owner:'pm'})], a.file);
  const bytes = fs.readFileSync(a.file);
  x.candidate = a.file;
  const found = await x.ok('file', {discover:true});
  assert.equal(found.selectedPlan.kind, 'new');
  assert.ok(!found.project && !found.restoreId);
  const duplicate = await x.ok('project/preview');
  assert.equal(duplicate.draft.canApply, false);
  assert.match(duplicate.draft.issues.join(' '), /同名/);
  const next = await x.ok('project/preview', { name:'单独建项' });
  assert.ok(next.draft.canApply, JSON.stringify(next.draft.issues));
  assert.equal(record(first).run, run);
  assert.equal(x.projects.length,1);
  assert.ok(bytes.equals(fs.readFileSync(a.file)));
  const result = await x.ok('project/commit', { confirm:true, token:next.draft.token });
  assert.notEqual(result.project.id, a.id);
  assert.equal(result.result.created, 1);
  assert.equal(x.projects.length,2);
  assert.equal(x.tasks.length,2);
  const archive = path.join(path.dirname(first), 'history');
  assert.equal(record(path.join(archive, fs.readdirSync(archive)[0])).run,run);
  const current = fs.readFileSync(a.file);
  const select = await x.ok('select', { projectId:a.id });
  assert.equal(select.available, false);
  assert.equal(select.project.localPlan.state, 'missing');
  assert.ok(!select.restoreId);
  assert.equal((await x.call('restore',{ restoreId:before, confirm:true })).http,409);
  assert.equal((await x.call('file')).http,409);
  assert.ok(current.equals(fs.readFileSync(a.file)));
  x.candidate=moved;
  const original = await x.ok('file',{discover:true});
  assert.equal(original.project.id,a.id);
  assert.equal(original.filePath,moved);
  const old = await x.ok('preview');
  assert.equal(old.preview.canApply,false);
  assert.equal(old.preview.counts.same,1);
  assert.equal(x.projects.length,2);
  assert.deepEqual(fs.readFileSync(moved),a.bytes);
  assert.deepEqual(fs.readFileSync(a.file),current);
});

test('同路径正常修改保留身份，清空编号或还原首发前副本均不建第二份项目', async t => {
  const x=await launch(t);
  await x.ok('plan/create',{confirm:true});
  const source=[sampleRow(1,{name:'原始明细'})];
  x.fill(source);
  const initial=fs.readFileSync(x.selected);
  const {draft}=await x.ok('project/preview');
  const result=await x.ok('project/commit',{confirm:true,token:draft.token});
  const rows=(await x.office.readPlan(x.selected)).rows;
  rows[0].notes='修改备注';
  x.fill(rows);
  assert.equal((await x.ok('file',{discover:true})).project.id,result.project.id);
  const writes=x.writes.length;
  const original=fs.readFileSync(x.selected);
  const token=(await x.ok('state')).restoreId;
  x.fill([sampleRow(1,{name:'不同任务',owner:'pm'})]);
  assert.equal((await x.call('restore',{confirm:true,restoreId:token})).http,409);
  assert.equal((await x.call('inspect')).http,409);
  fs.writeFileSync(x.selected,original);
  const unbound={...rows[0],name:'改名并抹去标记',id:'',key:'',stamp:''};
  x.fill([unbound]);
  const blocked=await x.ok('file',{discover:true});
  assert.equal(blocked.selectedPlan.kind,'blocked');
  assert.ok(!blocked.project);
  fs.writeFileSync(x.selected,initial);
  assert.equal((await x.ok('file',{discover:true})).selectedPlan.kind,'blocked');
  assert.equal(x.writes.length,writes);
});

test('新文件只改备注时仍可找回移走的原件，提交前复核占位文件是否又发生变化', async t => {
  const x = await launch(t);
  const a = await publishFixture(x, '旧项目');
  const moved = path.join(x.root, '旧项目已移走.mpp');
  fs.renameSync(a.file, moved);
  x.nextFile = a.file;
  await x.ok('plan/create', {confirm:true});
  x.fill([sampleRow(1, {name:'新项目任务', owner:'pm'})], a.file);
  const { draft } = await x.ok('project/preview', {name:'新项目'});
  const b = await x.ok('project/commit', {confirm:true, token:draft.token});
  const newer = (await x.office.readPlan(a.file)).rows;
  newer[0].notes = '只改备注';
  x.fill(newer, a.file);
  const unchanged = await x.ok('preview');
  assert.equal(unchanged.preview.counts.same, 1);
  assert.equal(unchanged.preview.canApply, false);
  x.candidate = moved;
  assert.equal((await x.ok('file',{discover:true})).project.id, a.id);
  assert.equal((await x.ok('preview')).preview.counts.same, 1);
  await x.ok('select', {projectId:b.project.id});
  await x.ok('select', {projectId:a.id});
  assert.equal((await x.ok('file')).filePath, moved);
  const prior = (await x.office.readPlan(moved)).rows;
  prior[0].name = '原项目任务改名';
  x.fill(prior, moved);
  const { preview } = await x.ok('preview');
  assert.equal(preview.canApply, true);
  const writes = x.writes.length;
  newer[0].notes = '再次修改备注';
  x.fill(newer, a.file);
  const changed = await x.call('commit', {confirm:true, token:preview.token});
  assert.equal(changed.http, 409);
  assert.equal(x.writes.length, writes);
  assert.ok((await x.ok('preview')).preview.canApply);
  newer[0].key = '错误的绑定';
  x.fill(newer, a.file);
  const unsafe = await x.ok('file',{discover:true});
  assert.equal(unsafe.selectedPlan.kind, 'blocked');
  assert.equal(x.writes.length, writes);
});

test('损坏单个首发记录时拒绝打开或恢复，正常项目、登录和重新登录不受影响', async t => {
  const x = await launch(t);
  const a = await publishFixture(x,'损坏首发记录');
  const log = journalFile(x);
  const b = await publishFixture(x,'正常项目');
  const raw = fs.readFileSync(log);
  const destroy = () => fs.writeFileSync(log, '{');
  const writes = x.writes.length;
  destroy();
  const state = await x.ok('state');
  assert.equal(state.project.id, b.id);
  assert.equal(state.projects.find(p => p.id === a.id).localPlan.state, 'unknown');
  assert.equal((await x.call('select', {projectId:a.id})).http, 409);
  assert.equal((await x.ok('state')).project.id, b.id);
  assert.equal((await x.ok('select',{projectId:b.id})).project.id,b.id);
  await x.ok('logout');
  assert.equal((await x.login()).project.id,b.id);
  fs.writeFileSync(log,raw);
  const chosen = await x.ok('select',{projectId:a.id});
  destroy();
  const missing = await x.ok('state');
  assert.equal(missing.loggedIn,true);
  assert.equal(missing.project.localPlan.state,'unknown');
  assert.ok(!missing.available && !missing.restoreId);
  assert.equal((await x.call('open')).http,409);
  assert.equal((await x.call('restore',{confirm:true,restoreId:chosen.restoreId})).http,409);
  await x.ok('logout');
  const login = await x.login();
  assert.equal(login.loggedIn,true);
  assert.ok(!login.project);
  assert.equal((await x.ok('select',{projectId:b.id})).project.id,b.id);
  assert.equal(x.writes.length,writes);
});

test('保存首发完成标记中断时按真实提交返回，重查补记完成标志且绝不重发',async t=>{
  const x=await launch(t);
  await x.ok('plan/create',{confirm:true});
  x.fill([sampleRow(1,{owner:'pm'}),sampleRow(2,{owner:'pm'})]);
  const {draft}=await x.ok('project/preview');
  const rename=fs.renameSync;
  let dropped=false;
  const failure=t.mock.method(fs,'renameSync', function(from,to) {
    if (!dropped && to.includes(path.sep+'new-projects'+path.sep) && to.endsWith('.json') && record(from).complete) {
      dropped=true;
      throw Object.assign(new Error('模拟首发完成标记写盘失败'),{code:'ENOSPC'});
    }
    return rename(from,to);
  });
  const published=await x.ok('project/commit',{confirm:true,token:draft.token});
  failure.mock.restore();
  assert.ok(dropped);
  assert.equal(published.result.created,2);
  assert.ok(published.result.issues.some(i=>/无需再次发布/.test(i.reason)));
  const file=journalFile(x);
  assert.equal(record(file).complete,false);
  assert.ok(provisionState({root:path.join(x.root,'cache'),site:x.site,owner:x.owner,file:x.selected}).complete);
  const writes=x.writes.length;
  await x.ok('logout');
  const restored=await x.login();
  assert.equal(restored.project.id,published.project.id);
  assert.equal(record(file).complete,true);
  assert.equal(record(file).stamp,published.result.stamp);
  assert.equal((await x.ok('receipt')).receipt.created,2);
  assert.equal((await x.ok('preview')).preview.counts.same,2);
  assert.equal(x.writes.length,writes);
});

test('缓存截断、空白及同长度损坏均可自动重建，每次只生成选定的新文件',async t=>{
  const f=fixture(t);
  const template=Buffer.from('synthetic template content');
  const cache=path.join(f.root,'templates','standard-'+sha(template)+'.mpp');
  fs.mkdirSync(path.dirname(cache));
  const original=f.office.prepareTemplate;
  f.office.prepareTemplate=async (file,...args)=>{
    assert.equal(file,cache);
    assert.deepEqual(fs.readFileSync(file),template);
    return original(file,...args);
  };
  const before=fs.readFileSync(f.file);
  for (const bad of [Buffer.alloc(0),template.subarray(0,5),Buffer.alloc(template.length)]) {
    fs.writeFileSync(cache,bad);
    const target=path.join(f.root,'test-'+bad.length+'.mpp');
    await makePlan(f,template,target);
    assert.deepEqual(fs.readFileSync(cache),template);
    assert.equal((await f.office.readPlan(target)).rows.length,0);
    assert.deepEqual(fs.readFileSync(f.file),before);
  }
  assert.deepEqual(f.writes,[]);
});
