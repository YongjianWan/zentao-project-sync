/**
 * MSPDI（MS Project XML）文件层：读禅道任务 → 生成 XML；解析 XML → 得到 Project 里的任务。
 *
 * 为什么是 MSPDI：MS Project 的「另存为 → XML 格式」就是这个格式；第三方工具
 * （ProjectLibre、GanttProject、MPXJ、dproject）都能读，不装 Project 也能校验。
 * 禅道 ID 用「任务自定义字段 Text1」携带（FieldID 188743731），Project 里显示为
 * 「文本1」列。Text2、Text3 分别记录原名与本次导出的标识。
 *
 * 日期用 "YYYY-MM-DDT08:00:00"（xsd:dateTime，无时区后缀）。MS Project 读无后缀的时间
 * 按本地时区；加 Z 反而按 UTC 落小时，跨时区打开会漂。
 * 工作日历：周一至周五 8:00-12:00 / 13:00-17:00，共 8 小时/天。禅道按「工时」记，
 * 与 Project 按「工期×每日工时」的换算基准必须一致，这里统一 8h/天。
 */
import DProject from '../vendor/dproject/dproject.js';
import parser from '../vendor/dproject/src/parser.js';
import normalizer from '../vendor/dproject/src/normalizer.js';
import { parseProjectXML, assertXMLText } from './xml-tree.js';

/** 禅道任务 ID 在 XML 里用的自定义字段 FieldID（Text1）。 */
export const ZENTAO_ID_FIELD = '188743731';
/** Text2：禅道原名（在 Project 里改了任务名后仍可按 ID 找回）。 */
// 任务 Text1、Text2、Text3 在 PjField 中并不连续，188743732 是 Start1。
// https://learn.microsoft.com/en-us/office/vba/api/project.pjfield
export const ZENTAO_NAME_FIELD = '188743734';
export const SYNC_ID_FIELD = '188743737';

export const HOURS_PER_DAY = 8;
const DAY_START = 'T08:00:00';
const DAY_END = 'T17:00:00';

/** 工时按分钟导出。未设为零，异常值拒绝，绝不把负数当成完成信号。 */
export function hoursToMinutes(v) {
  if (v === null || v === undefined || v === '') return 0;
  const n = Math.round(Number(v) * 60);
  if (!['string', 'number'].includes(typeof v) || !/^\d+(?:\.\d+)?$/.test(String(v)) || !Number.isSafeInteger(n)) {
    throw new Error('工时必须是有效的非负数。');
  }
  return n;
}

export function minutesToHours(m) {
  return Number((Number(m || 0) / 60).toFixed(2));
}

function clampPct(v) {
  const n = Number(v);
  if (v == null || v === '') return 0;
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('完成度必须在 0 到 100 之间。');
  return Math.round(n);
}

function dateOnly(value, label) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || value.startsWith('0000-')) throw new Error(`${label} 日期无效。`);
  const match = /^(\d{4}-\d\d-\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?)?$/.exec(value);
  const date = match && new Date(match[1]);
  if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) {
    throw new Error(`${label} 日期无效，请检查年月日和时间。`);
  }
  return match[1];
}

function actualTimestamp(value, label) {
  if (!value) return '';
  dateOnly(value, label);
  // 只返回文件明确提供的本地时分秒。日期或带时区的值没有可靠的禅道本地时刻。
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)
    ? value.slice(0, 19).replace('T', ' ') : '';
}

function positiveId(id) {
  return ['string', 'number'].includes(typeof id) && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
}

// 工作日历与下方 calendars 一致。两端日期都包含在内，跨周按整周+余天计算。
export function scheduleMinutes(start, finish, fallbackMin) {
  if (!start || !finish) return fallbackMin;
  const from = new Date(start.slice(0, 10));
  const days = 1 + (new Date(finish.slice(0, 10)) - from) / 86400000;
  let working = Math.floor(days / 7) * 5;
  for (let k = 0; k < days % 7; k++) {
    const day = (from.getUTCDay() + k) % 7;
    if (day > 0 && day < 6) working++;
  }
  return working > 0 ? working * HOURS_PER_DAY * 60 : fallbackMin;
}

