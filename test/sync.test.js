import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergeMSPDI } from '../scripts/merge.js';
import { readMSPDI } from '../scripts/mspdi.js';

const cli = fileURLToPath(new URL('../dev/compat-v2.js', import.meta.url));
const execution = {
  id: 21,
  project: 7,
  begin: '2026-12-01',
  end: '2026-12-31',
  name: '交付迭代',
  status: 'doing',
};
const one = {
  id: 101,
  execution: 21,
  name: '需求评审',
  estStarted: '2026-12-02',
  deadline: '2026-12-03',
  estimate: 8,
  left: 8,
  consumed: 0,
  assignedTo: 'dev1',
  status: 'wait',
  realStarted: '',
  pri: 3,
};
async function setup(t, initial = [one]) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sync QA & '));
  const z = { rows: structuredClone(initial), writes: [], data };
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let raw = '';
    for await (const part of req) raw += part;
    const u = new URL(req.url, 'http://127.0.0.1');
    const route = u.pathname.replace('/api.php/v2', '');
    const send = (v) => res.end(JSON.stringify(v));
    if (req.method === 'GET') {
      if (route === '/executions/21') return send({ execution });
      if (route === '/executions') return send({ executions: [execution] });
      if (route === '/executions/21/tasks') return send({ tasks: z.rows });
      if (route === '/users') return send({ users: [{ account: 'dev1' }, { account: 'dev2' }] });
      if (route.startsWith('/tasks/')) {
        const task = z.rows.find((v) => v.id === Number(route.split('/')[2]));
        return send({ task: z.override ? z.override(task) : task });
      }
      res.statusCode = 404;
      return send({ error: 'unknown' });
    }
    const body = JSON.parse(raw);
    z.writes.push({ route, body });
    if (z.fail) {
      res.statusCode = 503;
      return send({ error: 'SENSITIVE-ECHO' });
    }
    if (z.reject) return send({ status: 'fail', error: { name: 'duplicate' } });
    if (route === '/tasks') {
      const id = 200 + z.rows.length;
      z.rows.push({ ...one, ...body, id, left: body.estimate });
      if (z.disconnect) return req.socket.destroy();
      return send({ id, status: 'success' });
    }
    const [, , id, action] = route.split('/');
    const item = z.rows.find((v) => Number(id) === v.id);
    if (!z.ignore) {
      Object.assign(item, body);
      if (action === 'finish') Object.assign(item, { status: 'done', left: 0 });
      if (['start', 'activate'].includes(action)) item.status = 'doing';
    }
    if (z.race) z.race(item);
    return send({ status: 'success' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.close();
    fs.rmSync(data, { recursive: true, force: true });
  });
  const serverUrl = 'http://127.0.0.1:' + server.address().port;
  fs.writeFileSync(
    path.join(data, 'auth.json'),
    JSON.stringify({ server: serverUrl, account: 'tester', token: 'DUMMY-LOCAL-ONLY' })
  );
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ allowedProjects: [7] }));
  z.run = (...args) =>
    new Promise((resolve, reject) => {
      const binary = process.env.SYNC_TEST_EXE || process.execPath;
      const command = process.env.SYNC_TEST_EXE ? args : [cli, ...args];
      execFile(
        binary,
        [
          ...command,
          '--format=json',
          '--data=' + data,
          '--auth=file',
          '--config=' + path.join(data, 'config.json'),
        ],
        { windowsHide: true, timeout: 20000 },
        (err, stdout, stderr) => {
          try {
            assert.doesNotMatch(stdout + stderr, /DUMMY-LOCAL-ONLY|SENSITIVE-ECHO/);
            const result = JSON.parse(stdout);
            assert.equal(result.code, err?.code || 0);
            resolve(result);
          } catch (e) {
            reject(new Error(e.message + ' ' + stdout + ' ' + stderr));
          }
        }
      );
    });
  z.expect = async (code, ...args) => {
    const got = await z.run(...args);
    assert.equal(got.code, code, JSON.stringify(got));
    return got.data;
  };
  const r = await z.expect(0, 'export', '--exec=21');
  z.file = r.file;
  z.edit = (updates = [], transform = (s) => s) => {
    const text = fs.readFileSync(z.file, 'utf8');
    const syncId = readMSPDI(text).syncId;
    const edited = path.join(data, '另存 & 排期.xml');
    fs.writeFileSync(edited, transform(mergeMSPDI(text, { updates, syncId, execution })));
    z.file = edited;
  };
  z.plan = (...args) => z.run('plan', '--file=' + z.file, ...args);
  z.apply = (p, code = 0) => z.expect(code, 'apply', '--plan=' + p.manifest, '--confirm=' + p.confirm);
  return z;
}
const editDate = [{ id: '101', fields: { deadline: '2026-12-04' } }];

