// 合序 3.0。预览只读，确认时重新验证同一份主计划、范围、上次结果和当前禅道快照。
// 从不重放已发出的新建动作。崩溃后优先依据收到的 ID 核实，未知 ID 需要用户明确确认。
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { evaluate, executionFields } from './rules.js';
import { forecastNative, verifyForecast } from './native-preview.js';
import { assignmentSignature, readEfforts, verifyEfforts } from './effort-allocation.js';
import {
  check,
  hash,
  copy,
  validId,
  sameFile,
  scope,
  locked,
  references,
  reconcile,
  operations,
  record,
  startBatch,
  closeBatch,
  finalize,
  targetPath,
  readBytes,
  fileVersion,
  ensureWritable,
  handoff,
} from './transaction-store.js';
export { status, restore, exportHandoff, lastReceipt } from './transaction-store.js';

import { delaysFor, reconcileSchedule } from './schedule.js';
import { previewTeam, applyTeam } from './team-plan.js';
const previews = new Map();
export const PREVIEW_TTL_MS = 15 * 60 * 1000;
const all = (object) => Object.entries(object || {});
const index = (rows, field) => new Map(rows.map((row) => [row[field], row]));
const byId = (a, b) => Number(a.id) - Number(b.id);
const fields = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => Object.hasOwn(obj, k)).map((k) => [k, obj[k]]));
const writeFields = ['name', 'estStarted', 'deadline', 'estimate', 'assignedTo'];
const localField = {
  name: 'name',
  estStarted: 'start',
  deadline: 'finish',
  estimate: 'estimate',
  assignedTo: 'owner',
};
const receiptFields = ['status', 'parent', 'type', 'consumed', 'realStarted', 'finishedDate', ...writeFields];
const refused = (e) => !e.uncertain && (e.rejected || [400, 401, 403, 404, 405, 422].includes(e.http));
const idFields = ['id', 'key', 'stamp'];
const executionKeys = ['status', 'assignee', 'consumed', 'left', 'progress', 'realStarted', 'finishedDate'];
const localKeys = [
  'uid',
  'parentUid',
  'level',
  'name',
  'start',
  'finish',
  'owner',
  'type',
  'estimate',
  'summary',
  'milestone',
  ...idFields,
  ...executionKeys,
  'actual',
  'percent',
  'work',
  'remaining',
  'workPercent',
  'actualStart',
  'actualFinish',
  'nativeStart',
  'nativeFinish',
  'durationHours',
  'nativeAssignments',
  'manual',
  'hasBaseline',
  'baselineStart',
  'baselineFinish',
  'baselineWork',
  'vendor',
  'vendorHours',
  'vendorProgress',
  'resourceAccount',
  'schema31',
  'taskType',
  'planStart',
  'planFinish',
];
const localCopy = (row) => fields(row, localKeys);
const peopleKeys = [
  'finishedBy',
  'closedBy',
  'closedReason',
  'ownerEvidence',
  'priorFinishedBy',
  'priorFinishedDate',
];
const decisionFields = (i) =>
  fields(i, ['kind', 'uid', 'id', 'name', 'field', 'reason', 'project', 'zentao']);
const publicSummary = (row) => row && fields(row, [...localKeys.filter((k) => !idFields.includes(k))]);
const completedBy = (t) =>
  t &&
  ['done', 'closed'].includes(t.status) &&
  t.ownerEvidence !== 'uncertain' &&
  !['cancel', 'canceled', 'cancelled'].includes(t.closedReason)
    ? t.finishedBy || ''
    : '';
export function withPeople(rows, bindings) {
  return rows.map((row) => {
    const b = bindings[row.id];
    if (!row.id || !b?.remote || b.local?.key !== row.key || b.local?.stamp !== row.stamp) return row;
    const t = b.remote,
      finishedBy = completedBy(t);
    return {
      ...row,
      finishedBy,
      planStart: row.planStart || t.estStarted || '',
      planFinish: row.planFinish || t.deadline || '',
      closedBy: t.closedBy || '',
      closedReason: t.closedReason || '',
      ownerEvidence: t.ownerEvidence || '',
      ...(!finishedBy &&
        b.lastCompletion && {
          priorFinishedBy: b.lastCompletion.account,
          priorFinishedDate: b.lastCompletion.at,
        }),
    };
  });
}
export function inspectRows(ctx, rows) {
  if (ctx.handoff) return rows;
  const s = scope(ctx, false);
  const { head } = references(s);
  if (!head || head.owner !== s.owner || !sameFile(s.file, head.file)) return rows;
  return withPeople(rows, head.bindings);
}
const remoteKeys = [
  'id',
  'execution',
  'parent',
  'isParent',
  'name',
  'type',
  'estStarted',
  'deadline',
  'estimate',
  'assignedTo',
  'assignedDate',
  'finishedBy',
  'closedBy',
  'closedReason',
  'ownerEvidence',
  'status',
  'consumed',
  'left',
  'progress',
  'realStarted',
  'finishedDate',
  'pri',
  'lastEditedDate',
];
const hours = new Set(['estimate', 'consumed', 'left', 'progress', 'actual', 'percent']);
const equal = (k, a, b) => {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (hours.has(k)) return a !== '' && b !== '' && Math.abs(Number(a) - Number(b)) < 0.00005;
  return String(a) === String(b);
};
const matches = (data, target) => all(target).every(([k, v]) => equal(k, data[k], v));

