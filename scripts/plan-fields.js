/**
 * Project 原始行和禅道标题之间的单向表示转换。跟进估算始终是内部人员的时间。
 * 外部单位无需账号。未提供的交付进展不能从内部报工比例推断。
 */
import { ownerDirectory } from './owner-review.js';
import { digest } from './transaction-store.js';

const safe = (s) => typeof s === 'string' && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(s);
const key = (v) => String(v || '').trim();
const prefix = (vendor) => '【外部跟进】' + vendor + ' · ';
export const siteKey = (url) => digest(String(url).trim().replace(/\/+$/, ''));
export const accountList = (users) =>
  users
    .map(({ account, realname }) => ({ account, realname: realname || '' }))
    .sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : 0));
export const siteTitle = (row, name = row.name) => (row.vendor ? prefix(row.vendor) + name : name);
export function planTitle(row, name) {
  if (!row.vendor || typeof name !== 'string') return name;
  const started = prefix(row.vendor);
  return name.startsWith(started) ? name.slice(started.length) : name;
}

export function deliveryValue(task, value, previous) {
  const canceled = ['cancel', 'canceled', 'cancelled'].includes(task.closedReason);
  if (
    task.finishedDate &&
    task.finishedBy &&
    task.ownerEvidence !== 'uncertain' &&
    !canceled &&
    task.left != null &&
    task.left !== '' &&
    Number(task.left) === 0 &&
    (task.status === 'done' ||
      (task.status === 'closed' && (!task.closedReason || task.closedReason === 'done')))
  )
    return 100;
  if (
    value === 100 &&
    (canceled ||
      task.status === 'cancel' ||
      (['done', 'closed'].includes(previous?.status) && !['done', 'closed'].includes(task.status)))
  )
    return null;
  return value ?? null;
}
export function supplierHours(row) {
  // 外部计划只用日历工作量折算，延期后不悄悄改写已定估算。
  const v = Number(row.vendorHours);
  if (v > 0) return v;
  const hours = Number(row.durationHours);
  return Number.isFinite(hours) && hours > 0 ? Math.round(hours * 100) / 100 : 0;
}
export function isTaskGroup(row, enabled) {
  return !!(
    enabled &&
    row.summary &&
    !row.milestone &&
    row.type !== '管理' &&
    (row.id || row.vendor || (row.type && (row.owner || row.estimate > 0)))
  );
}
export function accountResolver(users) {
  const lookup = ownerDirectory(users);
  const aliases = new Map();
  for (const u of users) {
    if (u.realname && u.account) {
      aliases.set(u.realname + ' (' + u.account + ')', u.account);
      aliases.set(u.realname + '（' + u.account + '）', u.account);
    }
  }
  return (v) => {
    try {
      return lookup(v);
    } catch (e) {
      const alias = aliases.get(key(v));
      if (alias) return lookup(alias);
      throw e;
    }
  };
}
export function resourceDisplay({ account, realname }) {
  const name = key(realname)
    .replaceAll(',', '，')
    .replaceAll(';', '；')
    .replaceAll('[', '【')
    .replaceAll(']', '】');
  return name && name !== account && name.length + account.length + 3 <= 255
    ? name + ' (' + account + ')'
    : account;
}
function addIssue(plan, row, reason) {
  plan.items.push({
    kind: 'issue',
    uid: row.uid,
    id: row.id || undefined,
    name: row.name || '资源检查',
    reason,
  });
  plan.blocked = true;
}
// 补充字段按 UID 合并。数组保持原顺序，临时索引随本轮清单释放，不进入提交指纹。
const adjustmentIndex = new WeakMap();
export function fieldEdits(plan, uid, fields) {
  if (!Object.keys(fields).length) return;
  const edits = (plan.adjustments ??= []);
  let byUid = adjustmentIndex.get(edits);
  if (!byUid) {
    byUid = new Map(edits.map(e => [e.uid, e]));
    adjustmentIndex.set(edits, byUid);
  }
  const edit = byUid.get(uid);
  if (edit) Object.assign(edit.fields, fields);
  else {
    const next = { uid, fields: { ...fields } };
    edits.push(next);
    byUid.set(uid, next);
  }
}