export function effortUnits(workMin, durationMin) {
  return durationMin > 0 && workMin > 0 ? workMin / durationMin : 1;
}

// 未排期时仍需内部日期以保存未指派任务的工时。优先用迭代起始日，
// 若迭代也没有日期，则使用固定周一。StartText/FinishText 保留“待定”语义。
export function scheduleDates(start, finish, anchor) {
  const day = (value) => (value || '').slice(0, 10);
  const placeholder = day(start) || day(finish) || day(anchor) || '2000-01-03';
  return { start: day(start) || placeholder, finish: day(finish) || placeholder };
}

/**
 * 由禅道任务（REST 任务字段）生成一个 MSPDI task 对象。
 * @param {object} t 禅道任务（含 REST 的字段名）
 * @param {number} uid MSPDI 任务 UID（从 1 起）
 * @param {object} parentUIDByZentaoID 父任务UID表
 * @param {number} level outline 层级（1 起）
 * @param {string} begin 迭代开始日期
 */
function taskFromZentao(t, uid, parentUIDByZentaoID, level, begin) {
  const estimateMin = hoursToMinutes(t.estimate);
  const leftMin = hoursToMinutes(t.left);
  const consumedMin = hoursToMinutes(t.consumed);
  const pct = clampPct(t.progress);

  // 排了三天但只需八小时的任务，工期为三个工作日，资源投入比例约为 33%。
  const dates = scheduleDates(t.estStarted, t.deadline, begin);
  const duration = scheduleMinutes(dates.start, dates.finish, Math.max(estimateMin, consumedMin + leftMin));
  const actualDuration = Math.round(duration * (consumedMin + leftMin ? consumedMin / (consumedMin + leftMin) : pct / 100));

  // 排期只使用计划值。用户在甘特图中拖动时改的是 Finish，故截止日期只映射到 Finish。
  const startAt = `${dates.start}${DAY_START}`;
  const finishAt = `${dates.finish}${DAY_END}`;

  const parentZentaoID = String(t.parent ?? 0);
  const parentUID = parentZentaoID !== '0' ? parentUIDByZentaoID[parentZentaoID] : null;

  const obj = {
    uid,
    id: uid,
    name: t.name ?? '',
    type: 0,
    isNull: false,
    outlineLevel: level,
    wbs: '',
    outlineNumber: '',
    priority: Number(t.pri) || 0,
    start: startAt,
    finish: finishAt,
    duration,
    durationFormat: 7,
    work: estimateMin,
    percentComplete: pct,
    percentWorkComplete: pct,
    summary: t.isParent === '1' || t.isParent === 1,
    milestone: false,
    critical: false,
    actualWork: consumedMin,
    remainingWork: leftMin,
    actualDuration,
    remainingDuration: duration - actualDuration,
    extendedAttributes: [
      { fieldId: ZENTAO_ID_FIELD, value: String(t.id) },
      { fieldId: ZENTAO_NAME_FIELD, value: String(t.name ?? '') },
    ],
  };
  if (parentUID) obj.parentUid = parentUID;
  return obj;
}

const WORK_TIMES = [
  { from: '08:00:00', to: '12:00:00' },
  { from: '13:00:00', to: '17:00:00' },
];
function workday(dayType) { return { dayType, dayWorking: true, workingTimes: WORK_TIMES }; }

/**
 * 生成 MSPDI XML。
 * @param {object} opts {execution, tasks, users}
 *   execution: REST 执行对象；tasks: REST 任务列表；users: [{account, realname}]
 */