// 不持久化接口原始内容、令牌、备注、人员目录或服务端错误正文。
function remoteRow(row, execution) {
  check(
    row && validId(row.id) && validId(row.execution) && String(row.execution) === String(execution),
    '禅道任务的执行归属不符，请重新选择项目和执行。'
  );
  const result = fields(row, remoteKeys);
  for (const key of Object.keys(result)) {
    const value = result[key];
    check(
      value == null || ['string', 'number', 'boolean'].includes(typeof value),
      '禅道任务字段格式异常，请检查任务详情。'
    );
  }
  result.id = String(row.id);
  result.execution = String(row.execution);
  for (const k of ['finishedBy', 'closedBy', 'closedReason', 'ownerEvidence', 'assignedDate'])
    result[k] ??= '';
  if (row.parent != null) result.parent = String(row.parent);
  if (row.isParent != null) result.isParent = String(row.isParent);
  return result;
}
async function task(ctx, id, execution) {
  await ctx.check?.();
  const row = remoteRow(await ctx.api.getTask(id, ctx.users), execution);
  check(row.id === id, '读取禅道任务详情时返回了不同的编号，请检查项目权限。');
  return row;
}
function resolveMapping(rows, ctx, prior) {
  const executions = ctx.executions || [];
  const requested = ctx.mapping || {};
  check(
    Array.isArray(executions) &&
      executions.length &&
      executions.every((e) => validId(e?.id) && (!e.project || String(e.project) === String(ctx.projectId))),
    '当前项目没有可用执行，或执行归属错误，请检查禅道权限。'
  );
  check(new Set(executions.map((e) => String(e.id))).size === executions.length, '可选执行中存在重复编号。');
  check(
    typeof requested === 'object' &&
      !Array.isArray(requested) &&
      all(requested).every(([uid, id]) => validId(uid) && (id === '' || validId(id))),
    '阶段与执行的对应关系格式无效。',
    400
  );
  const mapping = {};
  for (const row of rows) {
    if (row.parentUid || !validId(row.uid)) continue;
    const value = Object.hasOwn(requested, row.uid)
      ? requested[row.uid]
      : (prior?.[row.uid] ?? (executions.length === 1 ? executions[0].id : ''));
    if (value) mapping[row.uid] = String(value);
  }
  return mapping;
}
async function currentTasks(ctx, mapping, base, ops) {
  const executions = new Set(ctx.executions.map((e) => String(e.id)));
  const required = new Set(Object.values(mapping));
  for (const { remote } of Object.values(base.bindings)) required.add(String(remote.execution));
  for (const { op } of ops) required.add(String(op.execution));
  const ids = new Set(),
    result = [];
  for (const execution of Array.from(required).sort()) {
    if (!executions.has(execution)) continue; // 规则层把不可见的目标标为异常，不调用越界接口。
    await ctx.check?.();
    const rows = await ctx.api.listTasks(execution);
    check(Array.isArray(rows), '任务列表不完整，请重新获取。');
    for (const task of rows) {
      const remote = remoteRow(task, execution);
      check(!ids.has(remote.id), '禅道返回了重复任务编号，请重新获取完整列表。');
      ids.add(remote.id);
      // 部分部署的列表缺少完成者。只有原任务的受权详情能补充，不能用关闭人猜测。
      const prior = base.bindings[remote.id]?.remote;
      const fresh =
        !prior ||
        prior.finishedBy !== remote.finishedBy ||
        prior.finishedDate !== remote.finishedDate ||
        prior.status !== remote.status ||
        prior.ownerEvidence === 'uncertain' ||
        prior.lastEditedDate !== remote.lastEditedDate;
      if (
        ['done', 'closed'].includes(remote.status) &&
        (!remote.finishedBy || fresh) &&
        remote.ownerEvidence !== 'uncertain' &&
        !['cancel', 'canceled', 'cancelled'].includes(remote.closedReason) &&
        (base.bindings[remote.id] || validId(remote.parent) || ops.length)
      ) {
        try {
          const detail = remoteRow(await ctx.api.getTask(remote.id, ctx.users), execution);
          check(
            detail.id === remote.id &&
              ['status', 'consumed', 'left', 'assignedTo', 'finishedDate'].every((k) =>
                equal(k, detail[k], remote[k])
              ),
            '核对完成证据时任务 #' + remote.id + ' 已变化，请重新检查。'
          );
          const disputed = ['finishedBy', 'closedBy', 'closedReason'].some(
            (k) => remote[k] && detail[k] && remote[k] !== detail[k]
          );
          for (const k of ['finishedBy', 'closedBy', 'closedReason', 'ownerEvidence'])
            if (detail[k] && !remote[k]) remote[k] = detail[k];
          if (disputed || detail.ownerEvidence === 'uncertain') remote.ownerEvidence = 'uncertain';
        } catch (e) {
          if (![403, 404].includes(e.http)) throw e;
          remote.ownerEvidence = 'uncertain';
        }
      }
      result.push(remote);
    }
  }
  if (typeof ctx.api.childrenOf === 'function') {
    // 新接收的每一层都从父详情再次核对。只看总工时无法发现缺失的零工时行。
    const groups = new Map();
    for (const t of result) {
      if (!validId(t.parent)) continue;
      if (!groups.has(t.parent)) groups.set(t.parent, []);
      groups.get(t.parent).push(t);
    }
    const byID = index(result, 'id');
    for (const [id, children] of groups) {
      const parent = byID.get(id);
      if (!parent) continue;
      const prior = base.bindings[id]?.remote;
      if (
        prior &&
        children.every((c) => base.bindings[c.id]) &&
        ['status', 'consumed', 'left', 'estimate', 'lastEditedDate'].every((k) =>
          equal(k, prior[k], parent[k])
        )
      )
        continue;
      let top = parent,
        seen = new Set();
      while (top && validId(top.parent) && !seen.has(top.id)) {
        seen.add(top.id);
        top = byID.get(top.parent);
      }
      if (!base.bindings[top?.id] && !ops.length) continue;
      await ctx.check?.();
      const listed = await ctx.api.childrenOf(id);
      if (listed === null) continue;
      check(
        listed.length === children.length &&
          listed.every((c) => c.execution === parent.execution && c.parent === id) &&
          hash(listed.map((c) => c.id).sort()) === hash(children.map((c) => c.id).sort()),
        '父任务 #' + id + ' 的下级编号与执行列表不一致。请检查权限、跨执行和列表完整性后重试。'
      );
    }
  }
  return result.sort(byId);
}
function confirmCode(kind, ...details) {
  return 'tx.' + kind + '.' + hash(details).slice(0, 24);
}
const choice = (ctx, code) => Object.hasOwn(ctx.choices || {}, code) && ctx.choices[code] === 'accept';
const localIdentity = (row) =>
  fields(row, [
    'uid',
    'parentUid',
    'name',
    'type',
    'owner',
    'estimate',
    'start',
    'finish',
    'vendor',
    'vendorHours',
    'resourceAccount',
    'ownerText',
  ]);
const unbound = (row, group = false) =>
  row && !row.id && !row.key && !row.stamp && (!row.summary || group) && !row.milestone;
const sameParent = (r, b) =>
  b.parent ? String(r.parent) === String(b.parent) : ['0', '-1'].includes(String(r.parent));
