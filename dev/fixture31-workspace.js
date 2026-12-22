import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { startStudio } from '../scripts/studio.js';
import { fixture, sampleRow } from './fixture31.js';
import { managerProfile } from './mock-site.js';

/** 临时站点与模拟身份。默认模拟 MPP，显式传入 Office 桥时只操作隔离的测试文件。 */
export async function launch(t, desktopShell = false, bridge = null) {
  const f = fixture(t, [], { sig: true }),
    token = randomUUID(),
    password = randomUUID();
  let actor = 'pm';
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
    if (route === 'tokens' && ['pm', 'chen'].includes(input.account) && input.password === password) {
      actor = input.account;
      return send({ token });
    }
    if (req.headers.token !== token) return send({}, 401);
    if (route === 'user' && url.searchParams.get('fields') === 'rights')
      return send(managerProfile(actor, f.denied));
    if (route === 'projects') return send({ projects: f.projects });
    if (route === 'executions') return send({ executions: f.executions });
    if (/^executions\/\d+\/tasks$/.test(route))
      return send({ tasks: f.tasks.filter(row => row.execution === route.split('/')[1]) });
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
    desktopShell,
    available: () => true,
    savePlan: async () => (f.cancel ? null : f.nextFile || selected),
    choose: async () => f.cancel ? null : f.candidate || selected,
    async open(file) {
      assert.equal(file, f.nextFile || selected);
      f.opened = true;
    },
  };
  if (desktopShell) f.office.assertReady = async () => {};
  const studio = await startStudio({
    native,
    bridge: bridge || f.office,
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
  const login = async (account = 'pm') => ok('login', { server: f.site, account, password });
  const initial = await login();
  assert.ok(initial.capabilities.projectFirst && initial.projects.length === 0 && !initial.project);
  function fill(data, target = selected) {
    const bytes = fs.readFileSync(target),
      body = JSON.parse(bytes.subarray(8).toString('utf8'));
    body.rows = data;
    fs.writeFileSync(target, Buffer.concat([bytes.subarray(0, 8), Buffer.from(JSON.stringify(body))]));
  }
  return Object.assign(f, { call, ok, login, fill, selected, native, studio });
}
export async function publishFixture(x, name) {
  const target = path.join(x.root, name + '.mpp');
  x.nextFile = target;
  await x.ok('plan/create', { confirm: true });
  x.fill([sampleRow(1, { owner: 'pm', name: name + '的唯一任务' })], target);
  await x.ok('inspect');
  const { draft } = await x.ok('project/preview');
  assert.equal(draft.canApply, true);
  const post = await x.ok('project/commit', { confirm: true, token: draft.token });
  return { file: target, id: post.project.id, task: post.result.rows[0].id, bytes: fs.readFileSync(target) };
}
