/** 从真实本机服务驱动 Chromium。文件、禅道、人员均为隔离合成数据。 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ROOT } from '../scripts/config.js';
import { launch, publishFixture } from './fixture31-workspace.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const output = path.join(ROOT, 'dist/hexu-review');
fs.mkdirSync(output, {recursive:true});
const dest = fs.mkdtempSync(path.join(output, 'navigation-'));
console.log('QA', dest);
const clean = [], errors = [];
const browser = await chromium.launch({executablePath:process.env.WEB_TEST_BROWSER,headless:true});
const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
page.setDefaultTimeout(5500);
page.on('pageerror', e=>errors.push(e.message));
const q = s => page.locator(s).first();
const click = s => q(s).click();
const ready = async s => {
  await q(s).waitFor({state:'visible'});
  await q('#working').waitFor({state:'hidden'});
  await page.evaluate(()=>document.fonts.ready);
};
const tap = a => click(`[data-act="${a}"]:visible`);
const snap = async name => {
  await page.mouse.move(0,0);
  await page.screenshot({path:path.join(dest, name + '.png')});
};
const checkLayout = async where => {
  const result = await page.evaluate(()=>{
    const controls = [...document.querySelectorAll('.appbar button,.directory button,.directory input,.dashboard .rowtools button,.quick-project')];
    const bad = controls.filter(el=>{
      const b = el.getBoundingClientRect();
      return b.width && (b.left < -1 || b.right > innerWidth+1);
    });
    return {overflow:document.documentElement.scrollWidth-innerWidth, controls:bad.map(el=>el.dataset.act||el.id),
      emptyIcons:document.querySelectorAll('svg.icon:empty').length};
  });
  assert.deepEqual(result,{overflow:0,controls:[],emptyIcons:0},where + JSON.stringify(result));
};
try {
  const x=await launch({after: cb=>clean.push(cb)},true);
  const names = ['A · 星港服务平台','B · 智慧园区一期','C · 工单协同'];
  const saved=[];
  for (const name of names) saved.push(await publishFixture(x,name));
  x.projects[0].status = x.projects[1].status = 'doing';
  x.projects[2].status = 'wait';
  const begin='2027-08-18',end='2027-11-12';
  x.projects.push({id:'70',name:'园区设备巡检',status:'doing',begin,end},
    {id:'71',name:'新港智能调度系统',status:'wait',begin,end},
    {id:'72',name:'审批服务迁移',status:'suspended',begin,end},
    {id:'73',name:'服务台归档',status:'closed',begin,end});
  await x.ok('select',{projectId:'31'});
  const before=x.writes.length;
  const row = id => `.directory-row[data-id="${id}"]`;
  const quick = id => `.quick-project[data-id="${id}"]`;
  async function current(i) {
    await ready('.dashboard .side.from');
    await page.locator('.side.from').filter({hasText: names[i]+'.mpp'}).waitFor();
    assert.ok((await q('.side.to').innerText()).includes(names[i]));
    assert.ok((await q('#timeline').innerText()).includes(names[i]));
    assert.ok(await q('.side.from .side-link').isVisible());
    assert.equal(await q('.quick-project.selected').getAttribute('data-id'),saved[i].id);
  }
  await page.goto(x.studio.url);
  await current(0);
  await click('.appbar [data-act=directory]');
  await ready('.directory');
  assert.equal(await page.locator('.directory-row').count(),7);
  assert.equal(await page.locator('.group-title').count(),4);
  await snap('01-project-list');
  await tap('toggle-all');
  assert.equal(await page.locator('.directory-row:visible').count(),0);
  await tap('toggle-all');
  assert.equal(await page.locator('.directory-row:visible').count(),7);
  await click('[data-filter=linked]');
  assert.equal(await page.locator('.directory-row:visible').count(),3);
  await click('[data-key=wait]');
  assert.equal(await page.locator('.directory-row:visible').count(),2);
  await click(row('32'));
  await current(1);
  await snap('02-project-detail');
  await tap('nav-back');
  await ready('.directory');
  assert.equal(await page.locator('.directory-row:visible').count(),2);
  assert.equal(await page.locator('.directory-row:focus').getAttribute('data-id'),'32');
  await q('#directory-search').fill('协同.mpp');
  assert.equal(await page.locator('.directory-row:visible').count(),1);
  await click(row('33')); await current(2);
  await page.keyboard.press('Alt+ArrowLeft'); await ready('.directory');
  assert.equal(await q('#directory-search').inputValue(),'协同.mpp');
  await q('#directory-search').fill('无此项目'); await ready('#directory-rows .empty');
  await q('#directory-search').fill(''); await click('[data-filter=all]');
  await tap('sidebar'); assert.ok(!(await q('#quick-search').isVisible()));
  await tap('sidebar');
  await q('#quick-search').fill('#31'); await click(quick('31')); await current(0);
  await click(quick('32')); await current(1);
  await click(quick('33')); await current(2);
  await tap('check'); await ready('.review');
  await tap('nav-back'); await current(2);
  await click('.side.to'); await ready('#dialog[open]');
  await click('#dialog [data-act=directory]'); await ready('.directory');
  await click(row('31')); await current(0);
  x.candidate=saved[1].file;
  await click('.side.from'); await ready('#dialog[open]');
  assert.ok((await q('#dialog').innerText()).includes('其他项目'));
  await tap('close'); await current(0);
  x.cancel=true; await click('.side.from'); await ready('.dashboard'); x.cancel=false;
  await click('.rail [data-act=nav-start]'); await ready('.plan-start');
  await snap('03-workbench');
  await q('#project-search').fill('70');
  await tap('choose-project'); await ready('.onboard'); await tap('nav-back');
  await ready('.plan-start');assert.equal(await q('#project-search').inputValue(),'70');
  await click('.rail [data-act=directory]');
  for(let k=0;k<39;k++) x.projects.push({id:String(200+k),name:'联合交付计划第'+(k+1)+'期',status:'doing',begin,end});
  x.projects[3].name='一二三四五六七八九十'.repeat(8)+' <b>名称</b>';
  await tap('refresh-list'); await ready(row('238'));
  await q('#directory-search').fill('交付计划');
  const target=q(row('226'));
  await target.evaluate(el=>el.scrollIntoView({block:'center'}));
  const y=(await target.boundingBox()).y;
  await target.click(); await ready('.onboard');
  await tap('nav-back');await ready('.directory');
  assert.ok(Math.abs((await target.boundingBox()).y-y)<3);
  assert.equal(await q('#directory-search').inputValue(),'交付计划');
  await q('#directory-search').fill('');
  await page.evaluate(()=>window.scrollTo(0,0));
  for(const width of [1440,1280,1080,881,768,570,390,320]){
    await page.setViewportSize({width,height:width===570?440:860});
    await checkLayout('列表 '+width);
    await click(row('31')); await current(0);
    await checkLayout('详情 '+width);
    if(width===390) {
      await tap('sidebar'); await ready('#quick-search');
      await click(quick('32')); await current(1);
      await click('.project-path [data-act=directory]');
    } else await tap('nav-back');
    await ready('.directory');
    await page.evaluate(()=>window.scrollTo(0,0));
  }
  await page.setViewportSize({width:1440,height:900});
  await click(row('70')); await ready('.onboard'); await checkLayout('长名称项目');
  x.candidate=x.file;
  await click('.side.from');
  await ready('.dashboard [data-act=open]');
  await click(quick('32'));
  await ready('#dialog [data-act=confirm-switch]');
  await page.keyboard.press('Alt+ArrowLeft');
  await ready('#dialog [data-act=confirm-switch]');
  await click('#dialog [data-act=close]');
  assert.equal(await q('.quick-project.selected').getAttribute('data-id'),'70');
  await click(quick('32'));
  await click('#dialog [data-act=confirm-switch]'); await current(1);
  const [lost] = x.projects.splice(0,1);
  await click(quick('31'));
  await ready('#dialog[open]');
  assert.ok((await q('#dialog').innerText()).includes('无法访问'));
  await click('#dialog [data-act=close]');
  await current(1);
  x.projects.unshift(lost);
  await click('.project-path [data-act=nav-start]'); await ready('.plan-start');
  await tap('home'); await current(1);
  await tap('nav-back'); await ready('.plan-start');
  await tap('all-projects'); await ready('.directory');
  await tap('more');
  await click('#dialog [data-act=logout]'); await ready('#signin');
  assert.equal(await page.locator('.quick-project,.directory-row').count(),0);
  assert.deepEqual(errors,[]);
  assert.equal(x.writes.length,before);
  console.log('PASS grouped list, collapse/expand, quick switch, A/B/C plan and tasks, breadcrumbs, keyboard, return position, 8 widths, no publish on switch');
} catch (e) {
  await snap('failed').catch(()=>{});
  console.error(e.stack.replace(/[0-9a-f]{64}/g,'[hidden]').slice(0,1000));process.exitCode=1;
} finally {
  await browser.close();
  for(const cb of clean.reverse()) await cb();
}
