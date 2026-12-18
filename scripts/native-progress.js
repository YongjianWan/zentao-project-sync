/**
 * 用禅道经过校验的绝对工时和实际起止更新 Project 执行明细。
 * 未完成不等于零工时。受保护的原生事实只可经核实后调整，不能用本机时间补齐。
 */
const exactHour = (a, b) =>
  Number.isFinite(+a) && Number.isFinite(+b) && Math.abs(Number(a) - Number(b)) <= 1 / 120 + 1e-8;
const time = (v) =>
  v && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? Date.parse(v.replace(' ', 'T') + 'Z') : NaN;
export const closeTime = (a, b) => a === b || Math.abs(time(a) - time(b)) <= 5000;
export const nativeRow = (r) =>
  !!r &&
  ['work', 'remaining', 'actual', 'percent', 'workPercent'].every(
    (k) => typeof r[k] === 'number' && Number.isFinite(r[k])
  );
const moved = (r, b) =>
  nativeRow(b) &&
  (!exactHour(r.actual, b.actual) ||
    !exactHour(r.remaining, b.remaining) ||
    !closeTime(r.actualStart, b.actualStart) ||
    !closeTime(r.actualFinish, b.actualFinish) ||
    r.percent !== b.percent);
const compared = (r, t) =>
  !!r &&
  exactHour(r.actual, t.consumed) &&
  exactHour(r.remaining, t.left) &&
  closeTime(r.actualStart || '', t.realStarted) &&
  closeTime(r.actualFinish || '', t.finishedDate) &&
  (t.finishedDate ? r.percent === 100 : r.percent < 100);
const sameReport = (a, b) =>
  !!b &&
  ['status', 'consumed', 'left', 'realStarted', 'finishedDate', 'closedReason'].every(
    (key) => String(a[key] ?? '') === String(b[key] ?? '')
  );

/** row 为空表示新接收的子任务。先判明业务状态，再决定能否安全写入。 */
export function inspectProgress(row, task, previous, remote) {
  const { status, realStarted = '', finishedDate = '', closedReason = '' } = task;
  const consumed = Number(task.consumed),
    left = Number(task.left);
  const cancel =
    status === 'cancel' || (status === 'closed' && ['cancel', 'canceled', 'cancelled'].includes(closedReason));
  const done = status === 'done' || (status === 'closed' && !cancel && !!finishedDate);
  // 禅道 22.2 的取消项仍可能保留原剩余，父任务已剔除这部分在排工时。
  // 原始值保留在 Number3。零消耗且已取消时只将原生在排工时置零。
  const target = { consumed, left: cancel ? 0 : left, status, realStarted, finishedDate, closedReason };
  const changedHere = !!row && moved(row, previous);
  const known = !changedHere && nativeRow(previous) && sameReport(task, remote);
  const protect = (reason) => ({
    protect: reason + ' 本次保留 Project 原生记录，禅道原值留在执行反馈列。',
    ...(known ? {} : { review: reason + ' 请先在禅道核实。继续只回填执行反馈，原生工时和日期不动。' }),
  });
  if (![consumed, left].every((v) => Number.isFinite(v) && v >= 0))
    return { issue: '缺少有效的累计工时，请核实禅道任务。' };
  if (
    status === 'wait' &&
    !consumed &&
    row &&
    (row.actual > 0 || row.percent > 0 || row.actualStart) &&
    !(Number(remote?.consumed) > 0) &&
    !changedHere
  )
    return { protect: 'Project 已有事后补录的执行记录，禅道尚未报工。请在原任务补报，原生历史保持不变。' };
  if (status === 'wait' && (consumed > 0 || realStarted || finishedDate))
    return protect('待开始任务与实际工时或时刻矛盾。');
  if (status === 'closed' && closedReason && !cancel && closedReason !== 'done')
    return protect('禅道关闭原因无法识别，不能推断任务已经完成。');
  if (
    (done || consumed > 0 || realStarted || (['doing', 'pause'].includes(status) && !left)) &&
    !Number.isFinite(time(realStarted))
  )
    return protect('禅道没有可核实的实际开始时刻，不能用计划日期代填。');
  if (done && (!Number.isFinite(time(finishedDate)) || left > 0 || time(finishedDate) <= time(realStarted)))
    return protect('完成时刻或剩余工时与已完成状态不符，不能推算实际完成。');
  if (!done && finishedDate) return protect('未完成任务仍有完成时刻，请核对是否重新激活或取消。');
  if (cancel && consumed > 0)
    return protect(
      '已取消的工作仍有 ' + consumed + ' 小时历史。直接清零剩余会误报完工，请先核对历史归属和父项汇总。'
    );
  if (!done && consumed > 0 && !left)
    return protect('已耗 ' + consumed + ' 小时、剩余为零，缺少真实完成依据。直接写入会使 Project 误报完工。');
  if (status === 'closed' && !cancel && !done && !left)
    return protect('关闭记录缺少完成时间和明确原因，不能按完成处理。');
  if (compared(row, target)) return {};
  if (row && row.nativeAssignments > 1)
    return protect('有多项资源分配，任务总耗时无法证明每位资源的工时，请核实分配明细。');
  if (row && row.nativeAssignments && !target.left && !consumed && !done)
    return protect('直接清空剩余工时会改变已有资源的排程，请核对取消记录。');
  if (row?.nativeRisk) return protect(row.nativeRisk);
  if (row && row.actual > consumed + 1 / 120)
    return protect('Project 实际工时大于禅道已耗，请核对遗漏的历史报工，避免减少工时。');
  if (
    row &&
    row.actualFinish &&
    !done &&
    !(
      ['done', 'closed', 'cancel'].includes(remote?.status) &&
      ['doing', 'wait', 'pause'].includes(status) &&
      left > 0
    )
  )
    return protect('计划中的任务已有实际完成时间，禅道未显示对应的完成或激活记录。');
  if (
    changedHere ||
    (row && !nativeRow(previous) && (row.actual > 0 || row.percent > 0 || row.actualStart)) ||
    (row?.actualStart && !closeTime(row.actualStart, realStarted)) ||
    (row?.actualFinish && finishedDate && !closeTime(row.actualFinish, finishedDate))
  ) {
    if (
      row.nativeAssignments &&
      ((row.actualStart && !closeTime(row.actualStart, realStarted)) ||
        (row.actualFinish && finishedDate && !closeTime(row.actualFinish, finishedDate)))
    )
      return protect('原生分配已关联实际时间。请先核实原资源记录再调整时刻。');
    return {
      target: { ...target, historyConfirmed: true },
      review:
        'Project 原生执行记录与禅道不同。已耗 / 剩余将从 ' +
        row.actual +
        ' / ' +
        row.remaining +
        ' 改为 ' +
        consumed +
        ' / ' +
        left +
        ' 小时。实际时间按禅道记录核对，未经确认不会替换。',
    };
  }
  return { target };
}

export function initialProgress(row, body) {
  if (!nativeRow(row) || row.summary || row.actual || row.percent || row.actualStart || row.actualFinish)
    return {};
  return inspectProgress(row, { status: 'wait', consumed: 0, left: Number(body.estimate) }, row);
}
