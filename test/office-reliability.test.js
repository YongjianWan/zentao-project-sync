import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import childProcess, { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validLocalFile, validateSelection, validateSavePath } from '../scripts/desktop.js';
import { readPlan, writePlan } from '../scripts/office.js';

const bridge = fileURLToPath(new URL('../scripts/office-bridge.ps1', import.meta.url));
const windows = process.platform === 'win32';
const digest = (value) => createHash('sha256').update(value).digest('hex');
function sandbox(t) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'hx-private-'));
  t.after(() => {
    const real = fs.realpathSync(root);
    assert.equal(path.dirname(real), base);
    assert.match(path.basename(real), /^hx-private-[\w-]{6}$/);
    fs.rmSync(real, { recursive: true, maxRetries: 2 });
  });
  const file = path.join(root, '原件.mpp');
  const bytes = Buffer.concat([
    Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from('合序标识', 'utf16le'), Buffer.alloc(600),
    Buffer.from(randomUUID()),
  ]);
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  return { root, file, bytes };
}

test('主计划、交接和另存目标拒绝不完整路径，取消选择保持原约定', async (t) => {
  const { file, root } = sandbox(t);
  const target = path.join(root, '目标.mpp');
  assert.equal(validLocalFile(file), file);
  assert.equal(validateSelection(file, 'file'), file);
  assert.equal(validateSavePath(target), target);
  assert.equal(validateSelection(null, 'file'), null);
  assert.equal(validateSavePath(''), null);
  for (const value of ['计划.mpp', 'D:相对.mpp', '//share/file.mpp', target + ':备份.mpp', target + '\n.mpp']) {
    assert.throws(() => validLocalFile(value));
    assert.throws(() => validateSavePath(value));
  }
  if (!windows) return;
  const json = path.join(root, '交接.json');
  fs.writeFileSync(json, '{}', { flag: 'wx' });
  for (const sep of ['/', '\\']) {
    const relative = (p) => p.slice(2).replaceAll('\\', sep);
    assert.throws(() => validLocalFile(relative(file)), /本机/);
    assert.throws(() => validateSelection(relative(json), 'handoff'), /本机/);
    assert.throws(() => validateSavePath(relative(target)), /本机/);
    await assert.rejects(readPlan(relative(file)), /本机磁盘/);
    await assert.rejects(writePlan(file, relative(target)), /本机磁盘/);
  }
});

// PowerShell 的启动点用本进程模拟替代，所有文件和回执均为临时合成数据。
function stubBridge(t) {
  const scope = sandbox(t);
  const runs = [];
  t.mock.method(os, 'tmpdir', () => scope.root);
  const stub = t.mock.method(childProcess, 'execFile', (exe, args, options, finish) => {
    const run = { dir: options.cwd, finish, handles: 0 };
    runs.push(run);
    assert.equal(path.dirname(run.dir), scope.root);
    assert.match(path.basename(run.dir), /^hexu-office-[\w-]+$/);
    assert.ok(!options.timeout);
    const unref = () => { run.handles++; };
    return {
      unref, stdout: { unref }, stderr: { unref },
      stdin: { on() {}, end(data) { run.request = JSON.parse(data); } },
    };
  });
  syncBuiltinESMExports();
  assert.equal(execFile, stub);
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return { ...scope, runs };
}
const result = JSON.stringify({ ok: true, rows: [], resources: [] });
if (windows) test('桥保存时可切换为已核实的副本，之后变化的副本不得写出', async (t) => {
  const { root, file, bytes, runs } = stubBridge(t);
  const saved = Buffer.concat([bytes, Buffer.from('saved')]);
  const reply = JSON.stringify({
    ok: true, rows: [], resources: [], priorRows: [], priorResources: [], savedDigest: digest(saved),
  });
  const good = path.join(root, '已核对.mpp');
  const first = writePlan(file, good);
  const copy = path.join(root, '换入.mpp');
  fs.writeFileSync(copy, saved);
  fs.renameSync(copy, runs[0].request.file);
  runs[0].finish(null, reply, '');
  await first;
  assert.deepEqual(fs.readFileSync(good), saved);
  assert.equal(fs.existsSync(runs[0].dir), false);
  const bad = path.join(root, '未核实.mpp');
  const second = writePlan(file, bad);
  fs.appendFileSync(runs[1].request.file, 'user change');
  runs[1].finish(null, reply, '');
  await assert.rejects(second, /副本已变化/);
  assert.equal(fs.existsSync(bad), false);
  assert.ok(fs.readFileSync(runs[1].request.file, 'utf8').endsWith('user change'));
  assert.deepEqual(fs.readFileSync(file), bytes);
});

