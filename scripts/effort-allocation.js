// 人员决定、任务执行反馈和资源工时独立核对。日志正文不进入预览、回执或交接件。
import { hash, check, validId } from './transaction-store.js';
import { inspectProgress, nativeRow } from './native-progress.js';

const near = (a, b) => Math.abs(a - b) <= 1 / 120 + 1e-8;
const hours = (n) => Math.round(n * 1e6) / 1e6;
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const validHours = (v) => Number.isFinite(v) && v >= 0;
const day = (s) =>
  typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

// 先由绑定和人员规则确定范围，跳过的任务、无报工任务和普通未改派任务不额外请求。
export function needsEfforts(row, task, binding, proposed) {
  if (!row.schema31 || !nativeRow(row) || row.summary || !(Number(task.consumed) > 0)) return false;
  const local = binding.local;
  const operator = ['done', 'closed'].includes(task.status) ? task.finishedBy : task.assignedTo;
  const previous = local.resourceAccount || local.owner;
  return !!(
    binding.effort || row.nativeAssignments > 1 || row.resourceAccount !== local.resourceAccount ||
    (task.status === 'doing' && task.realStarted && task.assignedDate > task.realStarted &&
      task.assignedDate !== binding.remote.assignedDate) ||
    (row.owner && row.owner !== local.owner) || (proposed && proposed !== previous) ||
    !operator || operator !== previous || task.ownerEvidence === 'uncertain'
  );
}

async function readLog(ctx, id) {
  await ctx.check?.();
  if (typeof ctx.team?.listTaskEfforts !== 'function')
    return { problem: '当前环境无法读取逐笔报工。' };
  try {
    const entries = await ctx.team.listTaskEfforts(id);
    const seen = new Set();
    const logs = entries.map((entry) => {
      const { id: key, account, date, consumed, left } = entry;
      check(
        validId(key) && !seen.has(String(key)) && typeof account === 'string' && account.trim() &&
          account === account.trim() && day(date) && validHours(consumed) && validHours(left),
        '报工记录不完整。'
      );
      seen.add(String(key));
      return { id: String(key), account, date, consumed, left };
    }).sort((a, b) => order(a.date, b.date) || Number(a.id) - Number(b.id));
    return { logs, digest: hash(logs) };
  } catch (e) {
    if (e.http === 401 || e.loginRequired) throw e;
    return { problem: e.http === 403 ? '当前账号无权读取该任务的报工明细。' :
      '未取得完整有效的报工明细，请检查权限、网络和禅道工时日志。' };
  }
}

// 只并发读取互不依赖的明细，不并发站点写入。等本组结束才返回，登录失效后不再排下一组。
async function readBatches(ctx, ids, receive) {
  const width = 4;
  for (let i = 0; i < ids.length; i += width) {
    const batch = ids.slice(i, i + width);
    const results = await Promise.allSettled(batch.map(id => readLog(ctx, id)));
    const error = results.find(r => r.status === 'rejected');
    if (error) throw error.reason;
    await ctx.check?.();
    for (const [n, id] of batch.entries()) receive(id, results[n].value);
  }
}

export async function readEfforts(ctx, ids) {
  const entries = new Map();
  await readBatches(ctx, [...new Set(ids)], (id, value) => entries.set(id, value));
  return entries;
}

export async function verifyEfforts(ctx, evidence) {
  await readBatches(ctx, Object.keys(evidence || {}), (id, current) => {
    check(current.digest === evidence[id], '任务 #' + id + ' 的报工明细或权限已变化，请重新核对工时归属。');
  });
}

// 只有由本工具确认过且未被手工改动的分配，才允许在下一轮续写。
export function assignmentSignature(row, resources) {
  const accounts = new Map((resources || []).filter(r => r.managed).map(r => [r.uid, r.account]));
  const allocations = (row.nativeResources || []).map(r => [
    r.uid, accounts.get(r.uid), r.assignmentUid, r.actual, r.remaining, r.work, r.units,
    r.baselineWork, r.baselineStart, r.baselineFinish,
  ]).sort((a, b) => a[0] - b[0]);
  return hash([allocations, row.allocationShape || '']);
}

function distribute(logs, remaining, handler) {
  const people = new Map();
  function person(account) {
    if (!people.has(account)) people.set(account, { account, actual: 0, remaining: 0, days: [] });
    return people.get(account);
  }
  for (const log of logs) {
    if (!log.consumed) continue;
    const p = person(log.account);
    p.actual = hours(p.actual + log.consumed);
    const last = p.days.at(-1);
    if (last?.date === log.date) last.hours = hours(last.hours + log.consumed);
    else p.days.push({ date: log.date, hours: log.consumed });
  }
  if (remaining > 0 && handler) person(handler).remaining = remaining;
  return [...people.values()];
}

