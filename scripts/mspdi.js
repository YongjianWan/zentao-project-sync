/**
 * MSPDI（MS Project XML）文件层：读禅道任务 → 生成 XML；解析 XML → 得到 Project 里的任务。
 *
 * 为什么是 MSPDI：MS Project 的「另存为 → XML 格式」就是这个格式；第三方工具
 * （ProjectLibre、GanttProject、MPXJ、dproject）都能读，不装 Project 也能校验。
 * 禅道 ID 用「任务自定义字段 Text1」携带（FieldID 188743731），Project 里显示为
 * 「文本1」列，用户改不乱这个值，兼容性最好。
 *
 * 日期用 "YYYY-MM-DDT08:00:00"（xsd:dateTime，无时区后缀）。MS Project 读无后缀的时间
 * 按本地时区；加 Z 反而按 UTC 落小时，跨时区打开会漂。
 * 工作日历：周一至周五 8:00-12:00 / 13:00-17:00，共 8 小时/天。禅道按「工时」记，
 * 与 Project 按「工期×每日工时」的换算基准必须一致，这里统一 8h/天。
 */
import DProject from '../vendor/dproject/dproject.js';

/** 禅道任务 ID 在 XML 里用的自定义字段 FieldID（Text1）。 */
export const ZENTAO_ID_FIELD = '188743731';
/** Text2：禅道原名（在 Project 里改了任务名后仍可按 ID 找回）。 */
export const ZENTAO_NAME_FIELD = '188743732';

export const HOURS_PER_DAY = 8;
const DAY_START = 'T08:00:00';
const DAY_END = 'T17:00:00';

/** 禅道工时（小时，字符串或数字）→ 分钟数（整数）。空值/非数返回 0。 */
export function hoursToMinutes(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 60) : 0;
}

export function minutesToHours(m) {
  return Number((Number(m || 0) / 60).toFixed(2));
}

function clampPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * 由禅道任务（REST 任务字段）生成一个 MSPDI task 对象。
 * @param {object} t 禅道任务（含 REST 的字段名）
 * @param {number} uid MSPDI 任务 UID（从 1 起）
 * @param {object} parentUIDByZentaoID 父任务UID表
 * @param {number} level outline 层级（1 起）
 */
