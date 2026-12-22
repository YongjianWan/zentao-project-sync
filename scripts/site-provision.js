/**
 * 3.1 站点适配。仅使用当前会话的 v2 路由，不调用管理后台、不持久化人员详情。
 * 客户端以 rejected 区分未写入，uncertain 表示请求已发出但不能承诺结果。
 */
import { positiveID } from './config.js';
import {
  authInfo,
  checkChildParent,
  createTask,
  dateValue,
  getExecution,
  getProject,
  getTask,
  listMyProjects,
  listProjectExecutions,
  numStr,
  provisionApi as api,
} from './zentao-rest.js';

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clean = (v) => typeof v === 'string' && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v);
const off = (v) =>
  [undefined, null, false, 0, '', '0', 'no', 'false', '0000-00-00', '0000-00-00 00:00:00'].includes(v);
const values = (v, label) => {
  check(Array.isArray(v) || record(v), label + '不完整，请检查当前账号的读取权限及站点版本。');
  return Object.values(v);
};
const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const label = (kind) => (kind === 'project' ? '项目' : '执行');
function check(ok, reason, http = 409) {
  if (!ok) throw Object.assign(new Error(reason), { http });
}
function account(v) {
  check(
    clean(v) && v && v !== 'closed' && v.length <= 255 && !/[\s,;，；]/.test(v),
    '成员账号缺失或无效，请从公司人员目录重新选择。',
    400
  );
  return v;
}
function identities(rows) {
  check(Array.isArray(rows), '成员应为账号列表。', 400);
  return [...new Set(rows.map(account))];
}
function calendarDate(v, field) {
  check(typeof v === 'string' && v && dateValue(v, field) === v, field + '须提供有效日期。', 400);
  return v;
}
function unchanged(owner) {
  check(authInfo() === owner, '读取或提交期间登录身份已变化，请重新核对。');
}
function submitted(error, summary, extra = {}) {
  const http = error.http >= 400 ? error.http : 409;
  return Object.assign(new Error(summary + '，请在禅道核对后再继续，不要重复提交。'), {
    http,
    uncertain: true,
    ...extra,
  });
}
async function writing(fn) {
  try {
    return await fn(authInfo());
  } catch (error) {
    // 发出请求后所有不确定结果均由站点调用或读回流程明确标识。
    if (!error.uncertain) {
      error.rejected = true;
      error.uncertain = false;
      error.http ||= 400;
    }
    throw error;
  }
}

export async function checkCreatePermissions(kinds) {
  const owner = authInfo(), missing = [];
  const labels = { project:'创建项目', execution:'添加执行（迭代）', task:'创建任务' };
  for (const kind of new Set(kinds)) {
    unchanged(owner);
    try {
      await api.checkCreate(kind);
    } catch (e) {
      if (e.http !== 403) throw e;
      missing.push(labels[kind]);
    }
  }
  unchanged(owner);
  return missing;
}

export async function listInternalUsers() {
  const users = [];
  for (const row of await api.directory()) {
    // browseType=inside 仍可能被旧版本忽略，必须用响应中的人员类型复核。
    if (
      row.type !== 'inside' ||
      !off(row.deleted) ||
      !off(row.disabled) ||
      !off(row.left) ||
      !off(row.locked) ||
      !off(row.leaveDate) ||
      !off(row.resigned) ||
      ![undefined, null, '', 'normal', 'active', 'enabled', 'inside'].includes(row.status)
    )
      continue;
    const user = { account: account(row.account), realname: row.realname ?? '' };
    check(clean(user.realname), '人员姓名格式异常，请检查公司人员目录。');
    if (/^\d+$/.test(String(row.dept)) && Number.isSafeInteger(Number(row.dept)))
      user.dept = String(row.dept);
    if (clean(row.role) && row.role) user.role = row.role;
    users.push(user);
  }
  return users;
}
function option(row) {
  check(clean(row.name) && row.name.trim(), '项目集或产品缺少有效名称，已停止选择。');
  return { id: positiveID(row.id), name: row.name };
}
export async function listPrograms() {
  return (await api.programs()).filter((r) => r.type === 'program' && off(r.deleted)).map(option);
}
export async function listProducts(programID) {
  const program = programID === undefined ? undefined : positiveID(programID, '项目集 ID');
  return (await api.products())
    .filter((r) => off(r.deleted) && off(r.shadow) && (!program || String(r.program) === program))
    .map(option);
}

