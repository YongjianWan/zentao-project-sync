/**
 * 禅道 → Project 增量合并。只接收经三方比对确认的改动，绝不把原始项目
 * 经 DProject 全量序列化（那会丢掉未知字段、工作分配、依赖等本地信息）。
 * 纯函数，不读写文件。调用方在提交基线前需比对合并结果与本次预演目标。
 */
import {
  buildMSPDI, hoursToMinutes, scheduleDates, scheduleMinutes, effortUnits, SYNC_ID_FIELD, ZENTAO_ID_FIELD, ZENTAO_NAME_FIELD,
} from './mspdi.js';
import coerce from '../vendor/dproject/src/types/coerce.js';
import { parseProjectXML } from './xml-tree.js';
import { many, one, get, add, element, set, render } from './merge-xml.js';

const EXTENSIONS = [
  [ZENTAO_ID_FIELD, 'Text1', '禅道任务ID'],
  [ZENTAO_NAME_FIELD, 'Text2', '禅道任务名'],
  [SYNC_ID_FIELD, 'Text3', '禅道同步批次'],
];
const WORK = { estimate: 'Work', left: 'RemainingWork', consumed: 'ActualWork' };
const DATES = { estStarted: 'Start', deadline: 'Finish' };
const FIELDS = new Set(['name', 'assignedTo', 'progress', ...Object.keys(WORK), ...Object.keys(DATES)]);

function attribute(row, field) {
  const matches = many(row, 'ExtendedAttribute').filter(a => get(a, 'FieldID') === field);
  if (matches.length > 1) throw new Error(`Project 的自定义字段 ${field} 重复，请清理后再试。`);
  return matches[0];
}

function setAttribute(row, field, value) {
  const attr = attribute(row, field) || add(row, 'ExtendedAttribute', { FieldID: field });
  set(attr, 'Value', value);
}

function idOf(row) {
  return get(attribute(row, ZENTAO_ID_FIELD), 'Value');
}

function nextNumber(rows, key = 'UID') {
  let n = 0;
  for (const row of rows) n = Math.max(n, Number(get(row, key)));
  return () => {
    if (!Number.isSafeInteger(n) || n >= 2147483647) {
      throw new Error(`Project 的 ${key} 超出可用范围，无法为新增行分配编号。`);
    }
    return ++n;
  };
}

function bind(byId, row, id) {
  const key = String(id);
  if (!/^[1-9]\d*$/.test(key) || !Number.isSafeInteger(Number(key))) {
    throw new Error('禅道任务 ID 无效，无法建立 Project 关联。');
  }
  if (byId.has(key)) throw new Error(`禅道任务 #${key} 重复，无法确定目标行。`);
  byId.set(key, row);
}

const enabled = value => /^(?:1|true)$/i.test(value);
const minutes = (row, field) => coerce.asDurationMinutes(get(row, field));
const duration = min => `PT${Math.floor(min / 60)}H${min % 60}M0S`;
const units = row => effortUnits(
  minutes(row, 'ActualWork') + minutes(row, 'RemainingWork'),
  minutes(row, 'Duration'),
);

// Project 导出后会附带分时工时与实际开始/完成时间。旧缓存与新排期同时保留，
// 下一次导入会导致 Project 自动把完成度归零或把工期延长。只刷新手动排期的
// 均匀分配，保留基线、成本、自定义时间序列等，无法无损推算的工作安排需人工核对。
function refreshSchedule(row, fields, task) {
  if (!enabled(get(task, 'Manual'))) return;
  const dates = 'estStarted' in fields || 'deadline' in fields;
  const work = Object.keys(WORK).some(key => Object.hasOwn(fields, key));
  if (!dates && !work && !('progress' in fields)) return;
  const stop = get(row, 'Stop');
  const resume = get(row, 'Resume');
  if (Number(get(row, 'WorkContour')) > 0 || (stop && resume && stop !== resume)) {
    throw new Error(`任务 #${idOf(task)} 具有非均匀或拆分的工作分配，请在 Project 核对排期后再同步。`);
  }
  const derived = row === task ? ['11'] : ['1', '2'];
  for (const data of many(row, 'TimephasedData')) {
    if (derived.includes(get(data, 'Type'))) data.removed = true;
  }
  if (stop && stop === resume) {
    set(row, 'Stop', null);
    set(row, 'Resume', null);
  }
  if (row !== task) {
    if (dates || work) set(row, 'Units', units(task));
    return;
  }
  const done = minutes(row, 'ActualWork');
  const total = done + minutes(row, 'RemainingWork');
  const fallback = Math.round(Math.max(minutes(row, 'Work'), total));
  const span = dates ? scheduleMinutes(get(row, 'Start'), get(row, 'Finish'), fallback)
    : Math.round(minutes(row, 'Duration'));
  if (dates) {
    set(row, 'Duration', duration(span));
    set(row, 'ManualDuration', span ? duration(span) : null);
    set(row, 'DurationText', span ? null : '待定');
  }
  const actual = Math.round(span * (total ? done / total : Number(get(row, 'PercentComplete')) / 100));
  set(row, 'ActualDuration', duration(actual));
  set(row, 'RemainingDuration', duration(span - actual));
}