test('两端分别改同一条任务，保留本地备注、合入禅道新任务并验证二次同步为空', async (t) => {
  const z = await setup(t);
  z.edit(editDate, (x) => x.replace('</Task>', '<Notes>本地 &amp; 备注</Notes></Task>'));
  z.rows[0].assignedTo = 'dev2';
  z.rows.push({ ...one, id: 102, name: '接口联调', assignedTo: '' });
  const { data: p } = await z.plan();
  assert.equal(z.writes.length, 0);
  assert.equal(p.writeCount, 1);
  assert.equal(p.plan.additions.length, 1);
  const before = fs.readFileSync(z.file, 'utf8');
  const r = await z.apply(p);
  assert.equal(z.writes.length, 1);
  assert.deepEqual(z.writes[0].body, { deadline: '2026-12-04', pri: 3 });
  assert.equal(fs.readFileSync(z.file, 'utf8'), before);
  const xml = fs.readFileSync(r.file, 'utf8');
  assert.match(xml, /本地 &amp; 备注/);
  const a = readMSPDI(xml).tasks;
  assert.equal(a.length, 2);
  assert.equal(a[0].assignedTo, 'dev2');
  await z.expect(0, 'verify', '--file=' + r.file);
  await z.expect(1, 'plan', '--file=' + z.file);
  await z.apply(p, 1);
  assert.equal(z.writes.length, 1);
});

test('同名字段两端冲突不写，选择禅道只更新副本', async (t) => {
  const z = await setup(t);
  z.edit(editDate);
  z.rows[0].deadline = '2026-12-05';
  const p = await z.plan();
  assert.equal(p.code, 2);
  assert.equal(p.data.plan.issues[0].field, 'deadline');
  assert.equal(p.data.manifest, undefined);
  const { data: resolved } = await z.plan('--resolve=101.deadline=zentao');
  const r = await z.expect(0, 'apply', '--plan=' + resolved.manifest);
  await z.expect(0, 'verify', '--file=' + r.file);
  assert.equal(z.writes.length, 0);
});

test('局部冲突不推进，对无关字段继续合并，再选 Project 写回冲突', async (t) => {
  const z = await setup(t);
  z.edit(editDate);
  Object.assign(z.rows[0], { deadline: '2026-12-07', name: '外部更名' });
  const p = await z.plan();
  assert.equal(p.code, 2);
  const result = await z.expect(2, 'apply', '--plan=' + p.data.manifest);
  z.file = result.file;
  const still = await z.plan();
  assert.equal(still.data.plan.issues.length, 1);
  assert.equal(still.data.plan.issues[0].base, one.deadline);
  const { data: resolved } = await z.plan('--resolve=101.deadline=project');
  const r = await z.apply(resolved);
  assert.equal(z.rows[0].deadline, '2026-12-04');
  await z.expect(0, 'verify', '--file=' + r.file);
});

test('清单被改、缺确认码、XML 编辑、预演过期和账号切换时不写', async (t) => {
  const z = await setup(t);
  z.edit(editDate);
  const { data: p } = await z.plan();
  await z.expect(1, 'apply', '--plan=' + p.manifest);
  const original = fs.readFileSync(p.manifest, 'utf8');
  fs.writeFileSync(p.manifest, original.replace('"deadline": "2026-12-04"', '"deadline": "2030-01-01"'));
  await z.apply(p, 1);
  fs.writeFileSync(p.manifest, original);
  z.rows[0].status = 'closed';
  await z.apply(p, 1);
  z.rows[0].status = 'wait';
  const originalXML = fs.readFileSync(z.file);
  fs.appendFileSync(z.file, '  ');
  await z.apply(p, 1);
  fs.writeFileSync(z.file, originalXML);
  const a = path.join(z.data, 'auth.json');
  fs.writeFileSync(a, fs.readFileSync(a, 'utf8').replace('tester', 'different'));
  await z.apply(p, 1);
  assert.equal(z.writes.length, 0);
});