export function buildMSPDI({ execution, tasks, users = [], projectID, syncId = '' }) {
  if (!Array.isArray(tasks) || !Array.isArray(users) || !execution) throw new Error('导出需要有效的迭代、任务和用户列表。');
  if (typeof syncId !== 'string' || syncId.length > 255 || syncId.trim() !== syncId) throw new Error('同步批次标识无效。');
  const pid = projectID ?? execution.project ?? '';
  const projectName = `${pid ? pid + ' ' : ''}${execution.name || ''}（禅道导出）`;
  const begin = dateOnly(execution.begin, '迭代开始');
  const end = dateOnly(execution.end, '迭代结束');
  if (begin && end && end < begin) throw new Error('迭代结束早于开始，请先核对禅道。');
  const warnings = [];
  const ids = new Set();
  tasks = tasks.map((t) => {
    if (!positiveId(t?.id)) throw new Error('导出遇到无效的禅道任务 ID。');
    const id = String(t.id);
    if (ids.has(id)) throw new Error(`禅道任务 ID ${id} 重复，请核对迭代列表。`);
    ids.add(id);
    if (typeof t.name !== 'string' || !t.name.trim()) throw new Error(`任务 ${id} 名称为空。`);
    if (t.assignedTo != null && (typeof t.assignedTo !== 'string' || t.assignedTo !== t.assignedTo.trim())) {
      throw new Error(`任务 ${id} 指派人不是有效的账号。`);
    }
    const estStarted = dateOnly(t.estStarted, `任务 ${id} 预计开始`);
    const deadline = dateOnly(t.deadline, `任务 ${id} 截止日期`);
    if (estStarted && deadline && deadline < estStarted) throw new Error(`任务 ${id} 截止日期早于预计开始，请先核对禅道。`);
    return { ...t, id, estStarted, deadline };
  });

  // UID 按「父在前、子紧随」DFS 排序，保证 MSPDI 的 outline 层级可被解析。
  const byParent = new Map();
  for (const t of tasks) {
    let p = String(t.parent ?? 0);
    if (p === '-1' || p === '') p = '0';
    if (p !== '0' && !positiveId(p)) throw new Error(`任务 ${t.id} 的父任务 ID 无效。`);
    if (p !== '0' && !ids.has(p)) {
      warnings.push(`任务 ${t.id} 的父任务 ${p} 不在本迭代，已按顶层任务导出。`);
      p = '0';
    }
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(t);
  }
  const ordered = [];
  const parentUIDByZentaoID = {};
  function walk(parentID, level) {
    const kids = (byParent.get(parentID) || []).slice().sort((a, b) => Number(a.id) - Number(b.id));
    for (const t of kids) {
      if (level > 128) throw new Error(`任务 ${t.id} 超过 128 层，请先检查层级。`);
      const uid = ordered.length + 1;
      parentUIDByZentaoID[String(t.id)] = uid;
      ordered.push({ task: t, uid, level });
      walk(String(t.id), level + 1);
    }
  }
  walk('0', 1);
  if (ordered.length !== tasks.length) {
    const missed = tasks.filter((t) => !parentUIDByZentaoID[t.id]);
    throw new Error(`禅道父子关系存在循环，受影响任务 ${missed.slice(0, 10).map((t) => t.id).join('、')}。请先修复层级。`);
  }

  const mspTasks = ordered.map(({ task, uid, level }) => {
    const hasChildren = byParent.has(String(task.id)) && byParent.get(String(task.id)).length > 0;
    const row = taskFromZentao({ ...task, isParent: hasChildren ? '1' : '0' }, uid, parentUIDByZentaoID, level, begin);
    if (syncId) row.extendedAttributes.push({ fieldId: SYNC_ID_FIELD, value: syncId });
    return row;
  });

  // 资源：只收有指派人的任务（指派人可能不是迭代团队成员，照实写）。closed 是系统占位，不算人。
  const assignedAccounts = new Set();
  for (const t of tasks) {
    if (t.assignedTo && t.assignedTo !== 'closed') assignedAccounts.add(t.assignedTo);
  }
  const realnameByAccount = new Map(users.map((u) => [u.account, u.realname]));
  const resources = [...assignedAccounts].sort().map((account, i) => ({
    uid: i + 1,
    id: i + 1,
    name: account,
    type: 1,
    isNull: false,
    initials: account,
    maxUnits: 1,
    standardRate: 0,
    notes: realnameByAccount.get(account) || '',
    group: realnameByAccount.get(account) || '',
  }));
  const resourceUIDByAccount = new Map(resources.map((r) => [r.name, r.uid]));

  let assignmentUID = 1;
  const assignments = [];
  for (const { task, uid } of ordered) {
    const account = task.assignedTo;
    const row = mspTasks[uid - 1];
    if (row.summary && (!account || account === 'closed')) continue;
    // Project 为没有指派人的任务创建 -65535 占位分配。缺失时会把工期当成工时。
    const rUID = resourceUIDByAccount.get(account) ?? -65535;
    assignments.push({
      uid: assignmentUID++,
      taskUid: uid,
      resourceUid: rUID,
      units: effortUnits(row.actualWork + row.remainingWork, row.duration),
      work: row.work,
      actualWork: row.actualWork,
      remainingWork: row.remainingWork,
      percentWorkComplete: row.percentWorkComplete,
      start: row.start,
      finish: row.finish,
      confirmed: true,
    });
  }

  const meta = {
    name: projectName,
    title: projectName,
    subject: syncId ? `zentao-sync:${syncId}` : '',
    author: 'ZenTao Project Sync',
    scheduleFromStart: true,
    currencySymbol: '¥',
    currencyCode: 'CNY',
    currencyDigits: 2,
    minutesPerDay: HOURS_PER_DAY * 60,
    minutesPerWeek: HOURS_PER_DAY * 60 * 5,
    daysPerMonth: 20,
    defaultStartTime: '08:00:00',
    defaultFinishTime: '17:00:00',
    calendarUid: 1,
    defaultTaskType: 1,
    weekStartDay: 1,
    newTasksEstimated: true,
    startDate: begin ? `${begin}${DAY_START}` : '',
    finishDate: end ? `${end}${DAY_END}` : '',
  };

  const calendars = [{
    uid: 1,
    name: 'Standard',
    isBaseCalendar: true,
    isBaselineCalendar: false,
    baseCalendarUid: 0,
    weekDays: [
      { dayType: 1, dayWorking: false },
      workday(2), workday(3), workday(4), workday(5), workday(6),
      { dayType: 7, dayWorking: false },
    ],
    exceptions: [],
  }];

  const extendedAttributeDefs = [
    { fieldId: ZENTAO_ID_FIELD, fieldName: 'Text1', alias: '禅道任务ID' },
    { fieldId: ZENTAO_NAME_FIELD, fieldName: 'Text2', alias: '禅道任务名' },
  ];
  if (syncId) extendedAttributeDefs.push({ fieldId: SYNC_ID_FIELD, fieldName: 'Text3', alias: '同步批次' });

  const project = { meta, extendedAttributeDefs, calendars, tasks: mspTasks, resources, assignments };
  const validation = DProject.validate(project, { allowOrphanAssignments: false });
  // DProject 会省略数值 0。用等价字符串显式序列化零工时，和文件丢列区分。
  const explicitZero = (r) => ({ ...r, work: r.work || '0', actualWork: r.actualWork || '0', remainingWork: r.remainingWork || '0' });
  const serialized = DProject.serialize({ ...project, tasks: mspTasks.map(explicitZero), assignments: assignments.map(explicitZero) });
  // 只补 DProject 不能生成的标准 MSPDI 标签，绝不使用此方法重写用户文件。
  // Project 16 会在打开外部数据时重算进度；手动排程保留开始日期与空日期。
  let index = 0;
  const xml = serialized
    .replace('  <Name>', '  <SaveVersion>14</SaveVersion>\n  <Name>')
    .replace('  <ExtendedAttributes>', '  <ProjectExternallyEdited>0</ProjectExternallyEdited>\n  <ExtendedAttributes>')
    .replace(/<Task>[\s\S]*?<\/Task>/g, (block) => {
      const { task } = ordered[index];
      const row = mspTasks[index++];
      const manual = [
        ...(!task.estStarted ? ['<StartText>待定</StartText>'] : []),
        ...(!task.deadline ? ['<FinishText>待定</FinishText>'] : []),
        ...(row.start ? [`<ManualStart>${row.start}</ManualStart>`] : []),
        ...(row.finish ? [`<ManualFinish>${row.finish}</ManualFinish>`] : []),
        row.duration ? block.match(/<Duration>.*?<\/Duration>/)[0].replaceAll('Duration', 'ManualDuration') : '<DurationText>待定</DurationText>',
      ];
      return block.replace('<IsNull>', '<Manual>1</Manual>\n      <IsNull>')
        .replace('<DurationFormat>', manual.join('\n      ') + '\n      <DurationFormat>');
    });
  assertXMLText(xml, '导出数据');
  return { xml, validation, warnings };
}