function fitsRequest(row, body) {
  return (
    row &&
    row.execution === String(body.executionID) &&
    sameParent(row, body) &&
    row.type === body.type &&
    matches(row, fields(body, writeFields))
  );
}
function possibleReceipt(row, op) {
  if (row.execution !== op.execution || row.type !== op.body.type || !sameParent(row, op.body)) return false;
  if (op.id) return op.id === row.id;
  // 仅允许未完成批次中、原列表没有的候选。名称相同还须至少两项业务依据相符。
  const others = writeFields.slice(1).filter((k) => equal(k, row[k], op.body[k]));
  return row.name === op.body.name ? others.length >= 2 : others.length === 4;
}
function explainReceipt(row) {
  return (
    '请核实 #' +
    row.id +
    '「' +
    row.name +
    '」' +
    (row.assignedTo && row.assignedTo !== 'closed' ? '，当前处理人 ' + row.assignedTo : '') +
    '，' +
    row.estStarted +
    ' 至 ' +
    row.deadline +
    '，' +
    row.estimate +
    ' 小时。确认后只补回编号，不重复创建。'
  );
}
function recovery(ctx, run, ops, rows, base, current) {
  const items = [],
    links = [],
    release = [];
  let blocked = false;
  const local = index(rows, 'uid'),
    remotes = index(current, 'id');
  const reserved = new Set(Object.keys(base.bindings));
  // 即使 UID 按字典顺序排列，后续已获回执的任务也绝不能出现在本行的恢复候选中。
  const claimed = new Set(ops.map(({ op }) => op.id).filter(Boolean));
  for (const { op, seen } of ops) {
    const row = local.get(op.uid);
    const warn = (kind, reason, extra = {}) => {
      items.push({ kind, reason, uid: op.uid, name: op.name, execution: op.execution, ...extra });
      if (kind === 'warning' || kind === 'issue') blocked = true;
    };
    if (op.kind === 'update') {
      const remote = remotes.get(op.id);
      if (!remote || remote.execution !== op.execution || !row || row.id !== op.id) {
        warn('issue', '上次更新的任务 #' + op.id + ' 无法核实，请恢复原计划并检查执行访问权限。');
      } else if (op.phase === 'verified' && op.remote && op.written && base.bindings[op.id]) {
        // 已经逐项读回的更新先形成临时基线。若对方之后再次编辑（即使改回旧值），
        // 也不能因本地文件尚未切换就再次发送上一次的改动。
        const ref = base.bindings[op.id];
        for (const key of op.written) {
          check(Object.hasOwn(localField, key), '上次更新含不可识别的计划字段，请核对记录。');
          ref.remote[key] = op.remote[key];
          ref.local[localField[key]] = op.local[localField[key]];
        }
      } else if (op.phase !== 'verified' && !matches(remote, op.body)) {
        const code = confirmCode('update', op.batch, op.uid, remote, op.body);
        if (choice(ctx, code)) release.push(op);
        else
          warn('warning', '上次更新结果未确认。请核实禅道 #' + op.id + ' 的当前值后，再按本次预览处理。', {
            code,
            id: op.id,
          });
      }
      continue;
    }
    if (!unbound(row, op.group) || !matches(row, op.local)) {
      warn('issue', '上次发布的原始行已改变，请先恢复中断时的计划，不要重新创建。');
      continue;
    }
    let id = op.id;
    if (!id) {
      const candidates = current.filter(
        (t) => !seen.has(t.id) && !reserved.has(t.id) && !claimed.has(t.id) && possibleReceipt(t, op)
      );
      const options = candidates.map((t) => ({
        id: t.id,
        code: confirmCode('link', op.batch, op.uid, t, op.body),
      }));
      const selected = options.filter((o) => choice(ctx, o.code));
      if (selected.length > 1) {
        warn('issue', '同一计划行只能对应一个禅道编号，请重新核对。');
        continue;
      }
      if (selected.length === 1) id = selected[0].id;
      else if (candidates.length) {
        for (const option of options)
          warn('warning', '上轮新建时连接中断。' + explainReceipt(remotes.get(option.id)), option);
        continue;
      } else {
        if (!ctx.executions.some((e) => String(e.id) === op.execution)) {
          warn('issue', '未完成发布的执行已不可见，请恢复访问权限后核实，勿重复创建。');
          continue;
        }
        const related = current.filter(
          (t) => t.execution === op.execution && !seen.has(t.id) && t.name === op.name
        );
        if (related.length) {
          warn('issue', '上轮结果未明且发现字段不一致的同名任务，请核实禅道编号和原请求详情后再继续。');
          continue;
        }
        const code = confirmCode(
          'retry',
          op.batch,
          op.uid,
          op.body,
          current.map((t) => t.id)
        );
        if (choice(ctx, code)) release.push(op);
        else
          warn(
            'warning',
            '上轮未收到编号，暂未查到匹配任务。仅在已向禅道核实创建未生效后，才可确认重新发布。',
            { code }
          );
        continue;
      }
    }
    const live = remotes.get(id);
    if (
      !live ||
      !sameParent(live, op.body) ||
      live.execution !== op.execution ||
      seen.has(id) ||
      reserved.has(id) ||
      (!op.remote && !possibleReceipt(live, op))
    ) {
      warn(
        'issue',
        '上次返回的任务 #' + id + ' 无法与原请求核实，请检查任务、访问权限和执行归属，勿重复发布。'
      );
      continue;
    }
    if (op.id && !op.remote && !fitsRequest(live, op.body)) {
      const code = confirmCode('received', op.batch, op.uid, live, op.body);
      if (!choice(ctx, code)) {
        warn('warning', '已收到禅道编号，但当前字段与申请时不同。' + explainReceipt(live), { id, code });
        continue;
      }
    }
    // 将已确认身份的行作为既有绑定交给三方比对，后续变化仍像普通任务那样处理。
    // 以首次发布的待开始状态为起点，不能把断线期间的改派和完成当成已确认。
    const remote = op.remote || {
      ...live,
      ...fields(op.body, writeFields),
      assignedDate: '',
      finishedBy: '',
      closedBy: '',
      closedReason: '',
      ownerEvidence: '',
      parent: String(op.body.parent || 0),
      isParent: '0',
      realStarted: '',
      finishedDate: '',
      consumed: '0',
      left: String(op.body.estimate),
      progress: '0',
      status: 'wait',
    };
    if (!base.stamp) base.stamp = run.id;
    const identity = { id, key: op.key, stamp: base.stamp };
    const initial = {
      ...identity,
      ...fields(op.rowDefaults || {}, ['owner', 'type', 'estimate', 'vendor', 'vendorHours']),
      ...executionFields(remote),
    };
    Object.assign(row, initial);
    const restored = localCopy(row);
    // 父编号已回读，但第一条子任务尚未发出。只放行本批次可追溯、未开始且无子项的父行。
    if (
      op.group &&
      row.summary &&
      live.status === 'wait' &&
      !Number(live.consumed) &&
      !live.realStarted &&
      live.isParent !== '1' &&
      !current.some((t) => t.parent === id)
    )
      restored.summary = false;
    base.bindings[id] = { local: restored, remote };
    reserved.add(id);
    links.push({ op, id, fields: initial, remote });
    warn('pull', '已核实上次的禅道任务 #' + id + '，本轮补回绑定。', { id });
  }
  return { blocked, links, release, items };
}

function authenticateBase(s, refs, ctx, source) {
  const { head, pending } = refs;
  const imported = ctx.handoff ? handoff(s, ctx.handoff, source.sha) : pending?.imported;
  if (imported) {
    check(
      !pending || pending.imported?.stamp === imported.stamp,
      '本机有未完成的提交，请先恢复，再接收交接。'
    );
    check(!head || head.stamp === imported.stamp, '交接记录不是本机的最新批次，请使用最新交接件。');
    check(
      imported.sha === source.sha || pending?.source === source.sha,
      '主计划已被修改，请使用原交接文件。'
    );
    if (head) check(hash(head.bindings) === hash(imported.bindings), '交接关系与本机最新版本不一致。');
  } else {
    check(!head || head.owner === s.owner, '该项目由另一账号维护，请取得最新主计划及交接记录后接管。');
    const known = pending || head;
    check(
      !known || sameFile(known.file, s.file) || !fs.existsSync(known.file) ||
        (!pending && ctx.displacedPlan?.(known.file) === true),
      '该项目已经登记一份主计划，请使用原文件，勿让副本覆盖当前版本。'
    );
  }
  const origin = imported || head;
  const base = origin
    ? copy({ stamp: origin.stamp, bindings: origin.bindings })
    : { stamp: '', bindings: {} };
  return { imported, base };
}
function handoffReview(ctx, imported, rows, current, result) {
  if (!imported) return;
  const byUID = index(rows, 'uid'),
    live = index(current, 'id');
  const bindings = all(imported.bindings);
  check(bindings.length > 0, '交接记录中没有可验证的绑定。');
  for (const [id, { local, remote }] of bindings) {
    const row = byUID.get(local.uid);
    const task = live.get(id);
    check(
      row &&
        row.key === local.key &&
        row.id === id &&
        row.stamp === imported.stamp &&
        task &&
        task.execution === remote.execution &&
        remote.id === id,
      '交接记录中的主计划、编号或执行权限无法核实，请联系原负责人。'
    );
  }
  const code = confirmCode('handoff', imported.stamp, imported.sha, ctx.owner);
  if (!choice(ctx, code)) {
    result.items.unshift({
      kind: 'warning',
      name: '接收主计划',
      code,
      reason:
        '已验证 ' + bindings.length + ' 条绑定。确认在此账号下继续维护，交接后请停用原电脑上的工作副本。',
    });
    result.blocked = true;
  } else
    result.items.unshift({
      kind: 'record',
      name: '接收主计划',
      reason: '本次同步完成后，由当前账号维护主计划。',
    });
}

