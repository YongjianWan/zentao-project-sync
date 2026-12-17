// 合序 3.0。预览只读，确认时重新验证同一份主计划、范围、上次结果和当前禅道快照。
// 从不重放已发出的新建动作。崩溃后优先依据收到的 ID 核实，未知 ID 需要用户明确确认。
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { evaluate, executionFields } from './rules.js';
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

const previews = new Map();
const lifetime = 30 * 60 * 1000;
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
];
const localCopy = (row) => fields(row, localKeys);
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
  if (row.parent != null) result.parent = String(row.parent);
  if (row.isParent != null) result.isParent = String(row.isParent);
  return result;
}
async function task(ctx, id, execution) {
  await ctx.check?.();
  const row = remoteRow(await ctx.api.getTask(id), execution);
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
      result.push(remote);
    }
  }
  return result.sort(byId);
}
function confirmCode(kind, ...details) {
  return 'tx.' + kind + '.' + hash(details).slice(0, 24);
}
const choice = (ctx, code) => Object.hasOwn(ctx.choices || {}, code) && ctx.choices[code] === 'accept';
const localIdentity = (row) =>
  fields(row, ['uid', 'parentUid', 'name', 'type', 'owner', 'estimate', 'start', 'finish']);
const unbound = (row) => row && !row.id && !row.key && !row.stamp && !row.summary && !row.milestone;
function fitsRequest(row, body) {
  return (
    row &&
    row.execution === String(body.executionID) &&
    ['0', '-1'].includes(row.parent) &&
    row.type === body.type &&
    matches(row, fields(body, writeFields))
  );
}
function possibleReceipt(row, op) {
  if (row.execution !== op.execution || row.type !== op.body.type || !['0', '-1'].includes(row.parent))
    return false;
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
    if (!unbound(row) || !matches(row, op.local)) {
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
    const remote = op.remote || { ...live, ...fields(op.body, writeFields) };
    if (!base.stamp) base.stamp = run.id;
    const identity = { id, key: op.key, stamp: base.stamp };
    const initial = { ...identity, ...executionFields(remote) };
    Object.assign(row, initial);
    base.bindings[id] = { local: localCopy(row), remote };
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
    check(!pending || pending.imported?.stamp === imported.stamp, '本机有未完成的提交，请先恢复，再接收交接。');
    check(!head || head.stamp === imported.stamp, '交接记录不是本机的最新批次，请使用最新交接件。');
    check(imported.sha === source.sha || pending?.source === source.sha, '主计划已被修改，请使用原交接文件。');
    if (head) check(hash(head.bindings) === hash(imported.bindings), '交接关系与本机最新版本不一致。');
  } else {
    check(!head || head.owner === s.owner, '该项目由另一账号维护，请取得最新主计划及交接记录后接管。');
    const known = pending || head;
    check(
      !known || sameFile(known.file, s.file) || !fs.existsSync(known.file),
      '该项目已经登记一份主计划，请使用原文件，勿让副本覆盖当前版本。'
    );
  }
  const origin = imported || head;
  const base = origin ? copy({ stamp: origin.stamp, bindings: origin.bindings }) : { stamp: '', bindings: {} };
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
      reason: '已验证 ' + bindings.length + ' 条绑定。确认在此账号下继续维护，交接后请停用原电脑上的工作副本。',
    });
    result.blocked = true;
  } else
    result.items.unshift({
      kind: 'pull',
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
async function analyze(ctx, s, previous) {
  await ctx.check?.('remote');
  const source = readBytes(s.file);
  if (previous)
    check(
      previous.sha === source.sha && previous.version === source.version,
      '预览后主计划被修改或替换，请重新核对。'
    );
  const refs = reconcile(s, references(s), source.sha);
  const { imported, base } = authenticateBase(s, refs, ctx, source);
  const { rows } = previous || (await ctx.office.readPlan(s.file));
  check(Array.isArray(rows) && rows.length, '计划中没有任务，请先在 Project 中编制项目计划。', 400);
  check(fileVersion(s.file) === source.version, '读取期间计划被修改，请重新核对。');
  const mapping = resolveMapping(rows, ctx, refs.pending?.mapping || imported?.mapping || refs.head?.mapping);
  const ops = operations(s, refs.pending);
  const current = await currentTasks(ctx, mapping, base, ops);
  const working = copy(rows);
  const recover = recovery(ctx, refs.pending, ops, working, base, current);
  const plan = evaluate({
    rows: working,
    base,
    current,
    executions: ctx.executions,
    users: ctx.users || [],
    mapping,
    choices: ctx.choices || {},
  });
  if (recover.items.length) {
    const identities = new Set(recover.items.map((i) => i.id).filter(Boolean));
    const localPending = new Set(recover.items.map((i) => i.uid));
    plan.items = [
      ...recover.items,
      ...plan.items.filter((item) => {
        if (item.kind === 'same' && identities.has(item.id)) return false;
        if (recover.blocked && item.kind === 'issue' && (identities.has(item.id) || localPending.has(item.uid)))
          return false;
        return true;
      }),
    ];
  }
  if (recover.blocked) plan.blocked = true;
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
  const counts = summary(plan, recover);
  const effective = !!(
    counts.create ||
    counts.push ||
    counts.pull ||
    counts.split ||
    counts.acknowledged ||
    counts.recover ||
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
  ]);
  return { rows, refs, imported, base, current, source, mapping, plan, recover, proof, canApply, counts };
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
    const token = canApply ? randomUUID() : null;
    if (token) {
      if (previews.size > 40) previews.delete(previews.keys().next().value);
      previews.set(s.id, {
        token,
        proof,
        expires: Date.now() + lifetime,
        rows: copy(rows),
        sha: source.sha,
        version: source.version,
        file: s.file,
        owner: s.owner,
        mapping,
        choices: copy(ctx.choices || {}),
      });
    }
    return {
      token,
      canApply,
      blocked: !!plan.blocked,
      items: plan.items,
      counts,
      rows: copy(rows),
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
function targetForPlan(plan, stamp, receipts, restored) {
  const updates = new Map();
  const update = (uid, fields) => {
    const row = updates.get(uid) || { uid, fields: {} };
    Object.assign(row.fields, fields);
    updates.set(uid, row);
  };
  for (const { local } of Object.values(plan.base.bindings)) update(local.uid, { stamp });
  for (const link of restored) update(link.op.uid, { ...link.fields, stamp });
  for (const u of plan.plan.updates) update(u.uid, u.fields);
  for (const receipt of receipts) {
    const identity = receipt.kind === 'create' ? { id: receipt.id, key: receipt.key } : {};
    update(receipt.uid, { ...identity, ...executionFields(receipt.remote), stamp });
  }
  const additions = plan.plan.additions.map((row) => ({ ...row, key: randomUUID(), stamp }));
  return { updates: Array.from(updates.values()), additions };
}
// 复核目标文件的行身份、层级、更新字段及不应改变的内容。汇总日期由 Project 计算，
// 不将其当作用户改动回推。所有自定义工时列（包括父任务的原始承诺）仍须逐项相符。
function verifyPlan(result, before, changes) {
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

function baseline(job, linked, current, stamp) {
  const bindings = {},
    deferred = new Set(job.plan.deferredIds || []);
  for (const [id, row] of linked) {
    const prior = job.base.bindings[id];
    if (deferred.has(id)) {
      check(prior, '被跳过的任务缺少原记录，请重新核对。');
      bindings[id] = { remote: prior.remote, local: { ...prior.local, stamp } };
    } else {
      const remote = current.get(id);
      check(remote, '无法核实任务 #' + id + ' 的最新状态，保留原计划。');
      bindings[id] = { local: localCopy(row), remote };
    }
  }
  // 终态或暂停期间，仅接收执行状态。将被暂缓的计划字段留到允许操作时再核对。
  const held = { name: 'name', start: 'estStarted', finish: 'deadline', estimate: 'estimate', owner: null };
  for (const { id, field } of job.plan.heldFields || []) {
    const prior = job.base.bindings[id],
      next = bindings[id];
    check(prior && next && Object.hasOwn(held, field), '暂缓字段的原始记录不完整，请重新核对。');
    next.local[field] = prior.local[field];
    const key = held[field];
    if (key) next.remote = { ...next.remote, [key]: prior.remote[key] };
  }
  check(Object.keys(bindings).length > 0, '没有可以同步的绑定，未替换主计划。');
  return { stamp, bindings, mapping: job.mapping };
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
      await progress();
    }
    for (const { uid, body } of plan.creates) {
      const row = rows.get(uid);
      verifyBody(body, [...writeFields, 'type', 'executionID']);
      check(
        unbound(row) &&
          !job.base.bindings[row.id] &&
          validId(body.executionID) &&
          Object.values(mapping).includes(String(body.executionID)),
        '待创建行的绑定或执行无效。'
      );
      const op = {
        batch: run.batch,
        kind: 'create',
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
      created++;
      await progress();
    }
    await guard(true);
    report(total - 2, '将核实后的变更写入 Project 副本');
    const stamp = randomUUID();
    const changes = targetForPlan(job, stamp, receipts, recover.links);
    const saved = await ctx.office.writePlan(backup, target, changes);
    check(readBytes(backup).sha === source.sha, '写入前的备份已改变，停止替换主计划。');
    const candidate = readBytes(target).sha;
    const result = await ctx.office.readPlan(target);
    check(
      hash(saved.rows.map(localCopy)) === hash(result.rows.map(localCopy)),
      '副本写入与读回结果不符，未替换主计划。'
    );
    const linked = verifyPlan(result, job.rows, changes);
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
    const next = baseline(job, linked, final, stamp);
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
      rows: result.rows.map((row) =>
        fields(
          row,
          localKeys.filter((k) => k !== 'key' && k !== 'stamp')
        )
      ),
      issues: issues.map((i) => fields(i, ['kind', 'uid', 'id', 'name', 'reason', 'field', 'execution'])),
    };
    await ctx.check?.('remote');
    await guard(true);
    check(readBytes(target).sha === candidate, '待提交的副本发生变化，请重新核对。');
    const lastSync = finalize(s, run, target, next);
    report(total, '已完成主计划和线上记录核对');
    return {
      ok: true,
      ...totals,
      backup,
      rows: result.rows,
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