const CRITICAL_FIELDS = {
  Project: ['Tasks', 'Resources', 'Assignments', 'Subject'],
  Task: ['UID', 'ID', 'IsNull', 'Name', 'OutlineLevel', 'Start', 'Finish', 'Duration', 'Work',
    'ActualWork', 'RemainingWork', 'PercentComplete', 'PercentWorkComplete', 'Summary', 'ManualStart', 'ManualFinish', 'ManualDuration',
    'Manual', 'StartText', 'FinishText', 'Milestone', 'ActualStart', 'ActualFinish'],
  Assignment: ['UID', 'TaskUID', 'ResourceUID'],
  ExtendedAttribute: ['FieldID', 'Value'],
  Resource: ['UID', 'Name', 'IsNull'],
};

// DProject 对缺失、非法和重复字段会取默认值或首项。先验证原始文本再归一化。
function checkNode(node) {
  const fields = Object.hasOwn(CRITICAL_FIELDS, node.name) ? CRITICAL_FIELDS[node.name] : null;
  if (!fields) return;
  const seen = new Set();
  for (const child of node.children) {
    if (!fields.includes(child.name)) continue;
    if (seen.has(child.name)) throw new Error(`Project XML 中 ${node.name}/${child.name} 重复，请检查文件。`);
    if (node.name !== 'Project' && child.children.length) throw new Error(`Project XML 中 ${node.name}/${child.name} 必须是单值。`);
    seen.add(child.name);
  }
}