function summary(plan, recover) {
  const counts = {
    create: plan.creates.length,
    push: plan.pushes.length,
    pull: plan.updates.length,
    split: plan.additions.length,
    warning: 0,
    conflict: 0,
    issue: 0,
    local: 0,
    same: 0,
    acknowledged: plan.acknowledged?.length || 0,
    recover: recover.links.length,
  };
  for (const item of plan.items) {
    if (['warning', 'conflict', 'issue', 'local', 'same'].includes(item.kind)) counts[item.kind]++;
  }
  return counts;
}
function executionFieldsSafe(t, fallback) {
  return (
    { done: '已完成', closed: '已关闭', cancel: '已取消', wait: '待开始', doing: '进行中', pause: '已暂停' }[
      t.status
    ] || fallback
  );
}
async function analyze(ctx, s, previous, allocationFallback = new Set()) {
  await ctx.check?.('remote');
  const source = readBytes(s.file);
  if (previous)
    check(
      previous.sha === source.sha && previous.version === source.version,
      '预览后主计划被修改或替换，请重新核对。'
    );
  const refs = reconcile(s, references(s), source.sha);
  const { imported, base } = authenticateBase(s, refs, ctx, source);
  const { rows, projectSummary, resources } = previous || (await ctx.office.readPlan(s.file));
  check(Array.isArray(rows) && rows.length, '计划中没有任务，请先在 Project 中编制项目计划。', 400);
  check(fileVersion(s.file) === source.version, '读取期间计划被修改，请重新核对。');
  const mapping = resolveMapping(rows, ctx, refs.pending?.mapping || imported?.mapping || refs.head?.mapping);
  const ops = operations(s, refs.pending);
  const current = await currentTasks(ctx, mapping, base, ops);
  const working = copy(rows);
  const recover = recovery(ctx, refs.pending, ops, working, base, current);
  const inputs = {
    rows: working,
    base,
    current,
    executions: ctx.executions,
    users: ctx.users || [],
    site: ctx.site,
    manager: ctx.owner,
    protocol: ctx.protocol,
    resources,
    mapping,
    choices: ctx.choices || {},
    allocationFallback,
  };
  // 先做原有权限、绑定与取舍核验，之后只查询需要核对的任务。
  let plan = evaluate(inputs);
  if (plan.effortReviews?.length) {
    const efforts = await readEfforts(ctx, plan.effortReviews.map(r => r.id));
    plan = evaluate({ ...inputs, efforts });
  }
  if (recover.items.length) {
    const identities = new Set(recover.items.map((i) => i.id).filter(Boolean));
    const localPending = new Set(recover.items.map((i) => i.uid));
    plan.items = [
      ...recover.items,
      ...plan.items.filter((item) => {
        if (item.kind === 'same' && identities.has(item.id)) return false;
        if (
          recover.blocked &&
          item.kind === 'issue' &&
          (identities.has(item.id) || localPending.has(item.uid))
        )
          return false;
        return true;
      }),
    ];
  }
  if (recover.blocked) plan.blocked = true;
  check(
    !ctx.readOnlySite || (!plan.creates.length && !plan.pushes.length),
    '项目已结束或暂停，禁止向禅道下发变更。'
  );
  for (const link of recover.links) {
    if (plan.deferredIds.includes(link.id) && !plan.blocked) {
      plan.items.unshift({
        kind: 'issue',
        name: link.op.name,
        id: link.id,
        uid: link.op.uid,
        reason: '本次跳过了中断任务。为保护已下发的编号，请先完成该任务核实，再同步其他任务。',
      });
      plan.blocked = true;
    }
  }
  for (const op of recover.release) {
    if (op.kind !== 'create') continue;
    const retry = plan.creates.find((c) => c.uid === op.uid);
    if (!retry || !matches(retry.body, op.body)) {
      plan.blocked = true;
      plan.items.unshift({
        kind: 'issue',
        uid: op.uid,
        name: op.name,
        execution: op.execution,
        reason: '原任务已不能按上次请求发布，请检查执行、责任人与计划内容。未核实前不重发。',
      });
    }
  }
  handoffReview(ctx, imported, working, current, plan);
  let projection;
  if (
    !plan.blocked &&
    (plan.updates.length ||
      plan.additions.length ||
      plan.creates.length ||
      recover.links.length ||
      plan.adjustments?.length ||
      plan.directory)
  ) {
    try {
      projection = await forecastNative(
        ctx,
        source,
        s.file,
        rows,
        plan,
        recover,
        projectSummary,
        previous?.projection
      );
    } catch (e) {
      if (e.allocation && allocationFallback !== true && plan.updates.some(u => u.fields.native?.allocations)) {
        // 能定位到具体行时只保护这一行。未知错误或连续多行失败时限制反复启动 Project。
        const isolated = allocationFallback.size < 3 && plan.updates.some(
          u => u.uid === e.allocationUid && u.fields.native?.allocations
        );
        const retry = isolated ? new Set([...allocationFallback, e.allocationUid]) : true;
        return analyze(ctx, s, previous, retry);
      }
      plan.blocked = true;
      plan.items.unshift({
        kind: 'issue',
        field: 'native',
        name: 'Project 副本试算未通过',
        reason: (e.message || '请核实日期、资源分配与原生进度。') + ' 本次未写入禅道或主计划。',
      });
    }
    if (projection)
      check(
        fileVersion(s.file) === source.version && readBytes(s.file).sha === source.sha,
        '试算期间计划被修改，请重新核对。'
      );
  }
  if (!plan.blocked) reconcileSchedule(ctx, working, base, current, plan, projection);
  if (!plan.blocked && !ctx.readOnlySite) await previewTeam(ctx, plan);
  const displayed = projection?.output?.rows || working;
  const liveById = index(current, 'id');
  const delays = delaysFor(
    displayed.map((r) => {
      const t = liveById.get(r.id);
      return t
        ? {
            ...r,
            planStart: t.estStarted,
            planFinish: t.deadline,
            finishedDate: t.finishedDate,
            status: executionFieldsSafe(t, r.status),
          }
        : r;
    }),
    ctx.today
  );
  const noBaseline = displayed.filter(
    (r) => !r.summary && r.type !== '管理' && r.hasBaseline === false
  ).length;
  if (noBaseline && (ctx.protocol >= 31 || rows.some((r) => r.schema31))) plan.missingBaseline = noBaseline;
  const counts = summary(plan, recover);
  const effective = !!(
    counts.create ||
    counts.push ||
    counts.pull ||
    counts.split ||
    counts.acknowledged ||
    counts.recover ||
    plan.adjustments?.length ||
    plan.directoryChanges ||
    imported ||
    refs.pending
  );
  const canApply = effective && !plan.blocked;
  // 排序变化或人员头像等业务无关字段变化不应中止同步。只比较决定权限及人员匹配的值。
  const users = (ctx.users || []).map((u) => [u.account, u.realname]).sort();
  const executions = ctx.executions
    .slice()
    .sort(byId)
    .map((e) => [e.id, e.begin, e.end, e.status, e.name]);
  const proof = hash([
    s,
    source.sha,
    refs,
    imported,
    ops.map((o) => o.op),
    mapping,
    executions,
    users,
    current,
    ctx.choices || {},
    plan,
    recover,
    projection?.input,
    projection?.state,
    projection?.summary,
  ]);
  return {
    rows,
    refs,
    imported,
    base,
    current,
    source,
    mapping,
    plan,
    recover,
    proof,
    canApply,
    counts,
    projection,
    projectSummary,
    resources,
    delays,
  };
}

