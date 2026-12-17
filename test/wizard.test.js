import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockSite } from '../dev/mock-site.js';
import { mergeMSPDI } from '../scripts/merge.js';
import { readMSPDI } from '../scripts/mspdi.js';
const cli = fileURLToPath(new URL('../dev/compat-v2.js', import.meta.url));
const binary = process.env.SYNC_TEST_EXE;
const secretPattern = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\//;

async function launch(t, { mode, ttl = 60 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sync site & ')),
    site = await mockSite();
  const data = path.join(home, '.zentao-sync');
  const args = mode ? [mode, '--no-open'] : [];
  const env = {
    PATH: home,
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    ZENTAO_SYNC_NO_OPEN: '1',
    ZENTAO_SYNC_TIMEOUT_SEC: String(ttl),
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const child = spawn(binary || process.execPath, binary ? args : [cli, ...args], {
    windowsHide: true,
    cwd: home,
    env,
  });
  const done = once(child, 'exit');
  let output = '',
    url;
  t.after(async () => {
    if (child.exitCode == null) child.kill();
    await done;
    site.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 2 });
    assert.ok(!output.includes(site.token) && !output.includes(site.password));
  });
  url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('服务未启动')), 8000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const link = output.match(secretPattern)?.[0];
      if (link) {
        clearTimeout(timeout);
        resolve(link);
      }
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('exit', () => {
      clearTimeout(timeout);
      reject(Error('服务意外退出'));
    });
    child.on('error', reject);
  });
  const origin = new URL(url).origin;
  async function api(route, body, extra = {}) {
    const bin = Buffer.isBuffer(body);
    const request = {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin, 'content-type': bin ? 'application/octet-stream' : 'application/json', ...extra },
      body: bin ? body : body === null ? undefined : JSON.stringify(body),
    };
    const res = await fetch(url + route, request);
    const text = await res.text();
    assert.ok(!text.includes(site.token) && !text.includes(site.password), '浏览器不应该收到登录秘密');
    return JSON.parse(text);
  }
  const login = (account = 'demo') => api('login', { server: site.server, account, password: site.password });
  const select = (projectID = 7, executionID = 21) => api('save', { projectID, executionID });
  const start = async () => {
    assert.equal((await login()).ok, true);
    const { scope } = await select();
    const exported = await api('export', { scope: scope.key });
    const file = exported.latest.file;
    const original = fs.readFileSync(file, 'utf8');
    const syncId = readMSPDI(original).syncId;
    const changed = Buffer.from(
      mergeMSPDI(original, {
        syncId,
        execution: site.exec,
        updates: [{ id: '101', fields: { name: '核对汇总' } }],
      })
    );
    const input = await api('input?name=demo.xml', changed, { 'x-scope': scope.key });
    const plan = () => api('plan', { scope: scope.key, upload: input.key, options: { direction: 'both' } });
    const apply = (p, bytes = changed, decision = 'write') =>
      api('apply', bytes, { 'x-scope': scope.key, 'x-preview': p.key, 'x-decision': decision });
    return { scope, exported, original, changed, plan, apply };
  };
  return { child, home, site, data, done, api, url, origin, login, select, start };
}

test('无参数即打开本机助手，默认不要求外部 CLI 或已存在的配置', async (t) => {
  const w = await launch(t);
  const response = await fetch(w.url);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const html = await response.text();
  assert.match(html, /连接禅道/);
  assert.ok(!html.includes('node scripts'));
  assert.equal((await w.api('state')).loggedIn, false);
  assert.deepEqual(w.site.requests, []);
  assert.equal((await w.api('exit', {})).closed, true);
  assert.equal((await w.done)[0], 0);
});