function unsigned(raw, field, max = 2147483647) {
  if (!/^(?:0|[1-9]\d*)$/.test(raw) || Number(raw) > max) {
    throw new Error(`Project XML 中 ${field} 缺失或数值非法，请重新另存为 XML。`);
  }
}

function checkRows(rows, kind) {
  const known = new Set();
  for (const row of rows) {
    if (kind !== '资源' || row.uid !== '-65535') unsigned(row.uid, `${kind} UID`);
    if (known.has(row.uid)) throw new Error(`${kind} UID ${row.uid} 重复，请修复文件后重试。`);
    known.add(row.uid);
    if (kind === '分配') {
      unsigned(row.taskUid, 'TaskUID');
      if (row.resourceUid !== '-65535') unsigned(row.resourceUid, 'ResourceUID');
    }
    if (kind !== '任务') continue;
    const label = `任务 UID ${row.uid}`;
    if (row.id) unsigned(row.id, `${label} ID`);
    if (row.outlineLevel) unsigned(row.outlineLevel, `${label} OutlineLevel`, 128);
    if (row.percentComplete) unsigned(row.percentComplete, `${label} PercentComplete`, 100);
    if (row.percentWorkComplete) unsigned(row.percentWorkComplete, `${label} PercentWorkComplete`, 100);
    for (const key of ['isNull', 'summary']) {
      if (row[key] && !/^(?:[01]|true|false)$/i.test(row[key])) throw new Error(`${label} ${key} 无效。`);
    }
    for (const key of ['work', 'actualWork', 'remainingWork', 'duration']) {
      if (!row[key]) continue;
      if (!/^P(?:\d+D|(?:\d+D)?T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)$/.test(row[key])) {
        throw new Error(`${label} ${key} 工时格式无效，请检查 Project 文件。`);
      }
    }
  }
}

function checkOutline(tasks) {
  const ids = new Set();
  let previousLevel = 0;
  for (const row of tasks.slice().sort((a, b) => a.id - b.id)) {
    if (row.isNull || !row.uid) continue;
    if (row.id && ids.has(row.id)) throw new Error(`Project 行号 ${row.id} 重复，请核对任务层级。`);
    if (row.id) ids.add(row.id);
    if (row.outlineLevel > previousLevel + 1) {
      throw new Error(`任务 UID ${row.uid} 的层级缺少父行，请检查 Project 大纲。`);
    }
    previousLevel = row.outlineLevel;
  }
}