export function invalidate(ctx) {
  previews.delete(scope(ctx, false).id);
}
export async function prepare(ctx) {
  const s = scope(ctx);
  return locked(s, async () => {
    const now = Date.now();
    for (const [k, p] of previews) if (p.expires <= now) previews.delete(k);
    previews.delete(s.id);
    const result = await analyze(ctx, s);
    const { rows, refs, plan, mapping, source, canApply, proof, counts } = result;
    const liveByID = index(result.current, 'id');
    const people = new Map((ctx.users || []).map(u => [u.account, u.realname]));
    const token = canApply ? randomUUID() : null;
    if (token) {
      if (previews.size > 40) previews.delete(previews.keys().next().value);
      previews.set(s.id, {
        token,
        proof,
        expires: Date.now() + PREVIEW_TTL_MS,
        rows: copy(rows),
        projection: result.projection,
        projectSummary: result.projectSummary,
        resources: result.resources,
        sha: source.sha,
        version: source.version,
        file: s.file,
        owner: s.owner,
        mapping,
        choices: copy(ctx.choices || {}),
      });
    }
    // 预览补回已核实的编号和预计日期，真正的 key/stamp 只在成功保存后落到主计划。
    const pendingIds = new Map(result.recover.links.map(link => [link.op.uid, link.id]));
    const projected = result.projection && index(result.projection.output.rows, 'uid');
    return {
      token,
      canApply,
      blocked: !!plan.blocked,
      items: plan.items,
      ...(plan.effortReviews?.length && {
        effortReviews: plan.effortReviews.map(review => ({
          ...review,
          people: review.people.map(p => ({ ...p, ...(people.get(p.account) && { realname: people.get(p.account) }) })),
        })),
      }),
      counts,
      rows: withPeople(copy(rows), result.base.bindings).map((r) => {
        if (!r.id && pendingIds.has(r.uid))
          r = { ...r, id: pendingIds.get(r.uid), pendingBinding: true };
        if (!r.id && result.projection) {
          const x = projected.get(r.uid);
          if (x)
            return {
              ...r,
              start: x.start,
              finish: x.finish,
              vendor: x.vendor,
              vendorHours: x.vendorHours,
              owner: x.owner,
            };
        }
        const task = liveByID.get(r.id);
        return task ? { ...r, planStart: task.estStarted, planFinish: task.deadline } : r;
      }),
      impact: result.projection?.view,
      delays: result.delays,
      schedule: plan.schedule,
      staffing: plan.staffing,
      missingBaseline: plan.missingBaseline || 0,
      ...(ctx.publishProof && { publication: publicationShape(plan) }),
      projectSummary: result.projectSummary,
      mapping: copy(mapping),
      executions: copy(ctx.executions),
      first: !refs.head && !result.imported,
      pending: !!refs.pending,
      lastSync: refs.head?.lastSync || '',
    };
  });
}

function submittedValues(expected, readback) {
  const ignore = new Set([
    'lastEditedDate',
    'pri',
    'type',
    'isParent',
    'progress',
    'realStarted',
    'finishedDate',
  ]);
  return Object.keys(expected).every((k) => {
    if (
      ignore.has(k) &&
      (expected[k] == null || expected[k] === '' || readback[k] == null || readback[k] === '')
    )
      return true;
    return equal(k, expected[k], readback[k]);
  });
}
function verifyBody(body, allowed) {
  check(
    body && Object.keys(body).length && Object.keys(body).every((k) => allowed.includes(k)),
    '写入内容包含本批不允许的字段，请重新核对。'
  );
}
function checkRevision(s, expected, full = false) {
  check(
    fileVersion(s.file) === expected.version && (!full || readBytes(s.file).sha === expected.sha),
    '主计划发生变化，已停止后续操作。请保留原文件，重新检查。'
  );
}
function targetForPlan(plan, stamp, receipts, restored, live) {
  const updates = new Map();
  const update = (uid, fields) => {
    const row = updates.get(uid) || { uid, fields: {} };
    Object.assign(row.fields, fields);
    updates.set(uid, row);
  };
  for (const { local } of Object.values(plan.base.bindings)) update(local.uid, { stamp });
  for (const link of restored) update(link.op.uid, { ...link.fields, stamp });
  for (const u of plan.plan.updates) update(u.uid, u.fields);
  for (const create of plan.plan.creates) if (create.native) update(create.uid, { native: create.native });
  for (const edit of plan.plan.adjustments || []) update(edit.uid, edit.fields);
  for (const receipt of receipts) {
    const identity = receipt.kind === 'create' ? { id: receipt.id, key: receipt.key } : {};
    update(receipt.uid, { ...identity, ...executionFields(receipt.remote), stamp });
  }
  const original = new Map(plan.rows.map((r) => [r.uid, r]));
  const deferred = new Set(plan.plan.deferredIds);
  for (const { uid, fields } of updates.values()) {
    const source = original.get(uid);
    if (!source?.schema31) continue;
    const id = fields.id || source.id;
    const item = live.get(id);
    if (!item || deferred.has(id)) continue;
    fields.planStart = item.estStarted || '';
    fields.planFinish = item.deadline || '';
  }
  const additions = plan.plan.additions.map((row) => ({
    ...row,
    key: randomUUID(),
    stamp,
    ...(row.schema31 && {
      planStart: live.get(row.id)?.estStarted || '',
      planFinish: live.get(row.id)?.deadline || '',
    }),
  }));
  return {
    updates: Array.from(updates.values()),
    additions,
    ...(plan.plan.directory && { directory: plan.plan.directory }),
  };
}
// 复核目标文件的行身份、层级、更新字段及不应改变的内容。汇总日期由 Project 计算，
// 不将其当作用户改动回推。所有自定义工时列（包括父任务的原始承诺）仍须逐项相符。
function verifyPlan(result, before, changes, projection) {
  const rows = result?.rows;
  check(
    Array.isArray(rows) && rows.length === before.length + changes.additions.length,
    '主计划副本任务数不符，保留原件。'
  );
  const linked = new Map(),
    byUid = index(rows, 'uid');
  check(
    byUid.size === rows.length && rows.every((t) => Number.isSafeInteger(t.uid) && t.uid > 0),
    '副本行号无效或重复。'
  );
  const prior = new Set(before.map((t) => t.uid));
  verifyForecast(result, projection, before);
  check(
    rows.filter((t) => prior.has(t.uid)).every((t, i) => t.uid === before[i].uid),
    '副本改变了已有任务顺序，已保留主计划。'
  );
  const parents = new Set(changes.additions.map((t) => t.parentId));
  const updates = index(changes.updates, 'uid');
  const path = [];
  for (const row of rows) {
    check(
      Number.isSafeInteger(row.level) &&
        row.level >= 1 &&
        row.level <= 128 &&
        (row.level === 1
          ? row.parentUid === 0
          : path[row.level - 2]?.summary && row.parentUid === path[row.level - 2].uid),
      '副本中的任务顺序与层级不一致，请检查缩进与父任务。'
    );
    path.length = row.level - 1;
    path.push(row);
    if (!row.id) continue;
    check(validId(row.id) && !linked.has(row.id) && row.key && row.stamp, '副本内的绑定无效或重复。');
    linked.set(row.id, row);
  }
  let expectedLinks = changes.additions.length;
  const verify = (row, expected) => {
    const expectedSummary = expected.summary || parents.has(expected.id);
    delete expected.native;
    delete expected.releaseSummary;
    if (projection && row) {
      const calculated = projection.state[prior.has(row.uid) ? 'u' + row.uid : 'i' + row.id];
      // 仅接受已经在 verifyForecast 中逐项比对通过的重算值。
      for (const key of Object.keys(calculated)) {
        if (Object.hasOwn(expected, key) && key !== 'summary' && key !== 'milestone')
          expected[key] = row[key];
      }
    }
    if (expectedSummary) {
      for (const k of ['start', 'finish', 'actual', 'percent']) delete expected[k];
      expected.summary = true;
    }
    for (const [k, v] of all(expected)) {
      check(
        row && equal(k, row[k], v),
        '副本校验失败，任务「' +
          expected.name +
          '」的' +
          ({
            start: '开始日期',
            finish: '完成日期',
            estimate: '预计工时',
            owner: '责任人',
            id: '任务编号',
            key: '永久标识',
            stamp: '同步版本',
            parentUid: '父任务',
            summary: '汇总层级',
          }[k] || k) +
          '与预览不一致，请检查 Project 自动排程或自定义字段。'
      );
    }
  };
  for (const old of before) {
    const expected = { ...localCopy(old), ...updates.get(old.uid)?.fields };
    if (old.notes != null) expected.notes = old.notes;
    if (expected.id) expectedLinks++;
    verify(byUid.get(old.uid), expected);
  }
  for (const added of changes.additions) {
    const row = linked.get(added.id),
      parent = linked.get(added.parentId);
    check(
      row && parent && row.parentUid === parent.uid && row.level === parent.level + 1,
      '禅道子任务 #' + added.id + ' 未回到预期父任务下，已保留主计划。'
    );
    verify(row, { ...localCopy(added), uid: row.uid, parentUid: parent.uid, level: parent.level + 1 });
  }
  check(
    linked.size === expectedLinks && new Set(Array.from(linked.values(), (t) => t.key)).size === linked.size,
    '副本绑定总数异常或永久编号重复，已保留主计划。'
  );
  return linked;
}