function taskFromZentao(t, uid, parentUIDByZentaoID, level) {
  const estimateMin = hoursToMinutes(t.estimate);
  const leftMin = hoursToMinutes(t.left);
  const consumedMin = hoursToMinutes(t.consumed);
  const pct = clampPct(t.progress);

  // Duration 口径：禅道的工时按 8h/天 折成日历工期，纯估算。
  const duration = Math.max(estimateMin, consumedMin + leftMin);

  // Start/Finish 对应禅道的「预计开始/截止日期」（计划值），不用 realStarted：
  // 禅道里存在「实际开始晚于截止日」的任务（9050 等），照搬会让 MSPDI 非法（Finish < Start），
  // 而且文件字段与禅道字段要一一对应，写回才有意义。实际开始留在基线里，仅用于回填 realStarted。
  //
  // 截止日期只写 Finish（完成时间），不写 Deadline：同一个值写在两个元素里，人在 Project 里
  // 拖甘特条改的是 Finish、填「截止日期」列改的是 Deadline，预演读哪个都会漏掉另一个；
  // 只留 Finish，文件里一个字段对应禅道一个字段。
  const startDate = t.estStarted || (t.realStarted ? t.realStarted.slice(0, 10) : '');
  const finishDate = t.deadline || '';
  const startAt = startDate ? `${startDate}${DAY_START}` : '';
  const finishAt = finishDate ? `${finishDate}${DAY_END}` : '';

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
    remainingDuration: Math.max(0, duration - Math.round((duration * pct) / 100)),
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
export function buildMSPDI({ execution, tasks, users, projectID }) {
  const pid = projectID ?? execution.project ?? '';
  const projectName = `${pid ? pid + ' ' : ''}${execution.name}（禅道导出）`;
  const begin = execution.begin || '';
  const end = execution.end || '';

  // UID 按「父在前、子紧随」DFS 排序，保证 MSPDI 的 outline 层级可被解析。
  const byParent = new Map();
  for (const t of tasks) {
    const p = String(t.parent ?? 0);
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(t);
  }
  const parentOf = new Map();
  for (const t of tasks) parentOf.set(String(t.id), String(t.parent ?? 0));

  const ordered = [];
  const parentUIDByZentaoID = {};
  function walk(parentID, level) {
    const kids = (byParent.get(parentID) || []).slice().sort((a, b) => Number(a.id) - Number(b.id));
    for (const t of kids) {
      const uid = ordered.length + 1;
      parentUIDByZentaoID[String(t.id)] = uid;
      ordered.push({ task: t, uid, level });
      walk(String(t.id), level + 1);
    }
  }
  walk('0', 1);

  const mspTasks = ordered.map(({ task, uid, level }) => {
    const hasChildren = byParent.has(String(task.id)) && byParent.get(String(task.id)).length > 0;
    return taskFromZentao({ ...task, isParent: hasChildren ? '1' : '0' }, uid, parentUIDByZentaoID, level);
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
    if (!account || account === 'closed') continue;
    const rUID = resourceUIDByAccount.get(account);
    if (!rUID) continue;
    const startDate = task.estStarted || (task.realStarted ? task.realStarted.slice(0, 10) : '');
    assignments.push({
      uid: assignmentUID++,
      taskUid: uid,
      resourceUid: rUID,
      units: 1,
      work: hoursToMinutes(task.estimate),
      actualWork: hoursToMinutes(task.consumed),
      remainingWork: hoursToMinutes(task.left),
      percentWorkComplete: clampPct(task.progress),
      start: startDate ? `${startDate}${DAY_START}` : '',
      finish: task.deadline ? `${task.deadline}${DAY_END}` : '',
      confirmed: true,
    });
  }

  const meta = {
    name: projectName,
    title: projectName,
    author: 'zenTao sync prototype',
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

  const project = { meta, extendedAttributeDefs, calendars, tasks: mspTasks, resources, assignments };
  const xml = DProject.serialize(project, { pretty: true, declaration: true });
  const validation = DProject.validate(project);
  return { xml, validation };
}

/**
 * 解析 XML；返回 Project 里的任务（只取可回写字段）。
 * 禅道任务 ID 取自定义字段 Text1；取不到为 null，表示不是本原型导出的文件。
 */
export function readMSPDI(xmlText) {
  const project = DProject.parse(xmlText);
  const validation = DProject.validate(project);

  const resourceNameByUID = new Map(project.resources.map((r) => [r.uid, r.name]));
  const assigneeByTaskUID = new Map();
  for (const a of project.assignments) {
    if (!assigneeByTaskUID.has(a.taskUid)) {
      assigneeByTaskUID.set(a.taskUid, resourceNameByUID.get(a.resourceUid) || '');
    }
  }

  const tasks = [];
  for (const t of project.tasks) {
    const ea = t.extendedAttributes || [];
    const zentaoID = ea.find((x) => String(x.fieldId) === ZENTAO_ID_FIELD)?.value || null;
    const originalName = ea.find((x) => String(x.fieldId) === ZENTAO_NAME_FIELD)?.value || '';
    tasks.push({
      uid: t.uid,
      zentaoID: zentaoID ? String(zentaoID) : null,
      name: t.name ?? '',
      originalName,
      start: (t.start || '').slice(0, 10),
      // 禅道「截止日期」只对应完成时间 Finish；文件里若另有 Deadline 元素，工具不读（见 taskFromZentao 的注释）
      finish: (t.finish || '').slice(0, 10),
      durationMin: Number(t.duration) || 0,
      workMin: Number(t.work) || 0,
      percentComplete: clampPct(t.percentComplete),
      assignedTo: assigneeByTaskUID.get(t.uid) || '',
      parentUid: t.parentUid,
      outlineLevel: t.outlineLevel,
    });
  }
  return { project, tasks, validation };
}
