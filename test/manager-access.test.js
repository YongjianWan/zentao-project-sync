import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mockSite, managerProfile } from '../dev/mock-site.js';
import { startStudio } from '../scripts/studio.js';
import { recall, remember } from '../scripts/desktop.js';

// 本机随机凭据和 HTTP 服务。不接触默认用户目录、真实账号或 Project。
async function setup(t) {
  const site = await mockSite();
  t.after(() => site.close());
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hx-login-'));
  const open = async () => {
    const studio = await startStudio({ root, rememberLogin: true });
    t.after(() => studio.stop());
    let session;
    async function call(route, body) {
      const res = await fetch(studio.url + route, body === undefined ? {} : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: new URL(studio.url).origin },
        body: JSON.stringify({ session, ...body }),
      });
      const text = await res.text();
      assert.ok(!text.includes(site.token) && !text.includes(site.password) && !text.includes('"rights"'));
      const data = JSON.parse(text);
      if (data.session) session = data.session;
      return { ...data, http: res.status };
    }
    const sign = (account = 'demo', remember = false, extra = {}) =>
      call('login', { server: site.server, password: site.password, account, remember, ...extra });
    return { call, sign, close: studio.stop };
  };
  return { site, root, open };
}

for (const [kind, label] of [['project', '创建项目'], ['execution', '添加执行（迭代）'], ['task', '创建任务']]) {
  test('登录缺少' + label + '时不给工作台数据、不记住、不写入，换有权限的账号可继续', async t => {
    const { site, root, open } = await setup(t);
    const { call, sign } = await open();
    const initial = await call('state');
    site.denied = [kind];
    const denied = await sign('demo', true, { rights: managerProfile('demo').rights, admin: true });
    assert.equal(denied.http, 403);
    assert.ok(denied.login && denied.error.includes(label));
    assert.notEqual(denied.session, initial.session);
    assert.ok(!denied.projects && !denied.server && !denied.account && !denied.selectedPlan);
    assert.equal(site.permissionChecks, 1);
    assert.equal(site.requests.includes('/projects'), false);
    assert.equal(fs.existsSync(path.join(root, 'login.dat')), false);
    assert.equal((await call('state')).loggedIn, false);
    assert.equal((await call('plan/create', { confirm: true })).http, 401);
    assert.equal((await call('select', { projectId: '7' })).http, 401);
    const calls = site.requests.length;
    assert.equal((await call('demo', {})).demo, true);
    assert.equal((await call('leave', {})).loggedIn, false);
    assert.equal(site.requests.length, calls);
    site.denied = [];
    const allowed = await sign('second');
    assert.ok(allowed.loggedIn && allowed.projects.length > 0 && allowed.account === 'second');
    assert.equal((await call('select', { session: denied.session, projectId: '7' })).http, 409);
    assert.equal(site.writes.length, 0);
  });
}

test('权限取自当前身份，管理组称谓不放行，缺项一次说全，显式真值与站点管理员可以登录', async t => {
  const { site, open } = await setup(t);
  const { call, sign } = await open();
  await call('state');
  site.permissionData = {
    profile: { account: 'demo', role: { name: '项目经理' }, admin: false },
    rights: { admin: true, rights: { project: { create: '0' }, execution: { create: false } } },
  };
  const result = await sign();
  assert.equal(result.http, 403);
  assert.match(result.error, /创建项目.*添加执行.*创建任务/);
  site.permissionData.rights.rights = { project: { create: 1 }, execution: { create: '1' }, task: { create: true } };
  assert.equal((await sign()).loggedIn, true);
  site.permissionData = { profile: { account: 'demo', admin: true }, rights: { rights: [] } };
  assert.equal((await call('state')).loggedIn, true);
  site.permissionData = managerProfile('other');
  assert.equal((await call('state')).http, 403);
  assert.equal((await call('state')).loggedIn, false);
  assert.equal(site.writes.length, 0);
});

test('过期、限流、权限接口缺失或返回异常均不放行，不把网络异常报成缺少权限', async t => {
  const { site, open } = await setup(t);
  const { call, sign } = await open();
  await call('state');
  for (const status of [401, 403, 404, 405, 429, 500]) {
    site.permissionStatus = status;
    const result = await sign();
    assert.equal(result.http, [401, 403].includes(status) ? status : 503);
    assert.ok(result.login && !result.projects && !result.error.includes('缺少「'));
  }
  site.permissionStatus = 200;
  for (const data of [
    {profile: {account:'demo'}},
    {profile: {account:'demo'}, rights: {rights:'all'}},
    {...managerProfile('demo'), result:'fail'},
    {...managerProfile('demo'), ok:false},
    {profile: {account:'demo'}, rights:{rights:{project:{create:'false'}}}},
  ]) {
    site.permissionData = data;
    assert.equal((await sign()).http, 503);
    assert.equal((await call('state')).loggedIn, false);
  }
  assert.equal(site.requests.includes('/projects'), false);
  site.permissionData = managerProfile('demo');
  site.deny = true;
  assert.equal((await sign()).http, 403);
  assert.equal((await call('state')).loggedIn, false);
  site.deny = false;
  assert.equal((await sign()).loggedIn, true);
  assert.equal(site.writes.length, 0);
});

test('从演示返回必须复核原账号，不可恢复已失权的工作台', async t => {
  const { site, open } = await setup(t);
  const { call, sign } = await open();
  await call('state');
  assert.equal((await sign()).loggedIn, true);
  assert.equal((await call('demo', {})).demo, true);
  site.denied = ['task'];
  const result = await call('leave', {});
  assert.ok(result.login && result.http === 403);
  assert.equal((await call('state')).loggedIn, false);
  assert.equal(site.writes.length, 0);
});

test('记住登录每次启动重查，离线拒绝进入但保留密文，明确撤权后不再恢复',
  { skip: process.platform !== 'win32' }, async t => {
    const { site, root, open } = await setup(t);
    let app = await open();
    await app.call('state');
    assert.ok((await app.sign('demo', true)).loggedIn);
    await app.close();
    const stored = fs.readFileSync(path.join(root, 'login.dat'));
    assert.ok(stored.length && !stored.includes(site.token) && !stored.includes(site.password));
    app = await open();
    assert.ok((await app.call('state')).loggedIn);
    await app.close();
    site.permissionStatus = 503;
    app = await open();
    assert.equal((await app.call('state')).http, 503);
    assert.ok(fs.readFileSync(path.join(root, 'login.dat')).equals(stored));
    await app.close();
    site.requests.length = 0;
    site.permissionStatus = 200;
    site.denied = ['execution'];
    app = await open();
    const state = await app.call('state');
    assert.equal(state.http, 403);
    assert.ok(state.login && state.error.includes('添加执行') && !state.account);
    assert.equal(site.permissionChecks, 4);
    assert.equal(site.requests.includes('/projects'), false);
    assert.equal((await app.call('state')).loggedIn, false);
    assert.equal(await recall(root), null);
    await app.close();
    await remember(root, {account:'demo',server:site.server,token:site.token});
    site.access = false;
    app = await open();
    assert.equal((await app.call('state')).http, 401);
    assert.equal(await recall(root), null);
    assert.equal(site.writes.length, 0);
  });
