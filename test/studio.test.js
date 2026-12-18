import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startStudio } from '../scripts/studio.js';
import { mockSite } from '../dev/mock-site.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function session(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hx-test-'));
  const studio = await startStudio({ root, rememberLogin: false, demoOnly: true, ...options });
  t.after(() => studio.stop());
  const url = studio.url;
  const call = async (route, body, origin = new URL(url).origin) => {
    const res = await fetch(
      url + route,
      body
        ? {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', origin },
          }
        : {}
    );
    if (res.status === 403) return { status: 403, ok: false };
    return res.json();
  };
  const initial = await call('state');
  let sid = initial.session;
  const send = async (route, body = {}) => {
    const { ok, error, session, ...r } = await call(route, { session: sid, ...body });
    if (session) sid = session;
    if (!ok) throw new Error(error || '拒绝访问');
    return r;
  };
  return { initial, send, call, url };
}
test('桌面服务仅接受当前会话和本机同源操作，演示无权读取主文件、站点和凭据', async (t) => {
  const { url, call, send, initial } = await session(t);
  assert.ok(initial.demoOnly);
  assert.equal((await fetch(new URL('/state', url))).status, 403);
  assert.equal((await call('file', {}, 'https://invalid.example')).status, 403);
  await assert.rejects(send('login', { account: 'stranger' }), /退出演示/);
  await assert.rejects(send('file'), /实际文件/);
  await assert.rejects(send('open'), /主计划/);
  await assert.rejects(send('export'), /未找到/);
  await assert.rejects(send('preview', { session: 'wrong' }), /刷新/);
  for (const template of ['template', 'example']) {
    const res = await fetch(url + template);
    assert.equal(res.status, 200);
    assert.equal(
      Buffer.from(await res.arrayBuffer())
        .subarray(0, 8)
        .toString('hex'),
      'd0cf11e0a1b11ae1'
    );
  }
});
for (const side of ['zentao', 'project'])
  test('桌面服务五轮完整演示，保留 ' + side + ' 的截止日期和稳定编号', async (t) => {
    const { send } = await session(t);
    const publish = async (preview) => {
      assert.ok(preview.canApply, JSON.stringify(preview.items));
      const submit = { token: preview.token, confirm: true };
      await assert.rejects(send('commit', { ...submit, confirm: false }), /失效/);
      const { result } = await send('commit', submit);
      await assert.rejects(send('commit', submit), /失效/);
      assert.equal((await send('preview')).preview.canApply, false);
      assert.ok(result.rows.every((r) => !('stamp' in r) && !('key' in r)));
      return result;
    };
    const first = await send('preview', { mapping: { 1: 21, 8: 22 } });
    assert.equal(first.preview.counts.create, 9);
    const r = await publish(first.preview);
    assert.equal(r.created, 9);
    await send('advance');
    const check = await send('preview');
    assert.equal(check.preview.canApply, false);
    const conflict = check.preview.items.find((i) => i.kind === 'conflict');
    assert.equal(conflict.field, 'finish');
    const review = await send('preview', { choices: { [conflict.code]: side } });
    const next = await publish(review.preview);
    assert.equal(next.added, 3);
    assert.equal(next.rows.filter((r) => r.parentUid === 2).length, 3);
    assert.equal(next.rows.find((r) => r.uid === 4).finish, side === 'project' ? '2027-01-12' : '2027-01-13');
    assert.equal(next.rows.find((r) => r.uid === 3).consumed, 3);
    assert.equal(next.rows.find((r) => r.id === '101').progress, 50);
    assert.equal(next.rows.find((r) => r.id === '110').owner, 'xu');
    assert.equal(next.rows.find((r) => r.id === '110').assignee, 'lin');
    await send('advance');
    const added = await publish((await send('preview')).preview);
    assert.equal(added.created, 1);
    assert.equal(added.rows.find((r) => r.uid === 3).status, '已关闭');
    await send('advance');
    const done = await publish((await send('preview')).preview);
    assert.equal(done.rows.find((r) => r.uid === 25).consumed, 2);
    assert.equal(done.rows.find((r) => r.uid === 25).status, '已完成');
    assert.equal(done.rows.find((r) => r.id === '113').finishedBy, 'lin');
    assert.equal(done.rows.find((r) => r.id === '113').assignee, 'chen');
    await send('advance');
    const people = (await send('preview')).preview.items.filter((t) => t.field === 'owner' && t.code);
    assert.equal(people.length, 3);
    assert.equal(people.find((t) => t.id === '106').finishedBy, 'xu');
    assert.equal(people.find((t) => t.id === '105').projectAction, 'push');
    const choices = Object.fromEntries(people.map((t) => [t.code, side]));
    const applied = await publish((await send('preview', { choices })).preview);
    const row = (id) => applied.rows.find((r) => r.id === id);
    assert.equal(row('106').owner, side === 'zentao' ? 'xu' : 'chen');
    assert.equal(row('106').assignee, '');
    assert.equal(row('106').finishedBy, 'xu');
    assert.equal(row('105').owner, side === 'zentao' ? 'chen' : 'lin');
    assert.equal(row('105').assignee, row('105').owner);
    assert.equal(row('104').owner, side === 'zentao' ? 'chen' : 'lin');
    assert.equal(row('104').assignee, 'chen');
    await assert.rejects(send('advance'), /最后一轮/);
    for (const before of r.rows.filter((r) => r.id))
      assert.equal(done.rows.find((r) => r.uid === before.uid).id, before.id);
  });