function updateDates(row, fields, task, anchor) {
  if (!('estStarted' in fields || 'deadline' in fields)) return;
  const manual = enabled(get(task, 'Manual'));
  // Project 仍需一对内部日期来计算未排期的工时。若只填一端，让另一端
  // 跟随它。两端清空时使用迭代开始日，界面及同步层只读「待定」标记。
  const previous = name => get(task, name).slice(0, 10);
  const visible = name => manual && get(task, name + 'Text') ? '' : previous(name);
  const start = fields.estStarted ?? visible('Start');
  const finish = fields.deadline ?? visible('Finish');
  for (const key of Object.keys(DATES)) {
    if (!Object.hasOwn(fields, key)) continue;
    const date = fields[key];
    if (date !== '' && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) {
      throw new Error(`禅道的 ${key} 日期无效，已停止合并。`);
    }
  }
  const internalDates = scheduleDates(start, finish, anchor);
  for (const [key, name] of Object.entries(DATES)) {
    if (!Object.hasOwn(fields, key) && (!manual || visible(name))) continue;
    const date = Object.hasOwn(fields, key) ? fields[key] : '';
    const fallback = name === 'Start' ? 'T08:00:00' : 'T17:00:00';
    const time = date && !get(task, name + 'Text') ? get(row, name).slice(10) || fallback : fallback;
    if (manual && get(row, 'Actual' + name)) {
      if (get(row, 'Actual' + name) !== get(row, name)) {
        throw new Error(`任务 #${idOf(task)} 的实际日期与排期不同，请先在 Project 核对，避免覆盖实际记录。`);
      }
      set(row, 'Actual' + name, null);
    }
    const effective = manual ? internalDates[name.toLowerCase()] : date;
    const internal = effective ? effective + time : null;
    set(row, name, internal);
    if (row === task && manual) set(row, name + 'Text', date ? null : '待定');
    if ((row === task && manual) || one(row, 'Manual' + name)) set(row, 'Manual' + name, internal);
  }
  if (get(row, 'Start') && get(row, 'Finish') && get(row, 'Start') > get(row, 'Finish')) {
    throw new Error(`Project 的任务 UID ${get(row, 'TaskUID') || get(row, 'UID')} 合并后完成早于开始，请先核对两端日期。`);
  }
}

function schedule(row, fields, task, anchor = get(task, 'Start')) {
  updateDates(row, fields, task, anchor);
  for (const [key, name] of Object.entries(WORK)) {
    if (!Object.hasOwn(fields, key)) continue;
    if (fields[key] == null || fields[key] === '') {
      throw new Error(`禅道的 ${key} 工时无效，已停止合并。`);
    }
    set(row, name, duration(hoursToMinutes(fields[key])));
  }
  if (Object.hasOwn(fields, 'progress')) {
    const pct = Number(fields.progress);
    if (!/^\d+(?:\.\d+)?$/.test(String(fields.progress)) || !Number.isFinite(pct) || pct > 100) {
      throw new Error('禅道的完成度应在 0 到 100 之间。');
    }
    if (row.name === 'Task') set(row, 'PercentComplete', Math.round(pct));
    set(row, 'PercentWorkComplete', Math.round(pct));
  }
  refreshSchedule(row, fields, task);
}

