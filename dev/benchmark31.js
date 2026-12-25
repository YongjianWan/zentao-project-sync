/** 合成任务。计时包含索引构建，不包含输入构造、断言、网络或 Project COM。 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { reconcileSchedule } from '../scripts/schedule.js';
import { evaluate } from '../scripts/rules.js';
import { fieldEdits } from '../scripts/plan-fields.js';
import { previewTeam } from '../scripts/team-plan.js';
import { fixture, sampleRow } from './fixture31.js';

const begin = '2027-08-18', end = '2027-08-20', moved = '2027-08-23';
const execution = { id:'21', status:'doing', begin, end:'2027-09-30' };
const ctx = { executions:[execution], protocol:31 };
const checksum = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0,16);

// 一次热身、七轮独立调用，逐轮检查业务输出。输入各轮相同，变更清单每次重建。
async function bench(name, count, make, run, verify) {
  const samples = [];
  let digest;
  for (let attempt = 0; attempt < 8; attempt++) {
    const data = make();
    const start = performance.now();
    const value = await run(data);
    const elapsed = performance.now() - start;
    const actual = checksum(verify(value));
    if (attempt) {
      assert.equal(actual, digest);
      samples.push(elapsed);
    } else digest = actual;
  }
  samples.sort((a,b) => a-b);
  console.log(JSON.stringify({name,count,medianMs:+samples[3].toFixed(3),runsMs:samples.map(t=>+t.toFixed(3)),digest}));
}

async function batch(count) {
  const rows = Array.from({length:count}, (_, i) => sampleRow(i+1, { id:String(i+1), start:begin, finish:end }));
  const current = rows.map(({id}) => ({id, execution:'21', status:'wait', estStarted:begin, deadline:end}));
  const base = {stamp:'benchmark', bindings:Object.fromEntries(current.map(t => [t.id,{remote:t}]))};
  const projection = {input:'fixed',output:{ rows:rows.map(row => ({...row,finish:moved})) }};
  // 同一执行批量改派，100 名已在团队的同事。计入核对、去重与团队清单构建。
  const users=Array.from({length:100},(_,i)=>({account:'staff-'+i,realname:'成员'+i}));
  const known=users.map(u=>u.account);
  const context={users, projectId:'20', team:{
    listProjectMembers:async()=>known, listExecutionMembers:async()=>known,
  }};
  await bench('teamPreview',count,()=>({
    creates:[], pushes:current.map((t,i)=>({id:t.id,body:{assignedTo:known[i%known.length]}})),
    items:current.map(t=>({kind:'push',field:'owner',id:t.id,execution:t.execution})),
  }),async plan=>{ await previewTeam(context,plan);return plan.staffing; },staffing=>{
    assert.equal(staffing.added.length,0);
    assert.equal(staffing.members.length,known.length);
    return staffing;
  });
  const newPlan = () => ({
    updates:[], creates:[], pushes:[], additions:[], items:rows.map(({uid,id})=>({kind:'same',uid,id})),
  });
  const draft = newPlan();
  reconcileSchedule(ctx,rows,base,current,draft,projection);
  assert.equal(draft.schedule.changes.length,count);
  const approved = {...ctx,choices:{[draft.schedule.code]:'project'}};
  await bench('schedule',count,newPlan,plan=>{
    reconcileSchedule(approved,rows,base,current,plan,projection);
    return plan;
  },plan=>{
    assert.equal(plan.pushes.length,count);
    assert.equal(plan.items.length,count);
    assert.ok(plan.pushes.every((p,i)=>p.id===rows[i].id && p.body.deadline===moved && !p.body.estStarted));
    return plan;
  });
  // 整批资源与日期镜像分两次合入，确保同一行的字段不丢失。
  await bench('fieldEdits',count,()=>({}),plan=>{
    for (const r of rows) fieldEdits(plan,r.uid,{resourceAccount:r.owner});
    for (const r of rows) fieldEdits(plan,r.uid,{planFinish:moved});
    return plan.adjustments;
  },ads=>{
    assert.equal(ads.length,count);
    assert.ok(ads.every((e,i)=>e.uid===i+1 && e.fields.planFinish===moved && e.fields.resourceAccount==='chen'));
    return ads;
  });
  const fresh=rows.map(r=>({...r,id:''}));
  const inputs={...ctx,rows:fresh,users:[{account:'chen',realname:'甲'}],manager:'chen',site:'https://test.invalid'};
  await bench('rules',count,()=>inputs,evaluate,plan=>{
    assert.equal(plan.blocked,false);
    assert.equal(plan.creates.length,count);
    return plan;
  });
}

console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch}));
for (const n of [500,5000,10000]) await batch(n);
const cleanup=[];
try {
  const n=500;
  const f=fixture({after:fn=>cleanup.push(fn)},Array.from({length:n},(_,i)=>sampleRow(i+1)));
  await bench('firstPreview',n,()=>f,x=>x.preview(),p=>{
    assert.ok(p.draft.canApply);
    assert.equal(p.draft.counts.create,n);
    assert.equal(f.writes.length,0);
    return [p.draft.counts,p.draft.items,p.draft.members];
  });
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
