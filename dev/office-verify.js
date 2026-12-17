/** 真机 MPP 往返验证。只创建隔离样本，不访问禅道。
 * node dev/office-verify.js [--large]
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPlan, writePlan, assertReady } from '../scripts/office.js';

if (process.platform !== 'win32' || process.argv.slice(2).some((a) => a !== '--large')) {
  throw new Error('请在有桌面版 Project 的 Windows 上运行 node dev/office-verify.js [--large]。');
}
const root = fileURLToPath(new URL('..', import.meta.url));
const qa = path.join(root, 'dist', 'office-qa');
fs.mkdirSync(qa, { recursive: true });
const dir = fs.mkdtempSync(path.join(qa, 'native-'));
const file = (name) => path.join(dir, name + '.mpp');
const source = path.join(root, 'templates', '示例项目计划.mpp');
const blank = path.join(root, 'templates', '标准项目计划.mpp');
const sha = (name) => createHash('sha256').update(fs.readFileSync(name)).digest('hex');
const digests = [sha(source), sha(blank)];
const large = process.argv.includes('--large');
const metrics = {};
const times = {};
async function ran(name, action) {
  const begin = performance.now();
  const result = await action();
  times[name] = Math.round(performance.now() - begin);
  return result;
}
function fixture(action) {
  const binary = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = fs
    .readFileSync(path.join(root, 'dev', 'office-fixtures.ps1'), 'utf8')
    .replace(/^\uFEFF/, '');
  const output = execFileSync(
    binary,
    ['-NoLogo', '-NoProfile', '-STA', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
    {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 180000,
      cwd: root,
      env: {
        ...process.env,
        HEXU_OFFICE_FIXTURE: path.basename(dir),
        HEXU_OFFICE_ACTION: action,
        HEXU_OFFICE_LARGE: large ? '1' : '0',
      },
    }
  );
  if (action === 'inspect') return JSON.parse(output);
}
const change = (row, stamp) => ({
  uid: row.uid,
  fields: {
    id: String(row.uid + 100),
    key: randomUUID(),
    stamp,
    consumed: 0,
    progress: 0,
    left: row.estimate,
    realStarted: '',
    finishedDate: '',
    status: '待开始',
    assignee: row.owner,
  },
});
const split = (id, parentId, estimate, stamp) => ({
  id,
  parentId,
  stamp,
  key: randomUUID(),
  name: '接口 ' + id + ' · & <示例> ✦',
  owner: 'lin',
  type: '开发',
  start: '2027-01-06',
  finish: '2027-01-08',
  estimate,
  consumed: 0,
  progress: 0,
  left: estimate,
  realStarted: '',
  finishedDate: '',
  status: '待开始',
  assignee: 'lin',
});

console.log('隔离验证目录', dir);
await assertReady();
assert.deepEqual((await ran('空模板', () => readPlan(blank))).rows, []);
const sample = await ran('示例计划', () => readPlan(source));
assert.equal(sample.rows.length, 14);
assert.equal(sample.rows.filter((r) => r.summary).length, 2);
assert.equal(sample.rows.filter((r) => r.milestone).length, 2);
assert.equal(sample.rows.filter((r) => r.type === '管理').length, 2);
assert.deepEqual(sample.rows.find((r) => r.uid === 6).predecessors, [4, 5]);
assert.equal(sample.rows.find((r) => r.uid === 6).durationHours, 32);
assert.equal(sample.rows.find((r) => r.uid === 7).durationHours, 0);
assert.ok(sample.rows.every((r) => !r.key && !r.stamp && !r.id));
for (const row of sample.rows) {
  const range = row.uid >= 8 ? ['2027-01-18', '2027-01-29'] : ['2027-01-04', '2027-01-15'];
  assert.ok(row.start >= range[0] && row.finish <= range[1] && row.start <= row.finish);
}
const stamp = randomUUID();
const publish = sample.rows
  .filter((r) => !r.summary && !r.milestone && r.type !== '管理')
  .map((t) => change(t, stamp));
const published = await ran('绑定8项', () => writePlan(source, file('published'), { updates: publish }));
assert.equal(published.rows.filter((r) => r.id).length, 8);
assert.deepEqual(
  published.rows.map((r) => r.uid),
  sample.rows.map((r) => r.uid)
);
const next = randomUUID();
const updates = published.rows.filter((r) => r.id).map(({ uid }) => ({ uid, fields: { stamp: next } }));
Object.assign(updates.find((r) => r.uid === 4).fields, {
  assignee: 'xu',
  status: '进行中',
  progress: 17,
  consumed: 2.75,
  left: 13.25,
  realStarted: '2027-01-06 09:26:25',
});
Object.assign(updates.find((r) => r.uid === 5).fields, {
  name: '安全登录 & 认证 <X> 🚀',
  finish: '2027-01-07',
});
const additions = [
  ['301', '201', 2],
  ['201', '104', 4],
  ['202', '104', 6],
  ['302', '201', 2],
  ['203', '104', 6],
].map((v) => split(...v, next));
const result = await ran('乱序拆分含孙任务', () =>
  writePlan(file('published'), file('nested'), { updates, additions })
);
const row = (id) => result.rows.find((t) => t.id === id);
assert.equal(row('104').uid, 4);
assert.equal(row('104').summary, true);
assert.equal(row('104').milestone, false);
assert.equal(row('104').owner, 'chen');
assert.equal(row('104').assignee, 'xu');
assert.equal(row('104').consumed, 2.75);
assert.equal(row('301').parentUid, row('201').uid);
assert.equal(row('201').parentUid, row('104').uid);
assert.equal(row('105').finish, '2027-01-07');
assert.deepEqual(row('106').predecessors, [4, 5]);
assert.equal(row('105').name, '安全登录 & 认证 <X> 🚀');
assert.ok(result.rows.filter((r) => r.id).every((r) => r.stamp === next));
assert.equal(
  result.rows.filter((t) => ['201', '202', '203'].includes(t.id)).reduce((a, t) => a + t.estimate, 0),
  16
);
assert.equal(result.rows.length, 19);
const changed = file('changed-id');
await assert.rejects(
  writePlan(file('nested'), changed, { updates: [{ uid: 4, fields: { id: '999' } }] }),
  /不能修改/
);
assert.ok(!fs.existsSync(changed));
await assert.rejects(
  writePlan(file('nested'), file('orphan'), { additions: [split('401', '999', 1, next)] }),
  /找不到/
);
assert.ok(!fs.existsSync(file('orphan')));
await ran('生成隔离样本', () => fixture('create'));
await assert.rejects(readPlan(file('foreign')), /标准列/);
const complex = (await readPlan(file('resources'))).rows;
assert.equal(complex.find((r) => r.uid === 4).nativeAssignments, 1);
assert.ok(complex.find((r) => r.uid === 5).splitRisk);
assert.equal(complex.find((r) => r.uid === 6).actual, 2);
assert.equal(complex.at(-1).start, '');
assert.equal(complex.at(-1).finish, '');
await assert.rejects(
  writePlan(file('resources'), file('unsafe'), {
    updates: [change(complex[4], next)],
    additions: [split('302', '105', 16, next)],
  }),
  /无法安全转换/
);
assert.ok(!fs.existsSync(file('unsafe')));
const children = await ran('单资源拆分', () =>
  writePlan(file('resources'), file('children'), {
    updates: [change(complex[3], next)],
    additions: [split('201', '104', 4, next), split('202', '104', 6, next), split('203', '104', 6, next)],
  })
);
assert.equal(children.rows[3].summary, true);
assert.equal(children.rows[3].milestone, false);
assert.equal(children.rows[3].finish, '2027-01-08');
const repeat = await ran('无改动重存', () => writePlan(file('children'), file('repeat'), {}));
assert.deepEqual(repeat.rows, children.rows);
const [original, first, second] = fixture('inspect');
assert.deepEqual(first.rows, second.rows);
for (const old of original.rows) {
  const current = second.rows.find((t) => t.uid === old.uid);
  for (const key of ['pred', 'date', 'label', 'notes', 'owner', 'estimated', 'assignments']) {
    assert.equal(current[key], old[key], '原生属性变化 ' + key + ' #' + old.uid);
  }
  if (!old.summary) assert.equal(current.hours, old.uid === 4 ? 0 : old.hours);
}
assert.equal(original.rows[3].hours, 16);
assert.equal(first.rows[3].hours, 0);
assert.equal(
  first.rows.filter((t) => ['201', '202', '203'].includes(t.id)).reduce((a, t) => a + t.estimated, 0),
  16
);
metrics.sampleRows = sample.rows.length;
metrics.published = publish.length;
metrics.nested = additions.length;
metrics.originalAssignmentHours = original.rows[3].hours;
metrics.parentAssignmentHoursAfter = first.rows[3].hours;
metrics.childEstimateHoursAfter = 16;
if (large) {
  const initial = await ran('读取500行', () => readPlan(file('large')));
  assert.equal(initial.rows.length, 500);
  const version = randomUUID();
  const updates = initial.rows.filter((r) => !r.summary).map((r) => change(r, version));
  const output = await ran('490条绑定及重开验证', () =>
    writePlan(file('large'), file('linked'), { updates })
  );
  assert.equal(output.rows.length, 500);
  assert.equal(new Set(output.rows.filter((r) => !!r.id).map((r) => r.id)).size, 490);
  assert.equal(output.rows.filter((r) => r.stamp === version).length, 490);
  metrics.largeRows = output.rows.length;
  metrics.largePublished = updates.length;
}
assert.deepEqual(digests, [sha(source), sha(blank)]);
const evidence = {
  ok: true,
  projectVersion: sample.version,
  timeMs: times,
  metrics,
  sampleSHA256: digests[0],
  blankSHA256: digests[1],
};
fs.writeFileSync(path.join(dir, 'verified.json'), JSON.stringify(evidence, null, 2), { flag: 'wx' });
console.log(JSON.stringify(evidence, null, 2));
