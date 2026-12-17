import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readPlan, writePlan } from '../scripts/office.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = path.join(root, 'templates', '示例项目计划.mpp');
const blank = path.join(root, 'templates', '标准项目计划.mpp');
const destination = path.join(root, 'dist', 'test-never-write.mpp');
const read = (file) => fs.readFileSync(file);
const digest = (file) => createHash('sha256').update(read(file)).digest('hex');

test('标准模板和示例是独立本机 MPP 文件，均带有标准业务字段', () => {
  for (const file of [source, blank]) {
    const data = read(file);
    assert.equal(data.subarray(0, 8).toString('hex'), 'd0cf11e0a1b11ae1');
    for (const name of [
      '禅道编号',
      '合序标识',
      '合序批次',
      '业务类型',
      '计划负责人',
      '执行状态',
      '估算小时',
    ]) {
      assert.ok(data.includes(Buffer.from(name, 'utf16le')), name);
    }
  }
  assert.notEqual(digest(source), digest(blank));
});

test('本机桥仅执行经过完整性核对的随包脚本，强制禁用宏、拒绝接管已打开的 Project', () => {
  const ps = read(path.join(root, 'scripts', 'office-bridge.ps1'))
    .toString()
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n');
  const hash = createHash('sha256').update(ps).digest('hex');
  assert.ok(
    read(path.join(root, 'scripts', 'office.js'))
      .toString()
      .includes(hash)
  );
  assert.match(ps, /\$app\.AutomationSecurity = 3/);
  assert.match(ps, /Get-Process -Name WINPROJ/);
  assert.doesNotMatch(ps, /Stop-Process|Invoke-Expression|\.Tasks\.Delete\(/i);
});

test('写副本拒绝覆盖原计划、现有文件或使用其他扩展名', async () => {
  const before = digest(source);
  await assert.rejects(writePlan(source, source), /已存在/);
  await assert.rejects(writePlan(source, blank), /已存在/);
  await assert.rejects(writePlan(source, destination + '.xml'), /mpp/);
  await assert.rejects(readPlan('任意文件.xml'), /mpp/);
  assert.equal(digest(source), before);
});

test('更新仅允许业务字段，拦截重复编号、非法日期、空值、工时越界与 UID 篡改', async () => {
  const apply = (updates, additions) => writePlan(source, destination, { updates, additions });
  for (const fields of [
    { id: '-1' },
    { key: '' },
    { stamp: '' },
    { name: '\0' },
    { name: '测'.repeat(256) },
    { estimate: NaN },
    { left: -1 },
    { progress: 120 },
    { start: '2027-02-29' },
    { finish: '' },
    { uid: 2 },
    { notes: '未经授权的批量覆盖' },
    { Summary: true },
    { Active: false },
    { ResourceNames: 'dev' },
  ])
    await assert.rejects(apply([{ uid: 4, fields }]));
  await assert.rejects(
    apply([
      { uid: 3, fields: { id: '101' } },
      { uid: 4, fields: { id: '101' } },
    ]),
    /重复/
  );
  await assert.rejects(
    apply([
      { uid: 3, fields: { key: 'abc' } },
      { uid: 4, fields: { key: 'abc' } },
    ]),
    /重复/
  );
  await assert.rejects(
    apply([
      { uid: 4, fields: {} },
      { uid: 4, fields: {} },
    ]),
    /重复/
  );
  await assert.rejects(apply([], [{ id: '301', parentId: '0' }]), /父编号/);
  assert.ok(!fs.existsSync(destination));
});

test('伪造 MPP 或空文件在打开 Office 前拒绝，绝不改变原始字节', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexu-mpp-'));
  const file = path.join(dir, '假项目.mpp');
  try {
    fs.writeFileSync(file, '');
    await assert.rejects(readPlan(file), /为空/);
    fs.writeFileSync(file, Buffer.alloc(1024));
    const before = digest(file);
    await assert.rejects(readPlan(file), /可识别/);
    assert.equal(digest(file), before);
    const disguised = Buffer.alloc(1024);
    Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(disguised);
    fs.writeFileSync(file, disguised);
    await assert.rejects(readPlan(file), /标准列/);
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
