/** 开发验收。需要开发机有 Playwright 和 Chromium，不随 Windows 包分发。 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mockSite } from './mock-site.js';
import { mergeMSPDI } from '../scripts/merge.js';
import { readMSPDI } from '../scripts/mspdi.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const qa = path.join(root, 'dist', 'review');
fs.mkdirSync(qa, { recursive: true });
const home = fs.mkdtempSync(path.join(qa, '独立验证 & '));
const project = process.env.SYNC_TEST_EXE ? path.resolve(process.env.SYNC_TEST_EXE) : null;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.WEB_TEST_BROWSER || undefined,
});
const site = await mockSite();
const page = await browser.newPage({ viewport: { width: 1280, height: 840 }, acceptDownloads: true });
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('Failed to load resource')) problems.push(m.text());
});
page.setDefaultTimeout(5000);
const $ = (s) => page.locator('#' + s);
const seen = (s) => $(s).waitFor({ state: 'visible' });
const tap = (s) => $(s).click();
const shot = async (name) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  assert.equal(overflow, 0, name + ' horizontal overflow');
  await page.screenshot({ path: path.join(home, name + '.png'), fullPage: true });
};
let processUnderTest, done;
async function open() {
  // 使用全新、空白用户目录，PATH 不含 Node、Bun、禅道 CLI 或开发工具。
  const env = {
    USERPROFILE: home,
    HOME: home,
    PATH: home,
    SystemRoot: process.env.SystemRoot,
    TMP: home,
    TEMP: home,
    ZENTAO_SYNC_NO_OPEN: '1',
    ZENTAO_SYNC_TIMEOUT_SEC: '120',
  };
  const child = spawn(project || process.execPath, project ? [] : [path.join(root, 'scripts', 'sync.js')], {
    env,
    cwd: home,
    windowsHide: true,
  });
  processUnderTest = child;
  done = once(child, 'exit');
  let output = '',
    errors = '';
  child.stderr.on('data', (b) => {
    errors += b.toString();
  });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('排期助手启动失败 ' + errors)), 10000);
    child.stdout.on('data', (b) => {
      output += b.toString();
      const u = output.match(/http:\/\/127\.0\.0\.1:\d+\/[a-f\d]{64}\//);
      if (u) {
        clearTimeout(timer);
        resolve(u[0]);
      }
    });
    child.on('exit', () => {
      clearTimeout(timer);
      reject(Error('进程提前结束 ' + errors));
    });
  });
  await page.goto(url);
}
async function close() {
  await tap('exit');
  await seen('closed');
  assert.equal((await done)[0], 0);
}
async function getXML(id) {
  const event = page.waitForEvent('download');
  await tap(id);
  const file = await event;
  return fs.readFileSync(await file.path(), 'utf8');
}
function chooseFile(xml, name = '调好的排期.xml') {
  return $('xml').setInputFiles({ name, mimeType: 'application/xml', buffer: Buffer.from(xml, 'utf8') });
}
function edit(xml, updates) {
  const syncId = readMSPDI(xml).syncId;
  return mergeMSPDI(xml, { execution: site.exec, updates, syncId });
}
async function login() {
  await $('server').fill(site.server + '/index.php?m=my&f=index');
  await $('account').fill('demo');
  await $('password').fill(site.password);
  await tap('submit');
}
try {
  console.log('Artifacts', home);
  await open();
  await seen('login');
  await shot('1-connect');
  await tap('submit');
  await seen('error');
  await $('server').fill(site.server);
  await $('account').fill('demo');
  await $('password').fill('incorrect');
  await tap('submit');
  await page.getByText('登录请求被拒绝', { exact: false }).first().waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /incorrect|sensitive/);
  await login();
  await seen('select');
  await page.getByText('订单中心改造', { exact: false }).first().waitFor();
  await $('search-projects').fill('无此项目');
  await page.getByText('没有匹配的结果', { exact: false }).waitFor();
  await $('search-projects').fill('');
  let resume;
  site.slowRequest = new Promise((r) => {
    resume = r;
  });
  const projectRow = (i) => page.locator('#projects [data-id="' + i + '"]');
  const execRow = (i) => page.locator('#executions [data-id="' + i + '"]');
  const delayed = page.waitForRequest((r) => r.url().includes('executions?project=7'));
  await projectRow(7).click();
  await delayed;
  await projectRow(8).click();
  await execRow(31).waitFor();
  const late = page.waitForResponse((r) => r.url().includes('executions?project=7'));
  resume();
  await late;
  await execRow(31).click();
  assert.match(await $('selected').innerText(), /数据校验/);
  await projectRow(9).click();
  await page.getByText('这里没有可见迭代', { exact: false }).waitFor();
  assert.ok(await $('save').isDisabled());
  site.execError = true;
  await projectRow(7).click();
  await seen('retry');
  site.execError = false;
  await tap('retry');
  await execRow(21).click();
  await shot('2-choose');
  await tap('save');
  await seen('first');
  await shot('3-first');
  await tap('export');
  await seen('returning');
  await shot('4-file');
  const original = await getXML('get-file');
  assert.equal(readMSPDI(original).tasks.length, 3);
  await tap('restart');
  await tap('cancel');
  await chooseFile('bad', '.mpp');
  await seen('error');
  assert.ok(await $('preview').isDisabled());
  await chooseFile('<bad>');
  await tap('preview');
  await seen('error');
  const edited = edit(original, [
    { id: '101', fields: { deadline: '2026-12-12' } },
    { id: '102', fields: { deadline: '2026-12-15' } },
  ]);
  site.rows[0].assignedTo = 'dev2';
  site.rows[1].deadline = '2026-12-16';
  site.rows.push({ ...site.rows[2], id: 104, name: '核查数据 & 确认交付' });
  await chooseFile(edited);
  await tap('preview');
  await seen('review');
  await shot('5-conflict');
  assert.equal(site.writes.length, 0);
  assert.ok(await $('preview-data').getByText('核查数据 & 确认交付', { exact: false }).isVisible());
  const report = await getXML('get-report');
  assert.match(report, /2026-12-16/);
  assert.match(report, /核查数据 &amp; 确认交付/);
  assert.ok(!report.includes(site.token) && !report.includes(site.password));
  await page.setViewportSize({ width: 375, height: 730 });
  await shot('5-small');
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.locator('input[name="102.deadline"][value="zentao"]').check();
  assert.ok(await $('submit-plan').isHidden());
  await tap('recheck');
  await $('recheck').waitFor({ state: 'hidden' });
  await tap('submit-plan');
  await seen('agree');
  await shot('6-confirm');
  await tap('cancel');
  assert.equal(site.writes.length, 0);
  await tap('submit-plan');
  await tap('agree');
  await seen('result');
  await shot('7-result');
  assert.equal(site.writes.length, 1);
  assert.equal(site.writes[0].route, '/tasks/101');
  assert.equal(site.rows[0].deadline, '2026-12-12');
  assert.match(await $('outcome').innerText(), /核对一致/);
  const xml = await getXML('new-download');
  const final = readMSPDI(xml).tasks;
  assert.equal(final.length, 4);
  assert.equal(final[0].assignedTo, 'dev2');
  assert.equal(final[1].finish, '2026-12-16');
  await close();
  site.deny = true;
  await open();
  await seen('retry');
  assert.ok(await $('switch').isVisible());
  site.deny = false;
  await tap('retry');
  await execRow(21).waitFor();
  await tap('save');
  await seen('returning');
  await tap('use-last');
  await tap('preview');
  await seen('review');
  assert.ok(await $('submit-plan').isHidden());
  assert.match(await $('preview-data').innerText(), /没有需要同步/);
  await tap('replace-file');
  await chooseFile(edited);
  await tap('preview');
  await seen('error');
  assert.match(await $('error').innerText(), /旧文件|批次/);
  await tap('use-last');
  await $('direction').selectOption('pull');
  site.rows[1].deadline = '2026-12-17';
  await tap('preview');
  await seen('submit-plan');
  await tap('submit-plan');
  await seen('result');
  assert.equal(site.writes.length, 1);
  assert.equal(readMSPDI(await getXML('new-download')).tasks[1].finish, '2026-12-17');
  await tap('continue');
  const reloginFile = await getXML('get-file');
  await chooseFile(reloginFile, '登录前已选择.xml');
  site.access = false;
  await tap('preview');
  await seen('login');
  await login();
  await seen('returning');
  assert.match(await $('drop-name').innerText(), /登录前已选择/);
  assert.equal(site.writes.length, 1);
  const liveFile = await getXML('get-file');
  const currentPlan = edit(liveFile, [{ id: '101', fields: { name: '校对导入结果' } }]);
  // 在 Windows 临时目录实测预览后另存，旧 File 对象或服务端摘要都必须能阻止提交。
  const saved = path.join(home, '编辑中的文件.xml');
  fs.writeFileSync(saved, currentPlan);
  await $('xml').setInputFiles(saved);
  await tap('preview');
  await seen('submit-plan');
  fs.writeFileSync(saved, currentPlan + '  ');
  await tap('submit-plan');
  await tap('agree');
  await seen('error');
  assert.equal(site.writes.length, 1);
  assert.match(await $('error').innerText(), /变化|变动/);
  // 任一远端变更都使旧预览失效。
  await chooseFile(currentPlan);
  await tap('preview');
  await seen('submit-plan');
  site.rows[0].deadline = '2026-12-14';
  await tap('submit-plan');
  await tap('agree');
  await seen('error');
  assert.equal(site.writes.length, 1);
  await tap('choose');
  await projectRow(8).click();
  await execRow(31).click();
  await tap('save');
  await seen('first');
  await tap('export');
  await seen('returning');
  await chooseFile(liveFile);
  await tap('preview');
  await seen('error');
  assert.match(await $('error').innerText(), /另一个项目|迭代/);
  assert.equal(site.writes.length, 1);
  await tap('choose');
  await projectRow(7).click();
  await execRow(21).click();
  await tap('save');
  await seen('returning');
  const latestXml = await getXML('get-file');
  const newRow =
    '<Task><UID>50</UID><ID>5</ID><Name>核查试运行结果</Name><OutlineLevel>1</OutlineLevel>' +
    '<Start>2026-12-02T08:00:00</Start><Finish>2026-12-02T17:00:00</Finish><Work>PT8H0M0S</Work>' +
    '<RemainingWork>PT8H0M0S</RemainingWork><ActualWork>PT0H0M0S</ActualWork><PercentComplete>0</PercentComplete></Task>';
  const withNew = latestXml.replace('</Tasks>', newRow + '</Tasks>');
  await chooseFile(withNew);
  await tap('preview');
  await seen('review');
  await page.locator('[data-local="50"]').selectOption('new');
  await tap('recheck');
  await seen('error');
  await $('create-type').selectOption('devel');
  await tap('recheck');
  await seen('submit-plan');
  await tap('submit-plan');
  await seen('confirm');
  assert.match(await $('confirm').innerText(), /核查试运行结果/);
  site.disconnect = true;
  await tap('agree');
  await seen('result');
  assert.equal(site.writes.length, 2);
  assert.match(await $('outcome').innerText(), /中止/);
  await tap('continue');
  await chooseFile(withNew);
  await tap('preview');
  await seen('review');
  await shot('8-interrupted');
  await page.locator('[data-local="50"]').selectOption('204');
  await tap('recheck');
  await seen('submit-plan');
  await tap('submit-plan');
  await seen('result');
  assert.equal(site.writes.length, 2);
  assert.match(await $('outcome').innerText(), /核对一致/);
  const linked = await getXML('new-download');
  assert.ok(readMSPDI(linked).tasks.some((row) => row.zentaoID === '204'));
  if (process.env.SYNC_TEST_OFFICE === '1') {
    // 仅传递由本测试独立生成的样本，禁止选取用户文件。
    const fixture = path.join(home, 'office-source.xml');
    fs.writeFileSync(fixture, linked, { flag: 'wx' });
    const office = (phase) =>
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          path.join(root, 'dev', 'browser-office.ps1'),
          phase,
        ],
        {
          env: { ...process.env, SYNC_FIXTURE_NAME: path.basename(home) },
          cwd: root,
          windowsHide: true,
          timeout: 45000,
        }
      );
    office('edit');
    await tap('continue');
    await $('xml').setInputFiles(path.join(home, 'office-edited.xml'));
    site.rows[1].assignedTo = 'dev1';
    await tap('preview');
    await seen('submit-plan');
    await shot('9-office');
    await tap('submit-plan');
    await seen('confirm');
    assert.match(await $('confirm-data').innerText(), /实际编辑/);
    await tap('agree');
    await seen('result');
    assert.match(await $('outcome').innerText(), /核对一致/);
    assert.equal(site.writes.length, 3);
    assert.equal(site.rows[0].name, '实际编辑与核对');
    fs.writeFileSync(path.join(home, 'office-merged.xml'), await getXML('new-download'), { flag: 'wx' });
    office('reopen');
    await tap('continue');
    await $('xml').setInputFiles(path.join(home, 'office-reopened.xml'));
    await tap('preview');
    await seen('review');
    assert.match(await $('preview-data').innerText(), /没有需要同步/);
    assert.ok(await $('submit-plan').isHidden());
    console.log(
      'PASS · 浏览器导出 → Project 桌面版编辑 → 网页核对与隔离写入 → 合并 → Project 重开 → 再次核对零差异。'
    );
  }
  await close();
  assert.deepEqual(problems, []);
  console.log(
    'PASS · 首次登录与重试、长项目名、快速切换、空迭代、导出、错误文件、冲突选择、取消与确认、读回、回访、拒绝旧文件、只拉、重新登录、另存后拒绝、跨迭代拦截、新建断线后显式关联。'
  );
} catch (e) {
  console.error(e.message.slice(0, 500), 'JS errors', problems.slice(0, 3));
  console.error(
    (await page.locator('body').innerText())
      .slice(0, 900)
      .replaceAll(site.password, '***')
      .replaceAll(site.token, '***')
  );
  await page.screenshot({ path: path.join(home, 'error.png'), fullPage: true });
  process.exitCode = 1;
} finally {
  if (processUnderTest?.exitCode == null) processUnderTest?.kill();
  site.close();
  await browser.close();
}
