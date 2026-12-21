/**
 * 人员核对纯函数。计划负责人、当前处理人、实际完成人分开比较。
 * 调用方负责将选择绑定到完整快照，仅在提交及读回成功后推进双方基线。
 */
const active = new Set(['wait', 'doing']);
const cancellation = new Set(['cancel', 'canceled', 'cancelled']);
const ended = new Set(['done', 'closed', ...cancellation]);
const plain = (s) => typeof s === 'string' && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (obj, key) => Object.hasOwn(obj, key);

// 用户接口的账号可能被包在 account 属性里。人员列表、显示名和 closed 不能充当执行账号。
function accountOf(value) {
  const s = object(value) ? value.account : value;
  return plain(s) && s.length <= 255 && s !== 'closed' && !/[\s,;，；]/.test(s) ? s : '';
}

/** 每个项目预演可复用一个解析器。精确账号优先，重名不可按返回顺序选人。 */
export function ownerDirectory(users = []) {
  const accounts = new Set(),
    names = new Map();
  for (const user of Array.isArray(users) ? users : []) {
    if (!object(user)) continue;
    const account = accountOf(user.account);
    if (!account) continue;
    accounts.add(account);
    const name = plain(user.realname) && user.realname.trim();
    if (name) names.set(name, names.has(name) && names.get(name) !== account ? null : account);
  }
  return (value) => {
    const key = plain(value) && value.trim();
    if (!key || key === 'closed') throw new Error('请填写计划负责人的禅道账号或姓名。');
    if (accounts.has(key)) return key;
    const account = names.get(key);
    if (account === null) throw new Error('计划负责人有重名，请填写准确的禅道账号。');
    if (!account) throw new Error('未找到计划负责人，请核对禅道账号。');
    return account;
  };
}

function resolvePerson(resolve, value) {
  try {
    return accountOf(resolve(value));
  } catch {
    return '';
  }
}

// 完成后可能先把任务派回验收人，关闭时再将 assignedTo 设为 closed。
// 两者都不能作为完成人。证据不足时保留疑点，绝不从工时、编辑人等字段猜测账号。
function evidence(task) {
  const status = task.status;
  const handler = accountOf(task.assignedTo);
  if (!ended.has(status)) {
    return { kind: 'work', source: handler ? 'assignedTo' : 'unknown', person: handler, handler };
  }
  const reason = task.closedReason || '';
  const finished = accountOf(task.finishedBy);
  const uncertain = task.ownerEvidence === 'uncertain';
  const at = plain(task.finishedDate) ? task.finishedDate.replace('T', ' ') : '';
  const cancelled = cancellation.has(status) || (status === 'closed' && cancellation.has(reason));
  if (cancelled && !finished && !at && !uncertain) {
    return { kind: 'cancel', source: 'unknown', person: '', handler };
  }
  if (uncertain || cancelled || (reason && reason !== 'done') || !finished) {
    return {
      kind: 'finish',
      source: 'unknown',
      person: '',
      handler,
      at,
      disputed: finished,
      conflict: uncertain || cancelled || !!(reason && reason !== 'done'),
    };
  }
  return { kind: 'finish', source: 'finishedBy', person: finished, handler, at };
}

/** 新拆分行没有原计划人可供三方核对，只有唯一的执行或完成证据才能初始化。 */
export function initialChildOwner({ task, users = [], resolve = ownerDirectory(users) } = {}) {
  // 这些短句由拆分核对页按任务号汇总成完整风险提示。
  const warn = (warning) => ({ owner: '', warning: warning.replace(/。$/, '') });
  if (!object(task) || !(active.has(task.status) || task.status === 'pause' || ended.has(task.status)))
    return warn('子任务状态不明，请人工核实负责人。');
  if (cancellation.has(task.status) || cancellation.has(task.closedReason))
    return warn('子任务已取消，负责人留空，请核对历史。');
  const { person, kind, conflict } = evidence(task);
  if (conflict || task.ownerEvidence === 'uncertain')
    return warn('子任务完成人证据不一致，负责人留空，请核查完成记录。');
  if (!person)
    return warn(
      kind === 'finish'
        ? '缺少可信的完成人，不能使用验收人代替。'
        : '子任务未指派或无法识别唯一处理人，负责人留空。',
    );
  if (resolvePerson(resolve, person) !== person) return warn('子任务人员账号无法从当前目录核实，负责人留空。');
  return { owner: person, warning: '' };
}

/**
 * action 为 push 时才允许以 to 改派禅道，pull 只更新 Project 计划人。
 * ack 包含“已确认保留计划”，即使没有 MPP 字段变化也须登记当前证据。
 * review/skip/issue 均不能推进人员基线。暂停或结束期间的人员变化通过
 * 显式保留或跳过处理，避免重开时把旧版曾暂存的负责人自动发回站点。
 */
