/** 比对和决策只依赖传入的快照。预演和执行使用同一份规则。 */
import { minutesToHours } from './mspdi.js';
import { positiveID } from './config.js';

export const labels = {
  name: '任务名称',
  estStarted: '预计开始',
  deadline: '截止日期',
  estimate: '预计工时(h)',
  consumed: '实际工时(h)',
  left: '剩余工时(h)',
  assignedTo: '指派人',
  progress: '完成度(%)',
  status: '状态',
  pri: '优先级',
  realStarted: '实际开始',
  finishedDate: '实际完成',
};
export const fields = [
  'name',
  'estStarted',
  'deadline',
  'estimate',
  'consumed',
  'left',
  'assignedTo',
  'progress',
];
const hours = new Set(['estimate', 'left', 'consumed']);
const dates = ['estStarted', 'deadline'];
const progressGroup = ['left', 'consumed', 'progress', 'status'];
export function equal(k, a, b) {
  if (a == null || b == null) return a === b;
  if (hours.has(k)) return Math.abs(Number(a) - Number(b)) <= 0.011;
  if (k === 'progress') return Math.round(Number(a)) === Math.round(Number(b));
  return String(a) === String(b);
}
export function local(t) {
  const hour = (n) => (n == null ? null : minutesToHours(n));
  return {
    name: t.name,
    estStarted: t.start,
    deadline: t.finish,
    estimate: hour(t.workMin),
    consumed: hour(t.actualWorkMin),
    left: hour(t.remainingWorkMin),
    assignedTo: t.assignedTo,
    progress: t.percentComplete,
  };
}
export function remote(t) {
  return {
    ...t,
    assignedTo: t.assignedTo === 'closed' ? '' : t.assignedTo,
    estimate: Number(t.estimate),
    left: Number(t.left),
    consumed: Number(t.consumed),
    progress: Number(t.progress),
  };
}
function parseResolutions(input) {
  const result = new Map();
  for (const spec of input ? input.split(',') : []) {
    const match = /^([1-9]\d*)\.([a-zA-Z]+)=(project|zentao)$/.exec(spec);
    if (!match || !fields.includes(match[2]) || result.has(match[1] + '.' + match[2])) {
      throw new Error('冲突选择无效或重复。示例 --resolve=123.deadline=zentao,456.name=project');
    }
    result.set(match[1] + '.' + match[2], match[3]);
  }
  return result;
}
function checkDates(v, exec, toServer) {
  if (v.estStarted && v.deadline && v.estStarted > v.deadline) return '合并后开始晚于完成，请一起核对两端日期';
  if (toServer && exec.end && v.deadline > exec.end) return '截止日期超过迭代结束日 ' + exec.end;
  if (toServer && exec.begin && v.estStarted && v.estStarted < exec.begin)
    return '开始日期早于迭代开始日 ' + exec.begin;
}
function createEntry(ft, exec, type, accounts) {
  const v = local(ft);
  if (ft.summary || ft.multiAssigned || ft.originalName || ft.isNull || !ft.uid || ft.outlineLevel > 1)
    throw new Error('只支持新建顶层普通任务。请确认只有一个指派人，没有子任务，也未占用文本 2。');
  if (!v.name.trim() || v.name.length > 255 || !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(type || '')) {
    throw new Error('新增任务须有有效名称和明确的禅道任务类型，例如 --type=devel。');
  }
  if (
    Object.values(v).some((value) => value == null) ||
    v.consumed ||
    v.progress ||
    v.estimate == null ||
    (v.left != null && !equal('left', v.left, v.estimate))
  ) {
    throw new Error('新增只支持未开始任务。请检查工时、剩余工时和实际工时。');
  }
  if (v.assignedTo && !accounts.has(v.assignedTo)) throw new Error('新增任务的资源名称不是可识别的禅道账号。');
  const bad = checkDates(v, exec, true);
  if (bad) throw new Error(bad);
  const body = { executionID: Number(exec.id), type, name: v.name, estimate: v.estimate };
  for (const k of [...dates, 'assignedTo']) if (v[k]) body[k] = v[k];
  return { uid: ft.uid, body };
}