if (windows) test('桥超时先释放宿主，迟到成功不能生成目标，下轮操作可正常完成', async (t) => {
  const { root, file, bytes, runs } = stubBridge(t);
  const target = path.join(root, '禁止写出.mpp');
  const timers = [];
  const original = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => {
    if (delay !== 240000) return original(fn, delay, ...args);
    timers.push(fn);
    return {};
  });
  const writing = writePlan(file, target);
  const run = runs[0];
  assert.equal(run.request.control.host, process.pid);
  assert.equal(run.request.control.deadline - run.request.control.started, 240000);
  timers[0]();
  await assert.rejects(writing, /超时/);
  assert.equal(run.handles, 3);
  assert.equal(fs.existsSync(run.request.file), true);
  const reading = readPlan(file);
  runs[1].finish(null, result, '');
  await reading;
  assert.equal(fs.existsSync(runs[1].dir), false);
  run.finish(null, result, '');
  assert.equal(fs.existsSync(run.dir), false);
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(fs.readFileSync(file), bytes);
});

if (windows) test('临时占用自动补清，不触碰旧目录、同名替换件或标志失效的目录', async (t) => {
  const { root, file, bytes, runs } = stubBridge(t);
  const previous = fs.mkdtempSync(path.join(root, 'hexu-office-'));
  const old = path.join(previous, 'working.mpp');
  fs.writeFileSync(old, 'keep', { flag: 'wx' });
  const unlink = fs.unlinkSync;
  let locked = true;
  t.mock.method(fs, 'unlinkSync', (name) => {
    if (locked && name === runs[0].request.file) throw Object.assign(Error('occupied'), { code: 'EBUSY' });
    return unlink(name);
  });
  const blocked = readPlan(file);
  runs[0].finish({ killed: true }, '', '');
  await assert.rejects(blocked, /超时/);
  assert.equal(fs.existsSync(runs[0].request.file), true);
  locked = false;
  const next = readPlan(file);
  assert.equal(fs.existsSync(runs[0].dir), false);
  fs.writeFileSync(path.join(runs[1].dir, '.hexu-run'), randomUUID());
  runs[1].finish(Error('test'), '', '');
  await assert.rejects(next);
  assert.equal(fs.existsSync(runs[1].request.file), true);
  const third = readPlan(file);
  fs.renameSync(runs[2].request.file, path.join(runs[2].dir, 'old.mpp'));
  fs.writeFileSync(runs[2].request.file, 'other', { flag: 'wx' });
  runs[2].finish(Error('test'), '', '');
  await assert.rejects(third);
  assert.equal(fs.readFileSync(runs[2].request.file, 'utf8'), 'other');
  assert.equal(fs.readFileSync(old, 'utf8'), 'keep');
  assert.deepEqual(fs.readFileSync(file), bytes);
});

if (windows) test('宿主中断或超时会触发桥取消，退出后仅回收本轮确权副本', (t) => {
  const { root, file, bytes } = sandbox(t);
  const dir = fs.mkdtempSync(path.join(root, 'hexu-office-'));
  const nonce = randomUUID();
  const working = path.join(dir, 'working.mpp');
  fs.writeFileSync(working, bytes);
  fs.writeFileSync(path.join(dir, '.hexu-run'), nonce);
  fs.writeFileSync(path.join(dir, 'bridge.ps1'), 'test');
  // AST 只提取退出、文件归属和摘要函数，不执行 COM 入口。
  const command = [
    "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'",
    '$body=[IO.File]::ReadAllText($env:HX_CHECK_SCRIPT)',
    '$tokens=$null; $errors=$null',
    '$ast=[Management.Automation.Language.Parser]::ParseInput($body,[ref]$tokens,[ref]$errors)',
    "if($errors){throw 'parse'}",
    'foreach($fn in $ast.EndBlock.Statements){',
    "if($fn -is [Management.Automation.Language.FunctionDefinitionAst] -and $fn.Name -in @('Stop-OfficePlan','Assert-OfficeRequest','Get-OfficeDigest','Test-PrivateFolder','Release-AbandonedCopy')){",
    '. ([scriptblock]::Create($fn.Extent.Text)) }}',
    '$workFile=$env:HX_CHECK_FILE',
    '$request=@{control=@{nonce=$env:HX_CHECK_MARKER;source=$env:HX_CHECK_HASH;script=$env:HX_CHECK_BRIDGE;deadline=[long]::MaxValue}}',
    '$caller=[pscustomobject]@{HasExited=$false}',
    'Assert-OfficeRequest',
    '$caller.HasExited=$true',
    "try{ Assert-OfficeRequest;throw 'missing cancel'}catch{if (!$_.Exception.Message.StartsWith('HS|')){throw}}",
    '$caller.HasExited=$false;$request.control.deadline=0',
    "try{ Assert-OfficeRequest;throw 'missing timeout'}catch{if (!$_.Exception.Message.StartsWith('HS|')){throw}}",
    'Release-AbandonedCopy',
  ].join('\n');
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  execFileSync(ps, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
    '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    cwd: dir, windowsHide: true, timeout: 15000,
    env: { ...process.env, HX_CHECK_FILE: working, HX_CHECK_MARKER: nonce,
      HX_CHECK_HASH: digest(bytes), HX_CHECK_BRIDGE: digest('test'), HX_CHECK_SCRIPT: bridge },
  });
  assert.equal(fs.existsSync(working), false);
  assert.deepEqual(fs.readFileSync(file), bytes);
});
