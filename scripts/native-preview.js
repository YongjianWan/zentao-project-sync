/** Project 在隔离副本上保存重开后才形成可提交的排程影响。 */
import { check, hash } from './transaction-store.js';
import { initialProgress, nativeRow, closeTime } from './native-progress.js';

const cols = [
  'start',
  'finish',
  'nativeStart',
  'nativeFinish',
  'durationHours',
  'work',
  'actual',
  'remaining',
  'percent',
  'workPercent',
  'actualStart',
  'actualFinish',
  'summary',
  'milestone',
  'nativeAssignments',
  'manual',
  'hasBaseline',
  'baselineStart',
  'baselineFinish',
  'baselineWork',
  'predecessors',
  'nativeResources',
  'allocationShape',
  'allocationSafe',
  'resourceAccount',
  'overallocated',
  'taskType',
];
const dates = ['nativeStart', 'nativeFinish', 'durationHours'];
const preserved = [
  'hasBaseline',
  'baselineStart',
  'baselineFinish',
  'baselineWork',
  'predecessors',
  'manual',
  'milestone',
];
const clean = (v) =>
  typeof v === 'number'
    ? Math.round(v * 1e6) / 1e6
    : Array.isArray(v)
      ? v.map(clean)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, clean(v[k])])
          )
        : v;
const changed = (a, b, key) => JSON.stringify(clean(a[key])) !== JSON.stringify(clean(b[key]));
const compare = (a, b, keys) => keys.filter((k) => changed(a, b, k));
const pick = (row) =>
  row ? Object.fromEntries(cols.filter((k) => k in row).map((k) => [k, clean(row[k])])) : null;
const precision = (a, b) => Math.abs(a - b) <= 1 / 120 + 1e-8;
const sameWork = (a, b) =>
  precision(a.actual, b.actual) &&
  precision(a.remaining, b.remaining) &&
  closeTime(a.actualStart, b.actualStart) &&
  closeTime(a.actualFinish, b.actualFinish);
const shrink = (row) =>
  row &&
  Object.fromEntries(
    Object.entries(pick(row)).filter(([k]) => !['predecessors', 'nativeResources', 'allocationShape', 'allocationSafe'].includes(k))
  );
const desc = (row) => row && (row.id ? '#' + row.id + ' ' : '') + row.name;

export function checkNativeTarget(row, target) {
  if (!target || target.splitConfirmed) return;
  check(
    row &&
      nativeRow(row) &&
      !row.summary &&
      sameWork(row, {
        actual: target.consumed,
        remaining: target.left,
        actualStart: target.realStarted,
        actualFinish: target.finishedDate,
      }),
    '任务「' + desc(row) + '」的原生工时或实际起止与禅道不一致，请核对日历与资源。'
  );
  check(
    target.finishedDate ? row.percent === 100 : row.percent < 100,
    '任务「' + desc(row) + '」的 Project 原生完成状态与实际记录不符。'
  );
}

function validateTotals(rows) {
  const tree = new Map();
  for (const row of rows) {
    if (!tree.has(row.parentUid)) tree.set(row.parentUid, []);
    tree.get(row.parentUid).push(row);
  }
  for (const p of rows.filter((r) => r.summary && r.id && nativeRow(r))) {
    const children = tree.get(p.uid) || [];
    const summed = (k) => children.reduce((n, c) => n + c[k], 0);
    check(
      children.length &&
        children.every(nativeRow) &&
        precision(p.actual, summed('actual')) &&
        precision(p.remaining, summed('remaining')),
      '父任务 #' + p.id + ' 的原生汇总与直接子行不一致。请核对资源分配和历史工时，防止父子重复。'
    );
  }
}

