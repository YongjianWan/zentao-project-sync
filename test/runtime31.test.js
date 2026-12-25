import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectFolder } from '../scripts/project-start.js';
import { launch, publishFixture } from '../dev/fixture31-workspace.js';
import { readEfforts, verifyEfforts } from '../scripts/effort-allocation.js';
import { reconcileSchedule } from '../scripts/schedule.js';

test('读取故障有中文提示，不把未分类系统异常和完整磁盘路径显示到页面', async t => {
  const x = await launch(t);
  await x.ok('plan/create',{ confirm:true });
  for (const error of [
    Object.assign(Error('磁盘读取异常 D:/example/private.mpp'),{ code:'EIO' }),
    Error('无法读取 C:\\example\\private.mpp'),
    TypeError('内部异常 example'),
  ]) {
    x.office.readPlan = async () => { throw error; };
    const result = await x.call('file',{discover:true});
    assert.equal(result.ok,false);
    assert.match(result.error,/重新检查/);
    assert.doesNotMatch(result.error,/example|private|EIO/);
  }
  assert.equal(x.writes.length,0);
});

test('恢复成功直接显示原文件的备份地址，未增加额外的站点写入', async t => {
  const x = await launch(t);
  const { file, bytes } = await publishFixture(x, '备份核对');
  const rows=(await x.office.readPlan(file)).rows;
  rows[0].notes='现场编辑样本';
  x.fill(rows,file);
  const before=fs.readFileSync(file);
  const writes=x.writes.length;
  const { restoreId }=await x.ok('state');
  const state=await x.ok('restore',{confirm:true,restoreId});
  assert.deepEqual(fs.readFileSync(state.restoreBackup),before);
  assert.deepEqual(fs.readFileSync(file),bytes);
  assert.equal(x.writes.length,writes);
});

test('单个项目的版本索引损坏不影响登录及核对其他已有项目', async t => {
  const x = await launch(t);
  const good = await publishFixture(x, '正常计划');
  const bad = await publishFixture(x, '计划索引异常');
  const writes = x.writes.length;
  const dir = projectFolder(path.join(x.root,'cache'),x.site,bad.id);
  fs.writeFileSync(path.join(dir,'active-v3.json'), 'bad');
  const state = await x.ok('state');
  assert.equal(state.available,false);
  assert.equal(state.project.localPlan.state,'unknown');
  assert.ok(!state.restoreId);
  await x.ok('logout');
  const loggedIn = await x.login();
  assert.equal(loggedIn.projects.find(p=>p.id===bad.id).localPlan.state,'unknown');
  assert.equal((await x.call('select',{projectId:bad.id})).http,409);
  x.candidate=good.file;
  assert.equal((await x.ok('file',{discover:true})).project.id,good.id);
  assert.equal((await x.ok('preview')).preview.counts.same,1);
  assert.equal(x.writes.length,writes);
});

test('报工核对按批读取，不乱序，不重复读取同一编号，登录失效停止下一批', async () => {
  const ids=Array.from({length:12},(_,i)=>String(i+1));
  const called=[];
  let active=0, max=0, fail=false;
  const ctx={team:{async listTaskEfforts(id){
    called.push(id);
    active++; max=Math.max(max,active);
    try {
      await new Promise(resolve=>setImmediate(resolve));
      if (fail && id==='2') throw Object.assign(new Error('登录失效'),{http:401});
      return [{id,account:'a',date:'2027-01-01',consumed:1,left:0}];
    } finally { active--; }
  }}};
  const read=await readEfforts(ctx,[...ids,'1']);
  assert.deepEqual([...read.keys()],ids);
  assert.deepEqual(called,ids);
  assert.equal(max,4);
  const evidence=Object.fromEntries([...read].map(([id,row])=>[id,row.digest]));
  await verifyEfforts(ctx,evidence);
  assert.equal(called.length,24);
  fail=true;called.length=0;
  await assert.rejects(readEfforts(ctx,ids),e=>e.http===401);
  assert.deepEqual(called,ids.slice(0,4));
  assert.equal(active,0);
});

test('批量改期不丢相同任务的改名，保留其它任务和原有排序', () => {
  const tasks=Array.from({length:40},(_,i)=>({uid:i+1,id:String(i+1),name:'明细'+i,start:'2027-01-04',finish:'2027-01-05'}));
  const current=tasks.map(r=>({...r,execution:'2',status:'wait',estStarted:r.start,deadline:r.finish}));
  const ctx={protocol:31,executions:[{id:'2',status:'doing'}]};
  const base={stamp:'fixed',bindings:Object.fromEntries(current.map(remote=>[remote.id,{remote}]))};
  const projection={output:{rows:tasks.map(r=>r.uid%2?r:{...r,finish:'2027-01-06'})}};
  const plan=()=>({updates:[],creates:[],additions:[],
    pushes:[{id:'2',uid:2,body:{name:'新标题',deadline:'2027-01-08'}},{id:'4',uid:4,body:{deadline:'2027-01-07'}}],
    items:[...tasks.filter(r=>![2,4].includes(r.uid)).map(r=>({...r,kind:'same'})),
      {kind:'push',field:'name',id:'2',uid:2},{kind:'push',field:'finish',id:'2',uid:2},
      {kind:'push',field:'finish',id:'4',uid:4}]});
  const draft=plan();
  reconcileSchedule(ctx,tasks,base,current,draft,projection);
  const approved=plan();
  reconcileSchedule({...ctx,choices:{[draft.schedule.code]:'project'}},tasks,base,current,approved,projection);
  assert.equal(approved.pushes.length,20);
  assert.deepEqual(approved.pushes.map(p=>p.uid),tasks.filter(r=>!(r.uid%2)).map(r=>r.uid));
  assert.equal(approved.pushes[0].body.name,'新标题');
  assert.ok(approved.pushes.every(p=>p.body.deadline==='2027-01-06'));
  assert.equal(approved.items.filter(i=>i.kind==='same').length,20);
  assert.ok(!approved.items.some(i=>i.field==='finish'));
});