function baseline(job, linked, current, stamp, resources) {
  const bindings = {},
    deferred = new Set(job.plan.deferredIds || []);
  const reviews = index(job.plan.effortReviews || [], 'id');
  const allocated = new Set(job.plan.updates.filter(u => u.fields.native?.allocations).map(u => u.uid));
  for (const [id, row] of linked) {
    const prior = job.base.bindings[id];
    if (deferred.has(id)) {
      check(prior, '被跳过的任务缺少原记录，请重新核对。');
      bindings[id] = { ...prior, local: { ...prior.local, stamp } };
    } else {
      const remote = current.get(id);
      check(remote, '无法核实任务 #' + id + ' 的最新状态，保留原计划。');
      bindings[id] = { local: localCopy(row), remote };
      const digest = job.plan.effortEvidence?.[id];
      if (digest) {
        const signature = allocated.has(row.uid) ? assignmentSignature(row, resources) : prior?.effort?.signature;
        bindings[id].effort = { digest, ...(signature && { signature }) };
      } else if (prior?.effort || reviews.has(id)) {
        // 缺权、历史不明或手改时不得把当前分配认领为合序生成的记录。
        bindings[id].effort = prior?.effort || { pending: true };
      }
      if (
        row.schema31 &&
        row.resourceAccount &&
        row.owner !== row.resourceAccount &&
        (prior?.local?.owner !== row.owner || prior?.local?.ownerOverride || reviews.has(id))
      )
        bindings[id].local.ownerOverride = true;
      const evidence = completedBy(remote);
      if (evidence) bindings[id].lastCompletion = { account: evidence, at: remote.finishedDate || '' };
      else if (prior?.lastCompletion) bindings[id].lastCompletion = prior.lastCompletion;
    }
  }
  // 终态或暂停期间，仅接收执行状态。将被暂缓的计划字段留到允许操作时再核对。
  for (const id of job.plan.suspendedParents || []) {
    if (job.base.bindings[id] && bindings[id])
      bindings[id].local.summary = job.base.bindings[id].local.summary;
  }
  const held = { name: 'name', start: 'estStarted', finish: 'deadline', estimate: 'estimate' };
  for (const { id, field } of job.plan.heldFields || []) {
    const prior = job.base.bindings[id],
      next = bindings[id];
    check(prior && next && Object.hasOwn(held, field), '暂缓字段的原始记录不完整，请重新核对。');
    next.local[field] = prior.local[field];
    const key = held[field];
    if (key) next.remote = { ...next.remote, [key]: prior.remote[key] };
    if (
      prior.schedule?.fields.includes(field) &&
      linked.get(id)?.[field] === prior.schedule.after[field] &&
      current.get(id)?.[key] === prior.remote[key] &&
      !['done', 'closed', 'cancel'].includes(current.get(id)?.status)
    ) {
      next.schedule ??= { fields: [], after: { ...prior.schedule.after } };
      next.schedule.fields.push(field);
    }
  }
  // 暂缓的后续日期单独携带。下一轮以未变更前的当地日期作为比较依据。
  for (const entry of job.plan.pendingDates || []) {
    const ref = bindings[entry.id];
    const prior = job.base.bindings[entry.id];
    check(ref && prior, '待发布日期的原始任务缺失。');
    ref.schedule = { fields: entry.fields, after: entry.after };
    for (const k of entry.fields) {
      ref.local[k] = prior.local[k];
      const remoteKey = k === 'start' ? 'estStarted' : 'deadline';
      ref.remote[remoteKey] = prior.remote[remoteKey];
    }
  }
  check(Object.keys(bindings).length > 0, '没有可以同步的绑定，未替换主计划。');
  return { stamp, bindings, mapping: job.mapping };
}

