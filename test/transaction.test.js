/** 离线故障注入。MPP 为临时 JSON 替身，禅道只在内存中，不涉及个人工作目录或站点。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { mockSite } from '../dev/mock-site.js';
import { authenticate } from '../scripts/login.js';
import * as rest from '../scripts/zentao-rest.js';
import {
  prepare,
  commit,
  status,
  restore,
  exportHandoff,
  invalidate,
  lastReceipt,
} from '../scripts/transaction.js';

const clone = (value) => JSON.parse(JSON.stringify(value));
const temp = (t) => {
  const home = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(home, 'hexu-transaction-'));
  t.after(() => {
    const absolute = fs.realpathSync(dir);
    assert.equal(path.dirname(absolute), home);
    assert.match(path.basename(absolute), /^hexu-transaction-[a-zA-Z0-9]+$/);
    fs.rmSync(absolute, { recursive: true, maxRetries: 4 });
  });
  return dir;
};
const start = '2026-12-07',
  finish = '2026-12-10';
const row = (uid, fields = {}) => ({
  uid,
  parentUid: 0,
  level: 1,
  name: '任务 ' + uid,
  start,
  finish,
  owner: 'dev',
  type: '开发',
  estimate: 8,
  summary: false,
  milestone: false,
  status: '',
  assignee: '',
  consumed: 0,
  left: 0,
  progress: 0,
  key: '',
  stamp: '',
  id: '',
  realStarted: '',
  finishedDate: '',
  actual: 0,
  percent: 0,
  notes: '',
  ...fields,
});
const stage = (id) => ({
  id,
  project: '3',
  name: '执行 ' + id,
  begin: '2026-12-01',
  end: '2026-12-31',
  status: 'doing',
});
const asTask = (id, body, extra = {}) => ({
  id,
  execution: String(body.executionID),
  name: body.name,
  type: body.type,
  estimate: String(body.estimate),
  assignedTo: body.assignedTo,
  estStarted: body.estStarted,
  deadline: body.deadline,
  consumed: '0',
  left: String(body.estimate),
  parent: '0',
  isParent: '0',
  progress: '0',
  status: 'wait',
  realStarted: '',
  finishedDate: '',
  lastEditedDate: '',
  pri: '3',
  ...extra,
});
const office = {
  async readPlan(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  },
  async writePlan(source, target, { updates, additions }) {
    const { rows } = await this.readPlan(source);
    const indices = new Map(rows.map((r) => [r.uid, r]));
    for (const { uid, fields } of updates) {
      assert.ok(indices.has(uid), '应能按原 UID 找到指定行');
      Object.assign(indices.get(uid), fields);
    }
    for (const item of additions) {
      const pos = rows.findIndex((r) => r.id === item.parentId),
        anchor = rows[pos];
      assert.ok(anchor, '父行必须存在');
      anchor.summary = true;
      let next = pos + 1;
      while (rows[next]?.level > anchor.level) next++;
      const { parentId, ...rest } = item;
      rows.splice(next, 0, {
        ...rest,
        uid: Math.max(...rows.map((t) => t.uid)) + 1,
        parentUid: anchor.uid,
        level: anchor.level + 1,
      });
    }
    fs.writeFileSync(target, JSON.stringify({ rows }), { flag: 'wx' });
    return this.readPlan(target);
  },
};
function scene(t, input = [row(1)]) {
  const root = temp(t);
  const dir = path.join(root, 'binding'),
    file = path.join(root, '隔离计划 #1 & 工程.mpp');
  const save = (rows) => fs.writeFileSync(file, JSON.stringify({ rows }));
  save(input);
  const tasks = new Map(),
    writes = [],
    reads = [];
  let next = 100;
  const api = {
    async listTasks(execution) {
      reads.push(execution);
      return clone(Array.from(tasks.values()).filter((r) => r.execution === execution));
    },
    async getTask(id) {
      return clone(tasks.get(id));
    },
    async putTask(id, body) {
      writes.push({ id, body: clone(body) });
      Object.assign(tasks.get(id), body);
      return { ok: true };
    },
    async createTask(body) {
      const id = String(++next);
      writes.push({ create: true, id, body: clone(body) });
      tasks.set(id, asTask(id, body));
      return { id };
    },
  };
  const ctx = {
    projectId: '3',
    owner: 'manager1',
    site: 'https://demo.invalid',
    dir,
    file,
    executions: [stage('7')],
    users: [
      { account: 'dev', realname: '开发甲' },
      { account: 'test', realname: '测试乙' },
    ],
    office: { ...office },
    api,
  };
  const rows = () => JSON.parse(fs.readFileSync(file, 'utf8')).rows;
  const edit = (fn) => {
    const list = rows();
    fn(list);
    save(list);
  };
  const post = async (input = ctx) => {
    const p = await prepare(input);
    assert.equal(p.canApply, true, '不可提交 ' + JSON.stringify(p.items.slice(0, 3)));
    return commit(input, p.token);
  };
  async function clean() {
    const before = writes.length;
    const p = await prepare(ctx);
    assert.equal(p.canApply, false, '重复同步残留动作 ' + JSON.stringify(p.items.slice(0, 3)));
    assert.equal(p.token, null);
    assert.equal(
      p.counts.create + p.counts.push + p.counts.pull + p.counts.split + p.counts.issue + p.counts.conflict,
      0
    );
    assert.equal(writes.length, before);
  }
  return { root, ctx, api, tasks, writes, reads, rows, save, edit, post, clean };
}
const coded = (p) => p.items.find((i) => i.code);
const answer = (ctx, p, side = 'accept') => {
  ctx.choices = { [coded(p).code]: side };
};
const interrupted = () => Object.assign(new Error('模拟中断'), { uncertain: true });

test('未核实的新建请求不能通过修改阶段归属重发到另一个执行', async (t) => {
  const { ctx, api, post, writes, clean } = scene(t);
  const original = api.createTask;
  api.createTask = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), /中断/);
  answer(ctx, await prepare(ctx));
  ctx.executions.push(stage('8'));
  ctx.mapping = { 1: '8' };
  const changed = await prepare(ctx);
  assert.equal(changed.canApply, false);
  assert.ok(changed.items.some((i) => /不重发/.test(i.reason)));
  assert.ok(status(ctx).pending);
  assert.equal(writes.length, 0);
  ctx.mapping = { 1: '7' };
  api.createTask = original;
  await post();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.executionID, '7');
  await clean();
});

test('未分级任务的零优先级原样保护，缺失不可当作零', async (t) => {
  const { tasks, edit, post, writes, clean } = scene(t);
  await post();
  tasks.get('101').pri = '0';
  edit((r) => {
    r[0].name = '改个名称';
  });
  await post();
  assert.equal(writes.at(-1).body.pri, 0);
  await clean();
  tasks.get('101').pri = '';
  edit((r) => {
    r[0].name = '再次改名';
  });
  await assert.rejects(post(), /优先级/);
  assert.equal(writes.length, 2);
});

test('本机 HTTP 模拟站点贯穿登录、任务发布、真实断开连接、补回编号、改期、工时反馈与失效', async (t) => {
  const site = await mockSite();
  t.after(() => site.close());
  const { ctx, edit, rows, post } = scene(t, [row(1, { owner: 'dev1' })]);
  const old = { auth: process.env.ZENTAO_SYNC_AUTH, dir: process.env.ZENTAO_SYNC_DATA };
  const nativeFetch = globalThis.fetch;
  const localSite = new URL(site.server);
  assert.equal(localSite.hostname, '127.0.0.1');
  t.after(() => {
    globalThis.fetch = nativeFetch;
    rest.resetAuthCache();
    if (old.auth === undefined) delete process.env.ZENTAO_SYNC_AUTH;
    else process.env.ZENTAO_SYNC_AUTH = old.auth;
    if (old.dir === undefined) delete process.env.ZENTAO_SYNC_DATA;
    else process.env.ZENTAO_SYNC_DATA = old.dir;
  });
  globalThis.fetch = (input, config) => {
    assert.equal(new URL(input).origin, localSite.origin);
    return nativeFetch(input, config);
  };
  process.env.ZENTAO_SYNC_AUTH = 'file';
  process.env.ZENTAO_SYNC_DATA = ctx.dir;
  site.rows = [];
  rest.useSession(await authenticate(site.server, 'demo', site.password));
  Object.assign(ctx, {
    owner: 'demo',
    site: site.server,
    projectId: '7',
    mapping: { 1: '21' },
    users: await rest.userAccounts(),
    executions: await rest.listProjectExecutions('7'),
    api: {
      listTasks: async (id) => (await rest.listTasks(id)).map(rest.snapshot),
      getTask: async (id) => rest.snapshot(await rest.getTask(id)),
      createTask: rest.createTask,
      putTask: rest.putTask,
    },
    check() {
      assert.equal(rest.authInfo().server, site.server);
    },
  });
  site.disconnect = true;
  await assert.rejects(post(), (e) => e.uncertain && e.partial.pending);
  assert.equal(site.writes.length, 1);
  assert.equal(site.rows.length, 1);
  assert.equal(rows()[0].id, '');
  site.disconnect = false;
  const p = await prepare(ctx);
  assert.match(coded(p).code, /^tx\.link\./);
  assert.equal(coded(p).id, '200');
  answer(ctx, p);
  assert.equal((await post()).recovered, 1);
  assert.equal(site.writes.length, 1);
  assert.equal(rows()[0].id, '200');
  edit((r) => {
    r[0].finish = '2026-12-11';
  });
  Object.assign(site.rows[0], {
    assignedTo: 'dev2',
    status: 'doing',
    consumed: 2,
    left: 6,
    realStarted: '2026-12-07 10:00:00',
  });
  const changePerson = await prepare(ctx);
  assert.equal(coded(changePerson).projectAction, 'keep');
  answer(ctx, changePerson, 'project');
  await post();
  assert.equal(site.writes.length, 2);
  assert.equal(site.writes[1].route, '/tasks/200');
  assert.deepEqual(site.writes[1].body, { deadline: '2026-12-11', pri: 3, realStarted: '2026-12-07 10:00:00' });
  assert.equal(rows()[0].owner, 'dev1');
  assert.equal(rows()[0].assignee, 'dev2');
  assert.equal(rows()[0].consumed, 2);
  assert.equal(rows()[0].progress, 25);
  assert.equal((await prepare(ctx)).canApply, false);
  edit((r) => {
    r[0].name = '没有权限不能发出更新';
  });
  const next = await prepare(ctx);
  site.access = false;
  await assert.rejects(commit(ctx, next.token), (e) => e.http === 401);
  assert.equal(site.writes.length, 2);
});

test('已读回更新后主文件提交失败，禅道随后改回原值，按最新改动回传而不重发', async (t) => {
  const { ctx, tasks, post, edit, rows, writes, clean } = scene(t);
  await post();
  edit((list) => {
    list[0].name = '新名称';
  });
  ctx.office.writePlan = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), (e) => e.partial.updated === 1 && e.partial.pending);
  assert.equal(tasks.get('101').name, '新名称');
  tasks.get('101').name = '任务 1';
  ctx.office.writePlan = office.writePlan;
  const next = await prepare(ctx);
  assert.equal(next.counts.push, 0);
  assert.equal(next.counts.pull, 1);
  await commit(ctx, next.token);
  assert.equal(rows()[0].name, '任务 1');
  assert.equal(writes.length, 2);
  await clean();
});

test('日志错删时不能把已发出请求当成未发布任务，恢复记录后可继续', async (t) => {
  const { ctx, api, post, writes, clean } = scene(t);
  const get = api.getTask;
  api.getTask = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), /中断/);
  const dir = path.join(ctx.dir, 'transactions');
  const op = path.join(dir, fs.readdirSync(dir)[0], 'create-1.json');
  fs.renameSync(op, op + '.移走');
  await assert.rejects(prepare(ctx), /回执记录缺失/);
  fs.renameSync(op + '.移走', op);
  const pending = path.join(ctx.dir, 'pending-v3.json');
  fs.renameSync(pending, pending + '.移走');
  await assert.rejects(prepare(ctx), /批次记录缺失/);
  fs.renameSync(pending + '.移走', pending);
  api.getTask = get;
  await post();
  assert.equal(writes.length, 1);
  await clean();
});

test('同一批次任务日期、人员和类型都相同，按 UID 字典序回收时排除其他行已有回执的编号', async (t) => {
  const { ctx, api, post, writes, rows, clean } = scene(t, [row(2), row(10)]);
  const create = api.createTask;
  api.createTask = async (b) => {
    const value = await create(b);
    if (value.id === '102') throw interrupted();
    return value;
  };
  await assert.rejects(post(), /中断/);
  const p = await prepare(ctx);
  assert.deepEqual(
    p.items.filter((i) => i.code).map((i) => i.id),
    ['102']
  );
  answer(ctx, p);
  await post();
  assert.equal(writes.length, 2);
  assert.deepEqual(
    rows().map((r) => r.id),
    ['101', '102']
  );
  await clean();
});

test('连续两次网络未回执，新请求不能沿用上次的人工重试授权', async (t) => {
  const { ctx, api, post, writes, clean } = scene(t);
  const original = api.createTask;
  api.createTask = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), /中断/);
  const first = await prepare(ctx);
  answer(ctx, first);
  await assert.rejects(post(), /中断/);
  const second = await prepare(ctx);
  assert.equal(second.canApply, false);
  assert.notEqual(coded(first).code, coded(second).code);
  answer(ctx, second);
  api.createTask = original;
  await post();
  assert.equal(writes.length, 1);
  await clean();
});

test('禅道更新任务时意外覆盖工时，停止本地切换并在下一轮展示人工核实提示', async (t) => {
  const { ctx, api, post, edit, rows, tasks, clean } = scene(t);
  await post();
  edit((list) => {
    list[0].name = '名称调整';
  });
  const put = api.putTask;
  api.putTask = async (id, body) => {
    const value = await put(id, body);
    tasks.get(id).left = '3';
    return value;
  };
  await assert.rejects(post(), /读回的值与预览不一致/);
  assert.equal(rows()[0].left, 8);
  const check = await prepare(ctx);
  assert.match(coded(check).code, /^tx\.update\./);
  tasks.get('101').left = '8';
  api.putTask = put;
  await post();
  await clean();
});

test('仅当前账号可读取最近一次已提交回执，保留可见数据，不含凭据、备注或系统列', async (t) => {
  const { ctx, post, edit } = scene(t, [row(1, { notes: '仅供内部审阅' }), row(2, { owner: '' })]);
  ctx.api.token = '不进入回执的密钥';
  assert.equal(lastReceipt(ctx), null);
  const first = await post();
  const history = lastReceipt({ ...ctx, file: undefined });
  assert.equal(history.created, 1);
  assert.equal(history.issues.length, 1);
  assert.equal(history.rows.length, 2);
  assert.equal(history.lastSync, first.lastSync);
  assert.equal(history.stamp, first.stamp);
  assert.equal(history.backup, first.backup);
  for (const field of ['key', 'stamp', 'notes']) assert.ok(!Object.hasOwn(history.rows[0], field));
  assert.ok(!JSON.stringify(history).includes(ctx.api.token));
  assert.equal(lastReceipt({ ...ctx, owner: 'another' }), null);
  assert.equal(lastReceipt({ ...ctx, projectId: '66' }), null);
  edit((r) => {
    r[1].owner = 'dev';
  });
  const write = ctx.office.writePlan;
  ctx.office.writePlan = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), /模拟中断/);
  assert.equal(lastReceipt(ctx).stamp, first.stamp);
  ctx.office.writePlan = write;
  await post();
  const recovered = lastReceipt(ctx);
  assert.equal(recovered.recovered, 1);
  assert.equal(recovered.created, 0);
  assert.equal(recovered.issues.length, 0);
  assert.notEqual(recovered.stamp, first.stamp);
  fs.appendFileSync(path.join(ctx.dir, 'active-v3.json'), '损坏');
  assert.equal(lastReceipt(ctx), null);
});

test('首发多阶段、多类型、汇总、里程碑与事后补报，写前备份，版本、编号与复核一致', async (t) => {
  const { ctx, reads, writes, rows, clean } = scene(t, [
    row(1, { summary: true }),
    row(2, { level: 2, parentUid: 1, actual: 4, percent: 100 }),
    row(3, { level: 2, parentUid: 1, milestone: true }),
    row(4, { summary: true }),
    row(5, { level: 2, parentUid: 4, type: '测试', owner: '测试乙' }),
    row(6, { level: 2, parentUid: 4, type: '管理' }),
  ]);
  ctx.executions.push(stage('8'), stage('9'));
  ctx.mapping = { 1: '7', 4: '8' };
  const original = fs.readFileSync(ctx.file);
  const p = await prepare(ctx);
  assert.equal(p.first, true);
  assert.equal(p.counts.warning, 1);
  assert.equal(p.counts.local, 4);
  assert.equal(writes.length, 0);
  const progress = [];
  const done = await commit(ctx, p.token, (event) => progress.push(event));
  assert.deepEqual(fs.readFileSync(done.backup), original);
  assert.equal(done.created, 2);
  assert.equal(progress.at(-1).done, progress.at(-1).total);
  assert.deepEqual(
    writes.map((w) => [w.body.type, w.body.executionID, w.body.assignedTo]),
    [
      ['devel', '7', 'dev'],
      ['test', '8', 'test'],
    ]
  );
  assert.equal(reads.includes('9'), false);
  const actual = rows();
  assert.deepEqual(
    actual.map((r) => r.id),
    ['', '101', '', '', '102', '']
  );
  assert.equal(actual[1].actual, 4);
  assert.equal(actual[1].percent, 100);
  assert.equal(actual[1].consumed, 0);
  assert.equal(actual[1].status, '待开始');
  assert.ok(actual[1].key && actual[1].key !== actual[4].key);
  assert.equal(actual[1].stamp, status({ ...ctx, file: '' }).stamp);
  delete ctx.mapping;
  await clean();
  assert.deepEqual(status(ctx).mapping, { 1: '7', 4: '8' });
  await assert.rejects(commit(ctx, p.token), /过期/);
});

test('同一份计划日常追加、责任人改派、执行反馈、暂停与关闭，状态不会误写计划责任人', async (t) => {
  const { ctx, tasks, edit, rows, writes, post, clean } = scene(t, [row(1), row(2)]);
  await post();
  const before = rows();
  edit((r) => {
    r[0].owner = 'test';
    r[0].finish = '2026-12-14';
    r.push(row(3));
  });
  Object.assign(tasks.get('102'), {
    status: 'pause',
    consumed: '2',
    left: '6',
    progress: '25',
    realStarted: '2026-12-07 09:00:00',
  });
  const result = await post();
  assert.equal(result.created, 1);
  assert.equal(result.updated, 1);
  assert.equal(tasks.get('101').assignedTo, 'test');
  assert.equal(tasks.get('101').deadline, '2026-12-14');
  assert.equal(rows()[1].status, '已暂停');
  assert.equal(rows()[1].key, before[1].key);
  assert.notEqual(rows()[1].stamp, before[1].stamp);
  assert.equal(writes[2].body.pri, 3);
  Object.assign(tasks.get('102'), {
    status: 'closed',
    assignedTo: 'closed',
    left: '0',
    progress: '100',
    consumed: '8',
    finishedDate: '2026-12-09 17:00:00',
  });
  const unknown = await prepare(ctx);
  assert.equal(coded(unknown).field, 'owner');
  assert.deepEqual(coded(unknown).options, ['project', 'skip']);
  answer(ctx, unknown, 'project');
  await post();
  assert.equal(rows()[1].owner, 'dev');
  assert.equal(rows()[1].assignee, '');
  assert.equal(rows()[1].status, '已关闭');
  assert.equal(writes.length, 4);
  await clean();
  assert.equal(status(ctx).pending, false);
});

test('双端冲突跳过后不推进原值，其他行可完成；按字段选择后不重复发送', async (t) => {
  const { ctx, tasks, edit, rows, post, clean, writes } = scene(t, [row(1), row(2)]);
  await post();
  edit((r) => {
    r[0].finish = '2026-12-12';
    r[1].name = '已改名';
  });
  tasks.get('101').deadline = '2026-12-13';
  const p = await prepare(ctx);
  assert.equal(p.canApply, false);
  assert.equal(coded(p).base, finish);
  answer(ctx, p, 'skip');
  assert.equal((await post()).updated, 1);
  assert.equal(rows()[0].finish, '2026-12-12');
  delete ctx.choices;
  const next = await prepare(ctx);
  assert.equal(coded(next).base, finish);
  answer(ctx, next, 'zentao');
  assert.equal((await post()).pulled, 1);
  assert.equal(rows()[0].finish, '2026-12-13');
  assert.equal(writes.length, 3);
  edit((r) => {
    r[0].name = '一致';
  });
  tasks.get('101').name = '一致';
  assert.equal((await prepare(ctx)).counts.acknowledged, 1);
  await post();
  await clean();
  assert.equal(writes.length, 3);
});

test('拆分带历史工时及承诺日期变更，保留原 UID；拆分后多级子任务按真实父 ID 挂接', async (t) => {
  const { ctx, tasks, rows, post, writes, clean } = scene(t, [row(1), row(2)]);
  await post();
  const root = tasks.get('101');
  Object.assign(root, { status: 'doing', consumed: '4', left: '4', progress: '50' });
  await post();
  const original = rows()[0];
  Object.assign(root, { parent: '-1', isParent: '1' });
  const side = { ...root, parent: '101', isParent: '0', name: '分工', consumed: '1', deadline: '2026-12-11' };
  tasks.set('103', { ...side, id: '103' });
  let p = await prepare(ctx);
  assert.ok(p.items.some((i) => i.kind === 'issue' && /历史/.test(i.reason)));
  assert.equal(p.canApply, false);
  tasks.set('103', { ...side, id: '103', consumed: '4', isParent: '1' });
  tasks.set('104', { ...side, id: '104', consumed: '4', name: '更细一步', parent: '103' });
  p = await prepare(ctx);
  assert.ok(coded(p)?.kind === 'warning');
  answer(ctx, p);
  const done = await post();
  assert.equal(done.added, 2);
  assert.deepEqual(
    rows().map((r) => [r.id, r.level, r.parentUid]),
    [
      ['101', 1, 0],
      ['103', 2, 1],
      ['104', 3, 3],
      ['102', 1, 0],
    ]
  );
  assert.equal(rows()[0].summary, true);
  assert.equal(rows()[0].uid, original.uid);
  assert.equal(rows()[0].key, original.key);
  assert.equal(writes.length, 2);
  await clean();
});

test('错改编号、删除、复制、失权与旧版均不触发删除或盲建，主文件误删可从已核实快照恢复', async (t) => {
  const { ctx, tasks, rows, save, post, writes, clean } = scene(t, [row(1), row(2)]);
  await post();
  const good = rows();
  for (const changed of [
    [{ ...good[0], id: '99' }, good[1]],
    good.slice(1),
    [...good, { ...good[0], uid: 12 }],
    good.map((r) => ({ ...r, stamp: '旧版本' })),
  ]) {
    save(changed);
    const p = await prepare(ctx);
    assert.equal(p.canApply, false);
    assert.ok(p.counts.issue > 0);
  }
  const prior = fs.readFileSync(ctx.file);
  const result = await restore(ctx, status(ctx).restoreToken);
  assert.deepEqual(fs.readFileSync(result.backup), prior);
  assert.deepEqual(rows(), good);
  fs.renameSync(ctx.file, ctx.file + '.模拟移走');
  await restore(ctx, status(ctx).restoreToken);
  assert.deepEqual(rows(), good);
  fs.writeFileSync(ctx.file, '');
  await restore(ctx, status(ctx).restoreToken);
  await clean();
  tasks.delete('101');
  assert.ok((await prepare(ctx)).counts.issue > 0);
  assert.equal(writes.length, 2);
  assert.equal(rows()[0].id, '101');
});

test('批量首次发布断线，先恢复写前备份，明确确认未知 ID，仅下发剩余任务', async (t) => {
  const { ctx, api, writes, tasks, rows, edit, post, clean } = scene(t, [row(1), row(2), row(3)]);
  const original = api.createTask;
  api.createTask = async (b) => {
    const result = await original(b);
    if (result.id === '102') throw interrupted();
    return result;
  };
  await assert.rejects(post(), (e) => e.partial.created === 1 && e.partial.pending);
  assert.deepEqual(
    rows().map((t) => t.id),
    ['', '', '']
  );
  assert.equal(tasks.size, 2);
  assert.equal(status(ctx).canRestore, true);
  edit((r) => {
    r[0].name = '误改';
  });
  assert.equal((await prepare(ctx)).canApply, false);
  await restore(ctx, status(ctx).restoreToken);
  const p = await prepare(ctx);
  assert.equal(p.canApply, false);
  assert.equal(p.pending, true);
  assert.match(coded(p).code, /^tx\.link\./);
  assert.equal(coded(p).id, '102');
  answer(ctx, p);
  const done = await post();
  assert.equal(done.created, 1);
  assert.equal(done.recovered, 2);
  assert.equal(writes.length, 3);
  assert.deepEqual(
    rows().map((t) => t.id),
    ['101', '102', '103']
  );
  await clean();
});

test('未确认创建且找不到候选，需核实后明确允许重试；权限拒绝不冒充已创建', async (t) => {
  const { ctx, api, post, clean, writes } = scene(t);
  const original = api.createTask;
  api.createTask = async () => {
    throw Object.assign(new Error('无权限'), { http: 403 });
  };
  await assert.rejects(post(), (e) => e.http === 403 && !e.partial.pending);
  api.createTask = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), (e) => e.partial.pending);
  const p = await prepare(ctx);
  assert.match(coded(p).code, /^tx\.retry\./);
  assert.equal(p.canApply, false);
  api.createTask = original;
  answer(ctx, p);
  await post();
  await clean();
  assert.equal(writes.length, 1);
});

test('事务层从预览起第 15 分钟拒绝旧确认，重新核对可提交', async (t) => {
  const { ctx, writes } = scene(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const first = await prepare(ctx);
  now += 15 * 60000;
  await assert.rejects(commit(ctx, first.token), /过期/);
  assert.equal(writes.length, 0);
  const next = await prepare(ctx);
  now += 15 * 60000 - 1;
  assert.equal((await commit(ctx, next.token)).created, 1);
  assert.equal(writes.length, 1);
});

test('收到 ID 后详情暂不可读或本地保存失败，再次核对只补回原编号', async (t) => {
  const { ctx, api, post, clean, writes, rows } = scene(t);
  const get = api.getTask;
  api.getTask = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), (e) => e.partial.pending);
  api.getTask = get;
  const pending = await prepare(ctx);
  assert.equal(pending.counts.recover, 1);
  assert.equal(pending.rows[0].id, '101');
  assert.equal(pending.rows[0].pendingBinding, true);
  assert.ok(pending.items.some(i => i.id === '101'));
  assert.equal(pending.rows[0].planStart, (await api.getTask('101')).estStarted);
  assert.equal(rows()[0].id, '');
  ctx.office.writePlan = async () => {
    throw new Error('模拟空间不足');
  };
  await assert.rejects(post(), /空间不足/);
  assert.equal(writes.length, 1);
  assert.equal(rows()[0].id, '');
  ctx.office.writePlan = office.writePlan;
  assert.equal((await post()).recovered, 1);
  assert.equal(rows()[0].id, '101');
  assert.equal(rows()[0].pendingBinding, undefined);
  assert.equal(writes.length, 1);
  await clean();
});

test('更新时响应丢失，核实已生效后不重发，保护优先级与实际开始时间', async (t) => {
  const { ctx, api, post, tasks, edit, writes, clean } = scene(t);
  await post();
  const time = '2026-12-07 11:02:33';
  Object.assign(tasks.get('101'), { pri: '4', realStarted: time, status: 'doing' });
  edit((r) => {
    r[0].name = '需要改名';
  });
  const put = api.putTask;
  api.putTask = async (...args) => {
    await put(...args);
    throw interrupted();
  };
  await assert.rejects(post(), /中断/);
  assert.equal(writes[1].body.pri, 4);
  assert.equal(writes[1].body.realStarted, time);
  api.putTask = put;
  assert.equal((await prepare(ctx)).counts.push, 0);
  await post();
  await clean();
  assert.equal(writes.length, 2);
});

test('500 条执行任务及 10 个阶段跨两执行，首轮全量发布后零重建，后续仅变更指定项', async (t) => {
  const input = [],
    mapping = {};
  let uid = 1;
  for (let i = 0; i < 10; i++) {
    const parentUid = uid++;
    mapping[parentUid] = i % 2 ? '8' : '7';
    input.push(row(parentUid, { summary: true, name: '阶段' + i }));
    for (let j = 0; j < 50; j++) input.push(row(uid++, { parentUid, level: 2, type: j % 2 ? '开发' : '测试' }));
  }
  const { ctx, post, clean, rows, edit, tasks, writes } = scene(t, input);
  ctx.mapping = mapping;
  ctx.executions.push(stage('8'));
  const start = performance.now();
  const result = await post();
  const elapsed = performance.now() - start;
  assert.equal(result.created, 500);
  assert.equal(writes.length, 500);
  assert.equal(writes.filter((w) => w.body.executionID === '7').length, 250);
  const codes = rows().filter((r) => r.id);
  assert.equal(new Set(codes.map((t) => t.key)).size, 500);
  assert.equal(new Set(codes.map((t) => t.id)).size, 500);
  delete ctx.mapping;
  await clean();
  t.diagnostic('离线 JSON 文件与内存接口，500 条逐条写入及日志落盘用时 ' + elapsed.toFixed(0) + ' ms。');
  edit((r) => {
    r[1].name = '只调整一项';
  });
  tasks.get('600').status = 'cancel';
  const second = await post();
  assert.equal(second.pulled, 1);
  assert.equal(second.updated, 1);
  assert.equal(writes.length, 501);
  assert.equal(rows().at(-1).status, '已取消');
  await clean();
});

test('旧批次、撤销、换账号、换人、换执行、变更文件、换站点、预览后远端新增均拦截', async (t) => {
  const { ctx, edit, rows, save, writes, tasks } = scene(t);
  const p = await prepare(ctx);
  const q = await prepare(ctx);
  await assert.rejects(commit(ctx, p.token), /过期/);
  invalidate(ctx);
  await assert.rejects(commit(ctx, q.token), /过期/);
  const original = rows();
  for (const changed of [
    { owner: '替代' },
    { users: [{ account: 'dev', realname: '重名者' }] },
    { projectId: '4' },
    { site: 'https://another.invalid' },
    { executions: [stage('8')] },
    {
      check: () => {
        throw new Error('登录已失效');
      },
    },
  ]) {
    const plan = await prepare(ctx);
    await assert.rejects(commit({ ...ctx, ...changed }, plan.token));
  }
  const altered = await prepare(ctx);
  edit((r) => {
    r[0].estimate = 20;
  });
  await assert.rejects(commit(ctx, altered.token), /主计划被修改/);
  save(original);
  const stale = await prepare(ctx);
  tasks.set(
    '888',
    asTask('888', {
      name: '独立工作',
      type: 'test',
      executionID: '7',
      assignedTo: 'dev',
      estimate: 3,
      estStarted: start,
      deadline: finish,
    })
  );
  await assert.rejects(commit(ctx, stale.token), /已变化/);
  assert.equal(writes.length, 0);
  assert.equal(status(ctx).pending, false);
});

test('交接记录不含登录资料，跨电脑及同机换账号重新验权，禁止跨站、错项目、失权或旧版接管', async (t) => {
  const { ctx, tasks, post, edit, rows } = scene(t, [row(1, { notes: '不可写入日志的备注' })]);
  ctx.owner = '仅用于身份校验的账号';
  ctx.api.token = '敏感令牌';
  await post();
  edit((r) => {
    r[0].notes = '只修改本地备注';
  });
  const transfer = await exportHandoff(ctx);
  for (const value of [ctx.owner, ctx.api.token, ctx.file, ctx.site, '不可写入日志的备注', '只修改本地备注'])
    assert.equal(transfer.toString().includes(value), false);
  const wrong = { ...ctx, owner: 'new-user' };
  assert.equal(status(wrong).ownerMatch, false);
  assert.equal(status(wrong).file, '');
  await assert.rejects(prepare(wrong), /交接/);
  await assert.rejects(exportHandoff(wrong), /账号/);
  const otherHome = temp(t);
  const moved = {
    ...wrong,
    dir: path.join(otherHome, '交接'),
    file: path.join(otherHome, '交付主计划.mpp'),
    handoff: transfer,
  };
  fs.copyFileSync(ctx.file, moved.file);
  for (const altered of [
    { projectId: '11' },
    { site: 'https://wrong.invalid' },
    { executions: [stage('9')] },
    { handoff: Buffer.from(transfer.toString().replace('任务 1', '篡改')) },
    {
      check: () => {
        throw new Error('失权');
      },
    },
    { api: { ...ctx.api, listTasks: async () => [] } },
  ])
    await assert.rejects(prepare({ ...moved, ...altered }));
  const review = await prepare(moved);
  assert.match(coded(review).code, /^tx\.handoff\./);
  assert.equal(review.canApply, false);
  answer(moved, review);
  const prior = rows()[0];
  const result = await post(moved);
  assert.equal(result.created + result.updated, 0);
  assert.equal(result.rows[0].key, prior.key);
  assert.notEqual(result.rows[0].stamp, prior.stamp);
  assert.equal(tasks.size, 1);
  await assert.rejects(prepare(moved), /不配套/);
  delete moved.handoff;
  const again = await prepare(moved);
  assert.equal(again.canApply, false);
  // 同一机器原账号失去读取权，恢复令牌一同失效。
  const same = { ...wrong, handoff: transfer };
  const oldToken = status(ctx).restoreToken;
  answer(same, await prepare(same));
  await post(same);
  assert.equal(status(ctx).ownerMatch, false);
  assert.equal(status(same).ownerMatch, true);
  await assert.rejects(restore(ctx, oldToken), /变化/);
});

test('同目录主计划复制品拒绝写入，改名且原路径已不存在时可继续维护，损坏的备份不可恢复', async (t) => {
  const { ctx, post, root } = scene(t);
  await post();
  const alternative = path.join(root, '主计划 - 副本.mpp');
  fs.copyFileSync(ctx.file, alternative);
  await assert.rejects(prepare({ ...ctx, file: alternative }), /副本/);
  fs.renameSync(ctx.file, ctx.file + '.移走');
  const moved = { ...ctx, file: alternative };
  const { rows: list } = await office.readPlan(alternative);
  list[0].name = '移动后继续维护';
  fs.writeFileSync(alternative, JSON.stringify({ rows: list }));
  await post(moved);
  assert.equal(status(moved).file, alternative);
  const latest = status(moved);
  const snapshot = path.join(ctx.dir, 'versions', latest.stamp + '.mpp');
  fs.appendFileSync(snapshot, '破损');
  const before = fs.readFileSync(alternative);
  await assert.rejects(restore(moved, latest.restoreToken), /校验失败/);
  assert.deepEqual(fs.readFileSync(alternative), before);
  // 恢复使用的是用户确认时的文件身份。按下确认前即使只是保存原值也不能覆盖。
  fs.appendFileSync(alternative, ' ');
  await assert.rejects(restore(moved, latest.restoreToken), /记录或文件发生变化/);
});

test('写入期间主计划被编辑，中止后续请求、不覆盖新文件和原备份，恢复后只发剩余项', async (t) => {
  const { ctx, api, writes, rows, edit, post, clean } = scene(t, [row(1), row(2)]);
  const create = api.createTask;
  const original = fs.readFileSync(ctx.file);
  api.createTask = async (body) => {
    const result = await create(body);
    edit((r) => {
      r[0].name = '写入时外部编辑';
    });
    return result;
  };
  await assert.rejects(post(), (e) => e.partial.created === 1 && e.partial.pending);
  assert.equal(writes.length, 1);
  assert.equal(rows()[0].name, '写入时外部编辑');
  const restoreCopy = await restore(ctx, status(ctx).restoreToken);
  assert.ok(fs.readFileSync(restoreCopy.backup, 'utf8').includes('写入时外部编辑'));
  assert.deepEqual(fs.readFileSync(ctx.file), original);
  api.createTask = create;
  const resumed = await post();
  assert.equal(resumed.created, 1);
  assert.equal(resumed.recovered, 1);
  assert.equal(writes.length, 2);
  await clean();
});

test('本地副本意外改变原时间、行顺序及资源，核实失败，成功的禅道写入不重发', async (t) => {
  const { ctx, rows, post, clean, writes } = scene(t, [row(1), row(2)]);
  const initial = rows();
  for (const corrupt of [
    (list) => {
      list[1].finish = '2027-01-30';
    },
    (list) => list.reverse(),
    (list) => {
      list[0].owner = 'wrong';
    },
    (list) => {
      list[0].key = list[1].key;
    },
  ]) {
    ctx.office.writePlan = async (...args) => {
      const temp = await office.writePlan(...args);
      corrupt(temp.rows);
      return temp;
    };
    await assert.rejects(post(), /副本/);
    assert.deepEqual(rows(), initial);
  }
  ctx.office.writePlan = office.writePlan;
  assert.equal((await post()).recovered, 2);
  assert.equal(writes.length, 2);
  await clean();
});

test('并行提交、同一主文件不同目录、同一项目不同进程互斥，不影响首个提交', async (t) => {
  const { ctx, api, writes, clean } = scene(t);
  const p = await prepare(ctx);
  const other = { ...ctx, dir: temp(t) };
  const alt = await prepare(other);
  const create = api.createTask;
  const childModule = new URL('../scripts/transaction.js', import.meta.url).href;
  api.createTask = async (body) => {
    await assert.rejects(commit(ctx, p.token), /另一窗口/);
    await assert.rejects(commit(other, alt.token), /另一窗口/);
    const code =
      'import {prepare} from ' +
      JSON.stringify(childModule) +
      ';' +
      'try{await prepare(JSON.parse(process.argv[1]));process.exit(10)}catch(e){process.stdout.write(e.message)}';
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code, JSON.stringify(ctx)], {
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /另一窗口/);
    return create(body);
  };
  await commit(ctx, p.token);
  assert.equal(writes.length, 1);
  await clean();
});

test('原子切换后进程立即退出，回收旧锁并补齐版本记录，不重新发送操作', async (t) => {
  const { ctx, tasks, post, rows, writes, clean } = scene(t);
  await post();
  const previous = status(ctx).stamp;
  tasks.get('101').status = 'pause';
  const childModule = new URL('../scripts/transaction.js', import.meta.url).href;
  const code = [
    "import fs from 'node:fs';",
    "import assert from 'node:assert/strict';",
    'import {prepare,commit} from ' + JSON.stringify(childModule) + ';',
    'const [ctx,tasks]=JSON.parse(process.argv[1]);',
    'ctx.api={listTasks:async()=>tasks};',
    'ctx.office={' + office.readPlan.toString() + ',' + office.writePlan.toString() + '};',
    'const p = await prepare(ctx); if(!p.canApply)process.exit(4);',
    'const rename=fs.renameSync;',
    'fs.renameSync=function(from,to){rename(from,to); if(to===ctx.file) process.exit(57)};',
    'await commit(ctx,p.token);',
  ].join('\n');
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code, JSON.stringify([ctx, Array.from(tasks.values())])],
    { encoding: 'utf8', timeout: 20000, windowsHide: true }
  );
  assert.equal(child.status, 57, child.stderr);
  assert.equal(status(ctx).pending, true);
  assert.notEqual(rows()[0].stamp, previous);
  assert.equal(rows()[0].status, '已暂停');
  await clean();
  assert.equal(status(ctx).pending, false);
  assert.equal(status(ctx).stamp, rows()[0].stamp);
  assert.equal(writes.length, 1);
});

test('暂停期间暂缓计划改动；继续后原改动重新出现，执行反馈照常更新', async (t) => {
  const { ctx, post, tasks, edit, writes, rows, clean } = scene(t, [row(1), row(2)]);
  await post();
  const task = tasks.get('101');
  Object.assign(task, { status: 'pause', consumed: '1', left: '7', progress: '13' });
  edit((list) => {
    list[0].finish = '2026-12-11';
    list[1].name = '独立的计划调整';
  });
  const done = await post();
  assert.equal(done.updated, 1);
  assert.equal(task.deadline, finish);
  assert.equal(rows()[0].status, '已暂停');
  assert.equal(rows()[0].finish, '2026-12-11');
  task.status = 'doing';
  const next = await prepare(ctx);
  assert.equal(next.counts.push, 1);
  await commit(ctx, next.token);
  assert.equal(writes.length, 4);
  assert.equal(task.deadline, '2026-12-11');
  await clean();
});

test('确认前再次检查 Project 占用状态；未就绪时不发出写入也不建立未决记录', async (t) => {
  const { ctx, writes, post } = scene(t);
  ctx.office.assertReady = async () => {
    throw new Error('Project 已打开');
  };
  await assert.rejects(post(), /已打开/);
  assert.equal(writes.length, 0);
  assert.equal(status(ctx).pending, false);
  delete ctx.office.assertReady;
  await post();
  const token = status(ctx).restoreToken;
  ctx.office.assertReady = async () => {
    throw new Error('Project 已打开');
  };
  await assert.rejects(restore(ctx, token), /已打开/);
  assert.equal(writes.length, 1);
});

test('创建后未读回就发生改派与计划变更，核实原候选后只补绑原任务并保留最新执行', async (t) => {
  const { ctx, tasks, api, writes, rows, post, clean } = scene(t);
  const original = api.getTask;
  api.getTask = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), /中断/);
  api.getTask = original;
  Object.assign(tasks.get('101'), {
    assignedTo: 'test',
    status: 'doing',
    deadline: '2026-12-12',
    consumed: '2',
    left: '6',
    progress: '25',
  });
  const p = await prepare(ctx);
  assert.equal(p.canApply, false);
  assert.match(coded(p).code, /^tx\.received\./);
  answer(ctx, p);
  const owner = await prepare(ctx);
  assert.equal(coded(owner).field, 'owner');
  ctx.choices[coded(owner).code] = 'project';
  const result = await post();
  assert.equal(result.recovered, 1);
  assert.equal(rows()[0].finish, '2026-12-12');
  assert.equal(rows()[0].assignee, 'test');
  assert.equal(rows()[0].owner, 'dev');
  assert.equal(rows()[0].consumed, 2);
  assert.equal(writes.length, 1);
  await clean();
});

test('远端在写入副本期间变化，保留主计划，重新核对后按原编号接收较新进度', async (t) => {
  const { ctx, tasks, post, rows, writes, clean } = scene(t);
  const original = fs.readFileSync(ctx.file);
  ctx.office.writePlan = async (...args) => {
    const data = await office.writePlan(...args);
    Object.assign(tasks.get('101'), { status: 'doing', consumed: '1', left: '7', progress: '13' });
    return data;
  };
  await assert.rejects(post(), /提交期间/);
  assert.deepEqual(fs.readFileSync(ctx.file), original);
  ctx.office.writePlan = office.writePlan;
  assert.equal((await post()).recovered, 1);
  assert.equal(rows()[0].consumed, 1);
  assert.equal(writes.length, 1);
  await clean();
});

test('唯一编号无法核实或新建类型被改变时，不写入错误绑定，不因重试产生重复记录', async (t) => {
  const { ctx, tasks, api, post, rows, writes, clean } = scene(t);
  const create = api.createTask;
  api.createTask = async (body) => {
    const result = await create(body);
    tasks.get(result.id).type = 'test';
    return result;
  };
  await assert.rejects(post(), /读回字段/);
  assert.equal(rows()[0].id, '');
  const view = await prepare(ctx);
  assert.equal(view.canApply, false);
  assert.ok(view.items.some((i) => i.kind === 'issue' && i.reason.includes('原请求')));
  tasks.get('101').type = 'devel';
  api.createTask = create;
  await post();
  assert.equal(writes.length, 1);
  await clean();
});

test('断线新建未核实时已转派、完成且关闭，确认编号不等于同意改人', async (t) => {
  const { ctx, tasks, api, post, rows, writes, clean } = scene(t);
  const actual = api.getTask;
  api.getTask = async () => {
    throw interrupted();
  };
  await assert.rejects(post(), /中断/);
  api.getTask = actual;
  Object.assign(tasks.get('101'), {
    assignedTo: 'closed',
    finishedBy: 'test',
    closedBy: 'dev',
    status: 'closed',
    closedReason: 'done',
    realStarted: '2026-12-09 09:00:00',
    finishedDate: '2026-12-09 18:00:00',
    consumed: '8',
    left: '0',
    progress: '100',
  });
  const checkID = await prepare(ctx);
  assert.match(coded(checkID).code, /^tx\.received/);
  answer(ctx, checkID);
  const people = await prepare(ctx),
    owner = coded(people);
  assert.equal(owner.field, 'owner');
  assert.equal(owner.finishedBy, 'test');
  ctx.choices[owner.code] = 'skip';
  assert.equal((await prepare(ctx)).canApply, false);
  ctx.choices[owner.code] = 'zentao';
  const after = await post();
  assert.equal(after.recovered, 1);
  assert.equal(writes.length, 1);
  assert.equal(rows()[0].owner, 'test');
  assert.equal(rows()[0].assignee, '');
  assert.equal(lastReceipt(ctx).rows[0].finishedBy, 'test');
  assert.equal(rows()[0].consumed, 8);
  await clean();
});

test('改派选择保留后，进行中报工不重复询问，换人完成须重新核实，关闭同次完成不重问', async (t) => {
  const { ctx, tasks, rows, post, clean, writes } = scene(t);
  await post();
  const task = tasks.get('101');
  task.assignedTo = 'test';
  const p = await prepare(ctx);
  assert.equal(coded(p).projectAction, 'keep');
  answer(ctx, p, 'project');
  await post();
  await clean();
  assert.equal(rows()[0].owner, 'dev');
  assert.equal(rows()[0].assignee, 'test');
  Object.assign(task, {
    status: 'doing',
    realStarted: '2026-12-08 09:00:00',
    consumed: '2',
    left: '6',
    progress: '25',
  });
  await post();
  await clean();
  Object.assign(task, {
    status: 'done',
    assignedTo: 'dev',
    finishedBy: 'test',
    finishedDate: '2026-12-08 18:00:00',
    consumed: '8',
    left: '0',
    progress: '100',
  });
  const done = await prepare(ctx);
  assert.equal(coded(done).source, 'finishedBy');
  answer(ctx, done, 'project');
  await post();
  await clean();
  Object.assign(task, { status: 'closed', assignedTo: 'closed', closedBy: 'dev', closedReason: 'done' });
  const latest = await post();
  assert.equal(latest.rows[0].owner, 'dev');
  assert.equal(latest.rows[0].finishedBy, 'test');
  assert.equal(latest.rows[0].closedBy, 'dev');
  assert.equal(latest.rows[0].assignee, '');
  assert.equal(writes.length, 1);
  await clean();
  Object.assign(task, {
    status: 'doing',
    assignedTo: 'dev',
    finishedBy: '',
    finishedDate: '',
    closedBy: '',
    closedReason: '',
    left: '2',
    progress: '80',
  });
  const again = await post();
  assert.equal(again.rows[0].priorFinishedBy, 'test');
  assert.equal(again.rows[0].finishedBy, '');
  await clean();
});

test('空的列表完成人可由授权详情补证，详情不可见则只能核实保留或暂缓', async (t) => {
  const { ctx, tasks, api, post, clean } = scene(t);
  await post();
  Object.assign(tasks.get('101'), {
    status: 'closed',
    assignedTo: 'closed',
    left: '0',
    consumed: '8',
    realStarted: '2026-12-08 08:00:00',
    finishedDate: '2026-12-08 17:00:00',
    progress: '100',
  });
  const get = api.getTask;
  api.getTask = async () => {
    throw Object.assign(new Error('受限'), { http: 403 });
  };
  const hidden = await prepare(ctx);
  assert.deepEqual(coded(hidden).options, ['project', 'skip']);
  assert.equal(hidden.canApply, false);
  api.getTask = async (id) => ({ ...(await get(id)), finishedBy: 'test', ownerEvidence: 'finishedBy' });
  const verified = await prepare(ctx);
  assert.equal(coded(verified).finishedBy, 'test');
  answer(ctx, verified, 'zentao');
  const result = await post();
  assert.equal(result.rows[0].owner, 'test');
  assert.equal(result.rows[0].finishedBy, 'test');
  await clean();
});

test('交接保留完成人和原决策，切换到其他文件时不混用上次报告', async (t) => {
  const { root, ctx, tasks, post, clean } = scene(t);
  await post();
  Object.assign(tasks.get('101'), {
    status: 'done',
    assignedTo: 'dev',
    finishedBy: 'test',
    consumed: '8',
    left: '0',
    realStarted: '2026-12-09 08:00:00',
    finishedDate: '2026-12-09 17:00:00',
    progress: '100',
  });
  answer(ctx, await prepare(ctx), 'project');
  await post();
  await clean();
  const receipt = lastReceipt(ctx);
  assert.equal(receipt.rows[0].finishedBy, 'test');
  assert.equal(lastReceipt({ ...ctx, file: path.join(root, '其他计划.mpp') }), null);
  const copy = path.join(root, '接收人计划.mpp');
  fs.copyFileSync(ctx.file, copy);
  const receiving = {
    ...ctx,
    dir: path.join(root, 'handoff-folder'),
    file: copy,
    owner: 'mgr2',
    handoff: await exportHandoff(ctx),
    choices: {},
  };
  const receive = await prepare(receiving);
  assert.match(coded(receive).code, /^tx\.handoff/);
  answer(receiving, receive);
  const approved = await prepare(receiving);
  assert.equal(approved.counts.pull, 0);
  assert.equal(approved.items.find((i) => i.name === '接收主计划')?.kind, 'record');
  const r = await post(receiving);
  assert.equal(r.rows[0].owner, 'dev');
  assert.equal(r.rows[0].finishedBy, 'test');
  delete receiving.handoff;
  const same = await prepare(receiving);
  assert.equal(same.canApply, false);
  assert.equal(same.blocked, false);
});