// 每项分配按任务 UID 找回。改派时只替换 ResourceUID，撤销指派也保留原分配
// 及其备注，使用 Project 的“未指派”资源 UID。多项分配不猜测该改哪一条。
function assignmentEditor(root, users) {
  const resources = many(one(root, 'Resources'), 'Resource');
  const assignments = many(one(root, 'Assignments'), 'Assignment');
  const byAccount = new Map();
  const byTask = new Map();
  const realName = new Map(users.map(u => [u.account, u.realname]));
  const newUid = nextNumber(resources);
  const newId = nextNumber(resources, 'ID');
  const newAssignmentUid = nextNumber(assignments);
  for (const resource of resources) {
    if (Number(get(resource, 'UID')) <= 0) continue;
    const key = get(resource, 'Name').toLowerCase();
    byAccount.set(key, byAccount.has(key) ? null : resource);
  }
  for (const assignment of assignments) {
    const key = get(assignment, 'TaskUID');
    byTask.set(key, byTask.has(key) ? null : assignment);
  }
  function resourceUid(account) {
    if (account === 'closed' || account === '') return -65535;
    if (typeof account !== 'string' || !account.trim() || account !== account.trim()) {
      throw new Error('指派人账号为空或格式无效，请核对禅道账号。');
    }
    const key = account.toLowerCase();
    let resource = byAccount.get(key);
    if (resource === undefined) {
      const group = one(root, 'Resources') || add(root, 'Resources');
      resource = add(group, 'Resource', {
        UID: newUid(), ID: newId(), Name: account, Type: 1, Initials: account,
        Group: realName.get(account) || '', MaxUnits: 1,
      });
      byAccount.set(key, resource);
    }
    if (!resource || get(resource, 'Name') !== account ||
        !['', '1'].includes(get(resource, 'Type')) || ['1', 'true'].includes(get(resource, 'IsInactive'))) {
      throw new Error(`资源“${account}”重名、不可用或类型不符，请先在 Project 中核对该资源。`);
    }
    return get(resource, 'UID');
  }
  return (row, fields) => {
    const uid = get(row, 'UID');
    const assignment = byTask.get(uid);
    if (assignment === null) throw new Error(`任务 #${idOf(row)} 有多项资源分配，无法安全合并工时或指派人。`);
    const target = Object.hasOwn(fields, 'assignedTo') ? resourceUid(fields.assignedTo) : undefined;
    if (assignment) {
      if (target != null) set(assignment, 'ResourceUID', target);
      schedule(assignment, fields, row);
    } else if (Number(target) > 0 || (!enabled(get(row, 'Summary')) && (target != null || one(root, 'Assignments')))) {
      const group = one(root, 'Assignments') || add(root, 'Assignments');
      const added = add(group, 'Assignment', {
        UID: newAssignmentUid(), TaskUID: uid, ResourceUID: target ?? -65535, Units: units(row),
      });
      for (const field of ['Start', 'Finish', 'Work', 'RemainingWork', 'ActualWork', 'PercentWorkComplete']) {
        if (get(row, field)) set(added, field, get(row, field));
      }
      byTask.set(uid, added);
    }
  };
}

// 新增任务复用导出模板。现有任务不经此路径，UID 和前置依赖引用都不更换。
function copyTemplate(parent, template) {
  const node = element(parent, template.name);
  node.text = template.text;
  node.children = template.children.map(child => copyTemplate(node, child));
  return node;
}

function appendTasks(group, byId, editAssignment, options) {
  const { additions, ...settings } = options;
  const incoming = new Map(additions.map(t => [String(t.id), t]));
  const { xml } = buildMSPDI({ ...settings, tasks: additions });
  const templates = many(one(parseProjectXML(xml), 'Tasks'), 'Task');
  if (templates.length !== additions.length) throw new Error('禅道新增任务数量不一致，已停止合并。');
  const nextUid = nextNumber(many(group, 'Task'));
  const children = new Map();
  for (const template of templates) {
    const row = copyTemplate(group, template);
    const id = idOf(row);
    bind(byId, row, id);
    const task = incoming.get(id);
    const parent = Number(task.parent) > 0 ? String(task.parent) : '';
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row);
    set(row, 'UID', nextUid());
    editAssignment(row, { assignedTo: task.assignedTo ?? '' });
  }
  for (const parent of children.keys()) {
    if (parent && !byId.has(parent)) throw new Error(`Project 中找不到父任务 #${parent}，请先恢复该行。`);
  }

  // 在原父行最后一个后代之后插入。即使已有子行是本地新增、没有禅道 ID，
  // 也不会被移到其他父节点。只顺延受影响的行号 ID，不重排原来的 UID。
  let lastID = 0;
  let inserted = 0;
  const rows = [];
  function appendChildren(parent, level) {
    const siblings = children.get(parent);
    if (!siblings) return;
    if (level > 128) throw new Error('新增任务层级过深，请先检查父子关系。');
    if (parent) set(byId.get(parent), 'Summary', 1);
    for (const task of siblings) {
      rows.push(task);
      set(task, 'OutlineLevel', level);
      set(task, 'ID', ++lastID);
      inserted++;
      appendChildren(idOf(task), level + 1);
    }
  }
  const ancestors = [];
  function closeUntil(level) {
    while (ancestors.length && ancestors.at(-1).level >= level) {
      const previous = ancestors.pop();
      appendChildren(previous.id, previous.level + 1);
    }
  }
  for (const row of group.children) {
    if (row.name === 'Task') {
      const level = Number(get(row, 'OutlineLevel') || '1');
      if (!['1', 'true'].includes(get(row, 'IsNull'))) {
        closeUntil(level);
        const id = idOf(row);
        if (id) ancestors.push({ id, level });
      }
      const currentID = get(row, 'ID');
      const rowID = currentID ? Number(currentID) + inserted : lastID + 1;
      if (rows.length && rowID <= lastID) throw new Error('Project 的行号 ID 不按顺序，无法安全插入子任务。');
      lastID = rowID;
      if (inserted) set(row, 'ID', lastID);
    }
    rows.push(row);
  }
  closeUntil(0);
  appendChildren('', 1);
  if (inserted !== additions.length) throw new Error('新增任务层级异常，请检查父任务是否成环。');
  group.children = rows;
}