// 仅操作本轮工作副本。已有同事的资源不能因重名被替换。
export function configureRows({ rows, base, users, manager, enabled }) {
  const byId = new Map(),
    errors = new Map(),
    sums = new Map();
  const resolve = accountResolver(users);
  for (const row of rows) {
    byId.set(row.uid, row);
    const parent = byId.get(row.parentUid);
    if (!row.schema31 && !enabled) continue;
    if (row.milestone || row.type === '管理') continue;
    const author = base.bindings[row.id]?.local;
    if (row.schema31) {
      const v = key(row.vendor);
      if (v && (!safe(v) || v.length > 80 || v.includes('【外部跟进】')))
        errors.set(row.uid, '请填写有效的承接单位名称，最长 80 个字符。');
      if (row.id && key(author?.vendor) !== v && author && (author.vendor || v)) {
        errors.set(row.uid, '已发布任务的承接单位发生变化，请核实原任务归属。不得用既有编号替换另一项工作。');
      }
      if (v || (parent?.vendor && !row.id)) row.vendor = v || parent.vendor;
      if (row.vendor) {
        if (
          row.vendorProgress != null &&
          (!Number.isFinite(row.vendorProgress) || row.vendorProgress < 0 || row.vendorProgress > 100)
        )
          errors.set(row.uid, '交付进度应为 0 至 100，未知时请留空。');
        if (row.vendorHours != null && (!Number.isFinite(row.vendorHours) || row.vendorHours < 0))
          errors.set(row.uid, '外部估算应为非负小时数。');
      }
    }
    if (row.summary) continue;
    if (row.schema31 && row.resourceAccount) {
      // 引用的资源明确变过而手工文本没变时，采用本轮明确的资源选择。
      const assigned = row.resourceAccount;
      if (author && assigned === author.resourceAccount && row.owner === author.owner) continue;
      let person = row.owner;
      try {
        person = resolve(row.owner);
      } catch {
        /* 后续统一报错 */
      }
      let prior = author?.owner;
      try {
        if (prior) prior = resolve(prior);
      } catch {
        /* 离职账号不按姓名猜测 */
      }
      if (!row.owner || (assigned !== author?.resourceAccount && person === prior)) row.owner = assigned;
      else if (person !== assigned && (!author || assigned !== author.resourceAccount)) {
        errors.set(row.uid, '计划负责人和原生资源指向不同账号，请把这两处对齐后重试。');
      }
    }
  }
  for (const row of rows.slice().reverse()) {
    if (row.milestone || row.type === '管理') continue;
    if (isTaskGroup(row, enabled || row.schema31) && !row.id) {
      if (!row.owner && manager) row.owner = manager;
      if (!row.type) row.type = '其他';
      if (!Number(row.estimate)) row.estimate = Math.round((sums.get(row.uid) || 0) * 100) / 100;
    }
    if (row.parentUid)
      sums.set(
        row.parentUid,
        (sums.get(row.parentUid) || 0) + (row.summary ? sums.get(row.uid) || 0 : Number(row.estimate) || 0)
      );
  }
  return { errors };
}

