/**
 * 合序 3.0 的只读预演。纯函数只接收本轮的完整快照，不接触站点、文件或登录态。
 * 所有动作都从已校验的计划或可信父子链得出。前端只提交取舍，不提交写入载荷。
 */
import { createHash } from 'node:crypto';
import { ownerReview, initialChildOwner } from './owner-review.js';
import { inspectProgress, nativeRow, closeTime } from './native-progress.js';
import { needsEfforts, reviewEfforts } from './effort-allocation.js';
import {
  accountResolver,
  attachResources,
  configureRows,
  isTaskGroup,
  planTitle,
  siteTitle,
  deliveryValue,
} from './plan-fields.js';

const types = new Map([
  ['开发', 'devel'],
  ['测试', 'test'],
  ['设计', 'design'],
  ['研究', 'study'],
  ['讨论', 'discuss'],
  ['界面', 'ui'],
  ['事务', 'affair'],
  ['其他', 'misc'],
  ['需求', 'request'],
]);
const chinese = new Map(Array.from(types, ([label, code]) => [code, label]));
const states = new Map([
  ['wait', '待开始'],
  ['doing', '进行中'],
  ['pause', '已暂停'],
  ['done', '已完成'],
  ['cancel', '已取消'],
  ['closed', '已关闭'],
]);
const titles = {
  name: '任务名称',
  start: '计划开始日期',
  finish: '计划完成日期',
  estimate: '预计工时',
  owner: '计划责任人',
  native: 'Project 原生进度',
  finishedBy: '实际完成人',
  status: '执行状态',
  assignee: '当前处理人',
  consumed: '已耗工时',
  left: '剩余工时',
  progress: '执行进度',
  realStarted: '实际开始',
  finishedDate: '实际完成',
};
const planFields = { name: 'name', start: 'estStarted', finish: 'deadline', estimate: 'estimate' };
const text = (value) => typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value);
const has = (obj, key) => Object.hasOwn(obj, key);
const record = (obj) => obj !== null && typeof obj === 'object' && !Array.isArray(obj);
const numeric = (value) =>
  ['string', 'number'].includes(typeof value) &&
  /^\d+(?:\.\d+)?$/.test(String(value)) &&
  Number.isSafeInteger(Math.round(Number(value) * 10000));
const positiveId = (value) =>
  ['string', 'number'].includes(typeof value) &&
  /^[1-9]\d*$/.test(String(value)) &&
  Number.isSafeInteger(Number(value));
const idOf = (r) => String(r.id ?? '');
const equals = (a, b) =>
  typeof a === 'number' || typeof b === 'number'
    ? numeric(a) && numeric(b) && Math.abs(Number(a) - Number(b)) < 0.00005
    : a === b;
const typeOf = (value) =>
  types.get(value) ?? (text(value) && /^[a-zA-Z][a-zA-Z_0-9-]{0,39}$/.test(value) ? value : '');
const terminal = (value) => ['closed', 'cancel', 'done'].includes(value);
const onHold = (value) => terminal(value) || value === 'pause';
const writable = (execution) => ['wait', 'doing'].includes(execution.status);
const validName = (value) =>
  text(value) && !!value.trim() && value.length <= 255 && !/[\u202a-\u202e\u2066-\u2069]/.test(value);
const isLocal = (row) => row.milestone || row.summary || row.type === '管理';
const nameKey = (execution, name) => execution + ':' + String(name).normalize('NFKC').trim().toLowerCase();
const day = (value) => {
  if (!text(value) || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
};
const instant = (value) =>
  value === '' ||
  (text(value) &&
    day(value.slice(0, 10)) &&
    (value.length === 10 || /^ (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value.slice(10))));
const fingerprint = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 20);

class RuleError extends Error {}
function check(ok, reason) {
  if (!ok) throw new RuleError(reason);
}
function parentOf(task) {
  if (task.parent === '0' || task.parent === 0 || task.parent === '-1' || task.parent === -1) return '';
  check(positiveId(task.parent), '禅道没有返回有效父任务编号，请核对任务详情。');
  return String(task.parent);
}
function validDates(start, finish, execution) {
  check(day(start) && day(finish), '请补齐有效的计划开始和完成日期。');
  check(start <= finish, '合并后开始晚于完成，请核对两端日期。');
  check(
    !execution.begin || start >= execution.begin,
    '开始日期早于执行开始日 ' + execution.begin + '，请检查阶段或日期。'
  );
  check(
    !execution.end || execution.end === '长期' || finish <= execution.end,
    '完成日期晚于执行结束日 ' + execution.end + '，请检查阶段或日期。'
  );
}
function verifyEstimate(value) {
  check(numeric(value) && Number(value) > 0, '请在预计工时列填写大于零的小时数。');
}

/** 执行数据一律回到专用列，绝不以当前处理人顶替计划责任人。 */
export function executionFields(task) {
  check(record(task), '缺少禅道任务详情，请核对本次响应。');
  const status = states.get(task.status);
  check(status, '未识别禅道任务状态，请核对工作流。');
  check(numeric(task.consumed) && numeric(task.left), '禅道缺少有效的已耗或剩余工时，请核对任务详情。');
  const consumed = Number(task.consumed),
    left = Number(task.left);
  let progress = typeof task.progress === 'string' ? task.progress.replace(/%$/, '') : task.progress;
  if (progress == null || progress === '') {
    const total = consumed + left;
    progress =
      !left &&
      (task.status === 'done' ||
        (task.status === 'closed' &&
          task.finishedDate &&
          !['cancel', 'canceled', 'cancelled'].includes(task.closedReason)))
        ? 100
        : total
          ? Math.min(left > 0 ? 99 : 100, Math.round((consumed * 100) / total))
          : 0;
  }
  check(numeric(progress) && Number(progress) <= 100, '禅道进度超出 0 到 100，请核对任务详情。');
  const realStarted = task.realStarted ?? '',
    finishedDate = task.finishedDate ?? '';
  check(
    instant(realStarted) &&
      instant(finishedDate) &&
      (!realStarted || !finishedDate || finishedDate >= realStarted),
    '禅道实际起止日期异常，请核对执行记录。'
  );
  const assignee = task.assignedTo === 'closed' ? '' : task.assignedTo;
  check(text(assignee) && assignee.length <= 255, '禅道处理人不可识别，请核对任务详情。');
  return { status, assignee, consumed, left, progress: Number(progress), realStarted, finishedDate };
}