function parameters(kind, input, owner) {
  const isProject = kind === 'project';
  const keys = [
    'name',
    'begin',
    'end',
    'days',
    'PM',
    'products',
    ...(isProject ? ['model', 'parent'] : ['project', 'teamMembers']),
  ];
  check(
    record(input) && Object.keys(input).every((k) => keys.includes(k)),
    label(kind) + '包含不支持的创建字段。',
    400
  );
  const { name, begin, end, PM, days, products = [] } = input;
  check(
    clean(name) && name.trim() && name === name.trim() && name.length <= 255,
    '请核对' + label(kind) + '名称。',
    400
  );
  check(calendarDate(begin, '开始') <= calendarDate(end, '结束'), '开始日期不能晚于结束日期。', 400);
  check(account(PM) === owner.account, '项目经理必须与当前确认的登录账号一致。', 403);
  check(Array.isArray(products), '请选择有效的产品列表。', 400);
  const productIDs = [...new Set(products.map((p) => Number(positiveID(p, '产品 ID'))))];
  // 一些站点把富文本描述设为必填。仅从核对过的名称和时间生成，不推测财务分类。
  const title = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const desc = '由合序根据 Project 主计划创建' + label(kind) + '「' + title + '」。计划日期为 ' + begin + ' 至 ' + end + '。';
  const body = { name, begin, end, PM, products: productIDs, acl: 'private', desc };
  // days 源自实际工作日历，不按自然日或周末猜测。
  if (days !== undefined) {
    check(
      Number.isSafeInteger(days) && days >= 0 && days <= (Date.parse(end) - Date.parse(begin)) / 86400000 + 1,
      '可用工作天数应为计划周期内的非负整数。',
      400
    );
    body.days = days;
  }
  if (isProject) {
    check(input.model === 'scrum', '当前只支持创建 Scrum 项目。', 400);
    if (input.parent !== undefined) body.parent = Number(positiveID(input.parent, '项目集 ID'));
    // 禅道 22.2 省略 products 时可能关联默认产品，此处有意发送空数组。
    return { ...body, model: input.model, multiple: 'on', hasProduct: productIDs.length ? '1' : '0' };
  }
  const project = Number(positiveID(input.project, '所属项目 ID'));
  const teamMembers = identities([PM, ...identities(input.teamMembers ?? [])]);
  return { ...body, project, teamMembers, lifetime: 'short' };
}