function taskFields(row, raw, assignee, parents) {
  const attrs = new Map();
  for (const { fieldId, value } of row.extendedAttributes) {
    if (![ZENTAO_ID_FIELD, ZENTAO_NAME_FIELD, SYNC_ID_FIELD].includes(fieldId)) continue;
    if (attrs.has(fieldId)) throw new Error(`任务 UID ${row.uid} 中的自定义字段 ${fieldId} 重复。`);
    attrs.set(fieldId, value);
  }
  const zentaoID = attrs.get(ZENTAO_ID_FIELD) || null;
  const syncId = attrs.get(SYNC_ID_FIELD) || '';
  if (zentaoID && (!positiveId(zentaoID) || row.isNull || !row.uid)) {
    throw new Error(`任务 UID ${row.uid} 的禅道任务 ID 无效，请核对文本 1 列。`);
  }
  if (!zentaoID && syncId) throw new Error(`任务 UID ${row.uid} 有同步批次却没有禅道任务 ID，请恢复文本 1 列。`);
  const label = zentaoID ? `禅道任务 ${zentaoID}` : `任务 UID ${row.uid}`;
  for (const key of ['work', 'actualWork', 'remainingWork', 'duration']) {
    if (!Number.isFinite(row[key]) || row[key] > Number.MAX_SAFE_INTEGER) throw new Error(`${label} ${key} 超出范围。`);
  }
  return {
    uid: row.uid,
    zentaoID,
    syncId,
    name: row.name,
    originalName: attrs.get(ZENTAO_NAME_FIELD) || '',
    start: !row.start && zentaoID ? null : dateOnly(row.start, `${label} Start`),
    finish: !row.finish && zentaoID ? null : dateOnly(row.finish, `${label} Finish`),
    durationMin: raw.duration ? row.duration : null,
    workMin: raw.work ? row.work : null,
    actualWorkMin: raw.actualWork ? row.actualWork : null,
    remainingWorkMin: raw.remainingWork ? row.remainingWork : null,
    percentComplete: raw.percentComplete ? row.percentComplete : null,
    percentWorkComplete: raw.percentWorkComplete ? row.percentWorkComplete : null,
    assignedTo: assignee,
    parentUid: row.parentUid,
    summary: row.summary || parents.has(row.uid) || row.uid === 0,
    outlineLevel: row.outlineLevel,
    isNull: row.isNull,
  };
}

/**
 * 按原始 XML 的语义区分缺失值和显式零。缺工时、完成度或分配表时
 * 同步层必须跳过对应字段，不应用 DProject 归一化后的默认值发起写入。
 */