function directory(users) {
  const accounts = new Set(),
    names = new Map();
  for (const user of users) {
    if (!record(user)) continue;
    const { account, realname } = user;
    if (!text(account) || !account.trim() || account === 'closed' || account !== account.trim()) continue;
    accounts.add(account);
    if (!text(realname) || !realname.trim()) continue;
    const name = realname.trim();
    names.set(name, names.has(name) && names.get(name) !== account ? null : account);
  }
  return (owner) => {
    check(text(owner) && !!owner.trim(), '请填写一位计划责任人的禅道账号或姓名。');
    const input = owner.trim();
    if (accounts.has(input)) return input;
    const match = names.get(input);
    check(match !== null, '责任人姓名有重名，请改填准确的禅道账号。');
    check(match, '没有找到计划责任人，请改填一位有效的禅道账号。');
    return match;
  };
}

function item(kind, source, reason, extra = {}) {
  const result = { kind, name: source.name || '未命名任务', reason, ...extra };
  if (source.uid) result.uid = source.uid;
  if (idOf(source)) result.id = idOf(source);
  if (source.execution) result.execution = String(source.execution);
  return result;
}
function empty() {
  return {
    items: [],
    creates: [],
    pushes: [],
    updates: [],
    additions: [],
    blocked: false,
    deferredIds: [],
    acknowledged: [],
    heldFields: [],
  };
}

/** 编号或结构损坏时本批不能安全识别任务，须先恢复。普通业务缺项由单行处理。 */
function index({ rows, base, current, executions, mapping }) {
  const stages = new Map(),
    root = new Map(),
    local = new Map(),
    linked = new Map(),
    order = [];
  const remote = new Map(),
    children = new Map(),
    keys = new Set();
  for (const stage of executions) {
    check(record(stage) && positiveId(stage.id), '可见执行格式异常，请刷新项目。');
    const id = idOf(stage);
    check(positiveId(id) && !stages.has(id), '可见执行编号异常或重复，请刷新项目。');
    check(
      (!stage.begin || day(stage.begin)) &&
        (!stage.end || stage.end === '长期' || day(stage.end)) &&
        (!stage.begin || !stage.end || stage.begin <= stage.end),
      '执行日期异常，请核对禅道。'
    );
    stages.set(id, stage);
  }
  for (const row of rows) {
    check(
      record(row) && (row.id == null || row.id === '' || positiveId(row.id)),
      '任务或编号格式异常，请恢复正确版本。'
    );
    const { uid } = row,
      id = idOf(row),
      level = row.level ?? 1,
      parent = row.parentUid ?? 0;
    check(
      Number.isSafeInteger(uid) && uid > 0 && !local.has(uid),
      'Project 任务 UID 缺失或重复，请恢复正确版本。'
    );
    check(
      Number.isSafeInteger(level) &&
        level > 0 &&
        level <= 128 &&
        (level === 1 ? parent === 0 : !!parent && order[level - 2] === parent && local.get(parent)?.summary),
      'Project 任务层级异常，请检查「' + row.name + '」的上级任务。'
    );
    order.length = level;
    order[level - 1] = uid;
    local.set(uid, row);
    root.set(uid, order[0]);
    if (!id && !row.key && !row.stamp) continue;
    check(
      positiveId(id) && !linked.has(id) && text(row.key) && row.key.trim() && !keys.has(row.key),
      '「' + row.name + '」的系统标识缺失或重复，请勿复制已绑定任务的编号。'
    );
    const ref = base.bindings[id];
    check(
      ref?.local &&
        ref.remote &&
        ref.local.uid === uid &&
        idOf(ref.remote) === id &&
        idOf(ref.local) === id &&
        ref.local.key === row.key,
      '任务 #' + id + ' 与同步记录不匹配，请恢复原任务编号、主计划及其交接记录。'
    );
    check(
      text(base.stamp) && base.stamp.trim() && row.stamp === base.stamp && ref.local.stamp === base.stamp,
      '任务 #' + id + ' 来自其他同步版本，请使用上次同步成功的主计划。'
    );
    linked.set(id, row);
    keys.add(row.key);
  }
  for (const id of Object.keys(base.bindings)) {
    check(linked.has(id), '主计划缺少已发布的任务 #' + id + '。请撤销删除或从备份恢复，禅道任务保持不变。');
  }
  for (const task of current) {
    check(
      record(task) && positiveId(task.id) && positiveId(task.execution),
      '禅道任务或执行编号异常，请刷新完整列表。'
    );
    const id = idOf(task);
    check(positiveId(id) && !remote.has(id), '禅道任务编号异常或重复，请刷新完整列表。');
    remote.set(id, task);
    if (positiveId(task.parent)) {
      const parent = String(task.parent);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(task);
    }
  }
  const destination = (row) => {
    const top = root.get(row.uid);
    const id = has(mapping, top) ? mapping[top] : stages.size === 1 ? stages.keys().next().value : '';
    return positiveId(id) ? String(id) : '';
  };
  // 部分成功时也不能将新增行发到曾经被错误切换的阶段，已有任务限定了该阶段的执行。
  const mixed = new Map(),
    lostChild = new Map();
  for (const [id, row] of linked) {
    const prior = base.bindings[id].remote,
      execution = destination(row);
    if (execution && execution !== String(prior.execution)) mixed.set(root.get(row.uid), id);
    if (positiveId(prior.parent)) {
      const parent = String(prior.parent);
      const child = remote.get(id);
      if (
        !child ||
        String(child.parent) !== parent ||
        String(child.execution) !== String(prior.execution) ||
        row.parentUid !== linked.get(parent)?.uid
      )
        lostChild.set(parent, id);
    }
  }
  function verifyStage(row) {
    const id = mixed.get(root.get(row.uid));
    check(!id, '本阶段与任务 #' + id + ' 已绑定的执行不符，请恢复原对应关系，避免错发新任务。');
  }
  return { stages, local, linked, remote, children, destination, verifyStage, lostChild };
}

function requireStage(stage) {
  check(stage, '请将所在阶段对应到当前项目的可见执行。');
}
function requireWritable(stage) {
  check(writable(stage), '所选执行已停止或不允许写入，请检查执行状态。');
}