/** 新模板把能确定的负责人关联到原生资源。多人或已有历史只保留并说明。 */
export function attachResources(ctx, original, rows, current, base, plan, resources) {
  if (!rows.some((r) => r.schema31)) return;
  const userList = accountList(ctx.users || []),
    resolve = accountResolver(userList);
  const directory = { users: userList, siteKey: siteKey(ctx.site) };
  const linked = new Map(resources?.filter((r) => r.managed).map((r) => [r.account, r]));
  const originals = new Map(original.map((r) => [r.uid, r])),
    taskById = new Map(current.map((t) => [t.id, t]));
  const creates = new Map(plan.creates.map((c) => [c.uid, c]));
  const updates = new Map(plan.updates.map((u) => [u.uid, u.fields]));
  const ignored = new Set(plan.deferredIds);
  const reviewed = new Set(plan.effortReviews?.map(r => r.id));
  const parentsReceivingChildren = new Set(plan.additions.map(a => a.parentId));
  const childrenWithBudget = new Set(rows.filter(c => c.vendorHours > 0).map(c => c.parentUid));
  const diff = userList.filter((u) => linked.get(u.account)?.name !== resourceDisplay(u));
  const users = new Set(userList.map((u) => u.account));
  const unlisted = new Set();
  for (const r of resources || []) {
    if (!r.managed) continue;
    if (r.siteKey && r.siteKey !== directory.siteKey) {
      addIssue(plan, {}, '主计划中的人员目录来自另一禅道站点，请登录原站点。');
      return;
    }
    if (!users.has(r.account)) unlisted.add(r.account);
  }
  let needDirectory = false;
  const warn = (row, reason) =>
    plan.items.push({
      kind: 'warning',
      uid: row.uid,
      id: row.id,
      name: row.name,
      field: 'resources',
      reason,
    });
  for (const row of rows) {
    if (
      !row.schema31 ||
      row.milestone ||
      row.type === '管理' ||
      ignored.has(row.id) ||
      (!row.id && !creates.has(row.uid))
    )
      continue;
    const raw = originals.get(row.uid),
      update = updates.get(row.uid) || {},
      prior = base.bindings[row.id]?.local;
    const adjust = {};
    const remote = taskById.get(row.id);
    if (row.vendor) {
      if (raw.vendor !== row.vendor) adjust.vendor = row.vendor;
      const planned = supplierHours(row);
      const parent = originals.get(row.parentUid);
      const parentEstimate =
        parent?.vendor === row.vendor && (parent.vendorHours > 0 || supplierHours(parent) > 0);
      if (!row.summary && planned > 0 && !raw.vendorHours && !prior && !parentEstimate)
        adjust.vendorHours = planned;
      if (
        row.summary &&
        !row.id &&
        !raw.vendorHours &&
        planned > 0 &&
        !childrenWithBudget.has(row.uid)
      )
        adjust.vendorHours = planned;
      if (remote) {
        const progress = deliveryValue(remote, row.vendorProgress, base.bindings[row.id]?.remote);
        if (
          remote.finishedDate &&
          ['closed', 'done'].includes(remote.status) &&
          (!remote.finishedBy || remote.ownerEvidence === 'uncertain') &&
          !row.summary
        )
          warn(row, '禅道完成证据不明确，未自动修改供应商交付进度。请核实交付结果。');
        if (progress !== (row.vendorProgress ?? null)) adjust.vendorProgress = progress;
      }
    }
    if (row.summary) {
      if (!row.id || (prior && !prior.summary)) {
        if (raw.owner !== row.owner) adjust.owner = row.owner;
        if (raw.type !== row.type) adjust.type = row.type;
        if (raw.estimate !== row.estimate) adjust.estimate = row.estimate;
        if (row.nativeAssignments && row.nativeResources?.some((r) => r.work > 0 || r.units > 0)) {
          if (row.nativeAssignments !== 1 || row.nativeResources.some((r) => r.actual > 0)) {
            addIssue(plan, row, '父行含多资源或已报工分配，请核实历史归属后再拆分。');
          } else adjust.releaseSummary = true;
        }
      }
      fieldEdits(plan, row.uid, adjust);
      continue;
    }
    if (parentsReceivingChildren.has(row.id)) continue;
    const who = update.owner ?? row.owner;
    let account;
    const sameOwner =
      prior && who === prior.owner && raw.resourceAccount === prior.resourceAccount && !('owner' in update);
    // 上次已经核实的资源以账号为准。同名者新入职不会取得原同事的任务和报工。
    const preserve = sameOwner && prior.resourceAccount;
    try {
      account = preserve || resolve(who);
      if (!users.has(account)) throw new Error('原账号不在目录');
    } catch {
      if (!prior || who !== prior.owner) addIssue(plan, row, '未核实负责人，不能自动分配，请核对人员目录。');
      else warn(row, '原负责人已不在可见人员目录中。保留历史分配，若需改派请选在职人员。');
      fieldEdits(plan, row.uid, adjust);
      continue;
    }
    if (!prior && !('owner' in update) && (raw.ownerText === '' || raw.owner !== account))
      adjust.owner = account;
    else if (raw.owner !== row.owner && !('owner' in update)) adjust.owner = account;
    const existing = row.resourceAccount,
      people = row.nativeAssignments || 0;
    const changed = existing !== account;
    const activeWork = Number(row.actual) > 0 || row.actualStart || row.actualFinish;
    // 接力任务的分配由报工证据单独决定，不能再按计划负责人替换原资源。
    if (reviewed.has(row.id)) {
      if (update.native?.allocations || update.resourceAccount) needDirectory = true;
    } else if (changed && !(sameOwner && !prior.resourceAccount)) {
      if (people > 1 || (people && !existing)) {
        warn(row, '已有手工或多人资源分配，保留人员和投入比例；计划负责人只用于本次禅道指派。');
      } else if (activeWork && existing) {
        warn(row, '已发生实际工时，保留原资源的投入历史，不能把既有报工自动转给新负责人。');
      } else if (!activeWork && !row.nativeRisk) {
        adjust.resourceAccount = account;
        needDirectory = true;
      }
    }
    if (row.overallocated) warn(row, '存在资源过度分配，请在 Project 的资源使用状况中核对可用时间。');
    fieldEdits(plan, row.uid, adjust);
  }
  for (const added of plan.additions) {
    if (!added.schema31 || !added.owner || added.summary) continue;
    const resourceAccount = added.owner;
    if (users.has(resourceAccount)) {
      added.resourceAccount = resourceAccount;
      needDirectory = true;
    }
  }
  if (
    needDirectory ||
    (Array.isArray(resources) &&
      diff.length &&
      !plan.deferredIds.length &&
      (Object.keys(base.bindings).length || plan.creates.length))
  ) {
    plan.directory = directory;
    if (diff.length && Array.isArray(resources)) {
      plan.directoryChanges = diff.length;
      plan.items.push({
        kind: 'record',
        field: 'resources',
        name: '更新 Project 资源表',
        reason: '准备补充或更新 ' + diff.length + ' 个内部资源，既有个人日历与最大投入保持不变。',
      });
    }
  }
  if (unlisted.size)
    plan.items.push({
      kind: 'warning',
      field: 'resources',
      name: '保留已有人员历史',
      reason: unlisted.size + ' 个历史人员不在本次目录内，未删除资源或修改历史报工。',
    });
}
