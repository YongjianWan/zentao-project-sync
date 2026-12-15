/**
 * 模拟「人在 MS Project 里改了文件并另存为 XML」（演示用，随 demo.js 调用）。
 *
 * 本机没装 MS Project，做不到真在 Project 里点。这个脚本的定位是：把导出文件
 * 改成「Project 改完后应该长什么样」，让 plan/apply 那条链路拿到真实输入。
 * 它不碰禅道，只读写数据目录里的 XML 和 state.json。
 *
 * 独立运行会读 out/demo-tasks.json（由 prepare-test-tasks.js 写出）。
 * 不带 ZENTAO_SYNC_DEMO=1 也拒绝执行——它本身不建任务，但只服务演示链路。
 */
import fs from 'node:fs';
import path from 'node:path';
import DProject from '../vendor/dproject/dproject.js';
import { paths, demoGate } from '../scripts/config.js';

const ZENTAO_ID_FIELD = '188743731';

/** ISO 日期字符串 +days（纯 UTC 算术，避免本地时区转 UTC 时日期回退一天）。 */
function plusDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function idOf(task) {
  return task.extendedAttributes?.find((x) => String(x.fieldId) === ZENTAO_ID_FIELD)?.value || null;
}

function resourceByName(project, name) {
  return project.resources.find((r) => r.name === name);
}

/**
 * 演示 A 任务：四类字段全改（日期、工时、指派人方、剩余/完成度）。
 * 演示 B 任务：只改预计开始（用于「预演后在禅道里改同一字段」的冲突场景）。
 * @returns {{edits:object, rename:string|undefined}|null}
 */
function editFor(key, base, project, task) {
  const est = base.estStarted || '2026-11-17';
  const ddl = base.deadline || est;
  const estimate = Number(base.estimate) || 8;
  const left = Number(base.left) || 8;
  const consumed = Number(base.consumed) || 0;
  const assignee = base.assignedTo;

  if (key === 'A') {
    const start = plusDays(est, 1);
    const finish = plusDays(ddl, 1);
    // 指派人换成一个资源表里已有、且不是当前指派人的账号（演示文件侧改动）
    const me = assignee;
    const other = project.resources.find((r) => r.name !== me)?.name;
    return {
      edits: {
        start: `${start}T09:00:00`,
        finish: `${finish}T17:00:00`,
        deadline: `${finish}T17:00:00`,
        workMin: Math.round((estimate + 2) * 60),
        remainingWorkMin: Math.round((left + 1) * 60),
        actualWorkMin: Math.round((consumed + 1) * 60),
        percentComplete: Math.min(99, Math.round(((consumed + 1) / (consumed + 1 + left + 1)) * 100)),
        assignee: other,
      },
      rename: `${task.name}（Project 改名）`,
    };
  }
  if (key === 'B') {
    const start = plusDays(est, 1);
    return { edits: { start: `${start}T09:00:00` } };
  }
  return null;
}

function applyEdits(task, edits, project) {
  const touched = [];
  if (edits.start !== undefined) { task.start = edits.start; touched.push('start'); }
  if (edits.finish !== undefined) { task.finish = edits.finish; touched.push('finish'); }
  if (edits.deadline !== undefined) { task.deadline = edits.deadline; touched.push('deadline'); }
  if (edits.workMin !== undefined) { task.work = edits.workMin; task.duration = Math.max(task.duration || 0, edits.workMin); touched.push('work'); }
  if (edits.remainingWorkMin !== undefined) { task.remainingWork = edits.remainingWorkMin; touched.push('remainingWork'); }
  if (edits.actualWorkMin !== undefined) { task.actualWork = edits.actualWorkMin; touched.push('actualWork'); }
  if (edits.percentComplete !== undefined) { task.percentComplete = edits.percentComplete; task.percentWorkComplete = edits.percentComplete; touched.push('percentComplete'); }
  if (edits.assignee !== undefined && edits.assignee !== null) {
    const assignment = project.assignments.find((a) => a.taskUid === task.uid);
    const resource = resourceByName(project, edits.assignee);
    if (assignment && resource) {
      assignment.resourceUid = resource.uid;
      if (edits.workMin !== undefined) assignment.work = edits.workMin;
      if (edits.remainingWorkMin !== undefined) assignment.remainingWork = edits.remainingWorkMin;
      if (edits.actualWorkMin !== undefined) assignment.actualWork = edits.actualWorkMin;
      if (edits.percentComplete !== undefined) assignment.percentWorkComplete = edits.percentComplete;
      touched.push('assignee');
    }
  }
  return touched;
}

/**
 * @param {object} opts
 *   inFile, outFile, stateFile, demoTasksFile（默认取配置里的数据目录）
 *   demo: prepare-test-tasks 产出的 {execution, tasks:[{id,key,name}]}
 * @returns {{edited:number, rows:string[][]}}
 */
export function simulateEdit(opts = {}) {
  const P = paths();
  const inFile = opts.inFile || P.planXml;
  const outFile = opts.outFile || P.planEditedXml;
  const stateFile = opts.stateFile || P.stateFile;
  const demo = opts.demo || JSON.parse(fs.readFileSync(opts.demoTasksFile || P.demoTasksFile, 'utf8'));

  if (!fs.existsSync(inFile)) throw new Error(`${inFile} 不存在，先跑 node scripts/sync.js export`);
  if (!fs.existsSync(stateFile)) throw new Error(`${stateFile} 不存在，先跑 node scripts/sync.js export`);
  const stateData = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const project = DProject.parse(fs.readFileSync(inFile, 'utf8'));

  // 迭代结束日：不许把演示任务的日期改越界（禅道会拒写）
  const execInfo = stateData.executionName || '';
  const ITERATION_END = stateData.executionEnd || demo.executionEnd || '2026-11-27';
  void execInfo;

  const rows = [];
  let edited = 0;
  for (const t of demo.tasks) {
    const dTask = project.tasks.find((x) => idOf(x) === String(t.id));
    if (!dTask) throw new Error(`文件里找不到演示任务 ${t.id}，先重新 export`);
    const base = stateData.tasks[String(t.id)];
    if (!base) throw new Error(`基线里没有演示任务 ${t.id}，先重新 export`);
    const e = editFor(t.key, base, project, dTask);
    if (!e) continue;
    const touched = applyEdits(dTask, e.edits, project);
    if (e.rename) { dTask.name = e.rename; touched.push('name(同步不了，应被列出)'); }
    rows.push([t.id, t.key, touched.join('、')]);
    edited++;
  }

  const out = DProject.serialize(project, { pretty: true, declaration: true });
  fs.writeFileSync(outFile, out, 'utf8');
  const check = DProject.validate(project);
  console.log(`[simulate] 修改 ${edited} 条演示任务的字段，写出 ${outFile}`);
  console.log(`[simulate] dproject 校验：${check.ok ? '通过' : '失败 ' + JSON.stringify(check.errors)}`);
  if (!check.ok) throw new Error('模拟后的文件 dproject 校验不通过，中止演示');
  return { edited, rows };
}

const runDirect = process.argv[1] && path.basename(process.argv[1]) === 'simulate-project-edit.js';
if (runDirect) {
  (async () => {
    demoGate();
    const demo = JSON.parse(fs.readFileSync(paths().demoTasksFile, 'utf8'));
    simulateEdit({ demo });
  })().catch((e) => { console.error(`[simulate] 失败：${e.message}`); process.exit(1); });
}