/** 同名只用于拦截误建，不参与身份推断。 */
function collisions(rows, current, destination, enhanced) {
  const index = new Map();
  for (const task of current) index.set(nameKey(task.execution, task.name), '#' + idOf(task));
  const count = new Map();
  for (const row of rows) {
    if (idOf(row)) index.set(nameKey(destination(row), siteTitle(row)), '#' + idOf(row));
    if (idOf(row) || (isLocal(row) && !isTaskGroup(row, enhanced))) continue;
    const key = nameKey(destination(row), siteTitle(row));
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return (row) => {
    const key = nameKey(destination(row), siteTitle(row));
    check(
      !index.has(key),
      '该执行已有同名任务 ' + index.get(key) + '，请核实是否已发布。独立工作请使用可区分的任务名。'
    );
    check(count.get(key) === 1, '同一执行内有多条同名新任务，请补充模块或阶段加以区分。');
  };
}

function planNew(ctx, row, out) {
  const { data, owner, unique } = ctx;
  const execution = data.destination(row),
    stage = data.stages.get(execution);
  let link;
  const entry = (kind, reason) =>
    item(kind, row, reason, {
      execution,
      ...(kind === 'create' && row.vendor && { vendor: row.vendor }),
      ...(kind === 'create' && link && { parentUid: link.uid, parentId: idOf(link) }),
    });
  const group = isTaskGroup(row, ctx.enhanced);
  if (isLocal(row) && !group) {
    out.items.push(
      entry(
        'local',
        (row.milestone ? '里程碑' : row.summary ? '阶段汇总' : '管理事项') + '仅保留在 Project。'
      )
    );
    return;
  }
  let parent = data.local.get(row.parentUid);
  while (parent) {
    if (ctx.enhanced && (idOf(parent) || isTaskGroup(parent, true))) {
      check(
        parent.uid === row.parentUid,
        '已发布工作与子任务之间不能插入额外的汇总层。请将明细直接放在原父项下面。'
      );
      check(data.destination(parent) === execution, '父子任务必须归属同一执行。');
      const id = idOf(parent);
      if (id) {
        const task = data.remote.get(id);
        check(
          task && !onHold(task.status) && !out.deferredIds.includes(id),
          '父任务未核实，已暂停或结束，不能继续新增子项。'
        );
        check(!ctx.incoming.has(id), '两端同时增加子任务，请先核实禅道明细，防止重复拆分。');
        check(!positiveId(task.parent), '当前禅道不支持在子任务下继续创建下级，请在原父项下整理明细。');
        if (!data.children.has(id)) {
          check(
            !Number(task.consumed) && !task.realStarted && task.status === 'wait',
            '父任务已有执行历史，请在禅道原任务下拆分并核实历史工时归属。'
          );
        }
      } else {
        const pending = out.creates.find((c) => c.uid === parent.uid);
        check(pending && !pending.parentUid, '未能核实父行或超过禅道可创建的父子层级。');
      }
      link = parent;
      break;
    }
    if (idOf(parent)) {
      out.items.push(
        item(
          'issue',
          row,
          '请在禅道任务 #' + idOf(parent) + ' 下拆分，再同步回此处，避免重复创建独立任务。',
          {
            execution,
            parentId: idOf(parent),
          }
        )
      );
      return;
    }
    parent = data.local.get(parent.parentUid);
  }
  requireStage(stage);
  data.verifyStage(row);
  requireWritable(stage);
  check(validName(row.name), '请填写有效的任务名称，长度不超过 255 个字符。');
  check(validName(siteTitle(row)), '含外部单位的完整任务名称不能超过 255 个字符。');
  const type = typeOf(row.type);
  check(type, '请选择模板中的业务类型或填写站点支持的英文代号。');
  const assignedTo = owner(row.owner);
  validDates(row.start, row.finish, stage);
  verifyEstimate(row.estimate);
  unique(row);
  check(
    !row.status &&
      !row.assignee &&
      !row.realStarted &&
      !row.finishedDate &&
      [row.progress, row.consumed, row.left].every(
        (v) => v == null || v === '' || (numeric(v) && Number(v) === 0)
      ),
    '新任务的禅道反馈列已有数据，请核对模板和原任务编号，勿复制历史绑定信息。'
  );
  check(
    (row.actual == null || numeric(row.actual)) &&
      (row.percent == null || (numeric(row.percent) && row.percent <= 100)),
    '请核对 Project 中的已用工时和完成百分比。'
  );
  const body = {
    executionID: execution,
    type,
    name: siteTitle(row),
    ...(link?.id ? { parent: String(link.id) } : {}),
    assignedTo,
    estStarted: row.start,
    deadline: row.finish,
    estimate: Number(row.estimate),
  };
  out.creates.push({
    uid: row.uid,
    body,
    ...(link && { parentUid: link.uid }),
    ...(group && { group: true }),
  });
  out.items.push(
    entry(
      'create',
      (group
        ? '建立父任务 · '
        : link
          ? '挂到' + (link.id ? '#' + link.id : '「' + link.name + '」') + '下 · '
          : '') +
        (row.vendor ? row.vendor + ' · 内部跟进 · ' : '') +
        (chinese.get(type) ?? type) +
        ' · ' +
        assignedTo +
        ' · ' +
        row.estimate +
        ' 小时 · ' +
        row.start +
        ' 至 ' +
        row.finish
    )
  );
  if (row.actual > 0 || row.percent > 0) {
    out.items.push(
      entry('warning', '这是事后补录，原有实际工时和完成度保留在 Project。发布后请在禅道据实补报工时和状态。')
    );
  }
}

/**
 * 只接收沿禅道父编号能回溯到当前 MPP 已绑定行的新子任务。
 * 先分组再校验整个子树：同一父项下少一条明细也不能按残缺总数转成汇总。
 */
function incoming(data, out) {
  const grouped = new Map();
  for (const [id, task] of data.remote) {
    if (data.linked.has(id)) continue;
    let parent,
      reason = '',
      depth = 1;
    const seen = new Set([id]);
    try {
      parent = parentOf(task);
      check(parent, '禅道有未绑定的独立任务，请核实来源。新增工作须从 Project 发起。');
      while (!data.linked.has(parent)) {
        check(!seen.has(parent) && ++depth <= 128, '禅道父子关系成环或层级过深，请修正后再同步。');
        seen.add(parent);
        const above = data.remote.get(parent);
        check(above, '禅道父任务缺失或不可见，请核对权限和上级编号。');
        parent = parentOf(above);
        check(parent, '上级任务未绑定主计划，本次不接入该子任务。');
      }
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      reason = e.message;
    }
    if (reason) out.items.push(item('issue', task, reason));
    else {
      if (!grouped.has(parent)) grouped.set(parent, []);
      grouped.get(parent).push({ task, depth });
    }
  }
  return grouped;
}

/** 允许本地阶段内调整顺序，但不能把已发布子任务交给另一个已绑定父任务。 */
function verifyBinding(ctx, row) {
  const { data, base } = ctx;
  const id = idOf(row),
    task = data.remote.get(id);
  const { local, remote } = base.bindings[id];
  check(task, '禅道未返回该任务。请检查可见范围和执行归属，不会删除或重建。');
  check(
    !local.schema31 || row.schema31,
    '已绑定计划的 3.1 外部交付或资源列不完整，请恢复原有字段，防止把外部任务误识别为内部工作。'
  );
  const stage = data.stages.get(data.destination(row));
  requireStage(stage);
  data.verifyStage(row);
  const missing = data.lostChild.get(id);
  check(!missing, '已绑定子任务 #' + missing + ' 缺失或换了上级，暂不更新汇总，请核对权限和层级。');
  check(
    String(stage.id) === String(task.execution) && String(stage.id) === String(remote.execution),
    '已绑定任务的执行发生变化，请恢复原阶段对应关系或核实禅道归属。'
  );
  check(
    !row.milestone && row.type !== '管理',
    '已发布任务不能改作里程碑或管理事项，请保留原行并在禅道调整状态。'
  );
  check(
    typeOf(row.type) && typeOf(local.type) === typeOf(row.type),
    '已发布任务的业务类型发生变化，请恢复原类型后再核对。'
  );
  check(
    !task.type || typeOf(task.type) === typeOf(row.type),
    '禅道与计划中的业务类型不符，请核查原任务身份和类型。'
  );
  const parent = parentOf(task);
  let localParent = data.local.get(row.parentUid);
  while (!parent && localParent && !idOf(localParent)) localParent = data.local.get(localParent.parentUid);
  check(
    parent === parentOf(remote) && parent === (localParent ? idOf(localParent) : ''),
    '原任务的上级已变更，请核对两端父任务，助手不会自动改挂。'
  );
  if (parent) {
    check(
      String(data.remote.get(parent)?.execution) === String(task.execution),
      '父任务不可见或不在同一执行，请核对父子任务归属。'
    );
  }
  const children = data.children.get(id) ?? [];
  check(
    children.length || !(String(task.isParent) === '1' || String(task.parent) === '-1' || local.summary),
    '禅道父任务缺少子任务，请核对完整列表、归属和权限。'
  );
  if (row.summary && !local.summary) {
    check(ctx.enhanced, '原执行任务被手工改成汇总行。请在禅道原任务下拆分，保留主计划原行。');
    check(!ctx.incoming.has(id), '两端同时拆分了同一父任务。请先核实已产生的明细，不会按同名自动合并。');
    check(!parent && !onHold(task.status), '已结束、暂停或属于下级的任务暂不能在主计划拆分。');
    check(
      !Number(local.actual) && !Number(remote.consumed) && !Number(task.consumed) && !task.realStarted,
      '原任务已有实际工时，请先在禅道原任务下拆分并核实历史归属。'
    );
    check(!row.nativeResources?.some((a) => a.actual > 0), '父任务存在已用资源工时，请先核实历史。');
    check(
      [...data.local.values()].some(
        (c) => c.parentUid === row.uid && !c.milestone && c.type !== '管理' && !c.summary
      ),
      '原任务下没有可发布的明细，请保留原执行任务。'
    );
  }
  check(!local.summary || row.summary, '原汇总行已失去子任务，请恢复原层级。');
  return { task, local, remote, stage, children };
}

function verifyChild(task, stage) {
  check(String(stage.id) === String(task.execution), '子任务 #' + idOf(task) + ' 跨执行，请核实父子关系。');
  check(validName(task.name) && typeOf(task.type), '请补齐禅道子任务 #' + idOf(task) + ' 的名称和类型。');
  check(numeric(task.estimate), '请核对禅道子任务 #' + idOf(task) + ' 的预计工时。');
  try {
    validDates(task.estStarted, task.deadline, stage);
  } catch (e) {
    throw new RuleError('禅道子任务 #' + idOf(task) + ' 未合入。' + e.message);
  }
}

// 估算、消耗和日期只从最末级执行明细汇总，避免多级父行重复累计。
function splitTotals(data, parent, stage) {
  const seen = new Set([idOf(parent)]);
  const leaves = [];
  const queue = [parent];
  for (let n = 0; n < queue.length; n++) {
    const task = queue[n];
    const children = data.children.get(idOf(task));
    if (!children) {
      leaves.push(task);
      continue;
    }
    for (const child of children) {
      const id = idOf(child);
      check(!seen.has(id), '拆分存在重复或循环的任务关系，请核对父子编号。');
      check(
        !terminal(task.status) || terminal(child.status),
        '父任务已结束，但子任务 #' + id + ' 仍在执行。请先在禅道核对状态。'
      );
      seen.add(id);
      check(
        String(child.execution) === String(stage.id) &&
          numeric(child.estimate) &&
          numeric(child.consumed) &&
          numeric(child.left),
        '子任务工时或执行归属未核实，请检查完整列表。'
      );
      check(
        day(child.estStarted) && day(child.deadline),
        '请在禅道为子任务 #' + id + ' 补齐起止日期，再核对拆分。'
      );
      const existing = data.linked.get(id);
      check(
        !existing || existing.parentUid === data.linked.get(idOf(task))?.uid,
        '已发布子任务 #' + id + ' 改挂到其他任务，请先恢复正确层级。'
      );
      queue.push(child);
    }
  }
  return leaves.reduce(
    (sum, child) => {
      sum.hours += Number(child.estimate);
      sum.consumed += Number(child.consumed);
      if (child.status === 'cancel') sum.canceledHours += Number(child.consumed);
      const canceled =
        child.status === 'cancel' ||
        (child.status === 'closed' && ['cancel', 'canceled', 'cancelled'].includes(child.closedReason));
      if (!canceled) sum.left += Number(child.left);
      if (child.deadline > sum.last) sum.last = child.deadline;
      if (child.estStarted < sum.first) sum.first = child.estStarted;
      return sum;
    },
    { hours: 0, consumed: 0, left: 0, canceledHours: 0, last: '', first: '9999-12-31' }
  );
}

function splitRows(ctx, row, origin, review) {
  const id = idOf(row),
    group = ctx.incoming.get(id);
  if (!group) return [];
  const { local, remote, task, stage, children } = origin;
  if (!row.summary) {
    check(!row.splitRisk, row.splitRisk || '原任务的原生工时分配需要人工处理。');
    check(!(row.nativeAssignments > 1), '原任务含多项资源分配，请在 Project 核对后再拆分。');
    check(
      numeric(row.actual) && numeric(row.percent),
      '无法核实 Project 原任务的实际工时或完成度，请先恢复完整计划。'
    );
    if (row.actual > 0 || row.percent > 0) {
      check(
        nativeRow(row) &&
          row.nativeAssignments === 0 &&
          row.actual > 0 &&
          row.actualStart &&
          !row.actualFinish &&
          row.percent < 100,
        '原任务已有 Project 实际工时或进度。请核对资源和历史，避免拆分时丢失或重复。'
      );
    }
    check(
      row.start === local.start && row.finish === local.finish && equals(row.estimate, local.estimate),
      '拆分时原任务的工时或排期也被改动。请先恢复原承诺日期和工时，核对拆分后再调整子任务。'
    );
  }
  check(
    !terminal(remote.status) || !terminal(task.status),
    '原任务已结束，请先确认禅道中的拆分记录及任务状态。'
  );
  const additions = [],
    risks = [];
  // 传给 Office 的子行只指定父禅道编号；原生 UID 由 Project 保存时分配。
  for (const { task: child, depth } of group.slice().sort((a, b) => a.depth - b.depth)) {
    check(row.level + depth <= 128, '拆分后层级超过 Project 允许范围，请减少层级。');
    verifyChild(child, stage);
    const parentId = parentOf(child);
    const summary = ctx.data.children.has(idOf(child));
    check(
      summary || String(child.isParent) !== '1',
      '子任务 #' + idOf(child) + ' 的下级不可见，请核对后再同步。'
    );
    const feedback = executionFields(child);
    const person = initialChildOwner({ task: child, resolve: ctx.owner });
    if (person.warning && !summary) risks.push('#' + child.id + ' ' + person.warning);
    const progress = !summary && nativeRow(row) ? inspectProgress(null, child) : {};
    check(!progress.issue, '#' + child.id + ' ' + progress.issue);
    // 新子行没有可保留的原生历史。若无法如实反映工时，整组待核实，防止汇总缺项。
    check(!progress.protect, '#' + child.id + ' ' + progress.protect);
    additions.push({
      uid: 0,
      parentUid: ctx.data.linked.get(parentId)?.uid ?? 0,
      parentId,
      level: row.level + depth,
      name: planTitle(row, child.name),
      ...(row.schema31 && {
        schema31: true,
        vendor: row.vendor || '',
        vendorHours: 0,
        vendorProgress: row.vendor ? deliveryValue(child, null) : null,
      }),
      start: child.estStarted,
      finish: child.deadline,
      owner: summary ? '' : person.owner,
      type: chinese.get(child.type) ?? child.type,
      estimate: Number(child.estimate),
      summary,
      milestone: false,
      id: idOf(child),
      key: '',
      stamp: '',
      ...feedback,
      notes: '',
      actual: 0,
      percent: 0,
      ...(progress.target ? { native: progress.target } : {}),
    });
  }
  const before = Number(remote.consumed);
  const { hours, consumed, canceledHours, left, first, last } = splitTotals(ctx.data, task, stage);
  check(
    numeric(remote.consumed) && consumed + 0.00005 >= before,
    '子任务已耗工时少于原任务历史，请在禅道核实工时归属。'
  );
  check(
    equals(consumed, task.consumed) || (canceledHours && equals(consumed - canceledHours, task.consumed)),
    '禅道父任务与最末级子任务的已耗工时不一致，请核对完整记录后再拆分。'
  );
  check(
    equals(left, task.left),
    '禅道父任务与明细的有效剩余工时不一致，可能缺少子项，请核对权限及取消记录。'
  );
  if (!row.summary && row.actual > 0) {
    const firstStart = additions
      .filter((c) => !c.summary && c.consumed > 0)
      .map((c) => c.realStarted)
      .filter(Boolean)
      .sort()[0];
    check(
      consumed + 0.00005 >= row.actual && closeTime(row.actualStart, firstStart),
      '拆分前的 Project 实际开始或已耗无法从子任务核实。请先核对历史，避免遗漏或重复。'
    );
    risks.push(
      'Project 原有 ' +
        row.actual +
        ' 小时，请确认子任务总计 ' +
        consumed +
        ' 小时已完整包含这段历史，父任务仅按子项汇总'
    );
  }
  if (!row.summary && row.nativeAssignments === 1)
    risks.push('父行的 Project 资源分配将调为 0，保留计划负责人和原估算，避免重复计时');
  if (before > 0) risks.push('已记录 ' + before + ' 小时，请核实历史消耗只归入一处');
  for (const { task: t } of group) {
    if (String(t.parent) === id && t.name === task.name && Number(t.consumed) > 0 && group.length > 1)
      risks.push(
        '同名子任务 #' +
          t.id +
          ' 承接了 ' +
          Number(t.consumed) +
          ' 小时历史，还剩 ' +
          Number(t.left) +
          ' 小时。按编号保留后，明细共估算 ' +
          hours +
          ' 小时、剩余 ' +
          left +
          ' 小时。若剩余已分给其他子项，请本次跳过，在禅道核减重叠安排后重新检查'
      );
  }
  if (!equals(hours, row.estimate))
    risks.push('预计工时由 ' + row.estimate + ' 变为 ' + Number(hours.toFixed(4)) + ' 小时');
  if (last !== row.finish) risks.push('最晚完成日由 ' + row.finish + ' 变为 ' + last);
  if (first < row.start) risks.push('子任务比原计划更早开始');
  if (first > row.start) risks.push('最早开始日由 ' + row.start + ' 顺延到 ' + first);
  if (risks.length) {
    review.warn('split', '拆分为 ' + children.length + ' 项。' + risks.join('，') + '。请核对后续排期。', [
      children,
      additions,
    ]);
  }
  return additions;
}

/**
 * 用户选择只对本任务、本次差异有效。值改变即生成新代码，旧选择无法批量覆盖后续变更。
 * 跳过整项时不推进任一字段基线，防止把尚未解决的冲突当成已同步。
 */
function decisions(ctx, row) {
  const pending = [];
  let skipped = false;
  function choose(kind, field, reason, extra, values) {
    const code = idOf(row) + '.' + field + '.' + fingerprint([row.key, row.stamp, reason, values]);
    const value = has(ctx.choices, code) ? ctx.choices[code] : '';
    if (value === 'skip') skipped = true;
    else if (
      kind === 'warning' ? value === 'accept' : (extra.options || ['project', 'zentao']).includes(value)
    )
      return value;
    pending.push(item(kind, row, reason, { field, code, execution: ctx.data.destination(row), ...extra }));
    return '';
  }
  return {
    conflict(field, project, zentao, base) {
      const extra = { project, zentao, base };
      return choose('conflict', field, titles[field] + '在两端都有变化，请选择保留的值。', extra, extra);
    },
    person(person, local, remote, task, feedback) {
      const extra = {
        project: row.owner,
        zentao: person.candidate,
        base: local.owner,
        projectAction: person.projectAction,
        options: person.options,
        source: person.source,
        status: feedback.status,
        assignee: feedback.assignee,
        finishedBy: task.finishedBy || '',
        closedBy: task.closedBy || '',
        evidence: task.ownerEvidence || '',
        finishedDate: feedback.finishedDate,
      };
      return choose('conflict', 'owner', person.reason, extra, [
        extra,
        task.status,
        task.assignedDate,
        remote.assignedTo,
        remote.finishedBy,
        remote.finishedDate,
        task.closedReason,
      ]);
    },
    warn(field, reason, values) {
      return choose('warning', field, reason, {}, values);
    },
    finish(out) {
      if (skipped) out.items.push(item('issue', row, '本轮已跳过，原任务和未决差异保留到下次核对。'));
      else if (pending.length) {
        out.items.push(...pending);
        out.blocked = true;
      } else return true;
      out.deferredIds.push(idOf(row));
      return false;
    },
  };
}

function linkedTask(ctx, row, out) {
  const origin = verifyBinding(ctx, row);
  const { stage, task, local, remote, children } = origin;
  const uid = row.uid,
    id = idOf(row),
    summary = !!children.length || (ctx.enhanced && row.summary);
  const review = decisions(ctx, row);
  const feedback = executionFields(task);
  if (children.length && row.summary && !ctx.incoming.has(id)) {
    // 既有父项同样可能漏回一条未开始的子项。取消和取消后关闭时禅道对历史已耗的汇总有区别。
    const totals = splitTotals(ctx.data, task, stage);
    check(
      equals(totals.left, task.left) &&
        (equals(totals.consumed, task.consumed) ||
          (totals.canceledHours && equals(totals.consumed - totals.canceledHours, task.consumed))),
      '禅道汇总与已有明细的工时不一致。请检查子任务是否完整、已取消或无权查看。'
    );
  }
  check(
    numeric(remote.consumed) && (summary || feedback.consumed + 0.00005 >= Number(remote.consumed)),
    '禅道已耗工时小于上次记录，请先核实历史工时，暂不覆盖主计划。'
  );
  const reopened = terminal(remote.status) && !terminal(task.status);
  check(
    !remote.realStarted || feedback.realStarted,
    '禅道未返回原实际开始时间，请核实执行记录，避免清空历史。'
  );
  check(
    !remote.finishedDate || feedback.finishedDate || reopened,
    '禅道未返回原实际完成时间，请核实执行记录，避免清空历史。'
  );
  const additions = splitRows(ctx, row, origin, review);
  const body = {},
    fields = {},
    items = [];
  let agree = false;
  const add = (kind, field, reason, values = {}) =>
    items.push(item(kind, row, reason, { execution: String(stage.id), field, ...values }));
  const immutable = onHold(task.status) || !writable(stage);
  const held = [];
  function hold(field, project, zentao) {
    held.push({ id, field });
    add('warning', field, '任务或执行已暂停或结束。保留本地' + titles[field] + '，恢复执行后再核对。', {
      project,
      zentao,
    });
  }
  const changed = (field, project, zentao, reason) => {
    body[planFields[field] ?? 'assignedTo'] = field === 'name' ? siteTitle(row, project) : project;
    add('push', field, reason, { project, zentao });
  };
  if (additions.length && !row.summary && row.actual > 0) fields.native = { splitConfirmed: true };
  for (const [field, remoteKey] of Object.entries(planFields)) {
    // 汇总行的预计工时是原始承诺，日程由子行计算。不能把汇总重算推成计划变更。
    if (summary && field !== 'name') continue;
    const project = row[field],
      raw = field === 'name' ? planTitle(row, task.name) : task[remoteKey];
    const localEdit = !equals(project, local[field]),
      siteEdit = !equals(task[remoteKey], remote[remoteKey]);
    if (!localEdit && !siteEdit) continue;
    const deferredDate = ctx.base.bindings[id]?.schedule;
    if (
      !siteEdit &&
      deferredDate?.fields?.includes(field) &&
      deferredDate.after?.[field] === project &&
      !immutable
    ) {
      // 上次明确选择「仅接收」的日期另行核对，即便仍超出执行范围也要继续显示。
      continue;
    }
    if (
      row.schema31 &&
      immutable &&
      siteEdit &&
      !localEdit &&
      ['start', 'finish'].includes(field) &&
      (task.status === 'done' || task.status === 'closed') &&
      day(raw)
    ) {
      const key = field === 'start' ? 'planStart' : 'planFinish';
      fields[key] = raw;
      add('pull', field, '只更新禅道预计日期记录，保留真实开工与完成时间。', {
        project: row[key],
        zentao: raw,
      });
      continue;
    }
    // 允许终态执行反馈独立回流，不让暂缓的计划修改随其他任务的提交而消失。
    if (immutable && !equals(project, raw)) {
      hold(field, project, raw);
      continue;
    }
    if (field === 'name')
      check(
        validName(project) && validName(siteTitle(row, project)) && validName(raw),
        '两端任务名称须有效且不超过 255 个字符。'
      );
    else if (field === 'estimate') {
      // 禅道已有子任务可能原来未估算（0），允许在两端之一补齐，不能传播新的空值。
      check(numeric(project) && numeric(raw), '请核实两端预计工时，缺失值不会作为零填入。');
      if (localEdit) verifyEstimate(project);
      if (siteEdit) verifyEstimate(raw);
    } else check(day(project) && day(raw), '两端计划日期必须真实有效，请补齐后再核对。');
    const zentao = field === 'estimate' ? Number(raw) : raw;
    if (equals(project, zentao)) {
      agree = true;
      continue;
    }
    const side =
      siteEdit && localEdit
        ? review.conflict(field, project, zentao, local[field])
        : siteEdit
          ? 'zentao'
          : 'project';
    if (side === 'project') changed(field, project, zentao, '将' + titles[field] + '更新至禅道。');
    if (side === 'zentao') {
      if (row.schema31 && field === 'start' && (row.actualStart || feedback.realStarted)) {
        fields.planStart = zentao;
        add('pull', field, '保留真实开始时间，更新禅道原预计开始记录。', { project: row.planStart, zentao });
        continue;
      }
      fields[field] = zentao;
      add('pull', field, '将' + titles[field] + '更新至主计划。', { project, zentao });
    }
  }
  const known =
    local.resourceAccount && local.owner === row.owner && local.resourceAccount === row.resourceAccount;
  const stable = known && !local.ownerOverride && row.schema31 && local.owner !== local.resourceAccount;
  const input = {
    row: stable ? { ...row, owner: local.resourceAccount } : row,
    local: stable ? { ...local, owner: local.resourceAccount } : local,
    task,
    remote,
    summary,
    resolve: ctx.owner,
    writable: !immutable,
  };
  let person = ownerReview(input),
    selected;
  if (person.action === 'review') {
    selected = review.person(person, local, remote, task, feedback);
    if (selected) person = ownerReview({ ...input, choice: selected });
  }
  check(person.action !== 'issue', person.reason);
  if (person.action === 'push') changed('owner', person.to, feedback.assignee, person.reason);
  if (person.action === 'pull') {
    fields.owner = person.to;
    add('pull', 'owner', person.reason, { project: row.owner, zentao: person.to, source: person.source });
  }
  if (person.action === 'ack') {
    agree = true;
    if (selected) add('record', 'owner', person.reason, { project: row.owner, zentao: person.candidate });
  }
  if (
    !summary &&
    task.finishedBy &&
    person.source === 'finishedBy' &&
    task.ownerEvidence !== 'uncertain' &&
    !['cancel', 'canceled', 'cancelled'].includes(task.closedReason) &&
    ['done', 'closed'].includes(task.status) &&
    (remote.finishedBy !== task.finishedBy ||
      remote.finishedDate !== task.finishedDate ||
      task.ownerEvidence !== remote.ownerEvidence)
  ) {
    add(
      'record',
      'finishedBy',
      (task.ownerEvidence === 'history' ? '根据禅道完成动作' : '根据禅道完成人字段') +
        '记录实际完成人 ' +
        task.finishedBy +
        '，不向禅道改派。',
      { zentao: task.finishedBy }
    );
    agree = true;
  }
  if (!summary && nativeRow(row)) {
    // 22.2 在未开工任务更新估算时同步重置剩余。已开工任务则不随估算改动。
    const recalc = body.estimate !== undefined && task.status === 'wait' && !feedback.consumed;
    if (recalc) feedback.left = body.estimate;
    let n;
    const binding = ctx.base.bindings[id];
    if (needsEfforts(row, task, binding, body.assignedTo || fields.owner)) {
      const effort = reviewEfforts({
        row, task, binding, entry: ctx.efforts?.get(id), users: ctx.users, resources: ctx.resources,
        handler: body.assignedTo || task.assignedTo, proposed: fields.owner || row.owner,
        pending: person.action === 'review',
        fallback: ctx.allocationFallback === true || ctx.allocationFallback?.has(row.uid),
      });
      (out.effortReviews ??= []).push(effort.review);
      if (effort.digest) (out.effortEvidence ??= {})[id] = effort.digest;
      if (effort.explicitOwner) fields.owner = ctx.owner(effort.explicitOwner);
      if (effort.swapping) fields.resourceAccount = effort.swapping;
      n = effort.progress || {};
    } else {
      n = inspectProgress(row, recalc ? { ...task, left: body.estimate } : task, local, remote);
    }
    check(!n.issue, n.issue);
    if (n.review && review.warn('native', n.review, [row, task, local]) === 'accept' && n.protect)
      agree = true;
    if (n.protect) add('warning', 'native', n.protect);
    if (
      task.status === 'closed' &&
      feedback.left > 0 &&
      !feedback.finishedDate &&
      !['cancel', 'canceled', 'cancelled'].includes(task.closedReason) &&
      (task.status !== remote.status || task.left !== remote.left)
    )
      add(
        'warning',
        'native',
        '任务虽已关闭，仍剩 ' + feedback.left + ' 小时且无完成时间。保留部分进度，请核实是否需要激活。'
      );
    if (n.target) {
      fields.native = n.target;
      add(
        'pull',
        'native',
        n.target.left !== feedback.left
          ? '任务取消。保留禅道原剩余 ' + feedback.left + ' 小时，原生剩余归零，不标记为完成。'
          : n.target.allocations
            ? '按已核实的个人报工和剩余安排更新资源，按真实起止回填任务进度。'
            : '把累计已耗、剩余和真实时刻写入原生明细，由 Project 计算进度。',
        {
          project: row.actual + ' / ' + row.remaining + ' h',
          zentao: n.target.consumed + ' / ' + n.target.left + ' h',
        }
      );
    }
  }
  if ('assignedTo' in body) feedback.assignee = body.assignedTo;
  if (reopened && Object.keys(body).length) {
    review.warn('reopen', '任务已重新激活。请确认本地调整仍属于原工作，新增工作应在 Project 另起一行。', [
      body,
      task,
    ]);
  }
  if ('start' in fields || 'finish' in fields || 'estStarted' in body || 'deadline' in body) {
    validDates(fields.start ?? row.start, fields.finish ?? row.finish, stage);
    validDates(body.estStarted ?? task.estStarted, body.deadline ?? task.deadline, stage);
  }
  for (const [field, zentao] of Object.entries(feedback)) {
    if (equals(row[field], zentao)) continue;
    fields[field] = zentao;
    add(
      'pull',
      field,
      field === 'assignee' && body.assignedTo
        ? '改派后同步当前处理人。'
        : '按禅道记录刷新' + titles[field] + '。',
      { project: row[field] ?? '', zentao }
    );
  }
  if (!review.finish(out)) return;
  out.heldFields.push(...held);
  // 即使两端恰好填成相同值，也要让本地版本记住最新的已消耗工时，防止将来回退。
  if (!Object.keys(fields).length && !equals(remote.consumed, feedback.consumed)) agree = true;
  if (Object.keys(body).length) out.pushes.push({ uid, id, body });
  if (Object.keys(fields).length) out.updates.push({ uid, fields });
  if (agree) out.acknowledged.push(id);
  for (const child of additions) {
    out.additions.push(child);
    items.push(
      item('split', child, '回到父任务 #' + child.parentId + ' 下，不另建独立任务。', {
        parentId: child.parentId,
        execution: String(stage.id),
      })
    );
  }
  if (!items.length)
    items.push(
      item('same', row, agree ? '两端修改一致，仅更新核对记录。' : '与上次核对一致。', {
        execution: String(stage.id),
      })
    );
  out.items.push(...items);
}

// 用户暂缓一条拆分明细时，其父项不能提前推进成已全部同步，兄弟行也不能使同一棵树半新半旧。
function holdRelated(out, data) {
  // 尚未做出选择时整批本就不可提交，不能把待确认误报为用户已跳过。
  if (out.blocked || !out.deferredIds.length) return;
  const related = new Set(out.deferredIds),
    queue = [...related];
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i],
      row = data.linked.get(key);
    if (!row) continue;
    const parent = data.local.get(row.parentUid);
    const ids = [...(data.children.get(key) || []).map(idOf)];
    if (parent?.id) ids.push(String(parent.id));
    for (const id of ids)
      if (data.linked.has(id) && !related.has(id)) {
        related.add(id);
        queue.push(id);
      }
  }
  const rest = new Set([...related].filter((id) => !out.deferredIds.includes(id)));
  if (!rest.size) return;
  const hidden = new Set(related);
  for (const a of out.additions) if (hidden.has(a.parentId)) hidden.add(a.id);
  const changed = new Set(
    out.updates
      .map((u) => idOf(data.local.get(u.uid)))
      .concat(
        out.pushes.map((u) => u.id),
        out.additions.map((a) => a.parentId),
        out.acknowledged
      )
  );
  out.items = out.items.filter(
    (i) => i.code || i.kind === 'issue' || !hidden.has(i.id) || (i.kind === 'same' && !changed.has(i.id))
  );
  out.updates = out.updates.filter((u) => !related.has(idOf(data.local.get(u.uid))));
  out.pushes = out.pushes.filter((u) => !related.has(u.id));
  out.additions = out.additions.filter((a) => !hidden.has(a.id));
  out.heldFields = out.heldFields.filter((a) => !related.has(a.id));
  out.acknowledged = out.acknowledged.filter((id) => !related.has(id));
  for (const id of rest) {
    out.deferredIds.push(id);
    if (changed.has(id))
      out.items.push(
        item(
          'issue',
          data.linked.get(id),
          '同一拆分任务中有明细暂缓，本组一起保留上次记录，避免父子进度不一致。'
        )
      );
  }
}