function linkedProducts(raw, products) {
  const ids = values(raw, '产品关系')
    .map((v) => positiveID(v?.id, '关联产品 ID'))
    .sort();
  check(sameList(ids, products.map(String).sort()), '关联产品不符，请核对当前项目和所选产品。');
}
async function validateTarget(owner, kind, body) {
  const productIDs = body.products.map(String);
  if (kind === 'project') {
    if (body.parent) {
      const programs = await listPrograms();
      unchanged(owner);
      check(
        programs.some((p) => p.id === String(body.parent)),
        '所选项目集已不可用，请重新选择。'
      );
    }
    if (productIDs.length) {
      const products = await listProducts(body.parent);
      unchanged(owner);
      check(
        productIDs.every((id) => products.some((p) => p.id === id)),
        '产品不可见或与项目集不匹配，请重新选择。'
      );
    }
  } else {
    const project = await getProject(body.project);
    unchanged(owner);
    check(
      off(project.deleted) &&
        ['wait', 'doing'].includes(project.status) &&
        project.begin <= body.begin &&
        (project.end === '长期' || project.end >= body.end),
      '项目状态或日期范围不允许创建该执行，请核对所属项目。'
    );
    check(
      String(project.hasProduct) === (productIDs.length ? '1' : '0'),
      '执行和项目的产品范围不一致，请重新核对。'
    );
    if (productIDs.length) {
      const links = await api.projectProducts(body.project);
      unchanged(owner);
      check(String(links.project?.id) === String(body.project), '产品关系对应的项目不符。');
      const linked = values(links.linkedProducts, '项目产品关系').map((p) => positiveID(p.id));
      check(
        productIDs.every((id) => linked.includes(id)),
        '执行选择了当前项目没有关联的产品。'
      );
    }
    await eligible(owner, body.teamMembers, body.project);
  }
  const existing = kind === 'project' ? await listMyProjects() : await listProjectExecutions(body.project);
  unchanged(owner);
  check(
    !existing.some((x) => x.name.trim().toLowerCase() === body.name.toLowerCase()),
    '发现同名' + label(kind) + '，请核对已有对象，未重复创建。'
  );
  return new Set(existing.map((x) => String(x.id)));
}
// 新建回读和中断恢复共用同一套编号、归属和内容核对。只按编号取详情，不根据同名对象认领。
async function readProvision(owner, kind, id, body, allowMoreMembers = false) {
  const isProject = kind === 'project';
  const target = label(kind) + ' #' + id;
  unchanged(owner);
  const row = await (isProject ? getProject(id) : getExecution(id));
  unchanged(owner);
  check(off(row.deleted) && ['wait', 'doing'].includes(row.status), target + ' 已删除或状态不可用。');
  check(
    row.name === body.name && row.PM === body.PM && row.acl === body.acl,
    target + ' 的名称、项目经理或访问范围与原确认不符。'
  );
  check(
    row.begin === body.begin &&
      row.end === body.end &&
      (body.days === undefined || String(row.days) === String(body.days)),
    target + ' 的起止日期或可用工作天数与原确认不符。'
  );
  if (isProject) {
    check(
      row.model === body.model &&
        String(row.parent) === String(body.parent ?? 0) &&
        String(row.hasProduct) === body.hasProduct &&
        String(row.multiple) === '1',
      target + ' 的项目集、管理方式或产品设置与原确认不符。'
    );
    if (body.products.length) {
      const links = await api.projectProducts(id);
      unchanged(owner);
      check(String(links.project?.id) === id, '产品关系对应的项目编号不符。');
      linkedProducts(links.linkedProducts, body.products);
    }
  } else {
    check(
      String(row.project) === String(body.project) &&
        (row.parent == null || String(row.parent) === String(body.project)),
      target + ' 的所属项目或上级执行与原确认不符。'
    );
    check(
      row.hasProduct == null || String(row.hasProduct) === (body.products.length ? '1' : '0'),
      target + ' 的产品设置与原确认不符。'
    );
  }
  const team = await teamList(owner, kind, id);
  unchanged(owner);
  if (isProject) {
    // 项目创建请求只指定经理，后续独立步骤可增补其他人员。
    check(team.accounts.includes(body.PM), target + ' 的团队中缺少原项目经理。');
  } else {
    check(String(team.project) === String(body.project), target + ' 的团队所属项目不符。');
    const expected = body.teamMembers;
    check(
      expected.every((a) => team.accounts.includes(a)) &&
        (allowMoreMembers || team.accounts.length === expected.length),
      target + ' 的成员与确认名单不符。'
    );
    if (body.products.length || team.products != null) linkedProducts(team.products, body.products);
  }
  return { id };
}