export function ownerReview({
  row,
  local,
  task,
  remote,
  users = [],
  resolve = ownerDirectory(users),
  writable = false,
  summary = false,
  choice,
} = {}) {
  const result = (action, reason, extra = {}) => ({
    action,
    reason,
    source: 'unknown',
    candidate: '',
    projectAction: 'keep',
    ...extra,
  });
  if (!object(row)) return result('issue', '未读取到计划任务，请重新选择主计划。');
  if (summary || row.summary) return result('none', '汇总行保留计划负责人，执行人按子任务核对。');
  const plan = resolvePerson(resolve, row.owner);
  const invalid = () => result('issue', '计划负责人为空、重名或账号不可用，请填写一位有效的禅道账号。');
  if (!task && !local && !remote && !row.id) {
    if (!plan) return invalid();
    if (writable !== true) return result('issue', '当前执行不允许发布任务，请核对权限和状态。');
    return result('push', '按计划负责人首次指派。', { to: plan, projectAction: 'push' });
  }
  if (!object(task) || !object(local) || !object(remote))
    return result('issue', '缺少原负责人或禅道任务记录，请核对绑定关系。');
  if (!active.has(task.status) && !ended.has(task.status) && task.status !== 'pause')
    return result('issue', '任务状态无法识别，请先核实人员和状态。');

  const now = evidence(task),
    before = evidence(remote);
  // 站点返回的账号绝不能因为“恰好是另一个人的姓名”被换成另一个账号。
  const candidate = now.person && resolvePerson(resolve, now.person) === now.person ? now.person : '';
  const current = { source: now.source, candidate };
  const decide = (action, reason, extra = {}) => result(action, reason, { ...current, ...extra });
  const unchanged = () => decide('none', '人员记录无新变化。');
  const ack = () => decide('ack', '计划负责人和禅道工作账号一致。');
  const oldPlan = resolvePerson(resolve, local.owner);
  const textChanged = row.owner !== local.owner;
  const changed = textChanged && (!plan || plan !== oldPlan);
  const remoteChanged = now.handler !== before.handler;
  const legacy = !has(remote, 'finishedBy');
  // 升级时只重新检查旧版本从未核实的历史差异。不能把经理本轮刚改的人误当旧冲突。
  const legacyMismatch = legacy && has(task, 'finishedBy') && (!oldPlan || oldPlan !== before.person);

  function review(reason, { adopt = false, push = false } = {}) {
    const projectAction = push ? 'push' : 'keep';
    const available = adopt ? candidate : '';
    const options = available ? ['project', 'zentao', 'skip'] : ['project', 'skip'];
    const details = { projectAction, candidate: available };
    if (!options.includes(choice)) return decide('review', reason, { ...details, options });
    if (choice === 'skip') return decide('skip', '人员差异留待下次核对。', details);
    if (choice === 'zentao')
      return decide(
        'pull',
        now.kind === 'finish' ? '用实际完成人更新计划负责人。' : '用当前执行人更新计划负责人。',
        { ...details, to: available },
      );
    if (push) return decide('push', '按计划负责人改派禅道任务。', { ...details, to: plan });
    return decide('ack', '已核对并保留计划负责人，禅道人员记录不变。', details);
  }

  if (now.kind === 'finish') {
    // 同一次完成后进行验收、关闭，不把验收环节当作又一次改派。
    const newEvidence =
      legacy ||
      before.kind !== 'finish' ||
      before.person !== now.person ||
      before.at !== now.at ||
      before.disputed !== now.disputed ||
      !!before.conflict !== !!now.conflict;
    if (!newEvidence && !changed)
      return textChanged ? decide('ack', '人员账号未变，保留计划中的显示名称。') : unchanged();
    if (!now.person)
      return review(
        now.conflict
          ? '完成记录存在矛盾，请人工核实，不能使用验收人或关闭人代替完成人。'
          : '禅道未提供可核实的完成人，请人工核对完成记录。',
      );
    if (!candidate) return review('完成人账号在当前人员目录中不可核实，请人工确认。');
    if (plan === candidate) return ack();
    return review('实际完成人与计划负责人不一致，请核对完成记录。', { adopt: true });
  }

  if (now.kind === 'cancel') {
    if (changed || (now.handler && remoteChanged))
      return review('任务已取消，当前处理人不能代表实际完成人，请人工核对。');
    return unchanged();
  }

  const changedAtSite = remoteChanged || before.kind !== 'work' || legacyMismatch;
  if (!changed && !changedAtSite)
    return textChanged ? decide('ack', '人员账号未变，保留计划中的显示名称。') : unchanged();
  if (plan && plan === candidate) return ack();
  if (task.status === 'pause' || writable !== true)
    return review('任务暂停或当前执行不允许改派，请核实人员变化并保留计划或暂缓。');
  // 仅 Project 主动改人。原账号即使已离职，或一开始就未指派，只需校验新账号；
  // 缺失/无效响应不等于明确的空账号，当前仍须与上次的指派值一致。
  const unchangedAssignment =
    (now.handler && now.handler === before.handler) || (task.assignedTo === '' && remote.assignedTo === '');
  if (changed && !remoteChanged && active.has(remote.status) && unchangedAssignment) {
    if (!plan) return invalid();
    return decide('push', '按新计划负责人改派禅道任务。', { projectAction: 'push', to: plan });
  }
  if (!now.person) return review('禅道没有可用的执行账号，请人工核实当前指派。');
  if (!candidate) return review('禅道执行账号在当前人员目录中不可核实，请人工确认。');
  if (changed && !plan) return invalid();
  if (changed && remoteChanged && active.has(remote.status)) {
    return review('两端改为不同人员，请选择按计划改派或采用禅道当前执行人。', { adopt: true, push: true });
  }
  return review(
    active.has(remote.status)
      ? '禅道当前执行人与计划负责人不同，请核对是否更新计划。'
      : '任务恢复执行，请重新核对负责人，不自动沿用暂停或结束期间的改派。',
    { adopt: true },
  );
}