// 只有整组的编号、阶段、历史和成员都明确后，才允许把本地明细发布到父任务下。
function verifyOutgoing(ctx, out, rows) {
  const created = new Map(out.creates.map((c) => [c.uid, c]));
  const linked = ctx.data.linked;
  const byParent = new Map();
  for (const row of rows) {
    const children = byParent.get(row.parentUid) || [];
    children.push(row);
    byParent.set(row.parentUid, children);
  }
  for (const p of rows) {
    if (!p.summary || !isTaskGroup(p, true)) continue;
    const children = (byParent.get(p.uid) || []).filter((r) => !r.milestone && r.type !== '管理');
    const fresh = children.filter((r) => !r.id);
    const previous = ctx.base.bindings[p.id]?.local;
    if (!fresh.length && (!p.id || previous?.summary)) {
      if (!p.id) {
        out.blocked = true;
        out.items.push(item('issue', p, '请在业务父任务下添加可指派明细，或者将该行改为普通阶段。'));
      }
      continue;
    }
    const valid =
      (!p.id ? created.has(p.uid) : linked.has(p.id) && !out.deferredIds.includes(p.id)) &&
      fresh.length &&
      fresh.every((r) => created.get(r.uid)?.parentUid === p.uid) &&
      !children.some((r) => r.id && out.deferredIds.includes(r.id)) &&
      !ctx.incoming.has(p.id);
    if (!valid) {
      out.blocked = true;
      out.items.push(
        item('issue', p, '父任务下有未能核实的明细，整组保留，不能改为独立任务。请先修正下级或核实原父项。')
      );
      continue;
    }
    const sum = children.reduce((a, c) => a + Number(c.estimate), 0);
    if (p.id && (!previous?.summary || fresh.length)) {
      const prior = Number(ctx.base.bindings[p.id]?.remote?.estimate);
      const detail = fresh.map((r) => created.get(r.uid).body);
      const message =
        '将在 #' +
        p.id +
        ' 下新增 ' +
        fresh.length +
        ' 条明细。原估算 ' +
        prior +
        ' 小时，明细合计 ' +
        Number(sum.toFixed(4)) +
        ' 小时。父编号保留，只汇总子任务工时。';
      const code = 'tx.children.' + fingerprint([p.id, p.stamp, detail, sum, prior]);
      const review = !equals(sum, prior) && ctx.choices[code] !== 'accept';
      if (review) out.blocked = true;
      out.items.push(
        item(review ? 'warning' : 'record', p, message, { field: 'split', ...(review && { code }) })
      );
    }
  }
}

