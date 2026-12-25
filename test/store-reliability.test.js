/** 仅在每个用例自己的临时目录模拟进程中断和文件占用。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fixture } from '../dev/fixture31.js';
import { withLock } from '../scripts/storage.js';
import {
  scope, locked, sameFile, ensureWritable, references, status, restore,
  startBatch, finalize, digest, readBytes,
} from '../scripts/transaction-store.js';

const busy = () => Object.assign(new Error('测试占用'), { code: 'EBUSY' });
const leftovers = dir => fs.readdirSync(dir).filter(name => /^(?:\.hexu-|sync-v3\.lock|sync\.lock)/.test(name));
function abandon(s) {
  const module = new URL('../scripts/transaction-store.js', import.meta.url).href;
  const code = `import {locked} from ${JSON.stringify(module)};
    await locked(JSON.parse(process.argv[1]), () => process.exit(73), true);`;
  const proc = spawnSync(process.execPath, ['--input-type=module','-e',code,JSON.stringify(s)], {
    windowsHide: true, encoding: 'utf8', timeout: 20000,
  });
  assert.equal(proc.status, 73, proc.stderr);
  return proc.pid;
}
function stale(file) {
  return file + '.stale-' + JSON.parse(fs.readFileSync(file, 'utf8')).data.nonce;
}
test('旧锁回收前崩溃，空目录和已退出的回收者都能自动恢复；活锁不让第二人进入', async t => {
  const f = fixture(t);
  const s = scope(f.context());
  const pid = abandon(s);
  const project = path.join(s.dir, 'sync-v3.lock');
  const side = path.join(f.root, leftovers(f.root)[0]);
  fs.mkdirSync(stale(project));
  fs.mkdirSync(stale(side));
  fs.writeFileSync(path.join(stale(side), 'owner-' + pid + '-' + randomUUID()), '');
  await locked(s, async () => {
    await assert.rejects(locked(s, () => assert.fail()), e => e.http === 409);
    await assert.rejects(locked({ ...s, dir: path.join(f.root, 'other') }, () => assert.fail(), true),
      e => e.http === 409);
  }, true);
  assert.deepEqual(leftovers(s.dir), []);
  assert.deepEqual(leftovers(f.root), []);
});

test('回收途中短暂文件占用，之后可重试；不清理未知标记', async t => {
  const f = fixture(t);
  const s = scope(f.context());
  abandon(s);
  const project = path.join(s.dir, 'sync-v3.lock');
  const original = fs.readFileSync(project);
  const unlink = fs.unlinkSync;
  const fail = t.mock.method(fs, 'unlinkSync', function (name) {
    if (name === project) throw busy();
    return unlink(name);
  });
  await assert.rejects(locked(s, () => assert.fail(), true), e => e.http === 409);
  fail.mock.restore();
  assert.deepEqual(fs.readFileSync(project), original);
  await locked(s, () => {}, true);
  assert.deepEqual(leftovers(s.dir), []);
  assert.deepEqual(leftovers(f.root), []);
  abandon(s);
  const dir = stale(project);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'unrelated'), 'keep');
  await assert.rejects(locked(s, () => assert.fail(), true), e => e.http === 409);
  assert.equal(fs.readFileSync(path.join(dir, 'unrelated'), 'utf8'), 'keep');
});

test('旧版 PID 锁可清理已退出进程与长期空锁，拒绝刚出现的空锁和当前进程', async t => {
  const f = fixture(t);
  const before = process.env.ZENTAO_SYNC_DATA;
  t.after(() => {
    if (before === undefined) delete process.env.ZENTAO_SYNC_DATA;
    else process.env.ZENTAO_SYNC_DATA = before;
  });
  process.env.ZENTAO_SYNC_DATA = f.root;
  const file = path.join(f.root, 'sync.lock');
  const dead = abandon(scope(f.context()));
  fs.writeFileSync(file, '');
  await assert.rejects(withLock(() => assert.fail()), /同步/);
  for (const value of ['', 'bad', String(dead)]) {
    fs.writeFileSync(file, value);
    const past = new Date(Date.now() - 60000);
    fs.utimesSync(file, past, past);
    await withLock(async () => {
      assert.equal(fs.readFileSync(file, 'utf8'), String(process.pid));
      await assert.rejects(withLock(() => assert.fail()), /同步/);
    });
    assert.ok(!fs.existsSync(file));
  }
});

test('本进程已完成的锁被短时或持续占用，保留业务结果且下轮可以继续', async t => {
  const s = scope(fixture(t).context());
  const file = path.join(s.dir, 'sync-v3.lock');
  const unlink = fs.unlinkSync;
  for (const attempts of [1, 4]) {
    let n = 0;
    const hold = t.mock.method(fs, 'unlinkSync', name => {
      if (name === file && ++n <= attempts) throw busy();
      return unlink(name);
    });
    assert.equal(await locked(s, () => '已完成'), '已完成');
    hold.mock.restore();
    assert.equal(fs.existsSync(file), attempts === 4);
    await locked(s, () => {});
    assert.deepEqual(leftovers(s.dir), []);
  }
});

test('同卷硬链接按同一文件识别，禁止直接替换造成两份计划；普通副本保持独立', t => {
  const f = fixture(t);
  const alias = path.join(f.root, 'alias.mpp');
  const copy = path.join(f.root, 'copy.mpp');
  fs.linkSync(f.file, alias);
  fs.copyFileSync(f.file, copy);
  assert.ok(sameFile(f.file, alias));
  assert.ok(!sameFile(f.file, copy));
  assert.throws(() => ensureWritable(alias), /硬链接/);
  ensureWritable(copy);
  if (process.platform === 'win32')
    assert.throws(() => scope({ ...f.context(), file: f.file.slice(2) }), /本机/);
});

test('恢复时目标被占用，清理本次恢复副本，保留当前内容和恢复前备份', async t => {
  const f = fixture(t);
  await f.publish();
  const ctx = f.context();
  const original = fs.readFileSync(f.file);
  f.modify(([row]) => { row.name = '需要备份的本地编辑'; });
  const prior = fs.readFileSync(f.file);
  const rename = fs.renameSync;
  const fail = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === f.file) throw busy();
    return rename(from, to);
  });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(restore(ctx, status(ctx).restoreToken), e => e.code === 'EBUSY');
    assert.deepEqual(fs.readFileSync(f.file), prior);
    assert.deepEqual(leftovers(f.root), []);
  }
  fail.mock.restore();
  const saved = await restore(ctx, status(ctx).restoreToken);
  assert.deepEqual(fs.readFileSync(saved.backup), prior);
  assert.deepEqual(fs.readFileSync(f.file), original);
  assert.deepEqual(leftovers(f.root), []);
});

test('恢复副本落盘中断和读回前文件变化都不覆盖新编辑，不留下主计划副本', async t => {
  const f = fixture(t);
  await f.publish();
  const ctx = f.context();
  const open = fs.openSync, write = fs.writeFileSync;
  let target;
  const isCandidate = name => typeof name === 'string' && /^\.hexu-.*\.mpp$/.test(path.basename(name));
  t.mock.method(fs, 'openSync', function (name, ...args) {
    const fd = open(name, ...args);
    if (isCandidate(name) && args[0] === 'wx') target = fd;
    return fd;
  });
  const fail = t.mock.method(fs, 'writeFileSync', (fd, data, ...args) => {
    if (fd === target) {
      write(fd, data.subarray(0, 16));
      throw busy();
    }
    return write(fd, data, ...args);
  });
  await assert.rejects(restore(ctx, status(ctx).restoreToken), e => e.code === 'EBUSY');
  fail.mock.restore();
  assert.deepEqual(leftovers(f.root), []);
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', function (name, ...args) {
    if (isCandidate(name)) f.modify(([row]) => { row.name = '并发保存'; });
    return read(name, ...args);
  });
  await assert.rejects(restore(ctx, status(ctx).restoreToken), /变化/);
  assert.equal(f.rows()[0].name, '并发保存');
  assert.deepEqual(leftovers(f.root), []);
});

for (const phase of ['before', 'after']) {
  test('保存候选' + (phase === 'before' ? '前' : '后') + '计划被编辑，过时版本不能显示为已核实可切换', async t => {
    const f = fixture(t);
    await f.publish();
    const ctx = f.context(), s = scope(ctx), refs = references(s);
    const src = readBytes(f.file);
    const { pending } = startBatch(s, refs, src.bytes, refs.head.mapping, null, []);
    const next = structuredClone(refs.head);
    next.stamp = randomUUID();
    for (const b of Object.values(next.bindings)) b.local.stamp = next.stamp;
    const target = path.join(f.root, 'candidate.mpp');
    const bytes = Buffer.from('仅测试切换顺序');
    fs.writeFileSync(target, bytes);
    const edit = () => f.modify(([row]) => { row.name = '应当保留的编辑'; });
    if (phase === 'before') edit();
    else {
      const rename = fs.renameSync;
      let changed = false;
      t.mock.method(fs, 'renameSync', (from, to) => {
        rename(from, to);
        if (!changed && to === path.join(s.dir, 'pending-v3.json')) {
          changed = true;
          edit();
        }
      });
    }
    assert.throws(() => finalize(s, pending, target, next, digest(bytes)), /修改/);
    assert.equal(f.rows()[0].name, '应当保留的编辑');
    assert.equal(references(s).pending.ready, null);
    assert.notEqual(status(ctx).restoreKind, 'verified');
    assert.equal(status(ctx).stamp, refs.head.stamp);
  });
}