export function readMSPDI(xmlText) {
  const root = parseProjectXML(xmlText);
  checkNode(root);
  const collection = (name) => root.children.find((c) => c.name === name);
  if (!collection('Tasks')) throw new Error('Project XML 缺少 Tasks 任务表，请检查是否打开了本次导出的文件。');
  const hasAssignments = !!collection('Assignments');
  const taskNodes = collection('Tasks').children.filter((c) => c.name === 'Task');
  for (const name of ['Tasks', 'Resources', 'Assignments']) {
    const group = collection(name);
    if (group?.text) throw new Error(`Project 的 ${name} 中存在非表格内容，请检查 XML。`);
    for (const row of group?.children || []) {
      if (row.namespace === root.namespace && row.name !== name.slice(0, -1)) {
        throw new Error(`Project 的 ${name} 行格式错误，请检查 XML。`);
      }
      checkNode(row);
      if (row.name === 'Task') for (const child of row.children) if (child.name === 'ExtendedAttribute') checkNode(child);
    }
  }
  const raw = parser.extractRawProject(root);
  // Project 16 另存多日、零工时的手动里程碑时会产生 PT-24H0M0S 等内部工期。
  // 只对这种里程碑取明确的手动工期，实际/剩余工时仍须独立通过非负校验。
  raw.tasks.forEach((t, i) => {
    if (!/^PT-\d+H0M0S$/.test(t.duration)) return;
    const tag = (name) => taskNodes[i].children.find((c) => c.name === name)?.text;
    if (tag('Manual') === '1' && tag('Milestone') === '1' && tag('ManualDuration') === 'PT0H0M0S'
        && [t.work, t.actualWork, t.remainingWork].every(v => v === 'PT0H0M0S')) t.duration = tag('ManualDuration');
  });
  checkRows(raw.tasks, '任务');
  checkRows(raw.resources, '资源');
  checkRows(raw.assignments, '分配');
  const project = normalizer.normalizeProject(raw);
  checkOutline(project.tasks);
  const names = new Map(project.resources.map((r) => [r.uid, r.isNull ? '' : r.name]));
  const linked = new Set(project.tasks.filter((t) =>
    t.extendedAttributes.some((a) => a.fieldId === ZENTAO_ID_FIELD && a.value)).map((t) => t.uid));
  const assigned = new Map();
  const multiAssigned = new Set();
  const taskUids = new Set(project.tasks.filter((t) => !t.isNull).map((t) => t.uid));
  for (const a of project.assignments) {
    if (!taskUids.has(a.taskUid)) throw new Error(`资源分配 ${a.uid} 引用了缺失或空白的任务 UID ${a.taskUid}。`);
    if (a.resourceUid === -65535 || a.resourceUid === 0) continue;
    const account = names.get(a.resourceUid);
    if (!account) throw new Error(`任务 UID ${a.taskUid} 引用的资源 ${a.resourceUid} 缺失或名称为空，请核对资源表。`);
    if (assigned.has(a.taskUid)) {
      if (linked.has(a.taskUid)) throw new Error(`任务 UID ${a.taskUid} 存在多个资源分配，请只保留一个禅道账号。`);
      multiAssigned.add(a.taskUid);
    }
    assigned.set(a.taskUid, account);
  }

  const parents = new Set(project.tasks.map((t) => t.parentUid));
  const ids = new Set();
  const marker = 'zentao-sync:';
  let syncId = project.meta.subject.startsWith(marker) ? project.meta.subject.slice(marker.length) : '';
  const tasks = project.tasks.map((row, i) => {
    const task = taskFields(row, raw.tasks[i], hasAssignments ? assigned.get(row.uid) || '' : null, parents);
    task.multiAssigned = multiAssigned.has(row.uid);
    if (task.multiAssigned) task.assignedTo = null;
    // 手动排程允许输入待定文本；Project 会额外生成仅供内部计算的 Start/Finish。
    // 留空不回填这些计算日期，避免把未排期任务误排到迭代第一天。
    const tags = taskNodes[i].children;
    const tag = (name) => tags.find((c) => c.name === name);
    task.actualStart = actualTimestamp(tag('ActualStart')?.text, `任务 UID ${row.uid} ActualStart`);
    task.actualFinish = actualTimestamp(tag('ActualFinish')?.text, `任务 UID ${row.uid} ActualFinish`);
    if (tags.some((c) => c.name === 'Manual' && /^(?:1|true)$/i.test(c.text))) {
      for (const [field, name] of [['start', 'StartText'], ['finish', 'FinishText']]) {
        const text = tag(name)?.text;
        if (text != null) task[field] = text === '待定' || !text ? '' : null;
      }
    }
    if (task.zentaoID) {
      if (ids.has(task.zentaoID)) throw new Error(`禅道任务 ID ${task.zentaoID} 重复，请核对文本 1 列，不能复制带 ID 的任务。`);
      ids.add(task.zentaoID);
      if (task.syncId && syncId && task.syncId !== syncId) throw new Error(`禅道任务 ${task.zentaoID} 的同步批次与文件不一致，请勿混用不同导出文件。`);
      syncId ||= task.syncId;
    }
    return task;
  });
  // 空白分隔行与 UID 0 的系统占位由 Project 自动创建，不要求填写名称或资源。
  const validation = DProject.validate({
    ...project,
    tasks: project.tasks.filter((t) => !t.isNull),
    assignments: project.assignments.filter((a) => a.resourceUid !== 0),
  }, { allowOrphanAssignments: false });
  return { project, tasks, validation, syncId };
}