export function evaluate({
  rows,
  base = { stamp: '', bindings: {} },
  current = [],
  executions = [],
  users = [],
  mapping = {},
  choices = {},
  protocol = 30,
  manager = '',
  site = '',
  resources,
  efforts,
  allocationFallback,
} = {}) {
  const out = empty();
  const original = rows;
  const enhanced = protocol >= 31 || (Array.isArray(rows) && rows.some((r) => r?.schema31));
  let setup;
  let data;
  try {
    check(
      Array.isArray(rows) &&
        Array.isArray(current) &&
        Array.isArray(executions) &&
        Array.isArray(users) &&
        record(base?.bindings) &&
        record(mapping) &&
        record(choices),
      '缺少完整计划或同步记录，请重新选择主计划。'
    );
    data = index({ rows, base, current, executions, mapping });
    if (enhanced) {
      rows = rows.map((r) => ({ ...r }));
      setup = configureRows({ rows, base, users, manager, enabled: true });
      data = index({ rows, base, current, executions, mapping });
    }
  } catch (e) {
    if (!(e instanceof RuleError)) throw e;
    out.blocked = true;
    out.items.push(item('issue', { name: '主计划检查' }, e.message));
    return out;
  }
  const ctx = {
    base,
    data,
    choices,
    efforts, users, resources, allocationFallback,
    enhanced,
    owner: enhanced
      ? ((resolve) => (value) => {
          try {
            return resolve(value);
          } catch (e) {
            throw new RuleError(e.message);
          }
        })(accountResolver(users))
      : directory(users),
    unique: collisions(rows, current, data.destination, enhanced),
    incoming: incoming(data, out),
  };
  for (const row of rows) {
    try {
      if (setup?.errors.has(row.uid)) throw new RuleError(setup.errors.get(row.uid));
      if (idOf(row)) linkedTask(ctx, row, out);
      else planNew(ctx, row, out);
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      if (idOf(row)) out.deferredIds.push(idOf(row));
      out.items.push(item('issue', row, e.message, { execution: data.destination(row) }));
    }
  }
  holdRelated(out, data);
  if (out.effortReviews) {
    const pending = new Set(out.items.filter(i => i.code).map(i => i.id));
    const deferred = new Set(out.deferredIds);
    out.effortReviews = out.effortReviews.filter(r => !deferred.has(r.id) || pending.has(r.id));
    for (const id of deferred) if (out.effortEvidence) delete out.effortEvidence[id];
  }
  if (enhanced) {
    verifyOutgoing(ctx, out, rows);
    if (!out.blocked) attachResources({ site, users }, original, rows, current, base, out, resources);
  }
  return out;
}
