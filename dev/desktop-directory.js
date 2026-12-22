/** Non-interactive Office integration test. Only generated fictional resources and copies. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ROOT } from '../scripts/config.js';
import * as office from '../scripts/office.js';
import { makePlan } from '../scripts/project-start.js';

const base = path.join(ROOT,'dist/qa');
fs.mkdirSync(base,{recursive:true});
const root = fs.mkdtempSync(path.join(base, 'directory-'));
const source = path.join(ROOT,'templates/标准项目计划.mpp');
const template = fs.readFileSync(source);
const digest = data => createHash('sha256').update(data).digest('hex');
const target = path.join(root,'合序千人资源测试.mpp');
const users = Array.from({length:1147}, (_, i) => ({
  account:'demo' + String(i+1).padStart(4,'0'),
  realname:'模拟同事' + String(i % 650 + 1).padStart(4,'0'),
}));
const site = 'https://directory.invalid/zentao';
const ctx = { root, office, site, siteApi:{listInternalUsers:async()=>users}, ensure(){} };
await office.assertReady();
const timeline = [];
const start = performance.now();
const mark = message => timeline.push({message, ms: Math.round(performance.now()-start)});
const result = await makePlan(ctx,template,target,p=>mark(p.message));
mark('模板写入和资源回读完成');
assert.equal(result.directoryCount, users.length);
const plan = await office.readPlan(target);
mark('再次读取独立副本完成');
assert.equal(plan.rows.length,0);
assert.equal(plan.resources.length,users.length);
assert.equal(new Set(plan.resources.map(r=>r.account)).size,1147);
assert.ok(plan.resources.every(r=>r.managed && r.name.includes('(' + r.account + ')')));
assert.equal(digest(template),digest(fs.readFileSync(source)));
assert.ok(timeline.some(p=>p.message.includes('写入人员') && p.message.includes('1147 / 1147')));
assert.ok(timeline.some(p=>p.message.includes('回读人员') && p.message.includes('1147 / 1147')));
const report = {site:'synthetic', nativeProject: true, resourceCount:plan.resources.length, timeline};
fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(report,null,2));
console.log('PASS',JSON.stringify({...report, timeline:timeline.filter(p=>!p.message.includes('/') || /1147 \/|　0 \//.test(p.message))}));
