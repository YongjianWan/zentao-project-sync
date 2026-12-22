/** 合序 3.1 独立浏览器回归。默认只在本机演示数据上点按，--office 另用真实 MPP 副本。 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { ROOT } from '../scripts/config.js';
import { startStudio } from '../scripts/studio.js';
import { localZen } from './studio-fixture.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const office = process.argv.includes('--office'),
  exe = process.env.HEXU_EXE;
const width = Number(process.env.HEXU_W || 1440),
  height = Number(process.env.HEXU_H || 900);
const dest = path.join(ROOT, 'dist', 'hexu-review');
fs.mkdirSync(dest, { recursive: true });
const home = fs.mkdtempSync(path.join(dest, (exe ? 'exe' : office ? 'office' : 'ui') + '-' + width + '-'));
const images = path.join(home, 'shots');
fs.mkdirSync(images);
console.log('QA ' + home);
let s, processUnderTest, done, chosen, opened;
const site = await localZen();
const browser = await chromium.launch({ executablePath: process.env.WEB_TEST_BROWSER, headless: true });
const page = await browser.newPage({
  viewport: { width, height },
  acceptDownloads: true,
  locale: 'zh-CN',
  reducedMotion: process.env.REDUCED ? 'reduce' : 'no-preference',
});
const errors = [],
  shots = [],
  clean = (v) =>
    String(v)
      .replaceAll(site.password, '***')
      .replace(/[a-f0-9]{64}/g, '*');
page.on('pageerror', (e) => errors.push(clean(e.message)));
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(clean(m.text()));
});
page.setDefaultTimeout(office ? 70000 : 7500);
async function launch() {
  if (!exe) {
    const native = {
      available: () => true,
      async choose() {
        return chosen;
      },
      async open(file) {
        opened = file;
      },
    };
    return startStudio({ root: path.join(home, 'state'), native });
  }
  const args = ['start', '--no-open', '--data=' + path.join(home, 'data')];
  if (process.argv.includes('--demo')) args.push('--demo');
  processUnderTest = spawn(path.resolve(exe), args, {
    windowsHide: true,
    cwd: home,
    env: { ...process.env, PATH: home, ZENTAO_SYNC_NO_OPEN: '1' },
  });
  done = once(processUnderTest, 'exit');
  const url = await new Promise((resolve, reject) => {
    let data = '';
    const timer = setTimeout(() => reject(Error('未收到本机应用就绪信号')), 12000);
    processUnderTest.stdout.on('data', (chunk) => {
      data += chunk;
      const hit = data.match(/http:\/\/127.0.0.1:\d+\/[a-f0-9]{64}\//);
      if (hit) {
        clearTimeout(timer);
        resolve(hit[0]);
      }
    });
    processUnderTest.stderr.on('data', (chunk) => errors.push(clean(chunk)));
    processUnderTest.once('exit', () => {
      clearTimeout(timer);
      reject(Error('独立程序提前退出'));
    });
  });
  return {
    url,
    stop: async () => {
      if (processUnderTest.exitCode == null) processUnderTest.kill();
      await done;
    },
  };
}
const $ = (sel) => page.locator(sel).first();
const visible = async (sel, timeout) => $(sel).waitFor({ state: 'visible', timeout });
const action = (a) => $('[data-act="' + a + '"]:visible');
const tap = async (a) => action(a).click();
async function ready(sel) {
  await visible(sel);
  await $('#working').waitFor({ state: 'hidden' });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((im) => im.decode().catch(() => {})));
    await Promise.all(
      document
        .getAnimations()
        .filter((anim) => anim.effect.getTiming().iterations !== Infinity)
        .map((anim) => anim.finished.catch(() => {}))
    );
  });
}
async function capture(name, sel = 'h1') {
  await ready(sel);
  await page.mouse.move(0, 0);
  const report = await page.evaluate(() => {
    const holder = document.querySelector('dialog[open]') || document.body;
    const controls = Array.from(holder.querySelectorAll('button,input,a,select')).filter(
      (t) => t.offsetWidth
    );
    return {
      w: document.documentElement.scrollWidth,
      h: document.documentElement.scrollHeight,
      overflow: controls
        .filter(
          (e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.table-viewport,.segments')
        )
        .map((t) => t.getAttribute('data-act') || t.nodeName),
      icons: document.querySelectorAll('svg.icon:empty').length,
      fonts: document.fonts.check('500 14px SC') && document.fonts.check('600 15px Manrope'),
    };
  });
  shots.push({ name, ...report });
  assert.equal(report.w, width, name + ' 整页溢出');
  assert.deepEqual(report.overflow, [], name + ' 控件超出视口');
  assert.equal(report.icons, 0, name + ' 图标缺失');
  assert.ok(report.fonts);
  await page.screenshot({ path: path.join(images, name + '.png') });
}
async function save(a, file) {
  const [d] = await Promise.all([page.waitForEvent('download'), a()]);
  await d.saveAs(file);
  assert.ok(fs.statSync(file).size > 0);
}
async function nav(a) {
  if (width <= 880) await tap('sidebar');
  await tap(a);
}
async function publish(name) {
  await tap('confirm');
  await capture(name, '#dialog[open]');
  await tap('close');
  await tap('confirm');
  await tap('commit');
  await ready('.receipt');
}
async function login() {
  await capture('01-login', '#signin');
  await save(() => page.locator('footer a[download]').first().click(), path.join(home, 'blank.mpp'));
  assert.deepEqual(
    fs.readFileSync(path.join(home, 'blank.mpp')),
    fs.readFileSync(path.join(ROOT, 'templates', '标准项目计划.mpp'))
  );
  await $('[name=server]').fill(site.server);
  await $('[name=account]').fill('lin');
  await $('[name=password]').fill('wrong');
  await tap('reveal');
  assert.equal(await $('[name=password]').getAttribute('type'), 'text');
  await tap('reveal');
  await $('#signin button[type=submit]').click();
  await visible('#login-error:not(:empty)');
  await capture('02-failure', '#signin');
  site.denied = ['execution'];
  await $('[name=password]').fill(site.password);
  await tap('reveal');
  await $('[name=password]').press('Enter');
  await page.locator('#login-error').filter({hasText: '添加执行（迭代）'}).waitFor();
  assert.equal(await $('[name=server]').inputValue(), site.server);
  assert.equal(await $('[name=account]').inputValue(), 'lin');
  assert.equal(await $('[name=password]').inputValue(), '');
  assert.equal(await $('[name=password]').getAttribute('type'), 'password');
  assert.equal(await $('#signin button[type=submit]').isEnabled(), true);
  assert.equal(await page.locator('#project-list').count(), 0);
  await capture('02a-missing-execution', '#signin');
  site.denied = [];
  await $('[name=password]').fill(site.password);
  await $('[name=password]').press('Enter');
  await capture('03-projects', '#project-list');
  if (!exe || (await page.locator('.plan-start').count())) {
    assert.equal(await $('.plan-start h1').innerText(), '主计划工作台');
    assert.ok(await action('new-plan').isVisible());
    assert.ok(await action('discover').isVisible());
    assert.ok(await $('.project-history').isVisible());
  }
  await $('#project-search').fill('missingsearch');
  await capture('04-empty', '#project-list .empty');
  await $('#project-search').fill('7');
  await tap('choose-project');
  await capture('05-guide', '.onboard');
  if (office) await testOffice();
  await tap('more');
  await tap('logout');
  await visible('#signin');
}
async function testOffice() {
  chosen = path.join(home, '星港服务平台.mpp');
  fs.copyFileSync(path.join(ROOT, 'templates', '示例项目计划.mpp'), chosen);
  if (exe) {
    const selected = page
      .waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/file'),
        {
          timeout: 40000,
        }
      )
      .catch(() => null);
    const helper = (retry) =>
      promisify(execFile)(
        process.env.HEXU_TEST_PSH || 'pwsh.exe',
        [
          '-WindowStyle',
          'Hidden',
          '-NoProfile',
          '-NonInteractive',
          '-File',
          path.join(ROOT, 'dev/verify-dialog.ps1'),
        ],
        {
          windowsHide: true,
          timeout: retry ? 7000 : 18000,
          env: {
            ...process.env,
            HEXU_TEST_ROOT: home,
            HEXU_TEST_PLAN: chosen,
            HEXU_TEST_OWNER: String(processUnderTest.pid),
            HEXU_RECHECK_ONLY: retry ? '1' : '0',
          },
        }
      ).catch((e) => {
        throw new Error('隔离窗口未能选择测试文件 ' + String(e.stderr || e.message).slice(-420));
      });
    await tap('file');
    await visible('#working[open]');
    await helper(false);
    for (let i = 0; i < 3; i++) {
      const response = await Promise.race([
        selected,
        new Promise((resolve) => setTimeout(() => resolve(null), 1200)),
      ]);
      if (response) {
        assert.ok(response.ok(), '文件选择被拒绝');
        break;
      }
      await helper(true);
    }
    assert.ok((await selected)?.ok(), 'Windows 选择框一直没有返回选定文件');
    const current = (await (await selected).json()).filePath;
    if (current !== chosen) {
      await ready('.dashboard');
      throw Error('测试文件选择与本次样例不符，停止发布。');
    }
  } else await tap('file');
  await capture('N1-file', '.planrow');
  if (!exe) {
    await tap('open');
    assert.equal(opened, chosen);
  }
  await tap('check');
  await capture('N2-ranges', 'select[data-map="1"]');
  assert.equal(await $('select[data-map="1"]').inputValue(), '21');
  await $('select[data-map="1"]').selectOption('');
  await tap('check-range');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.map), '1');
  await $('select[data-map="1"]').selectOption('21');
  await $('select[data-map="8"]').selectOption('22');
  await tap('check-range');
  await capture('N3-review', '.review');
  await tap('confirm');
  await tap('close');
  assert.equal(site.tasks.length, 0);
  await tap('confirm');
  await tap('commit');
  await capture('N4-result', '.receipt');
  assert.equal(site.tasks.length, 8);
  site.team();
  await tap('check');
  await capture('N5-teams', '.review');
  if (await action('decide-first').count()) {
    await tap('decide-first');
    await capture('N5-impact', '#dialog[open]');
    assert.match(await $('#dialog[open]').innerText(), /拆分|后续排程|排程影响/);
    const afterSplit = page.waitForResponse((r) => r.url().endsWith('/preview'));
    await tap('adopt');
    const received = (await (await afterSplit).json()).preview;
    assert.ok(
      received && !received.counts.issue,
      JSON.stringify(received?.items.filter((i) => i.kind === 'issue'))
    );
    await ready('.review');
    if (received.schedule) {
      await capture('N5-recalculated', '#schedule-block');
      const scheduled = page.waitForResponse((r) => r.url().endsWith('/preview'));
      await $('[data-act=schedule-choice][data-scope=skip]').click();
      const decision = (await (await scheduled).json()).preview;
      assert.equal(decision?.schedule?.choice, 'skip', JSON.stringify(decision?.schedule));
      assert.ok(decision.canApply, JSON.stringify(decision.items.filter((i) => i.code)));
      await ready('[data-scope=skip][aria-pressed=true]');
    }
    await ready('[data-act=commit]');
  }
  await tap('commit');
  await capture('N6-feedback', '.receipt');
  assert.equal(site.tasks.length, 10);
  const nextCheck = page.waitForResponse((r) => r.url().endsWith('/preview'));
  await tap('check');
  const dateCheck = (await (await nextCheck).json()).preview;
  await ready('.review');
  if (dateCheck.schedule?.canPublish) {
    const selected = page.waitForResponse((r) => r.url().endsWith('/preview') && r.ok());
    await $('[data-act=schedule-choice][data-scope=project]').click();
    await selected;
    await ready('[data-act=confirm]');
    await tap('confirm');
    await tap('commit');
    await ready('.receipt');
    await tap('check');
  }
  await visible('.empty');
  assert.ok((await page.locator('body').innerText()).includes('最新状态'));
  await tap('nav-back');
  await visible('.dashboard');
  await nav('transfer');
  await save(() => tap('export'), path.join(home, 'handoff.json'));
  assert.ok(!fs.readFileSync(path.join(home, 'handoff.json'), 'utf8').includes(site.password));
  await tap('close');
  await page.reload();
  await visible('.dashboard');
  await nav('receipt');
  await ready('.receipt');
  assert.equal(await page.locator('.lines [data-act=row]').count(), 16);
  await nav('nav-start');
  await visible('.plan-start');
  await tap('home');
  await visible('.dashboard');
  site.offline = true;
  await tap('check');
  await visible('#login-error:not(:empty)');
  site.offline = false;
  await $('[name=server]').fill(site.server);
  await $('[name=account]').fill('lin');
  await $('[name=password]').fill(site.password);
  await $('[name=password]').press('Enter');
  await ready('.dashboard');
}

async function runDemo() {
  await capture('06-dashboard', '.planrow');
  await nav('templates');
  await capture('07-templates', '#dialog[open]');
  await page.keyboard.press('Escape');
  await nav('help');
  await capture('08-help', '#dialog[open]');
  await tap('close');
  await nav('transfer');
  await capture('09-transfer', '#dialog[open]');
  await tap('close');
  await tap('scope-info');
  await capture('10-scope', '#dialog[open]');
  await tap('close');
  if (width > 880) {
    await tap('sidebar');
    await ready('.mini-rail');
    await tap('sidebar');
  }
  await tap('ranges');
  await capture('11-ranges', '.stage');
  await tap('setup');
  await tap('fold');
  assert.equal(await page.locator('.planrow[data-act=row]').count(), 8);
  await tap('fold');
  await page.keyboard.press('Control+f');
  await page.keyboard.type('zzzz');
  assert.equal(await page.locator('#timeline .empty').count(), 1);
  await $('#task-search').fill('联调');
  await $('#task-search').fill('');
  await $('[data-view="list"]').click();
  await capture('12-list', '.planner.list');
  await $('[data-view="gantt"]').click();
  await page.locator('.planrow[data-index="1"]').first().focus();
  await page.keyboard.press('Enter');
  await capture('13-task', '#dialog[open]');
  await page.keyboard.press('Escape');
  await tap('check');
  await capture('14-first', '.review');
  await tap('detail');
  await capture('15-field', '#dialog[open]');
  await tap('close');
  await publish('16-confirm');
  await capture('17-result', '.receipt');
  await save(() => tap('report'), path.join(home, 'report.html'));
  const report = fs.readFileSync(path.join(home, 'report.html'), 'utf8');
  assert.ok(report.includes('模拟数据') && report.includes('101') && !report.includes(site.password));
  await tap('advance');
  await capture('18-review', '.diffrow.decision');
  await $('button[data-tab=decision][aria-pressed]').click();
  assert.equal(await page.locator('button.diffrow').count(), 1);
  await $('#tabs [data-tab=all]').click();
  await tap('decide-first');
  await visible('#dialog[open]');
  assert.ok(await action('adopt').isDisabled());
  await $('button[data-choice=project]').click();
  await capture('19-conflict', '.compare-cards');
  await page.keyboard.press('Escape');
  await tap('decide');
  await tap('skip');
  await ready('[data-act=revert-choices]');
  await tap('revert-choices');
  await visible('.decision');
  await tap('decide');
  await $('button[data-choice=zentao]').click();
  await tap('adopt');
  await ready('[data-act=confirm]');
  await tap('revert-choices');
  await visible('.decision');
  await tap('decide-first');
  await tap('pick');
  await tap('adopt');
  await capture('20-resolved', '[data-act=confirm]');
  await publish('21-change');
  await capture('22-split', '.receipt');
  assert.equal(await page.locator('.lines [data-act=row]').count(), 17);
  await tap('advance');
  await capture('23-urgent', '.review');
  await publish('24-supplement');
  await capture('25-pending', '.receipt');
  await tap('advance');
  await ready('.review');
  await tap('commit');
  await capture('26-feedback', '.receipt');
  await tap('check');
  await capture('27-clean', '.review .empty');
  await nav('receipt');
  await ready('.receipt');
  await tap('advance');
  await capture('28-people', '.decision');
  assert.equal(await page.locator('.diffrow.decision').count(), 3);
  await tap('decide-first');
  for (const [i, side] of ['project', 'zentao', 'zentao'].entries()) {
    await ready('.person-box');
    assert.ok(await action('adopt').isDisabled());
    await $('button[data-choice="' + side + '"]').click();
    await capture('29-choice-' + i, '.person-box');
    await tap('adopt');
  }
  await ready('[data-act=commit]');
  await tap('commit');
  await capture('30-owner-result', '.receipt');
  await page.locator('.planrow[data-act=row]').filter({ hasText: '#106' }).first().click();
  await capture('31-owner-row', '#dialog[open]');
  assert.ok((await $('#dialog').innerText()).includes('实际完成人'));
  await tap('close');
  await save(() => tap('report'), path.join(home, 'people-report.html'));
  const people = fs.readFileSync(path.join(home, 'people-report.html'), 'utf8');
  assert.ok(people.includes('实际完成人') && people.includes('xu') && !people.includes(site.password));
  await tap('check');
  await capture('32-clean', '.review .empty');
  await nav('receipt');
  await ready('.receipt');
  await tap('advance');
  await tap('demo');
  await ready('.dashboard');
  assert.equal(await page.locator('.lines [data-act=row]').count(), 14);
  await tap('more');
  await capture('28-options', '#dialog[open]');
  await tap('exit');
  await tap('end');
  await visible('.splash h2');
}
try {
  s = await launch();
  await page.goto(s.url);
  if (!process.argv.includes('--demo')) {
    await login();
    await tap('demo');
  }
  const writes = site.calls.filter((c) => c.method !== 'GET').length;
  await runDemo();
  assert.equal(site.calls.filter((c) => c.method !== 'GET').length, writes);
  assert.deepEqual(errors, []);
  if (done) {
    const [status] = await done;
    assert.equal(status, 0);
  }
  console.log('PASS', shots.length, 'screens', width, height);
  fs.writeFileSync(
    path.join(home, 'proof.json'),
    JSON.stringify({ width, height, office, packaged: !!exe, errors, shots }, null, 2)
  );
} catch (e) {
  await page.screenshot({ path: path.join(images, 'error.png') }).catch(() => {});
  console.log(clean(e.stack).slice(0, 850), errors);
  console.log(clean((await page.locator('body').innerText()).slice(-600)));
  process.exitCode = 1;
} finally {
  await browser.close();
  await s?.stop();
  site.close();
}