test('本机服务拒绝缺少临时地址、外部来源、非法编码和未授权的下载', async (t) => {
  const w = await launch(t);
  assert.equal((await fetch(w.origin + '/')).status, 403);
  assert.equal((await fetch(w.url + 'projects', { headers: { origin: 'https://invalid.test' } })).status, 403);
  assert.equal((await fetch(w.url + 'save', { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await fetch(w.url + '%ZZ')).status, 400);
  const req = http.get(w.url, { headers: { Host: 'other.test' } });
  const [bad] = await once(req, 'response');
  bad.resume();
  assert.equal(bad.statusCode, 403);
  assert.equal((await w.api('download?file=auth.json')).ok, false);
  assert.equal((await w.api('save', { projectID: 7, executionID: 21 })).ok, false);
  assert.equal(w.site.requests.length, 0);
});

test('登录出错不留密码，选择时按项目过滤并阻止提交其他迭代', async (t) => {
  const w = await launch(t);
  const bad = await w.api('login', { server: w.site.server, account: 'demo', password: 'incorrect-input' });
  assert.equal(bad.ok, false);
  assert.doesNotMatch(bad.error, /incorrect-input|sensitive/);
  assert.equal(fs.existsSync(path.join(w.data, 'auth.json')), false);
  assert.equal((await w.login()).ok, true);
  assert.ok(!fs.readFileSync(path.join(w.data, 'auth.json'), 'utf8').includes(w.site.password));
  assert.equal((await w.api('projects')).projects[0].end, '长期');
  assert.deepEqual(
    (await w.api('executions?project=7')).executions.map((e) => e.id),
    [21, 22]
  );
  assert.equal((await w.select(7, 31)).ok, false);
  assert.equal((await w.select(7, true)).ok, false);
  assert.equal((await w.select(99, 21)).ok, false);
  assert.equal(fs.existsSync(path.join(w.data, 'config.json')), false);
  assert.equal(w.site.writes.length, 0);
});

test('setup 原子保存白名单，保留原配置与未知键，成功退出时完成响应', async (t) => {
  const w = await launch(t, { mode: 'setup' });
  const file = path.join(w.data, 'config.json');
  await w.login();
  fs.writeFileSync(file, '{"allowedProjects":[true]}');
  assert.equal((await w.select()).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"allowedProjects":[true]}');
  fs.writeFileSync(file, '\ufeff{"allowedProjects":[8],"comment":"已有项目"}');
  assert.equal((await w.select()).closed, true);
  assert.equal((await w.done)[0], 0);
  const cfg = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(cfg.allowedProjects, [8, 7]);
  assert.equal(cfg.defaultExecution, '21');
  assert.equal(cfg.comment, '已有项目');
});

test('同一台电脑切换登录账号后隔离选择，旧预览不能跨身份执行', async (t) => {
  const w = await launch(t),
    c = await w.start(),
    p = await c.plan();
  await w.login('second');
  assert.equal((await w.api('projects')).scope, null);
  await w.select(8, 31);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.data, 'config.json'))).allowedProjects, [8]);
  assert.equal((await c.apply(p)).ok, false);
  await w.login();
  const a = await w.api('projects');
  assert.equal(a.defaultExecution, 21);
  const b = await w.select();
  assert.equal(b.latest.key, c.exported.latest.key);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.data, 'config.json'))).allowedProjects, [7]);
  assert.equal(w.site.writes.length, 0);
});

test('网页只能提交当前预览，拒绝确认范围错误、失效预览与预演后另存', async (t) => {
  const w = await launch(t),
    c = await w.start();
  const a = await c.plan(),
    b = await c.plan();
  assert.equal(a.writeCount, 1);
  assert.equal((await c.apply(a)).ok, false);
  assert.equal((await c.apply(b, c.changed, 'local')).ok, false);
  assert.equal((await c.apply(b, Buffer.concat([c.changed, Buffer.from(' ')]))).ok, false);
  assert.equal((await c.apply(b)).ok, false);
  assert.equal((await w.api('export', { scope: c.scope.key })).ok, false);
  assert.equal(w.site.writes.length, 0);
  const p = await c.plan(),
    r = await c.apply(p);
  assert.equal(r.result.verified, true);
  assert.equal((await c.apply(p)).ok, false);
  assert.equal(w.site.writes.length, 1);
});