export function mergeMSPDI(xmlText, {
  updates = [], additions = [], links = [], syncId, execution = {}, users = [], projectID,
}) {
  if (typeof syncId !== 'string' || !syncId || syncId.trim() !== syncId || syncId.length > 255) {
    throw new Error('合并 Project 文件需要有效的同步批次。');
  }
  const root = parseProjectXML(xmlText);
  const group = one(root, 'Tasks') || add(root, 'Tasks');
  const byId = new Map();
  const byUid = new Map();
  for (const row of many(group, 'Task')) {
    const uid = get(row, 'UID');
    if (!uid || byUid.has(uid)) throw new Error('Project 的任务 UID 缺失或重复，无法合并。');
    byUid.set(uid, row);
    const id = idOf(row);
    if (id) bind(byId, row, id);
  }
  for (const { uid, id, name } of links) {
    const row = byUid.get(String(uid));
    if (!row || Number(uid) <= 0 || idOf(row) || ['1', 'true'].includes(get(row, 'IsNull'))) {
      throw new Error(`Project 任务 UID ${uid} 不存在、为空行或已有禅道关联，无法绑定 #${id}。`);
    }
    if (get(attribute(row, ZENTAO_NAME_FIELD), 'Value') || get(attribute(row, SYNC_ID_FIELD), 'Value')) {
      throw new Error(`Project 任务 UID ${uid} 的文本 2 或文本 3 已有内容，请核对关联后再创建。`);
    }
    // 其他排期工具导出的简写任务可能只带起止日期。缺排程方式和工期时，
    // Project 重开会把起始日改成迭代首日。只给这类普通新关联行补全手动排期。
    // 已明确的自动排程、约束、前置任务和分时分配都不改。
    if (!one(row,'Manual') && !one(row,'Duration') && get(row,'Start') && get(row,'Finish') &&
        !many(row,'PredecessorLink').length && !Number(get(row,'ConstraintType')) &&
        !enabled(get(row,'Summary')) && !enabled(get(row,'Milestone')) &&
        !many(row,'TimephasedData').length && !minutes(row,'ActualWork')) {
      set(row,'Manual',1);
      set(row,'ManualStart',get(row,'Start'));
      set(row,'ManualFinish',get(row,'Finish'));
      refreshSchedule(row,{estStarted:get(row,'Start')},row);
    }
    bind(byId, row, id);
    setAttribute(row, ZENTAO_ID_FIELD, id);
    setAttribute(row, ZENTAO_NAME_FIELD, name ?? get(row, 'Name'));
  }

  const editAssignment = assignmentEditor(root, users);
  if (additions.length) appendTasks(group, byId, editAssignment, { additions, syncId, execution, users, projectID });
  const updated = new Set();
  for (const { id, fields } of updates) {
    const row = byId.get(String(id));
    if (!row || updated.has(row)) throw new Error(`任务 #${id} 在 Project 中缺失或重复提交了更新。`);
    updated.add(row);
    for (const key of Object.keys(fields)) {
      if (!FIELDS.has(key)) throw new Error(`任务 #${id} 的 ${key} 不能合并到 Project。`);
    }
    if (Object.hasOwn(fields, 'name')) {
      if (typeof fields.name !== 'string' || !fields.name.trim()) throw new Error(`任务 #${id} 的名称不能为空。`);
      set(row, 'Name', fields.name);
      setAttribute(row, ZENTAO_NAME_FIELD, fields.name);
    }
    if (Object.keys(fields).some(key => key !== 'name')) {
      schedule(row, fields, row, execution.begin || get(root, 'StartDate'));
      editAssignment(row, fields);
    }
  }
  const defs = one(root, 'ExtendedAttributes') || add(root, 'ExtendedAttributes');
  for (const [FieldID, FieldName, Alias] of EXTENSIONS) {
    if (!attribute(defs, FieldID)) add(defs, 'ExtendedAttribute', { FieldID, FieldName, Alias });
  }
  if (!get(root, 'Subject') || get(root, 'Subject').startsWith('zentao-sync:')) {
    set(root, 'Subject', 'zentao-sync:' + syncId);
  }
  for (const row of byId.values()) setAttribute(row, SYNC_ID_FIELD, syncId);
  return render(xmlText, root);
}
