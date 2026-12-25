/**
 * 合序 3.1 浏览器验收。服务端数据由 Playwright route 完全模拟。
 * 页面资源读本地 assets，所有请求均被拦截，不访问禅道、用户文件或 Project。
 * 使用与 browser-studio.js 相同的 Playwright 和 WEB_TEST_BROWSER 配置。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { ROOT } from '../scripts/config.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const dest = path.join(ROOT, 'dist', 'hexu-review');
fs.mkdirSync(dest, { recursive: true });
const home = fs.mkdtempSync(path.join(dest, 'ui31-'));
console.log('QA ' + home);
const browser = await chromium.launch({ executablePath: process.env.WEB_TEST_BROWSER, headless: true });
const page = await browser.newPage({
  locale: 'zh-CN',
  reducedMotion: 'reduce',
  acceptDownloads: true,
  serviceWorkers: 'block',
});
page.setDefaultTimeout(5600);
const errors = [],
  shots = [],
  writes = [],
  failures = [];
page.on('pageerror', (e) => errors.push(e.message));
const members = [
  { account: 'pm', realname: '周晴' },
  { account: 'lin', realname: '林远' },
  { account: 'lin2', realname: '林远' },
];
const project = { id: '7', name: '星港服务平台', begin: '2027-01-11', end: '2027-01-29', status: 'doing' };
const fileName = project.name + '.mpp';
const directoryCount = 139;
const rows = [
  { uid: 1, name: '服务端建设', level: 1, summary: true, start: '2027-01-11', finish: '2027-01-23' },
  {
    uid: 2,
    name: '对接统计接口',
    type: '开发',
    level: 2,
    parentUid: 1,
    owner: 'lin',
    estimate: 8,
    start: '2027-01-11',
    finish: '2027-01-20',
  },
  {
    uid: 3,
    name: '采购接口交付',
    type: '开发',
    level: 2,
    parentUid: 1,
    owner: 'lin2',
    estimate: 2,
    start: '2027-01-18',
    finish: '2027-01-20',
    resourceName: '林远',
    resourceAccount: 'lin2',
    vendor: '星桥软件',
    vendorHours: 24,
    vendorProgress: null,
  },
  { uid: 4, name: '联调与上线', level: 1, summary: true, start: '2027-01-21', finish: '2027-01-29' },
  {
    uid: 5,
    name: '联调验收',
    type: '测试',
    level: 2,
    parentUid: 4,
    owner: 'lin',
    estimate: 16,
    start: '2027-01-21',
    finish: '2027-01-24',
    predecessors: [2],
  },
  {
    uid: 6,
    name: '完成交付',
    level: 2,
    parentUid: 4,
    milestone: true,
    start: '2027-01-29',
    finish: '2027-01-29',
  },
];
const published = rows.map((r) =>
  r.owner
    ? {
        ...r,
        id: String(r.uid + 100),
        status: '待开始',
        progress: 0,
        left: r.estimate,
        consumed: 0,
        planStart: r.start,
        planFinish: r.finish,
        hasBaseline: false,
      }
    : { ...r }
);
Object.assign(published[1], {
  status: '已完成',
  progress: 100,
  consumed: 8,
  left: 0,
  planFinish: '2027-01-22',
  finish: '2027-01-23',
  realStarted: '2027-01-12',
  finishedDate: '2027-01-23',
  hasBaseline: true,
  baselineFinish: '2027-01-20',
});
Object.assign(published[2], { status: '进行中', progress: 50, consumed: 1, left: 1, finish: '2027-01-24' });
const delays = [
  {
    uid: 2,
    name: published[1].name,
    id: '102',
    kind: 'actual',
    reference: 'baseline',
    days: 3,
    planDays: 1,
    baseline: '2027-01-20',
    finish: '2027-01-23',
    planFinish: '2027-01-22',
    actualFinish: '2027-01-23',
  },
  {
    uid: 3,
    name: published[2].name,
    id: '103',
    kind: 'forecast',
    reference: 'plan',
    days: 4,
    finish: '2027-01-24',
    planFinish: '2027-01-20',
  },
  {
    uid: 5,
    name: published[4].name,
    id: '105',
    kind: 'overdue',
    reference: 'current',
    days: 2,
    finish: '2027-01-24',
  },
];
const staffing = { directoryCount, members };
const projectSummary = {
  nativeFinish: '2027-01-29',
  hasBaseline: false,
  workPercent: 35,
  percent: 37,
  actual: 9,
  remaining: 17,
};
const common = { rows: published, delays, staffing, projectSummary };
const result = {
  ...common,
  created: 3,
  pulled: 0,
  updated: 0,
  added: 0,
  recovered: 0,
  issues: [],
  lastSync: '2027-01-25T02:00:00Z',
  provision: { projectId: '7', projectName: project.name, executions: 2, members: 3 },
};
const base = {
  ok: true,
  loggedIn: true,
  session: 'simulated',
  server: 'https://zentao.invalid',
  account: 'pm',
  capabilities: { projectFirst: true },
  desktop: true,
  projects: [],
  executions: [],
};
const plan = (kind) => ({
  ...base,
  selectedPlan: { kind, fileName, available: true, canOpen: true, directoryCount },
});
const bound = {
  ...plan('bound'),
  project,
  projects: [project],
  fileName,
  available: true,
  active: true,
  lastSync: result.lastSync,
  mapping: { 1: '21', 4: '22' },
  executions: [
    { id: '21', name: rows[0].name, status: 'doing' },
    { id: '22', name: rows[3].name, status: 'doing' },
  ],
};
let pickerPhase = null;
let snapshot = { ...base },
  mode = '',
  serial = 0,
  lastToken = null,
  inspectKind = 'new',
  lastPreview = null,
  allowPublish = true,
  includeStaff = false;
function reply(status, error, extra = {}) {
  return { status, json: { ok: false, error, ...extra } };
}
function previewDraft(params) {
  if (mode === 'bound-resume') return bound;
  const byStage = !!params.byStage;
  const stages = byStage
    ? rows
        .filter((r) => r.level === 1)
        .map((r) => ({
          name: r.name,
          begin: r.start,
          end: r.finish,
          taskCount: rows.filter((t) => t.parentUid === r.uid && t.owner).length,
        }))
    : [{ ...project, taskCount: 3 }];
  const issues = [];
  const recovery =
    mode === 'resume' && params.recovery !== 'verify-step'
      ? {
          code: 'verify-step',
          label: '已在禅道核实，重新检查',
          reason: '上次创建执行未收到结果，请核实项目 #7 中的执行。',
        }
      : null;
  if (['products', 'missing-product'].includes(mode) && !params.productId)
    issues.push('请选择禅道关联产品。');
  if (mode === 'duplicate') issues.push('发现同名项目，请核实原主计划。');
  const canApply = !recovery && !issues.length;
  const token = canApply ? 'draft-' + ++serial : null;
  lastToken = token;
  lastPreview = params;
  const projected = rows.map((r) => ({ ...r }));
  if (mode === 'large') {
    projected[1].summary = true;
    projected[2].level = 3;
    projected[2].parentUid = 2;
    projected[2].vendor = '';
    for (let i = 7; i <= 89; i++)
      projected.push({ ...rows[1], uid: i, name: '长任务名' + i + ' · ' + '任务内容和交付条件'.repeat(8) });
    projected[6].owner = 'long_account_'.repeat(12);
    stages[0].taskCount = projected.length - 3;
  }
  const items = projected
    .map((r) => ({
      uid: r.uid,
      name: r.name,
      kind: r.owner ? 'create' : 'local',
      ...(r.uid === 3 && mode === 'large' ? { parentUid: 2, vendor: '星桥软件' } : {}),
    }))
    .reverse();
  const people =
    mode === 'large' ? [...members, { account: 'long_account_'.repeat(12), realname: '林远' }] : members;
  if (recovery) issues.push(recovery.reason);
  return {
    ...plan('new'),
    draft: {
      project: {
        name: params.name || project.name,
        begin: project.begin,
        end: project.end,
        PM: 'pm',
        model: 'scrum',
      },
      executions: stages,
      members: people,
      directoryCount,
      counts: { create: projected.length - 3, external: 1, local: 3, children: mode === 'large' ? 1 : 0 },
      rows: projected,
      items,
      byStage,
      products: ['products', 'missing-product'].includes(mode) ? [{ id: '3', name: '服务平台' }] : [],
      issues,
      canApply,
      token,
      resume:
        mode === 'resume'
          ? '已核实项目 #7，保留现有进度。'
          : mode === 'missing-product'
            ? '上次已开始发布，请先核实建项进度。'
            : '',
      recovery,
    },
  };
}
function previewEfforts(params) {
  lastPreview = params;
  const choice = params.choices['owner.test'];
  const waiting = mode === 'effort' && !choice;
  const row = { uid: 5, id: '105', name: rows[4].name };
  const facts = {
    ...row, state: waiting ? 'review' : 'ready',
    reason: waiting ? '已报工按禅道日志核实，剩余安排以重新核对为准。' : '核实两人的工时，保留原有投入。',
    people: [
      { account: 'lin', realname: '林远', actual: 8, remaining: 0 },
      { account: 'lin2', realname: '林远', actual: 0, remaining: 2 },
    ],
  };
  const effortReviews = [facts];
  const items = waiting ? [{
    ...row, field:'owner', code:'owner.test', kind:'conflict', reason:'执行人与计划负责人不同，请核对负责人。',
    project:'lin', zentao:'lin2', assignee:'lin2', projectAction:'keep', options:['project','zentao','skip'],
  }] : [
    {...row, field:'native', kind:'pull', project:'0 / 10 h', zentao:'8 / 2 h', reason:'核对资源投入。'},
    {...row, field:'assignee', kind:'pull', project:'lin', zentao:'lin2', reason:'更新当前处理人。'},
  ];
  if (choice === 'zentao')
    items.unshift({...row, field:'owner', kind:'pull', project:'lin', zentao:'lin2', reason:'更新计划负责人。'});
  const counts = { pull: waiting ? 0 : 1, push:0, create:0, split:0, warning:0, issue:0, conflict: waiting ? 1 : 0, recover:0 };
  if (mode === 'effort-protected') {
    const other = {uid:3, id:'103', name:rows[2].name};
    const reason = '外部交付期保留不变，仅核对内部跟进工时。';
    items.push({...other,kind:'warning',field:'native',reason});
    counts.warning++;
    effortReviews.push({...other,state:'protected',reason,people:[{account:'lin2',actual:1,remaining:1}]});
    effortReviews.push({uid:2,id:'102',name:rows[1].name,state:'protected',reason:'无权读取报工明细。',people:[]});
    for (let i = 0; i < 90; i++)
      effortReviews.push({
        ...facts, uid:200+i, id:String(200+i), name:'长任务名'.repeat(15)+'<img src=bad>',
        people:[{account:'a'.repeat(80)+'<svg>',realname:'<img src=bad>',actual:0.5,remaining:0}],
      });
  }
  lastToken = waiting ? null : 'sync-' + ++serial;
  return {
    ...bound,
    preview: {
      rows:published, counts, items, effortReviews, mapping:bound.mapping,
      canApply:!waiting, blocked:waiting, token:lastToken,
    },
  };
}
function previewChanges(params) {
  if (mode.startsWith('effort')) return previewEfforts(params);
  if (mode === 'recovered') {
    const target = { ...published[1], pendingBinding: true };
    return { ...bound, pending:true, preview:{
      ...common, mapping:bound.mapping, rows:published.map(r=>r.uid===target.uid ? target : r),
      items:[{kind:'pull',id:target.id,uid:target.uid,name:target.name,reason:'本轮补回绑定。'}],
      counts:{ create:0, pull:0, push:0, warning:0, split:0, issue:0, conflict:0, recover:1 },
      canApply:true, pending:true, token:'demo-recover',
    }};
  }
  const code = 'tx.schedule.mock';
  const choice = mode === 'changed-dates' ? '' : params.choices[code] || '';
  const schedule = {
    code,
    choice,
    canPublish: allowPublish,
    changes: [
      {
        uid: 5,
        id: '105',
        name: rows[4].name,
        before: { start: '2027-01-21', finish: '2027-01-24' },
        after: { start: '2027-01-25', finish: '2027-01-28' },
        reason: 'Project 重算后续排期',
      },
    ],
  };
  const push = choice === 'project' ? 1 : 0;
  const counts = { pull: 1, push, create: 0, split: 0, warning: 0, issue: 0, conflict: 0, recover: 0 };
  const items = [
    {
      uid: 3,
      id: '103',
      name: rows[2].name,
      kind: 'pull',
      field: 'progress',
      project: 0,
      zentao: 50,
      reason: '禅道已报告跟进工时',
    },
  ];
  if (push)
    items.push({
      uid: 5,
      id: '105',
      name: rows[4].name,
      kind: 'push',
      field: 'schedule',
      reason: '发布后续排期',
    });
  lastToken = choice ? 'sync-' + ++serial : null;
  lastPreview = params;
  const preview = {
    ...common,
    counts,
    items,
    mapping: bound.mapping,
    canApply: !!choice,
    blocked: !choice,
    token: lastToken,
    schedule,
    impact: { before: projectSummary, after: { nativeFinish: '2027-02-02' } },
    staffing: {
      ...staffing,
      added: includeStaff ? ['lin2'] : [],
      byExecution: includeStaff ? [{ execution: '21', accounts: ['lin2'] }] : [],
    },
  };
  return { ...bound, preview };
}
function respond(key, params) {
  if (key === 'state') return snapshot;
  if (key === 'progress' && mode.startsWith('owned-')) return {ok:true, progress:pickerPhase};
  if (key === 'progress') return { ok: true, progress: { message: '正在核实模拟数据', done: 1, total: 3 } };
  assert.equal(params.session, 'simulated');
  if (key === 'plan/create') {
    assert.equal(params.confirm, true);
    if (mode === 'cancel') return { ok: true, cancelled: true };
    if (mode === 'no-directory') return reply(403, '当前账号无法读取完整人员目录，请核对访问权限。');
    return { ...plan('empty'), directoryCount, opened: true };
  }
  if (key === 'file') {
    assert.equal(params.discover, true);
    if (mode === 'bound') return bound;
    if (mode === 'cancel') return { ok: true, cancelled: true };
    if (mode === 'blocked')
      return { ...base, selectedPlan: { ...plan('blocked').selectedPlan, issue: '请核对历史绑定和账号。' } };
    return plan('new');
  }
  if (key === 'open' && mode === 'focus-failed') return reply(409, '未确认这份计划已在前台显示。');
  if (key === 'open') return { ok: true };
  if (key === 'inspect') {
    if (mode === 'locked') return reply(409, '主计划被占用，请保存并退出 Project 后重试。');
    return inspectKind === 'bound'
      ? { ...bound, ...common }
      : { ...plan(inspectKind), rows: inspectKind === 'empty' ? [] : rows };
  }
  if (key === 'project/preview') return previewDraft(params);
  if (key === 'preview') return previewChanges(params);
  if (key === 'restore' && mode === 'restore') {
    assert.equal(params.restoreId,'current');
    assert.equal(params.confirm,true);
    return { ...bound,restoreBackup:'D:/example/backups/'+'a'.repeat(68)+'.mpp' };
  }
  if (key === 'project/commit' || key === 'commit') {
    assert.equal(params.confirm, true);
    assert.ok(lastToken);
    assert.equal(params.token, lastToken, '必须提交最新核对令牌');
    lastToken = null;
    writes.push(key);
    if (mode === 'partial') {
      mode = 'resume';
      return reply(409, '上次请求结果未知，请先核对。', {
        partial: { created: 0, updated: 0, pending: 3, projectId: '7', step: '执行创建待核实', members: 3 },
      });
    }
    if (mode === 'expired')
      return reply(401, '身份过期，请重新登录。', { login: true, session: 'simulated' });
    inspectKind = 'bound';
    const skipped = lastPreview?.choices?.['tx.schedule.mock'] === 'skip';
    return {
      ...bound,
      result:
        key === 'commit'
          ? {
              ...result,
              provision: undefined,
              created: 0,
              updated: skipped ? 0 : 1,
              pulled: 1,
              pendingSchedule: skipped ? 1 : 0,
            }
          : result,
    };
  }
  if (key === 'select') return bound;
  throw Error('模拟环境未定义此请求 ' + key);
}
await page.route('**/*', async (route) => {
  const req = route.request(),
    url = new URL(req.url()),
    key = url.pathname.slice(1);
  try {
    assert.equal(url.host, 'hexu.invalid');
    if (
      [
        '',
        'index.html',
        'app.js',
        'icons.js',
        'style.css',
        'mark.svg',
        'Manrope.ttf',
        'NotoSansSC.ttf',
        'ribbon.png',
      ].includes(key)
    )
      return await route.fulfill({ path: path.join(ROOT, 'assets', key || 'index.html') });
    if (mode.startsWith('owned-') && (key==='file' || key==='plan/create')) {
      await new Promise(r=>setTimeout(r,850));
      if (mode==='owned-cancel') return await route.fulfill({json:{ok:true,cancelled:true}});
      pickerPhase={message:'正在写入人员　225 / 1147',done:225,total:1147};
      await new Promise(r=>setTimeout(r,1050));
      pickerPhase={message:'正在保存并重新打开计划副本'};
      await new Promise(r=>setTimeout(r,900));
    }
    const data = respond(key, req.postDataJSON() || {});
    if (mode === 'slow' && key === 'plan/create') await new Promise((r) => setTimeout(r, 600));
    return await route.fulfill(data.status ? data : { json: data });
  } catch (e) {
    failures.push(e.message);
    await route.fulfill(reply(500, '模拟场景失败')).catch(() => {});
  }
});