test('隔离 REST 登录、失效、账号与权限复核，阶段不归属拒绝', async (t) => {
  const local = await mockSite();
  t.after(() => local.close());
  const { send, initial } = await session(t, { demoOnly: false });
  assert.equal(initial.loggedIn, false);
  await assert.rejects(send('select', { projectId: '7' }), /登录|拒绝/);
  const auth = { account: 'demo', server: local.server, password: local.password };
  await assert.rejects(send('login', { ...auth, password: 'wrong' }), /拒绝/);
  const data = await send('login', auth);
  assert.ok(data.loggedIn && !JSON.stringify(data).includes(local.token));
  await assert.rejects(send('select', { projectId: '99' }), /拒绝/);
  const ready = await send('select', { projectId: '7' });
  assert.equal(ready.executions.length, 2);
  assert.equal(ready.available, false);
  local.access = false;
  await assert.rejects(send('select', { projectId: '7' }), /登录/);
  assert.equal(local.writes.length, 0);
});

test(
  'Windows 记住登录只保存当前用户的 DPAPI 密文，退出后失效',
  { skip: process.platform !== 'win32' },
  async () => {
    const { remember, recall, forget } = await import('../scripts/desktop.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexu-credential-'));
    const fake = { account: 'sample-local', server: 'https://example.invalid', token: 'not-a-real-token' };
    await remember(dir, { ...fake, password: 'must-not-be-stored' });
    const stored = fs.readFileSync(path.join(dir, 'login.dat'), 'utf8');
    assert.ok(stored && !stored.includes(fake.account) && !stored.includes(fake.token));
    assert.deepEqual(await recall(dir), fake);
    forget(dir);
    assert.equal(await recall(dir), null);
  }
);
test('旧会话、无权访问和过期均不得续用；错误密码可以直接重试', async (t) => {
  const site = await mockSite();
  t.after(() => site.close());
  const { send, call, initial } = await session(t, { demoOnly: false });
  const bad = await call('login', {
    session: initial.session,
    server: site.server,
    account: 'demo',
    password: 'incorrect',
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.session);
  const info = await call('login', {
    session: bad.session,
    server: site.server,
    account: 'demo',
    password: site.password,
  });
  assert.ok(info.loggedIn);
  assert.equal((await call('select', { session: initial.session, projectId: '7' })).ok, false);
  const out = await call('logout', { session: info.session });
  assert.equal(out.loggedIn, false);
  assert.equal((await call('select', { session: out.session, projectId: '7' })).login, true);
  assert.equal(site.writes.length, 0);
});
test('未选择执行时不发布，预览令牌一次性，演示切换废弃旧确认', async (t) => {
  const { send, initial } = await session(t);
  const incomplete = await send('preview');
  assert.equal(incomplete.preview.canApply, false);
  const result = await send('preview', { mapping: { 1: '21', 8: '22' } });
  const body = { token: result.preview.token, confirm: true };
  const switched = await send('demo');
  assert.equal(switched.active, false);
  await assert.rejects(send('commit', body), /失效/);
  assert.equal((await send('inspect')).rows.filter((r) => r.id).length, 0);
});