/** 仅发出 GET。失败时保留待核实编号，由事务决定是否继续恢复。 */
export async function verifyProvision(kind, id, input, options = {}) {
  check(kind === 'project' || kind === 'execution', '请选择要核实的项目或执行。', 400);
  check(
    record(options) &&
      (options.allowMoreMembers === undefined || typeof options.allowMoreMembers === 'boolean'),
    '成员核实选项无效。',
    400
  );
  const target = positiveID(id, label(kind) + ' ID');
  const owner = authInfo();
  const body = parameters(kind, input, owner);
  try {
    return await readProvision(owner, kind, target, body, options.allowMoreMembers === true);
  } catch (error) {
    error.id = target;
    throw error;
  }
}

async function create(kind, input) {
  return writing(async (owner) => {
    const isProject = kind === 'project';
    const body = parameters(kind, input, owner);
    const prior = await validateTarget(owner, kind, body);
    unchanged(owner);
    const { id } = await (isProject ? api.createProject(body) : api.createExecution(body));
    try {
      check(!prior.has(id), '返回了已经存在的编号。');
      return await readProvision(owner, kind, id, body);
    } catch (error) {
      throw submitted(error, '已收到' + label(kind) + ' #' + id + '，但未核实编号、日期、归属或成员', { id });
    }
  });
}
export async function createProject(input) {
  return create('project', input);
}
export async function createExecution(input) {
  return create('execution', input);
}

function memberAccounts(rows, kind, id) {
  const names = rows
    .map((row) => {
      check(record(row) && row.type === kind && String(row.root) === id, '团队成员归属不符，已停止。');
      return account(row.account);
    })
    .sort();
  check(new Set(names).size === rows.length, '团队存在重复账号，已停止。');
  return names;
}
async function teamList(owner, kind, id) {
  unchanged(owner);
  const data = await api.team(kind, id);
  unchanged(owner);
  check(String(data[kind + 'ID']) === id, '成员列表的' + label(kind) + '编号不符，请检查当前项目。');
  const rows = values(data.teamMembers, '团队名单');
  check(String(data.recTotal) === String(rows.length), '成员列表数量不完整，已停止，请核对团队人员。');
  return {
    accounts: memberAccounts(rows, kind, id),
    canEdit: data.canBeChanged === true,
    project: data.projectID,
    products: data.products,
  };
}
async function eligible(owner, names, project, preserved = []) {
  const users = await listInternalUsers();
  unchanged(owner);
  check(
    names.every((a) => users.some((u) => u.account === a)),
    '有成员已不在内部在职目录，请核对账号，未提交。',
    400
  );
  if (project !== undefined) {
    const team = await listProjectMembers(project);
    unchanged(owner);
    check(
      names.every((a) => team.includes(a)),
      '请先将本次执行人员加入所属项目，再核对执行团队。'
    );
    check(
      preserved.every((a) => team.includes(a)),
      '原执行成员未全部加入所属项目，保存会连带增加项目人员，请先核实。'
    );
  }
}