const $ = (selector) => page.locator(selector).first();
const visible = (selector) => $(selector).waitFor({ state: 'visible' });
const tap = (act) => $('[data-act="' + act + '"]:visible').click();
const show = async (sel, txt) => {
  await visible(sel);
  assert.ok((await $(sel).innerText()).includes(txt), sel + ' 找不到 ' + txt);
};
async function load(state = base, nextMode = '') {
  snapshot = state;
  mode = nextMode;
  await page.goto('https://hexu.invalid/');
  await visible('h1');
}
async function shot(name, selector, widths = [1440, 1080, 881, 768, 390, 320]) {
  await visible(selector);
  for (const width of widths) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
    });
    const check = await page.evaluate(() => {
      const holder = document.querySelector('dialog[open]') || document.body;
      const overflow = Array.from(holder.querySelectorAll('button,input,a,select'))
        .filter((el) => {
          if (!el.offsetWidth || el.closest('.table-viewport,.segments,.difftable')) return false;
          const { left, right } = el.getBoundingClientRect();
          return left < -2 || right > innerWidth + 2;
        })
        .map((el) => el.getAttribute('data-act') || el.id || el.nodeName);
      return {
        w: document.documentElement.scrollWidth,
        icons: holder.querySelectorAll('svg.icon:empty').length,
        overflow,
        fonts: document.fonts.check('500 14px SC') && document.fonts.check('600 15px Manrope'),
      };
    });
    shots.push({ name, width, ...check });
    if ([1440, 390].includes(width)) {
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: path.join(home, name + '-' + width + '.png'),
        fullPage: !selector.includes('dialog'),
      });
    }
    assert.equal(check.w, width, name + ' 整页溢出 ' + width);
    assert.equal(check.icons, 0, name + ' 图标缺失');
    assert.ok(check.fonts, name + ' 字体缺失');
    assert.deepEqual(check.overflow, [], name + ' 控件溢出 ' + width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
async function desktopPickers() {
  const desktop={...plan('empty'),capabilities:{projectFirst:true,desktopShell:true}};
  await load(desktop,'owned-cancel');
  for (const name of ['new-plan','discover']) {
    const complete=page.waitForResponse(r=>r.url().endsWith(name==='new-plan'?'/plan/create':'/file'));
    await tap(name);
    await page.waitForTimeout(550);
    assert.equal(await $('#working').isVisible(),false,'选文件期间页面不能显示生成蒙层');
    await complete;
    await show('.plan-intro h2',fileName);
    await page.waitForTimeout(100);
  }
  mode='owned-create';
  await tap('new-plan');
  await page.waitForTimeout(530);
  assert.equal(await $('#working').isVisible(),false);
  await page.getByText(/225 \/ 1147/).waitFor();
  assert.equal(await $('#working progress').getAttribute('value'),'225');
  assert.equal(await $('#working progress').getAttribute('max'),'1147');
  await page.getByText('正在保存并重新打开计划副本').waitFor();
  assert.equal(await $('#working progress').getAttribute('value'),null);
  await show('.plan-opened','已生成并保存');
  assert.equal(await $('#working').isVisible(),false);
  mode='focus-failed';
  await tap('plan-open');
  await show('[role=alert]','未确认这份计划已在前台显示');
  assert.equal(await $('.plan-opened').count(),0);
  mode='';
  await tap('plan-open');
  await show('.plan-opened','已打开 Project');
  assert.equal(await $('[role=alert]').count(),0);
  assert.deepEqual(writes,[]);
  console.log('PASS owned picker, cancel, progress, save, foreground confirmation and retry');
}
async function firstPublish() {
  await load();
  await shot('01-first', '.plan-start');
  await show('.no-history', '暂时没有可访问的项目');
  mode = 'cancel';
  await tap('new-plan');
  await page.waitForLoadState('networkidle');
  assert.equal(await $('.plan-kicker').innerText(), 'Microsoft Project');
  mode = 'no-directory';
  await tap('new-plan');
  await show('[role=alert]', '无法读取完整人员目录');
  mode = 'slow';
  await tap('new-plan');
  await visible('#working[open]');
  await visible('.plan-opened');
  mode = '';
  await shot('02-opened', '.plan-resources');
  await show('.plan-resources', '139 人');
  inspectKind = 'empty';
  await tap('plan-read');
  await show('[role=alert]', '还没有可编排的任务');
  mode = 'locked';
  await tap('plan-read');
  await page.getByText(/主计划被占用/).waitFor();
  inspectKind = 'new';
  mode = 'products';
  await tap('plan-read');
  await visible('#draft-product');
  await show('.plan-issues', '请选择禅道关联产品');
  await show('#draft-submit', '重新核对');
  await $('#draft-product').selectOption('3');
  await page.getByText('确认创建并发布', { exact: true }).waitFor();
  assert.equal(lastPreview.productId, '3');
  const prior = lastToken;
  await $('#draft-name').fill('星港服务平台');
  await show('#draft-submit', '重新核对');
  await $('#draft-name').press('Enter');
  await page.getByText('确认创建并发布', { exact: true }).waitFor();
  assert.notEqual(lastToken, prior);
  await $('#draft-stage').check();
  await visible('.run-list li:nth-child(2)');
  assert.equal(lastPreview.byStage, true);
  await shot('03-publish', '.draft-view');
  await show('.team-list', 'lin2');
  await $('[data-select=external]').click();
  assert.equal(await page.locator('button.draft-row').count(), 1);
  await show('button.draft-row', '星桥软件');
  await tap('draft-detail');
  await show('#dialog[open]', '采购接口交付');
  await show('#dialog[open]', '24 小时');
  await show('#dialog[open]', '2 小时（整个交付期）');
  await show('#dialog[open]', '交付进度');
  await show('#dialog[open]', '未反馈');
  await shot('04-external', '#dialog[open]', [1440, 390]);
  await page.keyboard.press('Escape');
  await $('#draft-search').fill('查无此人');
  await visible('#draft-lines .empty');
  await $('#draft-search').fill('星桥');
  await visible('button.draft-row');
  await tap('plan-back');
  await visible('.plan-start');
  await tap('nav-review');
  await visible('#draft-search');
  assert.equal(await $('#draft-search').inputValue(), '星桥');
  assert.deepEqual(writes, []);
  mode = 'partial';
  await tap('draft-submit');
  await visible('.partial-progress');
  await show('.partial-progress', '项目 #7');
  await show('.partial-progress', '仍待处理 3 项');
  await shot('05-partial', '.partial-progress', [1440, 390]);
  await tap('draft-submit');
  await visible('.draft-recovery');
  assert.equal(await page.locator('.plan-issues').count(), 0, '中断提示只出现一次');
  assert.equal(lastPreview.recovery, undefined);
  await tap('draft-submit');
  await page.waitForLoadState('networkidle');
  assert.equal(lastPreview.recovery, undefined);
  await shot('06-unknown', '.draft-recovery', [1440, 390]);
  await tap('draft-recover');
  await page.getByText('确认继续发布', { exact: true }).waitFor();
  assert.equal(lastPreview.recovery, 'verify-step');
  assert.deepEqual(writes, ['project/commit']);
  await tap('draft-submit');
  await visible('.provision-facts');
  await show('.provision-facts', '团队 3 人');
  assert.deepEqual(writes, ['project/commit', 'project/commit']);
  await shot('07-receipt', '.receipt');
  await show('[data-act=row][data-index="2"] .ambiguous-person', 'lin2');
  const [download] = await Promise.all([page.waitForEvent('download'), tap('report')]);
  await download.saveAs(path.join(home, 'report.html'));
  const report = fs.readFileSync(path.join(home, 'report.html'), 'utf8');
  assert.ok(report.includes('对照批准基线，实际晚 3 天。对照禅道截止，晚 1 天'));
  assert.ok(report.includes('星桥软件') && report.includes('未反馈'));
  assert.ok(!report.includes('simulated') && !report.includes('undefined'));
}
async function schedule() {
  mode = '';
  await tap('home');
  await visible('.dashboard');
  await $('.risk-list summary').click();
  await $('.staff-strip summary').click();
  await shot('08-delays', '.risk-rows');
  await show('.risk-rows', '对照批准基线，实际晚 3 天。对照禅道截止，晚 1 天');
  await show('.risk-rows', '对照禅道截止，预计晚 4 天');
  await show('.risk-rows', '对照 Project 当前完成日，已逾期 2 天');
  await $('[data-view=list]').click();
  await $('[data-act=row][data-index="1"]').press('Enter');
  await show('#dialog[open]', '禅道预计开始');
  await show('#dialog[open]', '禅道截止');
  await show('#dialog[open]', '2027-01-22');
  await show('#dialog[open]', '2027-01-23');
  // Follow the actual rendered href in a new tab. Only the synthetic origin is served.
  const taskLink = $('#dialog[open] a[href$="/task-view-102.html"]');
  await taskLink.waitFor({ state: 'visible' });
  assert.equal(await taskLink.getAttribute('href'), 'https://zentao.invalid/task-view-102.html');
  assert.equal(await taskLink.getAttribute('target'), '_blank');
  const opened = page.waitForEvent('popup', {timeout:6000});
  await page.context().route('https://zentao.invalid/**', (route) =>
    route.fulfill({contentType:'text/html; charset=utf-8',body:'<title>隔离验证</title><h1>任务 #102</h1>'}));
  await taskLink.click();
  const detail = await opened;
  await detail.locator('h1').waitFor({ timeout:5000 });
  assert.equal(await detail.locator('h1').textContent(),'任务 #102');
  assert.equal(detail.url(),'https://zentao.invalid/task-view-102.html');
  await detail.close();
  await page.bringToFront();
  await show('#dialog[open]', '禅道任务 #102');
  console.log('PASS isolated task detail, matching URL and return to unchanged dialog');
  await shot('09-dates', '#dialog[open]', [1440, 390]);
  await page.keyboard.press('Escape');
  await $('[data-act=row][data-index="2"]').click();
  await show('#dialog[open]', '未设置基线');
  await show('#dialog[open]', '未反馈');
  await show('#dialog[open]', '50%');
  await show('#dialog[open]', '1 / 1 小时');
  await page.keyboard.press('Escape');
  await tap('check');
  await visible('.schedule-box');
  await shot('10-schedule', '.schedule-box');
  await show('.metric.gold strong', '1');
  await $('.metric.gold').click();
  assert.equal(await $('#schedule-block').evaluate((e) => e === document.activeElement), true);
  await show('#entries', '跟进进度');
  await $('#search').fill('星桥');
  await show('#entries', '采购接口交付');
  await $('#search').fill('');
  mode = 'changed-dates';
  await $('[data-scope=project]').click();
  await visible('#toasts .toast.alert');
  assert.equal(await page.locator('[data-act=commit]:visible,[data-act=confirm]:visible').count(), 0);
  mode = '';
  await $('.schedule-box [data-act=open]').click();
  await visible('.dashboard');
  await tap('check');
  await visible('.schedule-box');
  assert.deepEqual(lastPreview.choices, {});
  assert.equal(await page.locator('[data-act=commit]:visible,[data-act=confirm]:visible').count(), 0);
  await $('[data-scope=project]').click();
  await visible('[data-scope=project][aria-pressed=true]');
  const prior = lastToken;
  await tap('confirm');
  await show('#dialog[open]', '发布可写任务的重算日期');
  await tap('close');
  assert.equal(writes.length, 2);
  await $('[data-scope=skip]').click();
  await visible('[data-scope=skip][aria-pressed=true]');
  assert.notEqual(lastToken, prior);
  assert.equal(lastPreview.choices['tx.schedule.mock'], 'skip');
  await show('.heading [data-act=commit]', '确认接收执行事实');
  await tap('commit');
  await visible('.receipt');
  await show('.receipt .callout', '1 项后续排期暂未发布');
  assert.equal(writes.length, 3);
  allowPublish = false;
  includeStaff = true;
  await tap('check');
  await visible('.schedule-box');
  assert.ok(await $('[data-scope=project]').isDisabled());
  await show('.schedule-blocked', '目前不能发布');
  await $('[data-scope=skip]').click();
  await visible('[data-scope=skip][aria-pressed=true]');
  await tap('confirm');
  await show('#dialog[open]', '补充成员');
  await show('#dialog[open]', 'lin2');
  await show('#dialog[open]', '暂缓发布');
  await tap('close');
  assert.equal(writes.length, 3);
  allowPublish = true;
  await tap('revert-choices');
  await visible('[data-scope=project]:enabled');
  await $('[data-scope=project]').click();
  await visible('[data-scope=project][aria-pressed=true]');
  await tap('confirm');
  await show('#dialog[open]', '发布可写任务的重算日期');
  await shot('11-confirm', '#dialog[open]', [1440, 390]);
  await tap('commit');
  await visible('.receipt');
  assert.equal(writes.length, 4);
}

async function effortReview() {
  const before = writes.length;
  await load(bound, 'effort');
  await tap('check');
  await show('.effort-list[open]', '待核对');
  await tap('decide-first');
  await show('.person-box .effort-entry', '林远 · lin2');
  await shot('14-effort-owner', '#dialog[open]', [1440, 390, 320]);
  await $('[data-choice=project]').click();
  await tap('adopt');
  await visible('.heading [data-act=commit]');
  await show('.effort-list[open]', '已核实');
  assert.equal(lastPreview.choices['owner.test'], 'project');
  assert.match(await $('.effort-head').innerText(), /计划负责人\s+林远 · lin$/);
  const data = await $('.effort-entry tbody').locator('tr').evaluateAll((rows) =>
    rows.map((r) => Array.from(r.cells, (cell) => cell.textContent.trim()))
  );
  assert.deepEqual(data, [['林远 · lin', '8', '0'], ['林远 · lin2', '0', '2']]);
  await tap('detail');
  await show('#dialog[open] .effort-entry', '核实两人的工时');
  await tap('close');
  await tap('revert-choices');
  await visible('.diffrow.decision');
  await tap('decide');
  await $('[data-choice=zentao]').click();
  await tap('adopt');
  await visible('.heading [data-act=commit]');
  assert.equal(lastPreview.choices['owner.test'], 'zentao');
  assert.match(await $('.effort-head').innerText(), /计划负责人\s+林远 · lin2$/);
  await shot('15-effort-ready', '.effort-entry', [1440, 390, 320]);
  await load(bound, 'effort-protected');
  await tap('check');
  await show('.effort-list summary', '2 项保留原生工时');
  assert.equal(await $('.effort-list').evaluate((e) => e.open), false);
  await $('.effort-list summary').click();
  await show('.effort-rows', '无权读取报工明细');
  assert.equal(await page.locator('.effort-rows img, .effort-rows table svg').count(), 0);
  assert.equal(await page.locator('.effort-entry').filter({hasText:'无权读取'}).locator('table').count(),0);
  await shot('16-effort-many', '.effort-rows', [1440, 390, 320]);
  await page.setViewportSize({width:320,height:750});
  assert.ok(await $('.effort-rows').evaluate((e) => e.scrollHeight > e.clientHeight && e.scrollWidth === e.clientWidth));
  await $('.diffrow.other').click();
  await show('#dialog[open] .effort-entry','内部跟进工时');
  await show('#dialog[open] .effort-entry','保留原生工时');
  assert.equal((await $('#dialog[open]').innerText()).split('外部交付期保留不变').length, 2);
  await tap('close');
  await page.setViewportSize({width:1440,height:900});
  assert.equal(writes.length, before);
  console.log('PASS effort review before/after owner choice, same names, multiple tasks, protected logs, external work and no extra writes');
}

async function recoveryViews() {
  await page.setViewportSize({width:1440,height:900});
  const before = writes.length;
  inspectKind = 'bound';
  await load({ ...bound, pending:true },'recovered');
  await tap('check');
  await visible('.review');
  await $('#search').fill('102');
  await show('.diffname','待补回 #102');
  await tap('detail');
  await show('#dialog[open]','确认同步后才会写入主计划');
  await tap('close');
  await tap('nav-back');
  await visible('.dashboard');
  await $('#task-search').fill('102');
  await show('.planrow .risk-flag','待补回 #102');
  await shot('17-pending', '.planrow',[1440,390,320]);
  assert.equal(writes.length,before);
  await page.setViewportSize({width:1440,height:900});
  await load({...bound,restoreId:'current',restoreKind:'verified'},'restore');
  await tap('transfer');
  await tap('restore');
  await show('#dialog[open]','保留刚才的编辑');
  await tap('restore-confirm');
  await show('.restore-backup','D:/example/backups/');
  await shot('18-backup','.restore-backup',[1440,390,320]);
  assert.equal(writes.length,before);
  await page.setViewportSize({width:1440,height:900});
  inspectKind = 'new';
  console.log('PASS pending ID search, details, return and original restore flow with backup location');
}
async function otherPaths() {
  await load(base, 'large');
  await tap('discover');
  await visible('.draft-tasks');
  assert.equal(await page.locator('button.draft-row').count(), 40);
  await tap('draft-next');
  await show('button.draft-row', '长任务名41');
  await tap('draft-next');
  assert.equal(await page.locator('button.draft-row').count(), 9);
  await tap('draft-prev');
  await show('button.draft-row', '长任务名41');
  await $('#draft-search').fill('长任务名89');
  await shot('13-long', '.draft-row');
  await $('#draft-search').fill('');
  await $('[data-select=external]').click();
  await show('button.draft-row', '父任务 · 对接统计接口');
  await tap('draft-detail');
  await show('#dialog[open]', '星桥软件');
  await show('#dialog[open]', '父任务');
  await page.keyboard.press('Escape');
  await load(base, 'missing-product');
  await tap('discover');
  await visible('#draft-product');
  assert.equal(await $('#draft-product').isDisabled(), false);
  await $('#draft-product').selectOption('3');
  await page.waitForLoadState('networkidle');
  assert.equal(lastPreview.productId, '3');
  await load({ ...base, desktop: false });
  await show('[role=alert]', '未检测到桌面版');
  assert.equal(await page.locator('[data-act=new-plan],[data-act=discover]').count(), 0);
  await load({ ...base, projects: [project] });
  await shot('12-history', '.project-history');
  await $('#project-search').fill('无此项目');
  await visible('#project-list .empty');
  await $('#project-search').fill('星港');
  await visible('.project-row');
  mode = 'blocked';
  await tap('discover');
  await page.getByText(/请核对历史绑定/).waitFor();
  mode = 'duplicate';
  await tap('discover');
  await show('.plan-issues', '同名项目');
  await show('#draft-submit', '重新核对');
  mode = 'bound-resume';
  await tap('draft-submit');
  await visible('.dashboard');
  await load(base, 'bound');
  await tap('discover');
  await visible('.dashboard');
  await load(base, 'expired');
  await tap('discover');
  await visible('.draft-view');
  await tap('draft-submit');
  await visible('#signin');
  await show('#login-error', '身份过期');
  await load({ ...base, capabilities: {}, projects: [project] });
  await show('h1', '选择禅道项目');
  assert.equal(await page.locator('[data-act=new-plan]').count(), 0);
}
try {
  await desktopPickers();
  await firstPublish();
  await schedule();
  await effortReview();
  await recoveryViews();
  await otherPaths();
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
  console.log('PASS', shots.length, 'viewport checks, simulated responses only');
} catch (e) {
  await page.screenshot({ path: path.join(home, 'error.png'), fullPage: true }).catch(() => {});
  console.error(e.stack, errors, failures, (await $('body').innerText()).slice(0, 550));
  process.exitCode = 1;
} finally {
  fs.writeFileSync(
    path.join(home, 'proof.json'),
    JSON.stringify({ simulated: true, passed: !process.exitCode, errors, failures, shots, writes }, null, 2)
  );
  await browser.close();
}
