/** 测试完整本机 HTTP → 模拟禅道 REST → Project COM，输入仅为受控示例副本。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { localZen } from './studio-fixture.js';
import { startStudio } from '../scripts/studio.js';
import { readPlan } from '../scripts/office.js';
import { ROOT } from '../scripts/config.js';
import { sha } from '../scripts/storage.js';
import { execFileSync } from 'node:child_process';
const review = path.join(ROOT, 'dist', 'hexu-review');
fs.mkdirSync(review, { recursive: true });
const root = fs.mkdtempSync(path.join(review, 'api-')),
  file = path.join(root, '项目 1 & 安全测试.mpp');
fs.copyFileSync(path.join(ROOT, 'templates', '示例项目计划.mpp'), file);
const initial = sha(fs.readFileSync(file));
const mock = await localZen(),
  s = await startStudio({
    root,
    rememberLogin: false,
    native: { choose: async () => file, available: () => true },
  });
let session;
const log = {};
async function call(url, v) {
  const response = await fetch(
    s.url + url,
    v === undefined
      ? {}
      : {
          method: 'POST',
          headers: { Origin: new URL(s.url).origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ session, ...v }),
        }
  );
  const json = await response.json();
  if (json.session) session = json.session;
  if (!json.ok) throw new Error(url + ' ' + json.error);
  return json;
}
try {
  await call('state');
  await call('login', { server: mock.server, account: 'lin', password: mock.password });
  await call('select', { projectId: '7' });
  await call('file', {});
  const { rows } = await call('inspect', {});
  const mapping = Object.fromEntries(rows.filter((t) => t.level === 1).map((r, i) => [r.uid, String(21 + i)]));
  const first = (await call('preview', { mapping })).preview;
  assert.equal(first.counts.create, 8, JSON.stringify(first.items));
  assert.equal(mock.tasks.length, 0);
  const publish = async (p, choices = {}) => {
    if (p.items.some((i) => i.code && i.field === 'impact')) {
      const impact = p.items.find((i) => i.code && i.field === 'impact');
      assert.ok(p.impact.risks > 0 && p.impact.changes.length);
      p = (await call('preview', { choices: { ...choices, [impact.code]: 'accept' } })).preview;
    }
    assert.ok(p.canApply, JSON.stringify(p.items));
    const { result } = await call('commit', { token: p.token, confirm: true });
    const next = (await call('preview', {})).preview;
    assert.equal(next.canApply, false, JSON.stringify(next.items));
    assert.equal(next.counts.issue + next.counts.conflict, 0, JSON.stringify(next.items));
    return result;
  };
  const r = await publish(first);
  log.created = r.created;
  assert.equal(sha(fs.readFileSync(r.backup)), initial);
  assert.equal(mock.tasks.filter((t) => t.execution === 22).length, 4);
  mock.team();
  const two = (await call('preview', {})).preview;
  log.preview = two.counts;
  assert.equal(two.counts.split, 2, JSON.stringify(two.items));
  const second = await publish(two);
  assert.equal(second.added, 2);
  assert.equal(second.rows.filter((r) => r.parentUid === 4).length, 2);
  assert.equal(second.rows.find((r) => r.uid === 3).consumed, 3);
  assert.equal(second.rows.find((r) => r.uid === 9).status, '已关闭');
  assert.equal(second.rows.find((r) => r.uid === 5).name, '完善登录页的错误提示');
  assert.equal(mock.calls.filter((t) => t.method === 'POST').length, 8);
  assert.equal(mock.calls.filter((t) => t.method === 'DELETE').length, 0);
  log.rows = second.rows.length;
  log.recheck = 'zero';
  log.tasks = mock.tasks.length;
  const edit = fs.readFileSync(path.join(ROOT, 'dev/edit-example.ps1'), 'utf8');
  execFileSync(
    path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-WindowStyle', 'Hidden', '-STA', '-NonInteractive', '-Command', edit],
    {
      windowsHide: true,
      timeout: 70000,
      cwd: ROOT,
      env: { ...process.env, HEXU_EDIT_RUN: path.basename(root) },
    }
  );
  mock.tasks[2].deadline = '2027-01-12';
  const conflict = (await call('preview', {})).preview;
  assert.equal(conflict.counts.create, 1, JSON.stringify(conflict.items));
  assert.equal(conflict.counts.conflict, 1);
  const pick = conflict.items.find((t) => t.kind === 'conflict');
  assert.equal(pick.field, 'finish');
  assert.equal(pick.project, '2027-01-11');
  const plan = (await call('preview', { choices: { [pick.code]: 'project' } })).preview;
  assert.ok(plan.items.some((it) => it.kind === 'warning' && it.reason.includes('补录')));
  const outcome = await publish(plan, { [pick.code]: 'project' });
  assert.equal(mock.tasks[2].deadline, '2027-01-11');
  assert.equal(mock.tasks[2].name, '优化登录异常提示与重试');
  assert.equal(outcome.rows.find((r) => r.uid === 5).id, '803');
  assert.equal(outcome.rows.length, 17);
  const urgent = outcome.rows.find((r) => r.name.startsWith('补录'));
  assert.equal(urgent.percent, 100);
  assert.equal(urgent.status, '待开始');
  assert.equal(urgent.notes, '现场已处理，保留演示记录');
  assert.equal(outcome.created, 1);
  assert.equal(mock.tasks.at(-1).execution, 22);
  assert.equal(outcome.updated, 1);
  log.edited = {
    conflict: 1,
    resolution: 'project',
    updated: outcome.updated,
    created: outcome.created,
    emergency: true,
  };
  log.status = 'ok';
  fs.writeFileSync(path.join(root, 'proof.json'), JSON.stringify(log, null, 2));
  console.log(root, JSON.stringify(log));
} finally {
  await s.stop();
  mock.close();
}