export function compare({ tasks, state, current, execution, options = {}, users = [], today }) {
  const { direction = 'both', resolve, create, type, link } = options;
  if (!['both', 'pull', 'push'].includes(direction)) throw new Error('--direction 只能取 both、pull 或 push。');
  const push = direction !== 'pull',
    pull = direction !== 'push';
  const choices = parseResolutions(resolve);
  const plan = { changes: [], additions: [], creates: [], links: [], issues: [], notes: [] };
  const accounts = new Set(users.map((u) => u.account));
  const byId = new Map(current.map((t) => [t.id, t]));
  const seen = new Set(),
    byUid = new Map(tasks.map((t) => [t.uid, t]));
  const issue = (id, field, reason, values = {}) =>
    plan.issues.push({ id, name: byId.get(id)?.name || state.tasks[id]?.name || '', field, reason, ...values });
  const note = (id, reason) => plan.notes.push({ id, reason });
  if (type && !create) throw new Error('--type 只用于 --create。');
  if (create && (!push || link)) throw new Error('--create 不能和 pull 或 --link 同用。');
  const createSet = new Set(create ? create.split(',').map((x) => Number(positiveID(x, '新增 UID'))) : []);
  const linked = new Set();
  if (link) {
    if (!pull) throw new Error('--link 需要 pull 或 both 模式。');
    for (const pair of link.split(',')) {
      const m = /^([1-9]\d*):([1-9]\d*)$/.exec(pair);
      const ft = m && byUid.get(Number(m[1])),
        target = m && byId.get(m[2]);
      if (
        !ft ||
        !target ||
        state.tasks[target.id] ||
        ft.zentaoID ||
        ft.originalName ||
        ft.summary ||
        ft.multiAssigned ||
        ft.isNull ||
        !ft.uid ||
        ft.name !== target.name ||
        linked.has(ft.uid) ||
        seen.has(target.id)
      ) {
        throw new Error('关联须指定同名、未关联且属于当前迭代的任务，例如 --link=ProjectUID:禅道ID。');
      }
      linked.add(ft.uid);
      seen.add(target.id);
      plan.links.push({ uid: ft.uid, id: target.id, name: target.name });
      const file = local(ft),
        z = remote(target),
        diff = {};
      for (const k of fields) if (!equal(k, file[k], z[k])) diff[k] = z[k];
      if (Object.keys(diff).length)
        plan.changes.push({
          id: target.id,
          name: target.name,
          agreed: [],
          push: {},
          pull: diff,
          before: target,
          file,
        });
    }
  }
  const newNames = new Set(
    tasks.filter((t) => !t.zentaoID && !linked.has(t.uid) && !t.isNull && t.uid).map((t) => t.name)
  );
  const reservedNames = new Set(current.map((t) => t.name));
  const parents = new Set(current.map((t) => String(t.parent)));
  for (const ft of tasks) {
    const id = ft.zentaoID;
    if (!id) {
      if (createSet.delete(ft.uid)) {
        const entry = createEntry(ft, execution, type, accounts);
        if (reservedNames.has(ft.name)) {
          throw new Error('新增任务同名，已停止以免重复创建。请先核对禅道，已有对应任务时选择关联。');
        }
        reservedNames.add(ft.name);
        plan.creates.push(entry);
      } else if (ft.uid && !ft.isNull && !linked.has(ft.uid))
        note('UID ' + ft.uid, '仅保留在 Project，未自动创建「' + ft.name + '」');
      continue;
    }
    const base = state.tasks[id],
      raw = byId.get(id);
    if (seen.has(id) || ft.syncId !== state.syncId || !base || base.uid !== ft.uid) {
      throw new Error('任务 #' + id + ' 的批次、UID 或禅道 ID 不匹配。请用上次结果文件，勿改文本 1、文本 3。');
    }
    seen.add(id);
    if (!raw) {
      issue(id, 'task', '禅道未返回该任务，可能移出、删除或无权限。保留 Project 原行');
      continue;
    }
    const f = local(ft),
      z = remote(raw),
      b = remote(base),
      prev = base.local;
    // Project 另存时会重算 Work、工期百分比；部分未排期行还会补入内部占位日。
    // 无其他实际编辑证据时不将这些自动值推给禅道。
    const stableHours = equal('consumed', f.consumed, prev.consumed) && equal('left', f.left, prev.left);
    if (
      stableHours &&
      f.estimate != null &&
      f.consumed != null &&
      f.left != null &&
      !equal('estimate', f.estimate, prev.estimate) &&
      equal('estimate', f.estimate, f.consumed + f.left)
    ) {
      f.estimate = prev.estimate;
      note(id, 'Project 工时等于实际与剩余之和，保留禅道原估算');
    }
    if (
      stableHours &&
      f.progress != null &&
      f.progress < 100 &&
      (prev.progress < 100 || (ft.actualStart && prev.progress === 100 && f.left === 0)) &&
      ft.percentWorkComplete != null &&
      equal('progress', ft.percentWorkComplete, prev.progress) &&
      f.progress !== prev.progress
    ) {
      note(id, '只有工期完成度变动，禅道进度按实际和剩余工时计算');
      f.progress = prev.progress;
    }
    if (
      !prev.estStarted &&
      !prev.deadline &&
      f.estStarted &&
      f.estStarted === f.deadline &&
      f.estStarted === (execution.begin || '2000-01-03') &&
      stableHours
    ) {
      f.estStarted = f.deadline = '';
      note(id, '未排期任务与 Project 内部占位日相同，未写回日期');
    }
    const item = { id, name: z.name, push: {}, pull: {}, agreed: [], before: raw, file: f };
    const blocked = new Set();
    function block(k, reason, conflict = false) {
      blocked.add(k);
      issue(id, k, reason, { base: b[k], file: f[k], zentao: z[k], conflict });
      delete item.push[k];
      delete item.pull[k];
    }
    const summary = ft.summary || parents.has(id) || raw.isParent === '1';
    const terminal = ['closed', 'cancel'].includes(z.status);
    const actualParent = byUid.get(ft.parentUid)?.zentaoID || '0';
    if (String(Math.max(0, Number(raw.parent))) !== actualParent)
      note(id, '两端父任务不同，保留现有层级，不跨层级移动');
    for (const k of fields) {
      if (summary && !['name', 'assignedTo'].includes(k)) {
        if (!equal(k, z[k], b[k])) note(id, '汇总行 ' + labels[k] + ' 由 Project 根据子任务计算');
        continue;
      }
      if (f[k] == null) {
        if (prev[k] != null || !equal(k, z[k], b[k])) block(k, '文件缺少此字段，不按零值或空值写回');
        continue;
      }
      const fromFile = !equal(k, f[k], prev[k]);
      const fromServer = !equal(k, z[k], b[k]);
      if (!fromFile && !fromServer) continue;
      if (equal(k, f[k], z[k])) {
        item.agreed.push(k);
        continue;
      }
      const choice = fromFile && fromServer ? choices.get(id + '.' + k) : undefined;
      if ((choice === 'project' && !push) || (choice === 'zentao' && !pull))
        throw new Error('冲突选择与同步方向不一致。');
      if (choice) choices.delete(id + '.' + k);
      if (fromFile && fromServer && !choice) {
        block(k, '两端冲突，请逐字段选择 Project 或禅道', true);
        continue;
      }
      if (choice === 'zentao' || (!choice && fromServer)) {
        if (pull) item.pull[k] = z[k];
        else note(id, labels[k] + ' 待从禅道拉取');
        continue;
      }
      if (!push) {
        note(id, labels[k] + ' 只在 Project 改动，留待写回');
        continue;
      }
      if (terminal && ['assignedTo', 'consumed', 'left', 'progress'].includes(k)) {
        block(k, '终态任务不改派、不调整进度');
        continue;
      }
      if (k === 'assignedTo' && f[k] && !accounts.has(f[k])) {
        block(k, '请用有效禅道账号作为资源名称');
        continue;
      }
      if (k === 'name' && (!f[k].trim() || f[k].length > 255)) {
        block(k, '名称为空或超过 255 个字符');
        continue;
      }
      if (k === 'consumed' && f[k] < z[k]) {
        block(k, '已消耗工时不能减少');
        continue;
      }
      item.push[k] = f[k];
    }
    if (dates.some((k) => Object.hasOwn(item.push, k) || Object.hasOwn(item.pull, k))) {
      const bad =
        checkDates(
          { ...z, ...item.push },
          execution,
          dates.some((k) => Object.hasOwn(item.push, k))
        ) || checkDates({ ...f, ...item.pull }, execution, false);
      if (bad) for (const k of dates) if (k in item.push || k in item.pull) block(k, bad);
    }
    if (!summary && !terminal && push) {
      const has = (k) => Object.hasOwn(item.push, k);
      const finish = item.push.progress === 100 || (item.push.left === 0 && prev.left > 0);
      const activate =
        z.status === 'done' && (item.push.left > 0 || (prev.progress === 100 && item.push.progress < 100));
      const start = z.status === 'wait' && item.push.consumed > z.consumed;
      const kind = finish ? 'finish' : activate ? 'activate' : start ? 'start' : '';
      const values = { ...z, ...item.push };
      let reason;
      if (progressGroup.some(has) && (progressGroup.some((k) => blocked.has(k)) || b.status !== z.status)) {
        reason = '状态或关联工时已变，请先核对进度、消耗和剩余';
      } else if (
        kind &&
        (progressGroup.some((k) => k in item.pull) ||
          blocked.has('assignedTo') ||
          dates.some((k) => blocked.has(k)))
      ) {
        reason = '动作依赖的日期、人员或工时不一致，先解决冲突';
      } else if (kind && !['wait', 'doing', 'done'].includes(z.status)) reason = '当前状态不允许执行这个动作';
      else if (
        kind === 'finish' &&
        (z.status === 'done' || values.consumed <= z.consumed || values.left !== 0)
      ) {
        reason = '完成须有新增实际工时，且剩余为零。工具不会虚构本次消耗';
      } else if ((kind === 'activate' || kind === 'start') && !(values.left > 0))
        reason = '开始或激活须填写正数剩余工时';
      else if (kind === 'activate' && !values.assignedTo) reason = '重新激活须指派有效账号';
      else if (has('left') && !kind && values.left === 0) reason = '剩余为零需要明确完成动作';
      if (reason) {
        for (const k of progressGroup) if (has(k)) block(k, reason);
      } else if (kind) {
        const actual = (value) => (value && value.slice(0, 10) <= today ? value : '');
        const realStarted = z.realStarted || actual(ft.actualStart) || today + ' 09:00:00';
        const action =
          kind === 'finish'
            ? {
                consumed: values.consumed,
                currentConsumed: Number((values.consumed - z.consumed).toFixed(2)),
                realStarted,
                finishedDate: actual(ft.actualFinish) || today + ' 17:00:00',
              }
            : kind === 'activate'
              ? { left: values.left, assignedTo: values.assignedTo }
              : { consumed: values.consumed, left: values.left, realStarted };
        if (kind === 'finish' && action.finishedDate < action.realStarted) {
          for (const k of progressGroup) if (has(k)) block(k, '实际完成早于实际开始，请先核实真实时间');
        } else item.action = { kind, body: action };
        delete item.push.left;
        if (kind !== 'activate') delete item.push.consumed;
        if (kind === 'activate') delete item.push.assignedTo;
      }
      if (has('progress') && !kind && !has('left') && !has('consumed')) {
        block('progress', '禅道根据工时计算百分比，请调整实际和剩余工时');
      }
      delete item.push.progress;
    }
    if (z.status !== b.status && pull && !blocked.has('progress')) item.agreed.push('status');
    if (Object.keys(item.push).length || item.action || Object.keys(item.pull).length || item.agreed.length)
      plan.changes.push(item);
  }
  if (choices.size) throw new Error('选择的字段已无可处理差异，请重新预演。');
  if (createSet.size) throw new Error('新增 UID 不存在或已关联。');
  for (const id of Object.keys(state.tasks))
    if (!seen.has(id)) issue(id, 'task', 'Project 缺少原任务，不自动删除禅道任务');
  for (const t of current)
    if (!seen.has(t.id) && !state.tasks[t.id]) {
      if (newNames.has(t.name))
        issue(
          t.id,
          'task',
          '文件内有同名任务。确认是同一条时，请将它与禅道任务 #' + t.id + ' 关联。不同任务请先区分名称。'
        );
      else if (pull) plan.additions.push(t);
      else note(t.id, '禅道新增任务留待拉取');
    }
  return plan;
}