// 创建子项后禅道会重算已知父项。允许有子明细依据的汇总更新，不放宽其他任务的并发校验。
async function refreshParents(ctx, job, remote, parents, receipts, createdIds) {
  const grouped = new Map(), createdById = new Map(), byReceipt = index(receipts, 'id');
  for (const [uid, id] of createdIds) createdById.set(id, uid);
  for (const child of remote.values()) {
    const id = String(child.parent);
    if (!parents.has(id)) continue;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(child);
  }
  for (const id of parents) {
    const before = remote.get(id);
    check(before, '无法确认父任务 #' + id + ' 的原始记录。');
    const after = await task(ctx, id, before.execution);
    const children = grouped.get(id) || [];
    const included = children.filter(
      (t) => t.status !== 'cancel' && !['cancel', 'canceled', 'cancelled'].includes(t.closedReason)
    );
    const sum = (list, k) => list.reduce((a, t) => a + Number(t[k]), 0);
    const stable = fields(before, [
      'name',
      'assignedTo',
      'type',
      'execution',
      'pri',
      'status',
      'realStarted',
      'finishedDate',
      'finishedBy',
      'closedBy',
    ]);
    check(
      matches(after, stable) &&
        !validId(after.parent) &&
        children.length &&
        (after.isParent === '1' || after.parent === '-1'),
      '父任务 #' + id + ' 的身份或处理状态在提交期间发生变化，请重新核对。'
    );
    const okDates =
      [before.estStarted, ...children.map((t) => t.estStarted)].includes(after.estStarted) &&
      [before.deadline, ...children.map((t) => t.deadline)].includes(after.deadline);
    const eqSum = (items, k) => equal(k, after[k], sum(items, k));
    check(
      okDates &&
        eqSum(included, 'left') &&
        (eqSum(children, 'consumed') || eqSum(included, 'consumed')) &&
        (eqSum(children, 'estimate') || eqSum(included, 'estimate')),
      '父任务 #' + id + ' 的工时或排期与明细不符，请检查权限、未核实的子任务和已耗历史。'
    );
    if (typeof ctx.api.childrenOf === 'function') {
      const listed = await ctx.api.childrenOf(id);
      if (listed !== null)
        check(
          Array.isArray(listed) &&
            listed.every((c) => String(c.execution) === after.execution && String(c.parent) === id) &&
            hash(listed.map((c) => String(c.id)).sort()) === hash(children.map((t) => t.id).sort()),
          '父任务 #' + id + ' 出现未核实的子任务，请重新检查。'
        );
    }
    const uid = job.base.bindings[id]?.local.uid ?? createdById.get(id);
    check(uid, '父任务 #' + id + ' 缺少主计划原行。');
    remote.set(id, after);
    const receipt = byReceipt.get(id);
    if (receipt) receipt.remote = after;
    else receipts.push({ id, uid, kind: 'aggregate', remote: after });
  }
}

// 首发的离线预演与正式提交前使用同一清单。执行编号和最终父编号在站点返回后才有。
export function publicationShape(plan) {
  return plan.creates.map(({ uid, parentUid, group, body }) => ({
    uid,
    parentUid: parentUid || 0,
    group: !!group,
    ...fields(body, ['name', 'type', 'assignedTo', 'estimate', 'estStarted', 'deadline']),
  }));
}

