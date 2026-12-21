// 隔离 tests 不访问网络，不读真实登录信息，也不启动任何子进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { assertAllowed, cliArg, loadConfig, dataDir, paths } from '../scripts/config.js';
import { authenticate } from '../scripts/login.js';
import {
  activateTask, authFile, authInfo, createTask, finishTask, getExecution, getTask,
  listExecutions, listTasks, normalizeServer, putTask, snapshot, startTask, userAccounts,
} from '../scripts/zentao-rest.js';

const fake = { server: 'https://site.invalid/zentao', account: 'tester', token: 'not-a-real-token' };
const task = { id: 9, execution: 7, name: '任务甲', status: 'doing', estStarted: null,
  deadline: '2026-12-30', assignedTo: 'tester', estimate: '8.0', left: '6.00',
  consumed: '2', pri: 2, realStarted: '2026-12-16 09:00:00' };
const create = { executionID: 7, name: '任务甲', type: 'test' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

function fixture(t, fetch, config = { allowedProjects: [2] }) {
  const argv = process.argv;
  const env = process.env;
  process.argv = ['node', 'sync.js', 'plan'];
  process.env = { ZENTAO_SYNC_DATA: path.resolve('virtual', t.name), PATH: path.resolve('fake-cli') };
  t.after(() => {
    process.argv = argv;
    process.env = env;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(fs, 'existsSync', file => [paths().authFile, paths().configFile].includes(file));
  t.mock.method(fs, 'readFileSync', file => {
    if (file === paths().configFile) return '\ufeff' + JSON.stringify(config);
    assert.equal(file, paths().authFile);
    return JSON.stringify(fake);
  });
  t.mock.method(childProcess, 'execFileSync', () => assert.fail('不允许调用外部 CLI'));
  syncBuiltinESMExports();
  return t.mock.method(globalThis, 'fetch', fetch || (() => assert.fail('不应联网')));
}

test('配置按 --data 隔离，允许项去重，兼容 BOM 和两种参数写法', t => {
  fixture(t, null, { allowedProjects: [2, '2'], defaultExecution: '7' });
  process.argv.push('--data', '文件夹 & 1', '--file=任务 1.xml');
  const cfg = loadConfig();
  assert.deepEqual(cfg.allowedProjects, [2]);
  assert.equal(cfg.defaultExecution, '7');
  assert.equal(assertAllowed(cfg, '2', '测试'), 2);
  assert.throws(() => assertAllowed(cfg, '3', '测试'), /不在允许清单/);
  assert.throws(() => assertAllowed(cfg, true, '测试'), /正整数/);
  assert.equal(cliArg('file'), '任务 1.xml');
  assert.equal(authFile(), path.resolve('文件夹 & 1', 'auth.json'));
  process.argv.push('--data=another');
  assert.throws(() => dataDir(), /重复/);
  process.argv = ['node', 'cli', 'plan', '--data', '--file=x'];
  assert.throws(() => dataDir(), /缺少/);
});

test('无效配置不透露原始内容，错误与缺值均阻止继续', t => {
  fixture(t);
  for (const bad of ['{"secret":"sensitive"', 'null', '{"allowedProjects":[true]}', '{"allowedProjects":"1"}',
    '{"allowedProjects":["1e2"]}', '{"allowedProjects":[1],"defaultExecution":"../2"}']) {
    fs.readFileSync.mock.mockImplementation(() => bad);
    assert.throws(loadConfig, e => !e.message.includes('sensitive'));
  }
  fs.existsSync.mock.mockImplementation(() => false);
  assert.throws(authInfo, /login/);
  assert.equal(childProcess.execFileSync.mock.callCount(), 0);
  process.env.ZENTAO_SYNC_AUTH = 'unexpected';
  assert.throws(authInfo, /file 或 cli/);
});

test('只有显式 cli 模式才调用已安装登录来源，失败不回落，不回显 stderr', async t => {
  fixture(t, () => json({ error: fake.token }, 401));
  process.env.ZENTAO_SYNC_AUTH = 'cli';
  fs.existsSync.mock.mockImplementation(p => !p.endsWith('zentao.exe'));
  childProcess.execFileSync.mock.mockImplementation(() => { throw new Error(fake.token); });
  assert.throws(authInfo, e => e.message.includes('zentao auth login --web --select') && !e.message.includes(fake.token));
  childProcess.execFileSync.mock.mockImplementation(() => JSON.stringify({ status: 'success', ...fake }));
  assert.equal(authInfo().account, fake.account);
  const [bin, args, opts] = childProcess.execFileSync.mock.calls[1].arguments;
  assert.ok(path.isAbsolute(bin));
  assert.deepEqual(args.slice(-3), ['token', '--format=json', '--no-input']);
  assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'pipe']);
  await assert.rejects(getTask(9), /zentao auth login --web --select/);
  assert.equal(childProcess.execFileSync.mock.callCount(), 2);
  assert.equal(fs.readFileSync.mock.callCount(), 0);
});

test('地址规范化默认 HTTPS，不接受凭据、参数、文件协议或登录页面', () => {
  assert.equal(normalizeServer('site.invalid:8443/zentao/'), 'https://site.invalid:8443/zentao');
  assert.equal(normalizeServer('http://127.0.0.1/'), 'http://127.0.0.1');
  for (const value of ['', 'https://', 'https://user:password@site.invalid', 'site.invalid?token=secret',
    'site.invalid#hash', 'file:///tmp/x', 'site.invalid/user-login.html', 'site.invalid/api.php/v2']) {
    assert.throws(() => normalizeServer(value), /根地址/);
  }
});

test('登录保留密码空格、禁止重定向，v1/user 核对账号或区分不支持', async t => {
  let verification = json({ profile: { account: fake.account } });
  const request = fixture(t, url => url.endsWith('/tokens') ? json({ token: fake.token }) : verification);
  const login = () => authenticate(fake.server, fake.account, ' fake-pass ');
  const result = await login();
  assert.equal(result.verified, true);
  assert.equal(result.password, undefined);
  assert.equal(JSON.parse(request.mock.calls[0].arguments[1].body).password, ' fake-pass ');
  assert.equal(request.mock.calls[0].arguments[1].redirect, 'manual');
  assert.equal(request.mock.calls[1].arguments[0], fake.server + '/api.php/v1/user');
  verification = json({ profile: { account: 'other' } });
  await assert.rejects(login(), /核对失败/);
  verification = json({}, 404);
  assert.equal((await login()).verified, false);
  request.mock.mockImplementation(() => json({ token: fake.token }, 302));
  await assert.rejects(login(), /跳转/);
  request.mock.mockImplementation(() => json({ error: fake.token }, 400));
  await assert.rejects(login(), e => e.loginCode === 16 && !e.message.includes(fake.token));
});

test('三方比对快照处理日期、工时、缺完成度、百分号和指派人对象', () => {
  const s = snapshot({ ...task, assignedTo: { account: 'tester' }, deadline: '0000-00-00' });
  assert.equal(s.assignedTo, 'tester');
  assert.equal(s.deadline, '');
  assert.equal(s.left, '6');
  assert.equal(s.progress, '25');
  assert.equal(snapshot({ ...task, progress: '99%' }).progress, '99');
  assert.equal(snapshot({ ...task, status: 'done', left:0 }).progress, '100');
  assert.equal(snapshot({ ...task, status: 'done', left:6 }).progress, '25');
  assert.equal(snapshot({ ...task, status: 'closed', closedReason:'done', left:6 }).progress, '25');
  assert.equal(snapshot({ ...task, left: 0.01, consumed: 8 }).progress, '99');
  assert.equal(snapshot({ ...task, left: 0, consumed: 0 }).progress, '0');
  for (const invalid of [{ estimate: '-1' }, { consumed: 'abc' }, { left: NaN }, { progress: 101 },
    { deadline: '2026-02-29' }, { assignedTo: [] }]) assert.throws(() => snapshot({ ...task, ...invalid }));
});

test('迭代、任务、用户三个接口都完整翻页', async t => {
  const request = fixture(t, url => {
    const page = Number(new URL(url).searchParams.get('pageID'));
    const pager = { pageID: String(page), recTotal: '2', pageTotal: 2, recPerPage: 1 };
    if (url.includes('/users')) return json({ users: [{ account: 'a' + page }], pager });
    if (url.includes('/tasks')) return json({ tasks: [{ ...task, id: page }], pager });
    return json({ executions: [{ id: page, project: 2 }], pager });
  });
  assert.deepEqual((await listTasks(7)).map(x => x.id), ['1', '2']);
  assert.deepEqual((await listExecutions()).map(x => x.id), [1, 2]);
  assert.deepEqual((await userAccounts()).map(x => x.account), ['a1', 'a2']);
  assert.equal(request.mock.callCount(), 6);
  for (const { arguments: [url, opts] } of request.mock.calls) {
    const params = new URL(url).searchParams;
    if (url.includes('/executions')) assert.equal(params.get('browseType'), 'all');
    if (url.includes('/tasks')) assert.equal(params.get('orderBy'), 'id_asc');
    assert.equal(opts.redirect, 'manual');
    assert.ok(opts.signal);
  }
});

test('拒绝分页重复、缺页、条数漂移、满页截断及跨迭代数据', async t => {
  const request = fixture(t);
  const first = { tasks: [task], pager: { pageID: 1, pageTotal: 2, recTotal: 2 } };
  for (const second of [
    { tasks: [task], pager: { ...first.pager, pageID: 2 } },
    { tasks: [], pager: { ...first.pager, pageID: 2 } },
    { tasks: [{ ...task, id: 10 }], pager: { ...first.pager, pageID: 2, recTotal: 3 } },
    first,
  ]) {
    request.mock.mockImplementation(url => json(url.endsWith('pageID=1') ? first : second));
    await assert.rejects(listTasks(7), /完整列表/);
  }
  request.mock.mockImplementation(() => json({ tasks: [task], pager: { pageTotal: 1, recTotal: 2 } }));
  await assert.rejects(listTasks(7), /条数不符/);
  request.mock.mockImplementation(() => json({ tasks: [task], pager: { recPerPage: 1 } }));
  await assert.rejects(listTasks(7), /缺少分页信息/);
  request.mock.mockImplementation(() => json({ tasks: [task] }));
  await assert.rejects(listTasks(8), /不属于/);
});

test('详情校验响应 ID 和保护字段，拒绝无效写参数且不发请求', async t => {
  const request = fixture(t, () => json({ task }));
  await assert.rejects(getTask(8), /不符/);
  request.mock.mockImplementation(() => json({ task: { ...task, pri: undefined } }));
  await assert.rejects(getTask(9), /缺少字段 pri/);
  request.mock.resetCalls();
  await assert.rejects(getExecution('../tasks'), /正整数/);
  await assert.rejects(putTask(9, { status: 'done' }), /不支持/);
  await assert.rejects(putTask(9, { left: -1 }), /非负/);
  await assert.rejects(startTask(9, { left: 0 }), /剩余工时/);
  await assert.rejects(activateTask(9, { left: 3 }), /指派人/);
  await assert.rejects(finishTask(9, { currentConsumed: 0 }), /本次消耗/);
  await assert.rejects(createTask({ name: 'X' }), /创建任务/);
  assert.equal(request.mock.callCount(), 0);
});

test('业务错误、登录过期和 HTML 不回显服务端正文', async t => {
  const request = fixture(t);
  for (const [code, hint] of [[401, 'login'], [403, '无权'], [429, '频繁'], [503, '服务异常'], [302, '重定向']]) {
    request.mock.mockImplementation(() => json({ status: 'success', error: fake.token }, code));
    await assert.rejects(getExecution(7), e => e.http === code && e.message.includes(hint) && !e.message.includes(fake.token));
  }
  request.mock.mockImplementation(() => new Response('<html>' + fake.token));
  await assert.rejects(getExecution(7), e => e.message.includes('JSON') && !e.message.includes(fake.token));
  request.mock.mockImplementation(() => json({ status: 'fail', error: { deadline: fake.token } }));
  const result = await putTask(9, { deadline: task.deadline });
  assert.equal(result.ok, false);
  assert.match(result.body.error, /deadline/);
  assert.ok(!result.body.error.includes(fake.token));
});

test('创建提取唯一 ID，丢失 ID、断线、超时或异常响应不自动重试', async t => {
  const request = fixture(t, () => json({ status: 'success', task: { id: 10 } }, 201));
  assert.deepEqual(await createTask(create), { id: '10' });
  for (const response of [
    () => json({ status: 'success' }), () => json({ id: 1, data: { id: 2 } }),
    () => { throw new Error(fake.token); },
    () => { throw new DOMException(fake.token, 'TimeoutError'); },
    () => json({ status: 'success' }, 500),
    () => new Response('not json'),
  ]) {
    request.mock.mockImplementation(response);
    request.mock.resetCalls();
    await assert.rejects(createTask(create), e => e.uncertain && !e.message.includes(fake.token) && e.message.includes('读回'));
    assert.equal(request.mock.callCount(), 1);
  }
});
