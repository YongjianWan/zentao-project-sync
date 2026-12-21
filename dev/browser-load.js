import { startStudio } from '../scripts/studio.js';
import { localZen } from './studio-fixture.js';
import { ROOT } from '../scripts/config.js';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const rootDir = path.join(ROOT, 'dist', 'hexu-review');
fs.mkdirSync(rootDir, { recursive: true });
const root = fs.mkdtempSync(path.join(rootDir, 'scale-'));
const plan = path.join(root, '长计划.mpp');
fs.copyFileSync(path.join(ROOT, 'templates', '示例项目计划.mpp'), plan);
const rows = [];
let uid = 0;
for (let g = 0; g < 2; g++) {
  const start = g ? '2027-01-18' : '2027-01-04',
    finish = g ? '2027-01-24' : '2027-01-11';
  const pid = ++uid;
  rows.push({
    uid: pid,
    parentUid: 0,
    level: 1,
    summary: true,
    name: g ? '二期 · 服务工单' : '一期 · 统一登录',
    start,
    finish,
  });
  for (let i = 0; i < 250; i++) {
    const serial = i + 1 + 250 * g;
    const name =
      serial === 500
        ? '最后一项 · 中文混合 ' + '场景复核 & 交付 ☀ '.repeat(12)
        : serial === 1
          ? '测试 <项目> ' + '长'.repeat(175)
          : '接口联调与任务交付 ' + serial;
    rows.push({
      uid: ++uid,
      parentUid: pid,
      level: 2,
      name,
      start,
      finish,
      type: '开发',
      owner: serial === 320 ? '未分配人员' : 'chen',
      estimate: 4,
      summary: false,
      milestone: false,
      notes: '合成验证',
    });
  }
}
const mock = await localZen();
const studio = await startStudio({
  root,
  rememberLogin: false,
  bridge: {
    async readPlan() {
      return { rows };
    },
    async writePlan() {
      throw Error('测试期间禁止写入');
    },
  },
  native: { available: () => true, choose: async () => plan },
});
const browser = await chromium.launch({ executablePath: process.env.WEB_TEST_BROWSER });
const p = await browser.newPage({ viewport: { width: 1024, height: 768 } });
const problems = [];
p.on('pageerror', (e) => problems.push(e.message));
const tap = (a) =>
  p
    .locator('button[data-act="' + a + '"]')
    .first()
    .click();
const capture = async (name) => {
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {}))
    );
  });
  await p.screenshot({ path: path.join(root, name + '.png') });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 1024);
};
p.setDefaultTimeout(8000);
try {
  await p.goto(studio.url);
  await p.fill('[name=server]', mock.server);
  await p.fill('[name=account]', 'lin');
  await p.fill('[name=password]', mock.password);
  await p.click('#signin button[type=submit]');
  await tap('choose-project');
  await tap('file');
  await p.waitForSelector('.lines');
  assert.equal(await p.locator('.lines [data-act=row]').count(), 100);
  await tap('next-task');
  assert.match(await p.locator('.lines').innerText(), /交付 101/);
  await p.fill('#task-search', '最后一项');
  assert.equal(await p.locator('.lines [data-act=row]').count(), 1);
  await p.click('.lines .planrow');
  assert.ok((await p.locator('#dialog').innerText()).includes('场景复核'));
  await p.keyboard.press('Escape');
  await p.fill('#task-search', '');
  await p.locator('[data-view=list]').click();
  assert.ok(
    await p.evaluate(() => {
      const t = document.querySelector('.table-viewport');
      return t.scrollWidth === t.clientWidth;
    })
  );
  await p.locator('.table-viewport').evaluate((t) => {
    t.scrollTop = 900;
  });
  assert.ok(
    await p.evaluate(() => {
      const t = document.querySelector('.table-viewport');
      return (
        Math.abs(t.getBoundingClientRect().top - t.querySelector('.tablehead').getBoundingClientRect().top) <
        3
      );
    })
  );
  await capture('list');
  await tap('check');
  await tap('check-range');
  await p.waitForSelector('.review');
  assert.equal(await p.locator('button.diffrow').count(), 40);
  await capture('review');
  await tap('next');
  await p.fill('#search', '最后一项');
  assert.equal(await p.locator('button.diffrow').count(), 1);
  await capture('filtered');
  await p.fill('#search', '');
  await p.click('#tabs button[data-tab=other]');
  assert.equal(await p.locator('button.diffrow').count(), 1);
  await p.click('button.diffrow');
  await p.waitForSelector('#dialog[open]');
  const problem = await p.locator('#dialog').innerText();
  assert.match(problem, /交付 320/);
  assert.match(problem, /未找到计划负责人|没有找到计划责任人/);
  await capture('issue');
  await tap('close');
  await tap('confirm');
  await p.waitForSelector('#dialog[open]');
  assert.match(await p.locator('#dialog').innerText(), /499/);
  await tap('close');
  assert.equal(mock.tasks.length, 0);
  assert.deepEqual(problems, []);
  console.log('PASS: 500 tasks, 1 invalid, 0 writes', root);
} finally {
  await browser.close();
  await studio.stop();
  mock.close();
}