test('详情二次复核阻止并发覆盖，接口成功但读回不一致不能成功', async (t) => {
  const z = await setup(t);
  z.edit(editDate);
  z.override = (v) => ({ ...v, assignedTo: 'dev2' });
  const r = await z.apply((await z.plan()).data, 2);
  assert.ok(r.failures.length);
  assert.equal(z.writes.length, 0);
  z.override = null;
  z.ignore = true;
  const failed = await z.apply((await z.plan()).data, 2);
  assert.ok(failed.results.some((v) => !v.ok));
  assert.equal(failed.file, undefined);
  assert.equal((await z.plan()).data.writeCount, 1);
  z.fail = true;
  await z.apply((await z.plan()).data, 2);
  assert.equal(z.writes.length, 2);
});

test('状态动作开始、完成、重新激活并读回保护字段', async (t) => {
  const z = await setup(t);
  for (const [kind, consumed, left, progress] of [
    ['start', 2, 6, 25],
    ['finish', 8, 0, 100],
    ['activate', 8, 2, 80],
  ]) {
    z.edit([{ id: '101', fields: { consumed, left, progress } }]);
    const { data: p } = await z.plan();
    assert.equal(p.plan.changes[0].action.kind, kind);
    const r = await z.apply(p);
    assert.equal(z.writes.at(-1).route, '/tasks/101/' + kind);
    z.file = r.file;
    await z.expect(0, 'verify', '--file=' + r.file);
  }
});

test('预演只读，错误参数、过界日期、项目变更和重复 ID 均无写操作', async (t) => {
  const z = await setup(t);
  for (const args of [
    ['apply'],
    ['plan'],
    ['plan', '--flie=1'],
    ['verify', '--file=a.mpp'],
    ['plan', '--file=a', '--file=b'],
  ]) {
    await z.expect(1, ...args);
  }
  z.edit([{ id: '101', fields: { deadline: '2027-01-05' } }]);
  assert.equal((await z.plan()).code, 2);
  z.edit([], (s) => s.replace('</Tasks>', s.match(/<Task>[\s\S]*?<\/Task>/)[0] + '</Tasks>'));
  assert.equal((await z.plan()).code, 1);
  fs.writeFileSync(path.join(z.data, 'config.json'), '{"allowedProjects":[8]}');
  await z.expect(1, 'export', '--exec=21');
  assert.equal(z.writes.length, 0);
});

