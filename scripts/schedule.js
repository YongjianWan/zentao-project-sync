/**
 * 日期变化需要两次不同的比较。
 * 1. Project 保存重开之后，相对于预演前的文件，哪些后续明细发生了排程变化。
 * 2. 这些日期与禅道当前可写的排期相比，还应下发哪些列。
 * 每次选择与这批日期和在线版本绑定。接收事实后未发布的日期跟随交接与批次记录。
 */
import { hash, check } from './transaction-store.js';
import { supplierHours, fieldEdits } from './plan-fields.js';
const fields = { start: 'estStarted', finish: 'deadline' };
const day = (v) => (typeof v === 'string' ? v.slice(0, 10) : '');
const valid = (s) =>
  /^[1-9]\d{3}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const dateDiff = (late, early) =>
  Math.round((Date.parse(late + 'T00:00:00Z') - Date.parse(early + 'T00:00:00Z')) / 86400000);
export function todayLocal(d = new Date()) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}
export function delaysFor(rows, today = todayLocal()) {
  const list = [];
  for (const row of rows) {
    if (row.type === '管理' || (row.summary && !row.milestone) || ['已取消', '取消'].includes(row.status))
      continue;
    const actualFinish = day(row.finishedDate || row.actualFinish),
      baseline = day(row.baselineFinish);
    const finish = day(row.finish),
      planFinish = day(row.planFinish);
    const reference = valid(baseline) ? 'baseline' : valid(planFinish) ? 'plan' : 'current';
    const mark = reference === 'baseline' ? baseline : reference === 'plan' ? planFinish : '';
    const item = {
      uid: row.uid,
      id: row.id || '',
      name: row.name,
      baseline: valid(baseline) ? baseline : '',
      finish,
      planFinish: valid(planFinish) ? planFinish : '',
      actualFinish,
      reference,
    };
    if (valid(actualFinish)) {
      if (item.planFinish) item.planDays = dateDiff(actualFinish, planFinish);
      if (mark && actualFinish > mark)
        list.push({ ...item, kind: 'actual', days: dateDiff(actualFinish, mark) });
      else if (item.planDays > 0)
        list.push({ ...item, reference: 'plan', kind: 'actual', days: item.planDays });
    } else if (!['已关闭', '已完成'].includes(row.status)) {
      const promised = item.planFinish || finish;
      if (valid(promised) && valid(today) && promised < today)
        list.push({
          ...item,
          reference: item.planFinish ? 'plan' : 'current',
          kind: 'overdue',
          days: dateDiff(today, promised),
        });
      else if (mark && valid(finish) && finish > mark)
        list.push({ ...item, kind: 'forecast', days: dateDiff(finish, mark) });
    }
  }
  return list;
}
const pair = (r) => ({ start: day(r.start), finish: day(r.finish) });
function invalidRange(a, stage) {
  if (!stage || !['wait', 'doing'].includes(stage.status)) return '执行已结束或不可写';
  if (!valid(a.start) || !valid(a.finish) || a.start > a.finish) return '日期或顺序异常';
  if ((stage.begin && a.start < stage.begin) || (stage.end && stage.end !== '长期' && a.finish > stage.end))
    return '超过执行日期范围，请先核对执行起止日';
  return '';
}
function mergePush(plan, pushes, row, dates, reason) {
  let push = pushes.get(row.id);
  if (!push) {
    push = { uid: row.uid, id: row.id, body: {} };
    plan.pushes.push(push);
    pushes.set(row.id, push);
  }
  Object.assign(push.body, dates);
  plan.items.push({ kind: 'push', id: row.id, uid: row.uid, name: row.name, field: 'schedule', reason });
}
export function reconcileSchedule(ctx, original, base, current, plan, projection) {
  if (!(ctx.protocol >= 31 || original.some((r) => r.schema31))) return;
  const remotes = new Map(current.map((r) => [r.id, r])),
    prior = new Map(original.map((r) => [r.uid, r]));
  const stages = new Map(ctx.executions.map((e) => [String(e.id), e]));
  const updated = new Map(plan.updates.map((e) => [e.uid, e.fields]));
  const creates = new Map(plan.creates.map((e) => [e.uid, e]));
  const pending = [],
    deferred = new Set(plan.deferredIds || []);
  const freshRows = projection?.output.rows || original;
  const pushes = new Map(plan.pushes.map(p => [p.id, p]));
  const replaced = new Map();
  const originalsById = plan.additions.length && new Map(original.map(r => [r.id, r]));
  const addedById = plan.additions.length && new Map(freshRows.map(r => [r.id, r]));
  let createItems, hasBase;
  for (const added of plan.additions) {
    const parent = originalsById.get(added.parentId);
    if (
      !added.vendor ||
      added.vendorHours ||
      added.summary ||
      (parent?.vendor === added.vendor && parent.vendorHours > 0)
    )
      continue;
    const projected = addedById.get(added.id);
    if (projected) added.vendorHours = supplierHours(projected);
  }
  for (const afterRow of freshRows) {
    const beforeRow = prior.get(afterRow.uid);
    if (
      !beforeRow ||
      afterRow.summary ||
      afterRow.milestone ||
      afterRow.type === '管理' ||
      deferred.has(beforeRow.id)
    )
      continue;
    const create = creates.get(beforeRow.uid);
    if (create && !create.group) {
      const proposed = pair(afterRow);
      if (proposed.start !== create.body.estStarted || proposed.finish !== create.body.deadline) {
        const error = invalidRange(proposed, stages.get(String(create.body.executionID)));
        hasBase ??= Object.keys(base.bindings).length > 0;
        if (hasBase) {
          pending.push({
            row: { uid: beforeRow.uid, name: beforeRow.name },
            prev: pair(beforeRow),
            target: proposed,
            after: proposed,
            error,
            newTask: true,
            parentUid: create.parentUid,
          });
        } else check(!error, '新任务「' + afterRow.name + '」在 Project 重算后' + error + '。');
        Object.assign(create.body, { estStarted: proposed.start, deadline: proposed.finish });
        createItems ??= new Map(plan.items.filter(i => i.kind === 'create').map(i => [i.uid, i]));
        const item = createItems.get(afterRow.uid);
        if (item) item.reason += '。按试算结果发布 ' + proposed.start + ' 至 ' + proposed.finish + '。';
      }
      continue;
    }
    const id = beforeRow.id,
      binding = base.bindings[id],
      remote = remotes.get(id);
    if (!binding || !remote) continue;
    const before = pair(beforeRow),
      after = pair(afterRow);
    const active = ['wait', 'doing'].includes(remote.status);
    if (
      !active ||
      afterRow.actualFinish ||
      remote.finishedDate ||
      (afterRow.manual && !binding.schedule) ||
      ctx.readOnlySite
    )
      continue;
    const own = updated.get(beforeRow.uid) || {};
    const due = Object.entries(fields).filter(([k, api]) => {
      // 只识别保存时产生的连带变化。项目经理亲自改的日期已有独立核对项。
      if (after[k] === remote[api] || own[k] !== undefined) return false;
      if (k === 'start' && (remote.realStarted || afterRow.actualStart || remote.status !== 'wait'))
        return false;
      const deferredDate =
        binding.schedule?.fields?.includes(k) &&
        binding.schedule.after?.[k] === before[k] &&
        binding.remote?.[api] === remote[api];
      if (deferredDate) return true;
      if (before[k] === after[k]) return false;
      if (own.native && (own.native.realStarted || remote.status !== 'wait')) return false;
      return true;
    });
    if (!due.length) continue;
    const post = pushes.get(id);
    const values = {};
    for (const [k, api] of due) {
      // 已试算的结果优先于旧的中间预估，不能在两次提交里分开推两次日期。
      if (post && Object.hasOwn(post.body, api)) {
        delete post.body[api];
        if (!replaced.has(id)) replaced.set(id, new Set());
        replaced.get(id).add(k);
      }
      values[api] = after[k];
    }
    const target = {
      start: values.estStarted ?? post?.body.estStarted ?? remote.estStarted,
      finish: values.deadline ?? post?.body.deadline ?? remote.deadline,
    };
    const error = invalidRange(target, stages.get(String(remote.execution)));
    const row = { id, uid: beforeRow.uid, name: beforeRow.name };
    const prev = { start: remote.estStarted, finish: remote.deadline };
    pending.push({ row, prev, target, values, error, fields: due.map(([k]) => k), after });
  }
  if (replaced.size)
    plan.items = plan.items.filter(i => i.kind !== 'push' || !replaced.get(i.id)?.has(i.field));
  plan.pushes = plan.pushes.filter(p => {
    if (Object.keys(p.body).length) return true;
    pushes.delete(p.id);
    return false;
  });
  if (!pending.length) return;
  const canPublish = pending.every((p) => !p.error);
  const code =
    'tx.schedule.' + hash([base.stamp, pending, projection?.input, projection?.summary]).slice(0, 24);
  const answer = ctx.choices?.[code];
  const choice = answer === 'skip' || (answer === 'project' && canPublish) ? answer : '';
  const changes = pending.map(({ row, prev, target, error }) => ({
    ...row,
    before: prev,
    after: target,
    reason:
      error ||
      (!row.id
        ? '新增明细的日期由 Project 重算，本次可暂缓建任务'
        : base.bindings[row.id].schedule
          ? '上次暂缓发布的日期'
          : 'Project 重算后续排期'),
  }));
  plan.schedule = { changes, code, choice, canPublish };
  if (!choice) {
    plan.blocked = true;
    return;
  }
  if (choice === 'skip' && pending.some((p) => p.newTask)) {
    const suspended = new Set(pending.filter((p) => p.newTask).map((p) => p.row.uid));
    const groups = new Set(pending.filter((p) => p.newTask && p.parentUid).map((p) => p.parentUid));
    for (const c of plan.creates) if (groups.has(c.uid) || groups.has(c.parentUid)) suspended.add(c.uid);
    for (const c of plan.creates.filter((v) => suspended.has(v.uid))) {
      // 已经核对的本机排期和资源仍写回，远程编号留空。下次仍是待发布明细。
      if (c.native) fieldEdits(plan, c.uid, { native: c.native });
      plan.items.push({
        kind: 'record',
        uid: c.uid,
        name: prior.get(c.uid).name,
        field: 'schedule',
        reason: '本次没有创建这条受排程影响的任务。新日期随主计划保留，下次重新核对。',
      });
    }
    plan.items = plan.items.filter((i) => i.kind !== 'create' || !suspended.has(i.uid));
    plan.creates = plan.creates.filter((c) => !suspended.has(c.uid));
    plan.suspendedCreates = [...suspended];
    plan.suspendedParents = [...groups].map((uid) => prior.get(uid)?.id).filter(Boolean);
  }
  if (choice === 'project') {
    const changing = new Set(pending.filter(p => !p.newTask).map(p => p.row.uid));
    plan.items = plan.items.filter(i => i.kind !== 'same' || !changing.has(i.uid));
  }
  for (const p of pending) {
    if (p.newTask) continue;
    const { row, prev, target } = p;
    const reason =
      '禅道 ' + prev.start + ' 至 ' + prev.finish + ' → ' + target.start + ' 至 ' + target.finish;
    if (choice === 'project') {
      mergePush(plan, pushes, row, p.values, '已选择发布重算日期。' + reason);
    } else {
      plan.pendingDates ??= [];
      plan.pendingDates.push({ id: row.id, fields: p.fields, after: p.after });
      plan.items.push({
        ...row,
        kind: 'record',
        field: 'schedule',
        reason: '本次暂不下发，保留待发布日期。' + reason,
      });
    }
  }
}