export function reviewEfforts({ row, task, binding, entry, users, resources, handler, proposed, pending, fallback }) {
  const { local, remote, effort } = binding;
  const review = { id: task.id, uid: row.uid, name: row.name, people: [] };
  const protect = (reason) => {
    review.state = 'protected';
    review.reason = reason + '保留原生资源工时和日期，执行反馈仍按禅道更新。请核实工时归属。';
    return { review, progress: { protect: review.reason } };
  };
  if (!entry || entry.problem) return protect(entry?.problem || '请先核对报工明细。');
  const { logs, digest } = entry;
  const total = Number(task.consumed);
  const left = Number(task.left);
  if (!logs.length || Math.abs(logs.reduce((n, e) => n + e.consumed, 0) - total) > 1e-5)
    return protect('报工明细合计与任务累计消耗不一致。');
  const accounts = new Set(users.map(u => u.account));
  if (logs.some(e => !accounts.has(e.account)) || (left && (!handler || !accounts.has(handler))))
    return protect('无法核实报工人或剩余工作的执行账号。');
  const parts = distribute(logs, left, handler);
  review.people = parts.map(({ account, actual, remaining }) => ({ account, actual, remaining }));
  if (pending) {
    review.state = 'review';
    review.reason = '已按禅道日志核对实际投入，剩余安排以本次人员选择为准。';
    return { review };
  }
  if (fallback) return protect('Project 副本未能准确保留逐人分配、日历或工时。');
  if (row.vendor) return protect('仅核对内部跟进投入，接替人员不能改变外部交付周期。');
  if (task.ownerEvidence === 'uncertain' || !['doing', 'done', 'closed'].includes(task.status) ||
      (task.status !== 'doing' && (!task.finishedDate || !task.finishedBy || left || (task.closedReason && task.closedReason !== 'done'))))
    return protect('任务状态或完成证据不支持自动分配。');
  const multi = row.nativeAssignments > 1;
  if (multi && (!effort?.signature || row.allocationSafe !== true ||
      effort.signature !== assignmentSignature(row, resources)))
    return protect('多人分配未经合序核实或已发生变化。');
  if (!multi && (effort?.signature || row.nativeAssignments !== 1 || !row.resourceAccount ||
      row.resourceAccount !== local.resourceAccount || row.nativeRisk))
    return protect('原有分配、账号或历史工时需要核实。');
  if (row.manual || (row.taskType && row.taskType !== 'fixedDuration'))
    return protect('手动排程或特殊工期类型请在 Project 核对。');
  if (logs.some(e => e.consumed && (e.date < task.realStarted?.slice(0, 10) ||
      (task.finishedDate && e.date > task.finishedDate.slice(0, 10)))))
    return protect('报工日期与实际起止不符，请核对补录记录。');
  const directory = new Map((resources || []).filter(r => r.managed).map(r => [r.uid, r.account]));
  const before = row.nativeResources || [];
  if (before.length !== row.nativeAssignments || before.some(a => !directory.get(a.uid)))
    return protect('无法匹配原生分配与禅道账号。');
  if (before.some(a => a.units != null && a.units !== 1))
    return protect('已有自定义投入比例，请核对个人分配和排期。');
  const single = parts.length === 1 && !multi;
  const swapping = single && parts[0].account !== row.resourceAccount;
  for (const old of before) {
    const target = parts.find(p => p.account === directory.get(old.uid));
    if ((!target && !(swapping && !row.actual && !row.actualStart && !row.actualFinish)) ||
        (old.actual || 0) > (target?.actual || 0) + 1 / 120)
      return protect('报工明细不能覆盖原有资源的投入历史。');
  }
  // 多人特例只解除人数保护。手改进度、回退、缺失时间和不可信状态仍走原检查。
  const progress = inspectProgress(multi ? { ...row, nativeAssignments: 1, nativeRisk: '' } : row,
    task, local, remote);
  if (progress.issue || progress.protect || progress.review)
    return protect(progress.issue || progress.protect || 'Project 已有手工调整，请核对原生记录。');
  const same = !swapping && parts.length === before.length && parts.every(p => {
    const old = before.find(a => directory.get(a.uid) === p.account);
    return old && near(old.actual ?? row.actual, p.actual) && near(old.remaining ?? row.remaining, p.remaining);
  });
  const needsWrite = !!progress.target || !same;
  if (!needsWrite && effort?.digest && effort.digest !== digest)
    return protect('报工明细已调整，原生总工时未变，请核实原来的分配日期。');
  if (needsWrite && !single) {
    progress.target = {
      consumed: total, left, status: task.status, realStarted: task.realStarted,
      finishedDate: task.finishedDate || '', closedReason: task.closedReason || '', allocations: parts,
    };
  }
  review.state = 'ready';
  review.reason = left ? '按实际报工人保留投入，剩余工作归核实后的执行人。' :
    '按报工日志核实个人投入，完成人和验收人不分摊他人工时。';
  return { review, progress, digest, swapping: swapping ? parts[0].account : '',
    explicitOwner: needsWrite && (!single || swapping) && !row.ownerText ? proposed : '' };
}