const teamFields = ['account', 'role', 'days', 'hours', 'limited'];
function formRow(row) {
  check(
    clean(row.role) &&
      ['yes', 'no'].includes(row.limited) &&
      /^\d+$/.test(String(row.days)) &&
      numStr(row.hours, '成员可用工时') !== '',
    '成员角色、工作天数、工时或受限设置不完整，不能安全保存团队。'
  );
  return Object.fromEntries(teamFields.map((key) => [key, row[key]]));
}
function sameRow(a, b) {
  return (
    !!b &&
    teamFields.every((k) => (k === 'hours' ? numStr(a[k]) === numStr(b[k]) : String(a[k]) === String(b[k])))
  );
}
async function memberForm(owner, kind, id, expected, project) {
  unchanged(owner);
  const data = await api.team(kind, id, true);
  unchanged(owner);
  check(String(data[kind]?.id) === id, '管理表单打开了其他' + label(kind) + '，请核对。');
  if (kind === 'execution') {
    // 22.2 会将执行成员自动补进项目及上级执行，且可能补回执行负责人。
    check(
      String(data.execution.project) === String(project) && String(data.execution.parent) === String(project),
      '无法确认执行直属当前项目，保存可能同时修改上级团队，请先在禅道核对。'
    );
  } else {
    check(
      String(data.project.multiple) === '1',
      '当前项目可能与内置执行共用团队，不能单独变更项目成员，请先在禅道核对。'
    );
  }
  const entries = values(data.teamMembers, '团队管理表单');
  const rows =
    kind === 'project'
      ? values(data.currentMembers, '项目原有成员')
      : entries.filter((r) => r?.account !== '');
  check(sameList(memberAccounts(rows, kind, id), expected), '团队名单与管理表单不一致，请重新检查。');
  const members = new Map(rows.map((row) => [row.account, formRow(row)]));
  const add = (names) => {
    if (kind === 'execution') {
      const principals = ['PM', 'PO', 'QD', 'RD', 'openedBy'].map((k) => data.execution[k]).filter(Boolean);
      check(
        principals.every((a) => members.has(a) || names.includes(a)),
        '站点保存时可能自动加入未确认的执行负责人，请先在禅道核对。'
      );
    }
    const defaults = entries.find((row) => row?.account === '');
    check(defaults && record(data.roles), '无法取得站点默认的成员设置，请先核对团队。');
    const options = values(data.userItems, '可选团队成员');
    for (const name of names) {
      // The team picker may serialize a numeric account as a number. Never
      // coerce the directory string: leading zeroes distinguish real accounts.
      const found = options.filter((option) => {
        const value = option?.value;
        return value === name || (Number.isSafeInteger(value) && value >= 0 && String(value) === name);
      });
      check(
        found.length === 1 && off(found[0].disabled),
        '有成员在本团队不可选，未提交。请核对账号和权限。',
        403
      );
      const role = Object.hasOwn(data.roles, name) ? data.roles[name] : defaults.role;
      members.set(name, formRow({ ...defaults, account: name, role }));
    }
  };
  return { members, add };
}
function assertRows(expected, actual) {
  check(
    expected.size === actual.size && [...expected].every(([name, row]) => sameRow(row, actual.get(name))),
    '团队成员、角色、可用工时或受限设置发生变化，请重新核对。'
  );
}
async function ensure(kind, rawID, accounts) {
  return writing(async (owner) => {
    const id = positiveID(rawID, label(kind) + ' ID');
    const names = identities(accounts);
    const initial = await teamList(owner, kind, id);
    const before = initial.accounts;
    const existing = names.filter((a) => before.includes(a));
    const added = names.filter((a) => !before.includes(a));
    if (!added.length) return { before, added, existing, after: before.slice() };
    check(initial.canEdit, '当前账号无权管理' + label(kind) + '团队，未提交人员变更。', 403);
    const project = kind === 'execution' ? positiveID(initial.project, '所属项目 ID') : undefined;
    await eligible(owner, added, project, before);
    const first = await memberForm(owner, kind, id, before, project);
    const original = new Map(first.members);
    first.add(added);
    // 22.2 表单会整体替换成员，提交前同时核实人员与原始属性。执行列表中的天数和工时包含显示单位。
    const latest = await teamList(owner, kind, id);
    check(
      latest.canEdit &&
        String(latest.project) === String(initial.project) &&
        sameList(before, latest.accounts),
      '团队或编辑权限有变化，未提交，请重新检查。'
    );
    const final = await memberForm(owner, kind, id, before, project);
    final.add(added);
    assertRows(first.members, final.members);
    const payload = Object.fromEntries(
      teamFields.map((k) => [k, [...final.members.values()].map((row) => row[k])])
    );
    unchanged(owner);
    const result = await api.team(kind, id, true, payload);
    try {
      // 团队管理是全量保存，业务失败也要检查原成员是否仍在。
      check(!result.ok || result.body.status === 'success', '站点没有明确确认保存。');
      const after = (await teamList(owner, kind, id)).accounts;
      const expected = result.ok ? final.members : original;
      check(sameList(after, [...expected.keys()].sort()), '读回团队成员不符。');
      assertRows(expected, (await memberForm(owner, kind, id, after, project)).members);
      if (result.ok) return { before, added, existing, after };
    } catch (error) {
      throw submitted(error, label(kind) + ' #' + id + ' 的团队修改已提交，但成员或既有属性未完整核实', {
        id,
      });
    }
    throw Object.assign(new Error(result.body.error), { http: result.http >= 400 ? result.http : 400 });
  });
}
export async function listProjectMembers(projectID) {
  return (await teamList(authInfo(), 'project', positiveID(projectID, '项目 ID'))).accounts;
}
export async function listExecutionMembers(executionID) {
  return (await teamList(authInfo(), 'execution', positiveID(executionID, '执行 ID'))).accounts;
}
export async function ensureProjectMembers(projectID, accounts) {
  return ensure('project', projectID, accounts);
}
export async function ensureExecutionMembers(executionID, accounts) {
  return ensure('execution', executionID, accounts);
}