async function execute(ctx, s, job, onProgress) {
  const { plan, source, refs, mapping, recover, current } = job;
  const rows = index(job.rows, 'uid'),
    remote = index(current, 'id'),
    receipts = [];
  const total = plan.creates.length + plan.pushes.length + 2;
  const report = (done, message) => {
    try {
      onProgress?.({ total, done, message });
    } catch {
      /* 客户端断开不影响已确认的批次。 */
    }
  };
  const guard = async (full = false) => {
    await ctx.check?.();
    checkRevision(s, source, full);
  };
  await guard(true);
  ensureWritable(s.file);
  await ctx.office.assertReady?.();
  await guard(true);
  report(0, '保存写入前的主计划副本');
  const { pending: run, backup } = startBatch(
    s,
    refs,
    source.bytes,
    mapping,
    job.imported,
    Array.from(remote.keys())
  );
  let created = 0,
    updated = 0;
  const target = targetPath(s);
  try {
    for (const op of recover.release) record(s, run, { ...op, phase: 'released' });
    for (const { op, id, remote: confirmed } of recover.links) {
      const after = await task(ctx, id, op.execution);
      check(submittedValues(remote.get(id), after), '上次返回的任务 #' + id + ' 已变化，请重新核对。');
      record(s, run, { ...op, id, remote: confirmed, phase: 'verified' });
    }
    if (plan.staffing?.added?.length) {
      report(0, '核实参与人员及项目团队');
      await guard(true);
      await applyTeam(ctx, plan.staffing);
      await guard(true);
    }
    const progress = async () => {
      report(created + updated, '已核实 ' + (created + updated) + ' / ' + (total - 2) + ' 条禅道写入');
      if ((created + updated) % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
    };
    for (const action of plan.pushes) {
      const { uid, id, body } = action;
      verifyBody(body, writeFields);
      const before = remote.get(id);
      check(
        before && rows.get(uid)?.id === id && !['closed', 'cancel', 'done', 'pause'].includes(before.status),
        '任务编号或状态不允许更新，请重新核对。'
      );
      const live = await task(ctx, id, before.execution);
      check(submittedValues(before, live), '预览后任务 #' + id + ' 已变化，请重新核对。');
      check(
        validId(live.pri) || live.pri === '0' || live.pri === 0,
        '未能核实任务 #' + id + ' 的优先级，请先核对禅道详情。'
      );
      const data = { ...body, pri: Number(live.pri) };
      if (live.realStarted) data.realStarted = live.realStarted;
      const expected = { ...fields(live, receiptFields), ...data };
      if (!Object.hasOwn(body, 'estimate')) Object.assign(expected, fields(live, ['left', 'progress']));
      const op = {
        batch: run.batch,
        kind: 'update',
        uid,
        id,
        name: live.name,
        execution: live.execution,
        body: expected,
        written: Object.keys(body),
        local: localIdentity(rows.get(uid)),
      };
      await guard();
      record(s, run, { ...op, phase: 'intent' });
      let response;
      try {
        response = await ctx.api.putTask(id, data);
      } catch (error) {
        if (refused(error)) record(s, run, { ...op, phase: 'rejected' });
        throw error;
      }
      if (!response?.ok) {
        if (response?.ok === false && !response.uncertain) record(s, run, { ...op, phase: 'rejected' });
        check(false, '禅道未确认更新任务 #' + id + '，请核对执行权限和字段。');
      }
      const after = await task(ctx, id, before.execution);
      check(matches(after, expected), '更新任务 #' + id + ' 后读回的值与预览不一致，请检查禅道当前值。');
      const receipt = { ...op, phase: 'verified', remote: after };
      record(s, run, receipt);
      remote.set(id, after);
      receipts.push(receipt);
      updated++;
      if (body.estimate !== undefined && Object.hasOwn(rows.get(uid), 'workPercent')) {
        const left = live.status === 'wait' && !Number(live.consumed) ? body.estimate : live.left;
        check(
          equal('left', after.left, left) && equal('consumed', after.consumed, live.consumed),
          '禅道已更新估算，但任务 #' +
            id +
            ' 的剩余或已耗与试算不同。请重新检查原生进度，已核实的更新不会重复发送。'
        );
      }
      await progress();
    }
    const createdIds = new Map(recover.links.map((link) => [link.op.uid, link.id]));
    const parents = new Set();
    const mapped = new Set(Object.values(mapping));
    const adjusted = index(plan.adjustments || [], 'uid');
    for (const action of plan.creates) {
      const { uid, group, parentUid } = action;
      const body = { ...action.body };
      const row = rows.get(uid);
      if (parentUid) {
        const parent = createdIds.get(parentUid) || rows.get(parentUid)?.id;
        check(
          validId(parent) && row?.parentUid === parentUid && (!body.parent || String(body.parent) === parent),
          '不能确认原父任务编号，不会创建独立任务。'
        );
        const p = remote.get(parent);
        check(
          p &&
            p.execution === String(body.executionID) &&
            ['wait', 'doing'].includes(p.status) &&
            !validId(p.parent),
          '父任务已不可写或不支持再拆分。'
        );
        if (!parents.has(parent)) {
          const now = await task(ctx, parent, p.execution);
          check(submittedValues(p, now), '父任务在预览后发生变化，请先核实后再拆分。');
        }
        body.parent = parent;
        parents.add(parent);
      } else check(!body.parent, '父任务信息没有通过层级核对。');
      verifyBody(body, [...writeFields, 'type', 'executionID', 'parent']);
      check(
        unbound(row, group) &&
          !job.base.bindings[row.id] &&
          validId(body.executionID) &&
          mapped.has(String(body.executionID)),
        '待创建行的绑定或执行无效。'
      );
      const op = {
        batch: run.batch,
        kind: 'create',
        ...(group && { group: true }),
        rowDefaults: fields(adjusted.get(uid)?.fields || {}, [
          'owner',
          'type',
          'estimate',
          'vendor',
          'vendorHours',
        ]),
        uid,
        key: randomUUID(),
        name: row.name,
        local: localIdentity(row),
        execution: String(body.executionID),
        body,
      };
      await guard();
      record(s, run, { ...op, phase: 'intent' });
      let response;
      try {
        response = await ctx.api.createTask(body);
      } catch (error) {
        if (refused(error)) record(s, run, { ...op, phase: 'rejected' });
        else if (validId(error.id) && !remote.has(String(error.id)))
          record(s, run, { ...op, id: String(error.id), phase: 'received' });
        throw error;
      }
      const id = String(response?.id);
      check(
        validId(id) && !remote.has(id) && !job.base.bindings[id],
        '禅道未返回新的唯一任务编号，请先核实本次创建结果。'
      );
      record(s, run, { ...op, id, phase: 'received' });
      const after = await task(ctx, id, op.execution);
      check(
        fitsRequest(after, body) &&
          after.status === 'wait' &&
          Number(after.consumed) === 0 &&
          equal('left', after.left, body.estimate),
        '新任务 #' + id + ' 读回字段与创建内容不符，请核实后再继续。'
      );
      const receipt = { ...op, id, phase: 'verified', remote: after };
      record(s, run, receipt);
      remote.set(id, after);
      receipts.push(receipt);
      createdIds.set(uid, id);
      created++;
      await progress();
    }
    await guard(true);
    if (parents.size || plan.pushes.some((p) => validId(remote.get(p.id)?.parent))) {
      for (const p of plan.pushes)
        if (validId(remote.get(p.id)?.parent)) parents.add(String(remote.get(p.id).parent));
      await refreshParents(ctx, job, remote, parents, receipts, createdIds);
    }
    report(total - 2, '将核实后的变更写入 Project 副本');
    const stamp = randomUUID();
    const changes = targetForPlan(job, stamp, receipts, recover.links, remote);
    const saved = await ctx.office.writePlan(backup, target, changes);
    check(readBytes(backup).sha === source.sha, '写入前的备份已改变，停止替换主计划。');
    const candidate = readBytes(target).sha;
    const result = await ctx.office.readPlan(target);
    check(
      hash(saved.rows.map(localCopy)) === hash(result.rows.map(localCopy)),
      '副本写入与读回结果不符，未替换主计划。'
    );
    const linked = verifyPlan(result, job.rows, changes, job.projection);
    report(total - 1, '核对主计划、绑定与禅道最新状态');
    const final = index(await currentTasks(ctx, mapping, job.base, []), 'id');
    const deferred = new Set(plan.deferredIds || []);
    for (const task of final.values()) {
      check(
        remote.has(task.id) || !linked.has(task.parent) || deferred.has(task.parent),
        '提交期间出现新的子任务，请重新核对完整的拆分情况。'
      );
    }
    for (const id of linked.keys()) {
      if (deferred.has(id)) continue;
      check(
        final.has(id) &&
          submittedValues(remote.get(id), final.get(id)) &&
          submittedValues(final.get(id), remote.get(id)),
        '提交期间禅道任务 #' + id + ' 发生变化。主计划仍保留原件，请重新核对。'
      );
    }
    await verifyEfforts(ctx, plan.effortEvidence);
    const next = baseline(job, linked, final, stamp, result.resources);
    const visible = withPeople(result.rows, next.bindings);
    const totals = {
      created,
      updated,
      pulled: plan.updates.length,
      added: plan.additions.length,
      recovered: recover.links.length,
    };
    const issues = plan.items.filter((i) => i.kind === 'issue' || i.kind === 'warning');
    next.receipt = {
      ...totals,
      batch: run.batch,
      projectSummary: publicSummary(result.projectSummary),
      delays: delaysFor(visible, ctx.today),
      pendingSchedule: (plan.pendingDates || []).length + (plan.suspendedCreates || []).length,
      decisions: plan.items.filter((i) => i.kind === 'record' || i.field === 'owner').map(decisionFields),
      rows: visible.map((row) =>
        fields(row, [...localKeys.filter((k) => k !== 'key' && k !== 'stamp'), ...peopleKeys, 'predecessors'])
      ),
      issues: issues.map((i) => fields(i, ['kind', 'uid', 'id', 'name', 'reason', 'field', 'execution'])),
    };
    await ctx.check?.('remote');
    await guard();
    const lastSync = finalize(s, run, target, next, candidate);
    report(total, '已完成主计划和线上记录核对');
    return {
      ok: true,
      ...totals,
      backup,
      rows: visible,
      projectSummary: publicSummary(result.projectSummary),
      decisions: next.receipt.decisions,
      delays: next.receipt.delays,
      pendingSchedule: next.receipt.pendingSchedule,
      stamp,
      lastSync,
      issues,
    };
  } catch (error) {
    let pending = true;
    try {
      const active = references(s).pending;
      if (!active) pending = false;
      else if (!active.ready && operations(s, active).length === 0) {
        closeBatch(s, active);
        pending = false;
      }
    } catch {
      /* 保留未决记录，下一次核对不能绕过它。 */
    }
    if (error && typeof error === 'object') error.partial = { created, updated, backup, pending };
    throw error;
  } finally {
    // 仅清理本次调用生成、未被提交的临时副本。原件、备份和事务凭证始终保留。
    try {
      if (fs.existsSync(target) && fs.lstatSync(target).isFile()) fs.unlinkSync(target);
    } catch {
      /* 用户仍可根据明确的备份位置进行恢复。 */
    }
  }
}

export async function commit(ctx, token, onProgress) {
  const s = scope(ctx);
  return locked(
    s,
    async () => {
      const previous = previews.get(s.id);
      check(
        previous &&
          previous.token === token &&
          previous.expires > Date.now() &&
          previous.file === s.file &&
          previous.owner === s.owner,
        '确认已过期或账号、文件已改变，请重新核对。'
      );
      previews.delete(s.id);
      const current = {
        ...ctx,
        mapping: ctx.mapping ?? previous.mapping,
        choices: ctx.choices ?? previous.choices,
      };
      const result = await analyze(current, s, previous);
      check(
        result.canApply && result.proof === previous.proof,
        '预览后禅道、执行范围、人员或处理选择已变化，请重新核对。'
      );
      return execute(current, s, result, onProgress);
    },
    true
  );
}
