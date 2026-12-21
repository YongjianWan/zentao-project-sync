import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { startStudio } from '../scripts/studio.js';
import { fixture, sampleRow } from '../dev/fixture31.js';

/** 通过本机实际 HTTP 路由检查。用户、MPP 和禅道都是测试替身，不读任何安装实例。 */
async function launch(t) {
  const f = fixture(t, [], { sig: true }),
    token = randomUUID(),
    password = randomUUID();
  const zen = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname.replace(/^\/api\.php\/v[12]\//, '');
    const send = (x, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(x));
    };
    if (route === 'tokens' && input.account === 'pm' && input.password === password) return send({ token });
    if (req.headers.token !== token) return send({}, 401);
    if (route === 'user') return send({ profile: { account: 'pm' } });
    if (route === 'projects') return send({ projects: f.projects });
    if (route === 'executions') return send({ executions: f.executions });
    if (/^executions\/\d+\/tasks$/.test(route)) return send({ tasks: f.tasks });
    if (/^tasks\/\d+$/.test(route)) return send({ task: await f.api.getTask(route.split('/')[1]) });
    if (route === 'tasks' && req.method === 'POST')
      return send({ status: 'success', ...(await f.api.createTask(input)) }, 201);
    if (route === 'users') return send({ users: [...f.users, { account: 'outsider', realname: '外部' }] });
    return send({}, 404);
  });
  zen.listen(0, '127.0.0.1');
  await once(zen, 'listening');
  t.after(() => {
    zen.close();
    zen.closeAllConnections();
  });
  f.site = 'http://127.0.0.1:' + zen.address().port;
  const selected = path.join(f.root, '星港系统项目.mpp');
  const native = {
    available: () => true,
    savePlan: async () => (f.cancel ? null : selected),
    choose: async () => f.candidate || selected,
    async open(file) {
      assert.equal(file, selected);
      f.opened = true;
    },
  };
  const studio = await startStudio({
    native,
    bridge: f.office,
    provision: f.siteApi,
    rememberLogin: false,
    root: path.join(f.root, 'cache'),
  });
  t.after(() => studio.stop());
  let sid = '';
  const call = async (endpoint, payload = {}) => {
    const r = await fetch(
      studio.url + endpoint,
      endpoint === 'state'
        ? {}
        : {
            method: 'POST',
            headers: {
              origin: new URL(studio.url).origin,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ session: sid, ...payload }),
          }
    );
    const v = await r.json();
    assert.ok(!JSON.stringify(v).includes(password) && !JSON.stringify(v).includes(token));
    if (v.session) sid = v.session;
    return { ...v, http: r.status };
  };
  const ok = async (...args) => {
    const v = await call(...args);
    assert.ok(v.ok, v.error);
    return v;
  };
  await ok('state');
  const login = async () => ok('login', { server: f.site, account: 'pm', password });
  const initial = await login();
  assert.ok(initial.capabilities.projectFirst && initial.projects.length === 0 && !initial.project);
  function fill(data) {
    const bytes = fs.readFileSync(selected),
      body = JSON.parse(bytes.subarray(8).toString('utf8'));
    body.rows = data;
    fs.writeFileSync(selected, Buffer.concat([bytes.subarray(0, 8), Buffer.from(JSON.stringify(body))]));
  }
  return Object.assign(f, { call, ok, login, fill, selected });
}
test('工作台真实路由从零项目到一键首发，不接收页面提交的任意路径和任务数据', async (t) => {
  const x = await launch(t);
  x.cancel = true;
  assert.equal((await x.ok('plan/create', { confirm: true })).cancelled, true);
  assert.equal(fs.existsSync(x.selected), false);
  x.cancel = false;
  assert.equal((await x.call('plan/create')).ok, false);
  const blank = await x.ok('plan/create', { confirm: true, path: x.file });
  assert.equal(blank.selectedPlan.kind, 'empty');
  assert.ok(x.opened);
  assert.equal(blank.directoryCount, 5);
  assert.equal((await x.ok('inspect')).rows.length, 0);
  x.fill([sampleRow(1, { name: '外部实现', vendor: '演练单位', estimate: 2 })]);
  assert.equal((await x.ok('inspect')).selectedPlan.kind, 'new');
  const { draft } = await x.ok('project/preview');
  assert.equal(draft.project.name, '星港系统项目');
  assert.equal(x.writes.length, 0);
  assert.deepEqual(
    draft.members.map((m) => m.account),
    ['chen', 'pm']
  );
  const denied = await x.call('project/commit', { token: draft.token, confirm: false });
  assert.equal(denied.http, 409);
  assert.equal(x.writes.length, 0);
  const v = await x.ok('project/commit', {
    token: draft.token,
    confirm: true,
    project: { name: '别的项目' },
  });
  assert.equal(v.project.name, '星港系统项目');
  assert.equal(v.selectedPlan.kind, 'bound');
  assert.equal(v.result.created, 1);
  assert.equal(v.result.rows[0].id, '101');
  assert.equal((await x.call('project/commit', { token: draft.token, confirm: true })).ok, false);
  assert.equal((await x.ok('preview')).preview.canApply, false);
  assert.equal(x.tasks.length, 1);
  assert.equal(x.tasks[0].estimate, '2');
  await x.ok('logout');
  const again = await x.login();
  assert.equal(again.project.id, '31');
  assert.ok(again.selectedPlan?.available);
  assert.equal((await x.ok('file', { discover: true })).selectedPlan.kind, 'bound');
});
test('新计划生成受权限和站点目录约束，异常后重试不丢当前会话', async (t) => {
  const x = await launch(t);
  const orig = x.siteApi.listInternalUsers;
  const fail = async () => {
    throw Object.assign(new Error('暂时无法读取人员'), { http: 503 });
  };
  x.siteApi.listInternalUsers = fail;
  assert.equal((await x.call('plan/create', { confirm: true })).http, 503);
  assert.ok(!fs.existsSync(x.selected));
  x.siteApi.listInternalUsers = orig;
  await x.ok('plan/create', { confirm: true });
  x.fill([sampleRow(1)]);
  await x.ok('inspect');
  const p = await x.ok('project/preview');
  x.siteApi.listInternalUsers = fail;
  assert.equal((await x.call('project/commit', { token: p.draft.token, confirm: true })).http, 503);
  for (let i = 0; i < 2; i++) assert.equal((await x.call('project/preview')).http, 503);
  x.siteApi.listInternalUsers = orig;
  assert.ok((await x.ok('project/preview')).draft.canApply);
  assert.equal(x.writes.length, 0);
});
test('切换文件、身份或进入模拟会话一律废弃首发令牌，收回演示后保留未发文件', async (t) => {
  const x = await launch(t);
  await x.ok('plan/create', { confirm: true });
  x.fill([sampleRow(1)]);
  await x.ok('inspect');
  const p = await x.ok('project/preview');
  assert.ok((await x.ok('demo')).demo);
  assert.equal((await x.call('project/commit', { token: p.draft.token, confirm: true })).ok, false);
  const v = await x.ok('leave');
  assert.ok(v.selectedPlan);
  await x.ok('inspect');
  assert.equal((await x.call('project/commit', { token: p.draft.token, confirm: true })).ok, false);
  assert.equal(x.writes.length, 0);
});
test('主文件移动后仍依据 3.1 目录校验，不接受外部账号充当内部指派', async (t) => {
  const x = await launch(t);
  await x.ok('plan/create', { confirm: true });
  x.fill([sampleRow(1)]);
  await x.ok('inspect');
  const p = await x.ok('project/preview');
  assert.equal((await x.ok('project/commit', { token: p.draft.token, confirm: true })).result.created, 1);
  const rows = (await x.office.readPlan(x.selected)).rows;
  x.fill([...rows, sampleRow(2, { owner: 'outsider' })]);
  const moved = path.join(x.root, '同一计划更名.mpp');
  fs.renameSync(x.selected, moved);
  x.candidate = moved;
  const found = await x.ok('file', { discover: true });
  assert.equal(found.selectedPlan.kind, 'bound');
  const q = await x.ok('preview');
  assert.equal(q.preview.counts.create, 0);
  assert.ok(q.preview.items.some((i) => i.kind === 'issue'));
  assert.equal(x.tasks.length, 1);
});