function localNew(xml) {
  return xml.replace(
    '</Tasks>',
    '<Task><UID>50</UID><ID>2</ID><Name>新增核验</Name><OutlineLevel>1</OutlineLevel>' +
      '<Start>2026-12-02T08:00:00</Start><Finish>2026-12-02T17:00:00</Finish><Work>PT8H0M0S</Work>' +
      '<RemainingWork>PT8H0M0S</RemainingWork><ActualWork>PT0H0M0S</ActualWork><PercentComplete>0</PercentComplete></Task></Tasks>'
  );
}
test('Project 新增行显式指定后才创建并回填 ID，重复执行无副作用', async (t) => {
  const z = await setup(t);
  z.edit([], localNew);
  assert.equal((await z.plan()).data.writeCount, 0);
  const p = (await z.plan('--create=50', '--type=devel')).data;
  const r = await z.apply(p);
  assert.equal(r.created, 1);
  const second = readMSPDI(fs.readFileSync(r.file, 'utf8')).tasks[1];
  assert.equal(second.zentaoID, '201');
  assert.equal(second.assignedTo, 'dev1');
  await z.expect(0, 'verify', '--file=' + r.file);
  await z.apply(p, 1);
  assert.equal(z.writes.length, 1);
});
test('创建断线后先查现有同名任务，显式绑定即可恢复，不重复创建', async (t) => {
  const z = await setup(t);
  z.edit([], localNew);
  z.disconnect = true;
  const p = (await z.plan('--create=50', '--type=devel')).data;
  const r = await z.apply(p, 2);
  assert.ok(r.failures[0].uncertain);
  await z.apply(p, 1);
  assert.equal((await z.plan('--create=50', '--type=devel')).code, 1);
  z.rows[1].deadline = '2026-12-04';
  const outstanding = await z.plan();
  assert.equal(outstanding.code, 2);
  assert.equal(outstanding.data.plan.additions.length, 0);
  const link = (await z.plan('--link=50:201')).data;
  assert.equal(link.plan.changes[0].pull.deadline, '2026-12-04');
  const got = await z.expect(0, 'apply', '--plan=' + link.manifest);
  assert.equal(readMSPDI(fs.readFileSync(got.file, 'utf8')).tasks[1].finish, '2026-12-04');
  await z.expect(0, 'verify', '--file=' + got.file);
  assert.equal(z.writes.length, 1);
});
test('同一行写入期间第三方改派，不能用稍后的读回值掩盖差异', async (t) => {
  const z = await setup(t);
  z.edit(editDate);
  z.rows[0].assignedTo = 'dev2';
  z.race = (item) => {
    item.assignedTo = 'dev3';
  };
  const failed = await z.apply((await z.plan()).data, 2);
  assert.ok(failed.results.some((r) => r.field === 'assignedTo' && !r.ok));
  assert.equal(failed.file, undefined);
  const p = (await z.plan()).data;
  assert.equal(p.writeCount, 0);
  assert.equal(p.plan.changes[0].pull.assignedTo, 'dev3');
  const r = await z.expect(0, 'apply', '--plan=' + p.manifest);
  await z.expect(0, 'verify', '--file=' + r.file);
});
test('已发送的新建请求即使未返回任务，更新其他行后也不能自动重发', async (t) => {
  const z = await setup(t);
  z.edit([], localNew);
  z.disconnect = true;
  const form = ['--create=50', '--type=devel'];
  const p = (await z.plan(...form)).data;
  await z.apply(p, 2);
  z.rows.pop(); // 模拟创建后临时无权查看
  z.rows[0].name = '已审核';
  const second = (await z.plan()).data;
  assert.ok(second.plan.issues.some((i) => i.reason.includes('未核实')));
  const r = await z.expect(2, 'apply', '--plan=' + second.manifest);
  await z.expect(2, 'verify', '--file=' + r.file);
  z.file = r.file;
  const again = await z.plan(...form);
  assert.equal(again.code, 1);
  assert.match(again.error.message, /未核实/);
  assert.equal(z.writes.length, 1);
});
test('空迭代支持后续增量拉取，UTF-16 中文另存文件也可识别', async (t) => {
  const z = await setup(t, []);
  const xml = fs.readFileSync(z.file, 'utf8');
  fs.writeFileSync(z.file, Buffer.from('\ufeff' + xml.replace('UTF-8', 'UTF-16'), 'utf16le'));
  assert.equal((await z.plan()).data.effective, 0);
  z.rows.push({ ...one });
  const p = (await z.plan('--direction=pull')).data;
  const result = await z.expect(0, 'apply', '--plan=' + p.manifest);
  assert.equal(result.imported, 1);
  await z.expect(0, 'verify', '--file=' + result.file);
  assert.equal(z.writes.length, 0);
});
test('确认后普通更新前出现新的实际开始日期，阻止旧动作覆盖', async (t) => {
  const z = await setup(t);
  z.edit([{ id: '101', fields: { consumed: 2, left: 6, progress: 25 } }]);
  const p = (await z.plan()).data;
  z.override = (item) => ({ ...item, realStarted: '2026-12-02 11:00:00' });
  const r = await z.apply(p, 2);
  assert.equal(r.failures.length, 1);
  assert.equal(z.writes.length, 0);
});
test('HTTP 200 明确业务拒绝后可重新预演，不把未创建的行永久锁住', async (t) => {
  const z = await setup(t);
  z.edit([], localNew);
  z.reject = true;
  const flags = ['--create=50', '--type=devel'];
  const a = (await z.plan(...flags)).data;
  await z.apply(a, 2);
  z.reject = false;
  const b = (await z.plan(...flags)).data;
  assert.notEqual(a.confirm, b.confirm);
  assert.equal((await z.apply(b)).created, 1);
});