// 只对实际使用原生桥的计划试算。内置练习使用独立样例，没有真实的 Project 日历。
export async function forecastNative(ctx, source, file, original, plan, recover, projectSummary, cached) {
  if (plan.blocked || !original.some(nativeRow)) return;
  const positions = new Map(original.map((r) => [r.uid, r]));
  for (const create of plan.creates) {
    const row = positions.get(create.uid),
      first = initialProgress(row, create.body);
    if (first.target) create.native = first.target;
    if (first.protect || first.issue) {
      const reason = first.protect || first.issue;
      const code = 'tx.first.' + hash([source.sha, create, reason]).slice(0, 24);
      const confirmed = ctx.choices?.[code] === 'accept';
      plan.items.push({
        kind: 'warning',
        name: row.name,
        uid: row.uid,
        field: 'native',
        reason,
        ...(!confirmed && { code }),
      });
      if (!confirmed) plan.blocked = true;
    }
  }
  if (plan.blocked) return;
  const updates = new Map();
  const insert = (uid, fields) =>
    updates.set(uid, { uid, fields: { ...updates.get(uid)?.fields, ...fields } });
  for (const link of recover.links) insert(link.op.uid, link.fields);
  for (const { uid, fields } of plan.updates) insert(uid, fields);
  for (const { uid, native } of plan.creates) if (native) insert(uid, { native });
  for (const { uid, fields } of plan.adjustments || []) insert(uid, fields);
  const edits = {
    updates: [...updates.values()],
    additions: plan.additions,
    ...(plan.directory && { directory: plan.directory }),
  };
  const required =
    plan.directory ||
    plan.additions.length ||
    edits.updates.some(
      ({ fields: f }) => f.native || f.finish || f.start || f.resourceAccount || f.releaseSummary
    );
  if (!required) return;
  check(
    typeof ctx.office.previewPlan === 'function',
    '未能调用 Project 副本试算。请确认安装完整并重新核对。'
  );
  const input = hash([source.sha, edits]);
  const memo = ctx.previewStore;
  // 同一登录会话内，只复用逐字节相同的主文件、目录和写入项。禅道和权限仍逐次读取。
  let output = cached?.input === input ? cached.output : null;
  if (
    !output &&
    memo?.input === input &&
    memo.file === file &&
    memo.version === source.version &&
    memo.until > Date.now()
  )
    output = structuredClone(memo.output);
  if (!output) {
    output = await ctx.office.previewPlan(file, edits);
    if (memo)
      Object.assign(memo, {
        input,
        file,
        version: source.version,
        output: structuredClone(output),
        until: Date.now() + 180000,
      });
  }
  check(
    Array.isArray(output?.rows) && output.rows.length === original.length + edits.additions.length,
    '试算后任务数与核对清单不一致，未修改主计划。'
  );
  const { rows } = output;
  const byId = new Map(rows.filter((r) => r.id).map((r) => [r.id, r]));
  const changes = [],
    state = {},
    resources = [];
  const deferred = new Set(plan.deferredIds);
  const newParents = new Set(edits.additions.map((r) => r.parentId));
  const additionsById = new Map(edits.additions.map(r => [r.id, r]));
  for (const row of rows) {
    const old = positions.get(row.uid);
    const key = old ? 'u' + row.uid : 'i' + row.id;
    check(!state[key], '原生试算出现重复任务，请检查层级。');
    state[key] = pick(row);
    const flags = old ? compare(old, row, cols) : ['new'];
    if (!flags.length) continue;
    const isTarget = old && updates.get(old.uid)?.fields;
    const resource = !!old && compare(old, row, ['nativeAssignments', 'nativeResources']).length > 0;
    const schedule = old ? compare(old, row, dates) : [];
    const reasons = [];
    if (old) {
      check(
        !compare(old, row, preserved).length,
        '试算将改变任务「' + desc(old) + '」的基准、前置、计划方式或里程碑，已阻止写入。'
      );
      check(
        !row.id || !deferred.has(row.id) || (sameWork(old, row) && !schedule.length && !resource),
        '试算会改动已暂缓的任务「' + desc(old) + '」。请先核对关联任务。'
      );
      check(
        row.summary || isTarget?.native || sameWork(old, row),
        '试算意外改动未选明细「' + desc(old) + '」的实际数据或剩余工时，请先核对关联任务。'
      );
      check(!newParents.has(old.id) || row.summary, '拆分后原行没有成为汇总行。');
      if (schedule.length) {
        if (!isTarget && !row.summary) reasons.push('后续排程');
        else if (!row.summary || newParents.has(old.id) || !old.summary) reasons.push('日期或工期');
        else reasons.push('汇总日期');
      }
      if (resource) {
        reasons.push('资源分配');
        resources.push(row.uid);
      }
      if (isTarget?.native) checkNativeTarget(row, isTarget.native);
      if (isTarget?.resourceAccount)
        check(
          row.resourceAccount === isTarget.resourceAccount,
          '任务「' + desc(row) + '」的资源未按已核实账号分配，请检查 Project 资源表。'
        );
      if (row.overallocated && !old.overallocated) reasons.push('资源过度分配');
    } else {
      const added = additionsById.get(row.id);
      check(added && byId.get(added.parentId)?.uid === row.parentUid, '试算后的子任务未落在原父行。');
      checkNativeTarget(row, added.native);
      if (row.start !== added.start || row.finish !== added.finish) reasons.push('子任务日期');
    }
    changes.push({
      uid: row.uid,
      id: row.id,
      name: row.name,
      summary: row.summary,
      flags,
      reasons,
      was: shrink(old),
      now: shrink(row),
    });
  }
  validateTotals(rows);
  const altered = changes.filter((c) => c.reasons.length);
  const summary = shrink(output.projectSummary);
  const forecast = {
    input,
    output,
    state,
    summary,
    view: {
      changes,
      resources: resources.length,
      risks: altered.length,
      before: shrink(projectSummary),
      after: summary,
    },
  };
  // 新版在同一个范围确认中列清所有实际变化；额外的排期决定由 schedule.js 负责。
  if (altered.length && (ctx.protocol >= 31 || original.some((r) => r.schema31))) {
    plan.items.push({
      kind: 'record',
      field: 'impact',
      name: 'Project 排程影响',
      reason: '已按主计划副本试算，' + altered.length + ' 行日期、工期或分配有变化。请在确认前核对影响。',
    });
  } else if (altered.length) {
    const code = 'tx.impact.' + hash([input, state, summary]).slice(0, 24);
    const reason =
      'Project 试算发现 ' +
      altered.length +
      ' 行涉及日期、工期或资源变化。请核对明细和后续任务，再确认本次调整。';
    if (ctx.choices?.[code] !== 'accept') {
      plan.items.unshift({ kind: 'warning', field: 'impact', name: '核对 Project 排程影响', reason, code });
      plan.blocked = true;
    } else {
      plan.items.push({
        kind: 'record',
        field: 'impact',
        name: '已核对 Project 排程影响',
        reason: '已确认 ' + altered.length + ' 行的日期、工期或资源变化。实际结果须与本次试算一致。',
      });
    }
  }
  return forecast;
}

// 允许 Project 分配真实的新 UID，不能因新增行挪动原任务编号或混淆同名任务。
export function verifyForecast(result, projection, original) {
  if (!projection) return;
  const known = new Set(original.map((r) => r.uid));
  const left = new Set(Object.keys(projection.state));
  for (const row of result.rows) {
    const key = known.has(row.uid) ? 'u' + row.uid : 'i' + row.id;
    const expected = projection.state[key];
    check(expected && left.delete(key), '副本中存在试算外的任务，未替换原文件。');
    const mismatch = compare(pick(row), expected, cols);
    check(!mismatch.length, '保存重开后，任务「' + desc(row) + '」与 Project 试算不一致，原计划未替换。');
  }
  check(
    !left.size && hash(shrink(result.projectSummary) || null) === hash(projection.summary || null),
    '保存重开后，Project 汇总与试算不一致，已保留主计划。'
  );
  validateTotals(result.rows);
}
