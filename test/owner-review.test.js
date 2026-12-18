/** 仅使用匿名身份快照，覆盖首次分派、在途冲突和跨过中间同步的完成闭环。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialChildOwner, ownerDirectory, ownerReview } from '../scripts/owner-review.js';

const users = [
  { account: 'a', realname: '甲' },
  { account: 'b', realname: '乙' },
  { account: 'c', realname: '丙' },
  { account: 'qa', realname: '验收人员' },
];
const opened = {
  status: 'wait',
  assignedTo: 'a',
  finishedBy: '',
  finishedDate: '',
  closedBy: '',
  closedReason: '',
};
const done = { status: 'done', assignedTo: 'qa', finishedBy: 'b', finishedDate: '2026-12-17 13:00:00' };
const closed = {
  ...done,
  status: 'closed',
  assignedTo: 'closed',
  closedBy: 'c',
  openedBy: 'c',
  lastEditedBy: 'c',
  closedReason: 'done',
};
function scene({ owner = 'a', old = 'a', task = {}, remote = {}, ...rest } = {}) {
  return {
    row: { id: '7', owner },
    local: { id: '7', owner: old },
    task: { ...opened, ...task },
    remote: { ...opened, ...remote },
    writable: true,
    users,
    ...rest,
  };
}
const run = (ctx, choice) => ownerReview({ ...ctx, choice });
const all = ['project', 'zentao', 'skip'];
const safe = ['project', 'skip'];

// 只模拟提交成功后的基线，跳过和未决差异不能调用。
function committed(ctx, result) {
  assert.ok(['ack', 'pull', 'push', 'none'].includes(result.action));
  const row = { ...ctx.row },
    task = { ...ctx.task };
  if (result.action === 'push') task.assignedTo = result.to;
  if (result.action === 'pull') row.owner = result.to;
  return { ...ctx, row, task, local: { ...row }, remote: { ...task } };
}

function review(ctx, options, source, projectAction = 'keep', candidate = '') {
  const decision = run(ctx);
  assert.equal(decision.action, 'review');
  assert.equal(decision.projectAction, projectAction);
  assert.equal(decision.source, source);
  assert.equal(decision.candidate, candidate);
  assert.deepEqual(decision.options, options);
  assert.equal(decision.to, undefined);
  assert.equal(run(ctx, 'skip').action, 'skip');
  assert.deepEqual(run(ctx), decision, '暂缓不应修改输入或吞掉差异');
  assert.equal(run(ctx, 'accept').action, 'review', '无效按钮不可默认通过');
  if (!options.includes('zentao')) assert.equal(run(ctx, 'zentao').action, 'review');
  for (const choice of options.filter((v) => v !== 'skip')) {
    const confirmed = run(ctx, choice);
    const expected = choice === 'zentao' ? 'pull' : projectAction === 'push' ? 'push' : 'ack';
    assert.equal(confirmed.action, expected);
    assert.equal(
      confirmed.to,
      expected === 'push'
        ? ownerDirectory(ctx.users)(ctx.row.owner)
        : expected === 'pull'
          ? candidate
          : undefined,
    );
    assert.equal(run(committed(ctx, confirmed)).action, 'none', '同一证据提交后不可再次弹窗');
  }
}

test('首次和事后补录只指派已核实账号，目录重名或无权限不能写', () => {
  const accounts = users.concat({ account: 'second', realname: '乙' });
  const request = (owner) => ({ row: { owner }, users: accounts, writable: true });
  for (const [name, to] of [
    ['甲', 'a'],
    [' b ', 'b'],
    ['second', 'second'],
  ]) {
    const p = ownerReview({ ...request(name), row: { owner: name, percent: 100, actual: 4 } });
    assert.equal(p.action, 'push');
    assert.equal(p.to, to);
  }
  for (const value of ['乙', '', '不存在', 'closed', 'a,b', 'a；b', null, {}, ['a']]) {
    assert.equal(ownerReview(request(value)).action, 'issue');
  }
  assert.equal(ownerReview({ ...request('甲'), writable: false }).action, 'issue');
  assert.equal(ownerReview({ ...request('甲'), row: { owner: '甲', id: '7' } }).action, 'issue');
  assert.equal(ownerReview({ ...request('甲'), summary: true }).action, 'none');
  assert.equal(ownerReview({}).action, 'issue');
});

test('精确账号优先，同名不按目录顺序选择；含 account 对象、重复记录和原有解析器可复用', () => {
  const list = users.concat(
    null,
    { account: 'a', realname: '甲' },
    { account: 'd', realname: '乙' },
    { account: 'e', realname: 'a' },
  );
  for (const order of [list, list.slice().reverse()]) {
    const resolve = ownerDirectory(order);
    assert.equal(resolve('a'), 'a');
    assert.equal(resolve('甲'), 'a');
    assert.throws(() => resolve('乙'), /重名/);
    assert.equal(run(scene({ users: [], resolve, owner: '丙' })).to, 'c');
    const p = run(scene({ resolve, task: { assignedTo: { account: 'b', realname: '乙' } } }));
    assert.equal(p.candidate, 'b');
    assert.equal(p.projectAction, 'keep');
    assert.equal(run(scene({ resolve, owner: '乙' })).action, 'issue');
  }
});

test('计划负责人单改时按账号改派，不因姓名所指相同而改派', () => {
  for (const status of ['wait', 'doing']) {
    const ctx = scene({ owner: '乙', task: { status } });
    const push = run(ctx);
    assert.equal(push.action, 'push');
    assert.equal(push.to, 'b');
    assert.equal(run(committed(ctx, push)).action, 'none');
    assert.equal(run(scene({ owner: '甲', task: { status } })).action, 'ack');
    assert.equal(
      run(scene({ owner: '甲', task: { assignedTo: 'b' }, remote: { assignedTo: 'b' } })).action,
      'ack',
    );
    assert.equal(run(scene({ task: { status } })).action, 'none');
  }
});

test('只有禅道改派可采纳到计划或保留计划，两者都不再次改派禅道', () => {
  const ctx = scene({ task: { status: 'doing', assignedTo: 'b' } });
  review(ctx, all, 'assignedTo', 'keep', 'b');
  const kept = committed(ctx, run(ctx, 'project'));
  assert.equal(kept.row.owner, 'a');
  assert.equal(kept.task.assignedTo, 'b');
  assert.equal(run({ ...kept, task: { ...kept.task, assignedDate: '2026-12-18 12:00:01' } }).action, 'none');
  review({ ...kept, task: { ...kept.task, assignedTo: 'c' } }, all, 'assignedTo', 'keep', 'c');
});

test('分别改为同人仅记一次；不同人由经理选择改派或回填', () => {
  const same = scene({ owner: '乙', task: { assignedTo: 'b' } });
  const ack = run(same);
  assert.equal(ack.action, 'ack');
  assert.equal(ack.to, undefined);
  assert.equal(run(committed(same, ack)).action, 'none');
  review(scene({ owner: '乙', task: { assignedTo: 'c' } }), all, 'assignedTo', 'push', 'c');
  const ctx = scene({ owner: '乙', task: { assignedTo: 'c' }, writable: false });
  review(ctx, safe, 'assignedTo');
});

test('甲被派工、乙接手并完成、丙关闭，中间未同步仍取乙，两端不向验收人改派', () => {
  const ctx = scene({ task: closed });
  const pristine = structuredClone(ctx);
  review(ctx, all, 'finishedBy', 'keep', 'b');
  const accepted = committed(ctx, run(ctx, 'zentao'));
  assert.equal(accepted.row.owner, 'b');
  assert.equal(accepted.task.assignedTo, 'closed');
  const kept = committed(ctx, run(ctx, 'project'));
  assert.equal(kept.row.owner, 'a');
  assert.equal(kept.remote.finishedBy, 'b');
  assert.equal(kept.remote.closedBy, 'c');
  assert.deepEqual(ctx, pristine);
  review(scene({ row: { owner: 'a', percent: 100, actual: 4 }, task: closed }), all, 'finishedBy', 'keep', 'b');
});

test('同一次完成由待验收到关闭无需二次核对，完成证据或计划负责人新变化会重提', () => {
  const ctx = scene({ task: done });
  review(ctx, all, 'finishedBy', 'keep', 'b');
  for (const choice of ['project', 'zentao']) {
    const kept = committed(ctx, run(ctx, choice));
    assert.equal(run({ ...kept, task: closed }).action, 'none');
    assert.equal(run({ ...kept, task: { ...closed, finishedDate: '2026-12-17T13:00:00' } }).action, 'none');
    review({ ...kept, task: { ...closed, finishedBy: { account: 'c' } } }, all, 'finishedBy', 'keep', 'c');
    review({ ...kept, row: { owner: 'c' }, task: closed }, all, 'finishedBy', 'keep', 'b');
  }
  const aligned = scene({ owner: '乙', task: closed });
  assert.equal(run(aligned).action, 'ack');
  assert.equal(run(committed(aligned, run(aligned))).action, 'none');
});

test('重新激活后同一个人再次完成也需按新记录核对，历史完成人不冒充在途指派', () => {
  const ctx = scene({ remote: closed, task: { status: 'doing', assignedTo: 'a', finishedBy: 'b' } });
  const p = run(ctx);
  assert.equal(p.action, 'ack');
  assert.equal(p.source, 'assignedTo');
  const active = committed(ctx, p);
  review({ ...active, task: done }, all, 'finishedBy', 'keep', 'b');
  review(
    scene({ remote: closed, task: { ...closed, finishedDate: '2026-12-19 08:30:00' } }),
    all,
    'finishedBy',
    'keep',
    'b',
  );
});

test('完成证据缺失、互相矛盾、closed 占位、多个人或无效记录时只可核对保留或暂缓', () => {
  const noisy = {
    assignedTo: 'qa',
    closedBy: 'c',
    openedBy: 'c',
    lastEditedBy: 'c',
    hoursBy: 'b',
    assignedToRealName: '乙',
  };
  for (const task of [
    { ...done, ...noisy, finishedBy: '' },
    { ...closed, ...noisy, finishedBy: null },
    { ...closed, finishedBy: 'closed' },
    { ...closed, finishedBy: ['b', 'c'] },
    { ...closed, finishedBy: 'b,c' },
    { ...closed, finishedBy: { realname: '乙' } },
    { ...closed, ownerEvidence: 'uncertain' },
    { ...closed, closedReason: 'cancel' },
    { status: 'closed', assignedTo: 'closed' },
    { ...closed, closedReason: 'unknown' },
  ]) {
    review(scene({ task }), safe, 'unknown');
  }
  for (const actor of ['乙', 'not-in-directory']) {
    // 仅姓名即使可唯一映射，也不能冒充禅道的账号字段。
    review(scene({ task: { ...closed, finishedBy: actor } }), safe, 'finishedBy');
  }
});

test('暂停、取消、恢复及空指派不允许回放历史改人指令', () => {
  review(scene({ owner: 'b', task: { status: 'pause', assignedTo: 'c' } }), safe, 'assignedTo');
  review(scene({ owner: 'b', task: { status: 'cancel', assignedTo: 'c' } }), safe, 'unknown');
  review(scene({ task: { assignedTo: '' } }), safe, 'unknown');
  review(scene({ task: { assignedTo: 'missing' } }), safe, 'assignedTo');
  review(
    scene({ owner: 'b', remote: { status: 'pause' }, task: { status: 'doing' } }),
    all,
    'assignedTo',
    'keep',
    'a',
  );
  review(
    scene({ owner: 'b', remote: closed, task: { status: 'doing', assignedTo: 'c' } }),
    all,
    'assignedTo',
    'keep',
    'c',
  );
  const cancelled = scene({ task: { status: 'closed', closedReason: 'cancel', assignedTo: 'closed' } });
  assert.equal(run(cancelled).action, 'none');
  const ctx = scene({ owner: 'b', task: { status: 'pause' } });
  const kept = committed(ctx, run(ctx, 'project'));
  assert.equal(run({ ...kept, task: { ...kept.task, status: 'doing' } }).action, 'none');
});

test('3.0.0 未保存完成证据时先核实一次，确认未知后不重复，新增证据另行核实', () => {
  const ctx = scene({ task: closed, remote: closed });
  delete ctx.remote.finishedBy;
  review(ctx, all, 'finishedBy', 'keep', 'b');
  const missing = scene({ task: { ...closed, finishedBy: '' }, remote: closed });
  delete missing.remote.finishedBy;
  review(missing, safe, 'unknown');
  const ok = committed(missing, run(missing, 'project'));
  review({ ...ok, task: closed }, all, 'finishedBy', 'keep', 'b');
  const legacy = scene({ task: { assignedTo: 'b' }, remote: { assignedTo: 'b' } });
  delete legacy.remote.finishedBy;
  review(legacy, all, 'assignedTo', 'keep', 'b');
  const local = scene({ owner: 'b' });
  delete local.remote.finishedBy;
  assert.equal(run(local).action, 'push');
});

test('有争议的完成账号改变后重新核实，不会把任意一个争议账号推成计划负责人', () => {
  const initial = scene({ task: { ...closed, ownerEvidence: 'uncertain' } });
  const retained = committed(initial, run(initial, 'project'));
  assert.equal(run(retained).action, 'none');
  review({ ...retained, task: { ...retained.task, finishedBy: 'c' } }, safe, 'unknown');
  const verified = { ...retained, task: { ...retained.task, ownerEvidence: 'history' } };
  review(verified, all, 'finishedBy', 'keep', 'b');
});

test('汇总任务与不完整绑定不得自动改派或采用验收人', () => {
  for (const status of ['wait', 'doing', 'done', 'closed']) {
    const ctx = scene({ owner: 'b', task: { ...closed, status }, summary: true });
    assert.equal(run(ctx).action, 'none');
  }
  for (const broken of [{ task: null }, { remote: undefined }, { local: null }]) {
    assert.equal(run({ ...scene(), ...broken }).action, 'issue');
  }
  assert.equal(run(scene({ task: { status: 'unknown' } })).action, 'issue');
  assert.equal(
    run(
      scene({
        resolve: () => {
          throw new Error('should not leak');
        },
        owner: 'c',
      }),
    ).reason.includes('should not leak'),
    false,
  );
});

test('拆分初始负责人只取唯一在途账号或已核实的完成人，绝不取验收和关闭人', () => {
  const resolve = ownerDirectory(users);
  for (const task of [
    { status: 'wait', assignedTo: 'b' },
    { status: 'doing', assignedTo: { account: 'b' } },
    { status: 'pause', assignedTo: 'b' },
    done,
    closed,
    { ...done, finishedBy: { account: 'b' } },
    { ...done, ownerEvidence: 'history' },
  ]) {
    const pristine = structuredClone(task);
    assert.deepEqual(initialChildOwner({ task, users }), { owner: 'b', warning: '' });
    assert.deepEqual(initialChildOwner({ task, resolve }), { owner: 'b', warning: '' });
    assert.deepEqual(task, pristine);
  }
  for (const task of [
    null,
    { status: 'wait', assignedTo: '' },
    { status: 'doing', assignedTo: 'closed' },
    { status: 'doing', assignedTo: 'b,c' },
    { status: 'doing', assignedTo: '乙' },
    { status: 'doing', assignedTo: ['b', 'a'] },
    { status: 'custom', assignedTo: 'b' },
    { ...done, finishedBy: '' },
    { ...done, finishedBy: 'departed' },
    { ...closed, ownerEvidence: 'uncertain' },
    { ...closed, closedReason: 'unsupported' },
  ]) {
    const { owner, warning } = initialChildOwner({ task, resolve });
    assert.equal(owner, '');
    assert.ok(warning);
  }
});

test('取消的三种代号和取消后关闭均不推测实际执行人', () => {
  for (const value of ['cancel', 'cancelled', 'canceled']) {
    for (const task of [
      { status: value, assignedTo: 'c' },
      { ...closed, closedReason: value },
      { status: 'closed', closedReason: value, assignedTo: 'closed' },
    ]) {
      const init = initialChildOwner({ task, users });
      assert.equal(init.owner, '');
      assert.match(init.warning, /取消/);
      review(scene({ owner: 'c', task }), safe, 'unknown');
    }
  }
});

test('旧人离职或原本未指派时，经理明确换成有效账号仍可改派；缺失响应不冒充空账号', () => {
  for (const previous of ['retired', '']) {
    const ctx = scene({
      owner: '乙',
      old: previous,
      remote: { assignedTo: previous },
      task: { assignedTo: previous },
    });
    const decision = run(ctx);
    assert.equal(decision.action, 'push');
    assert.equal(decision.to, 'b');
    assert.equal(run(committed(ctx, decision)).action, 'none');
    assert.equal(run({ ...ctx, row: { owner: '另一个已离职账号' } }).action, 'issue');
    assert.notEqual(run({ ...ctx, writable: false }).action, 'push');
    const archived = { ...ctx, task: { ...ctx.task, status: 'closed', closedReason: 'cancel' } };
    assert.notEqual(run(archived).action, 'push');
  }
  for (const unavailable of [undefined, null, { realname: '乙' }, 'closed', []]) {
    const ctx = scene({ owner: 'c', remote: { assignedTo: unavailable }, task: { assignedTo: unavailable } });
    assert.notEqual(run(ctx).action, 'push');
  }
});

test('暂停或关闭时保存的新计划人不在恢复时偷偷改派，改派请求只来自允许的两种路径', () => {
  const statuses = ['wait', 'doing', 'pause', 'done', 'closed', 'cancel'];
  const owners = ['a', 'b', 'c'];
  let cases = 0;
  for (const previous of statuses)
    for (const status of statuses)
      for (const writable of [true, false])
        for (const owner of owners)
          for (const assignedTo of owners) {
            const ctx = scene({
              owner,
              writable,
              remote: { status: previous, finishedBy: previous === 'done' || previous === 'closed' ? 'b' : '' },
              task: { status, assignedTo, finishedBy: status === 'done' || status === 'closed' ? 'b' : '' },
            });
            const first = run(ctx);
            const available = first.action === 'review' ? first.options : [undefined];
            for (const selection of available) {
              const p = run(ctx, selection);
              if (p.action === 'push') {
                assert.ok(
                  writable && ['wait', 'doing'].includes(status) && ['wait', 'doing'].includes(previous),
                );
                assert.equal(p.to, owner);
                assert.notEqual(owner, 'a');
                assert.notEqual(owner, assignedTo);
                if (assignedTo !== 'a') assert.equal(selection, 'project');
              }
              if (p.action === 'pull') {
                assert.equal(selection, 'zentao');
                assert.equal(p.to, status === 'done' || status === 'closed' ? 'b' : assignedTo);
              }
              if (p.action === 'skip') assert.deepEqual(run(ctx), first);
              if (p.action !== 'skip') assert.equal(run(committed(ctx, p)).action, 'none');
            }
            cases++;
          }
  assert.equal(cases, 648);
});