test('只在禅道更新或新增时，报告展示两项变化且不含令牌、确认码或可执行内容', async (t) => {
  const w = await launch(t),
    c = await w.start();
  w.site.rows[0].deadline = '2026-12-17';
  w.site.rows.push({ ...w.site.rows[0], id: 119, name: '<img src=x onerror="bad()">新增 & 核对' });
  const p = await w.api('plan', {
    scope: c.scope.key,
    latest: c.exported.latest.key,
    options: { direction: 'pull' },
  });
  assert.equal(p.writeCount, 0);
  assert.equal(p.counts.pull, 2);
  const resp = await fetch(w.url + 'report?scope=' + c.scope.key + '&key=' + p.key);
  const html = await resp.text();
  assert.match(html, /2026-12-17/);
  assert.match(html, /新增 &amp; 核对/);
  assert.doesNotMatch(html, /<script|<img src|\.json|无需处理|文件与禅道现状一致/);
  assert.ok(!html.includes(w.site.token) && !html.includes(w.site.password));
  const result = await w.api('apply', null, {
    'x-scope': c.scope.key,
    'x-preview': p.key,
    'x-decision': 'local',
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.result.verified, true);
  assert.equal(w.site.writes.length, 0);
});

test('超时后即使登录接口刚返回也不保存登录信息', async (t) => {
  const w = await launch(t, { mode: 'login', ttl: 1 });
  let release;
  w.site.loginDelay = new Promise((res) => {
    release = res;
  });
  const p = w.login().catch(() => null);
  const [code] = await w.done;
  release();
  await p;
  assert.equal(code, 1);
  assert.equal(fs.existsSync(path.join(w.data, 'auth.json')), false);
});

test('网页遇到写入拒绝显示未完成，保留原批次，不自动重试', async (t) => {
  const w = await launch(t),
    c = await w.start();
  const p = await c.plan();
  w.site.reject = true;
  const r = await c.apply(p);
  assert.equal(r.result.verified, false);
  assert.equal(r.result.success, false);
  assert.equal(r.latest.key, c.exported.latest.key);
  assert.equal(w.site.writes.length, 1);
  assert.doesNotMatch(r.result.failures[0].message, /sensitive/);
  assert.equal((await c.apply(p)).ok, false);
});
test('本机设置损坏后先显示提示，仅明确确认且配置未改变时才备份并重设', async (t) => {
  const w = await launch(t);
  const file = path.join(w.data, 'config.json');
  await w.login();
  fs.writeFileSync(file, '{"partial"');
  const first = await w.api('projects');
  assert.ok(first.repair);
  assert.equal((await w.select()).ok, false);
  fs.writeFileSync(file, '{"another');
  const save = (repair) => w.api('save', { projectID: 7, executionID: 21, repair });
  assert.equal((await save(first.repair)).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"another');
  const second = await w.api('projects');
  const r = await save(second.repair);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).allowedProjects, [7]);
  const backups = path.join(w.data, 'backups');
  assert.equal(fs.readFileSync(path.join(backups, fs.readdirSync(backups)[0]), 'utf8'), '{"another');
  assert.equal(w.site.writes.length, 0);
});
test('仅登录未选迭代就退出 setup，返回未完成且不会保存项目设置', async (t) => {
  const w = await launch(t, { mode: 'setup' });
  await w.login();
  await w.api('exit', {});
  assert.equal((await w.done)[0], 2);
  assert.equal(fs.existsSync(path.join(w.data, 'config.json')), false);
});
test('选择的迭代已有上次结果时，必须确认同一批次才可重新导出', async (t) => {
  const w = await launch(t),
    c = await w.start();
  const restart = (key) => w.api('export', { scope: c.scope.key, replace: key });
  const a = await restart(c.exported.latest.key);
  assert.equal(a.ok, true);
  assert.notEqual(a.latest.key, c.exported.latest.key);
  assert.equal(fs.readFileSync(c.exported.latest.file, 'utf8'), c.original);
  assert.equal((await restart(c.exported.latest.key)).ok, false);
  assert.equal((await c.plan()).ok, false);
  assert.equal(w.site.writes.length, 0);
});
test('关联历史损坏后可更换其他迭代，但不能重新导出覆盖或继续提交损坏的批次', async (t) => {
  const w = await launch(t),
    c = await w.start();
  fs.writeFileSync(path.join(w.data, 'states', c.exported.latest.key + '.json'), '{}');
  const state = await w.api('state');
  assert.match(state.historyError, /同步记录/);
  assert.equal((await w.api('export', { scope: c.scope.key })).ok, false);
  assert.equal((await c.plan()).ok, false);
  assert.equal((await w.select(8, 31)).ok, true);
  assert.equal(w.site.writes.length, 0);
});