export async function createChildTasks(parentID, items) {
  return writing(async (owner) => {
    const parent = positiveID(parentID, '父任务 ID');
    check(Array.isArray(items) && items.length, '请选择需要创建的子任务。', 400);
    const tasks = items.map((item) => {
      check(
        record(item) && (!Object.hasOwn(item, 'parent') || positiveID(item.parent) === parent),
        '子任务所属父编号不符，请重新核对。',
        400
      );
      return { ...item, parent: Number(parent) };
    });
    const root = await getTask(parent);
    unchanged(owner);
    const names = new Set();
    let expected;
    for (const task of tasks) {
      expected = checkChildParent(root, task);
      names.add(task.name.trim().toLowerCase());
    }
    check(names.size === tasks.length, '本次有同名子任务，请区分名称再提交。', 400);
    const created = [];
    try {
      for (const task of tasks) {
        unchanged(owner);
        // 每次写入前后都重新读取父清单，按真实子 ID 检查详情，绝不以数组下标配对。
        const { id } = await createTask(task, expected);
        expected.add(id);
        created.push({ id, parent, execution: root.execution });
      }
    } catch (error) {
      error.created = created;
      throw error;
    }
    return created;
  });
}

export async function listTaskEfforts(taskID) {
  const owner = authInfo();
  const id = positiveID(taskID, '任务 ID');
  const data = await api.efforts(id);
  unchanged(owner);
  check(String(data.task?.id) === id, '工时记录所属任务不符，不能确认报工。');
  const entries = values(data.efforts, '任务工时明细');
  const total = data.pager?.recTotal ?? data.recTotal;
  check(
    (total == null || String(total) === String(entries.length)) && !(Number(data.pager?.pageTotal) > 1),
    '工时日志未完整返回，无法确认按人或按天消耗。'
  );
  const seen = new Set();
  const efforts = entries.map((e) => {
    const key = positiveID(e?.id, '工时记录 ID');
    check(
      !seen.has(key) && e.objectType === 'task' && String(e.objectID) === id && off(e.deleted),
      '工时记录重复、已删除或所属任务不符。'
    );
    seen.add(key);
    check(
      numStr(e.consumed) !== '' && numStr(e.left) !== '' && typeof e.work === 'string',
      '工时记录缺少消耗、剩余或工作内容，请在禅道核对。'
    );
    return {
      id: key,
      account: account(e.account),
      date: calendarDate(e.date, '报工日期'),
      consumed: Number(e.consumed),
      left: Number(e.left),
      work: e.work,
    };
  });
  const consumed = numStr(data.task.consumed);
  check(
    consumed === '' || Math.abs(efforts.reduce((sum, e) => sum + e.consumed, 0) - Number(consumed)) < 0.00001,
    '工时明细与累计消耗不一致，无法可靠确认每人报工，请在禅道核对。'
  );
  return efforts;
}
