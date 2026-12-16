/**
 * 禅道 ↔ MS Project 文件中转同步 · 主脚本
 *
 * 子命令：
 *   executions          列出配置里允许的项目下的迭代（只读，帮人挑 --exec）
 *   export   禅道执行 → out/plan.xml，并记基线 state.json（上次同步时的禅道值）
 *   plan     读 XML，与禅道现状 + 基线三方比对，输出预演，并写出一份「写回清单」
 *            （out/plan-<时间>.json）。不写禅道。
 *   apply    只执行清单里列出的条目。清单之后禅道或文件又变了的条目，逐条拒绝并列出。
 *            写后逐字段读回比对，输出 预演值/写入/读回 三列。
 *   verify   按 plan 的三方比对再算一遍，只打印不写清单、不写禅道。
 *   validate 两套独立第三方解析器（dproject + Python ElementTree）校验 XML
 *
 * 闸门（做进工具，不靠模型自觉）：
 *   1. apply 必须显式给 --plan=<清单文件>；不给直接拒绝，退出码非 0，不碰禅道。
 *   2. 清单里每条都记了「预演时文件值、预演时禅道值、任务状态」。apply 时逐条复核：
 *      文件值或禅道值变了 → 该条不写，列进「拒绝清单」，其余条目照常。
 *   3. 默认允许动的项目来自每人自己的 config.json（allowedProjects）；
 *      没配置 / 项目不在清单里 → 导出、预演、写回全部拒绝。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import DProject from '../vendor/dproject/dproject.js';

import {
  getExecution, listTasks, listExecutions, getTask, snapshot,
  putTask, startTask, finishTask, activateTask, userAccounts,
} from './zentao-rest.js';
import { buildMSPDI, readMSPDI, minutesToHours } from './mspdi.js';
import { loadConfig, assertAllowed, ROOT, paths, cliArg as arg, cliFlag, expandPath } from './config.js';
import { runLogin, announceXmlProgram } from './login.js';
import { openWithDefaultApp } from './webui.js';
import { buildReportHtml } from './report.js';

const ZENTAO_ID_FIELD = '188743731';
const ZENTAO_NAME_FIELD = '188743732';
const MANIFEST_VERSION = 2;

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function nowStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function today() { return nowStr().slice(0, 10); }

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function approximateEqual(a, b, tol = 0.011) {
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isFinite(na) || !Number.isFinite(nb)) return String(a ?? '') === String(b ?? '');
  return Math.abs(na - nb) <= tol;
}

function equalByType(kind, a, b) {
  if (kind === 'num') return approximateEqual(a, b);
  return String(a ?? '') === String(b ?? '');
}

function visualLen(s) {
  return [...String(s ?? '')].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
}

/** 固定宽度表格打印（中文按 2 列宽） */
function table(headers, rows) {
  if (rows.length === 0) { console.log('（空）'); return; }
  const widths = headers.map((hh, i) => Math.max(
    visualLen(hh),
    ...rows.map((r) => visualLen(r[i])),
  ));
  const pad = (s, w) => {
    const v = String(s ?? '');
    return v + ' '.repeat(Math.max(0, w - visualLen(v)));
  };
  console.log(headers.map((hh, i) => pad(hh, widths[i])).join(' | '));
  console.log(widths.map((w) => '-'.repeat(w)).join('-+-'));
  for (const r of rows) console.log(headers.map((hh, i) => pad(r[i], widths[i])).join(' | '));
}

/** 每个要碰禅道的命令先过配置关：没配置即拒绝。 */
function configOrDie(what) {
  const cfg = loadConfig();
  if (!cfg) {
    throw new Error(`没有配置文件，拒绝${what}。先运行 zentao-sync.exe setup（或 login），在浏览器网页上选项目和迭代，保存时会写好配置；`
      + `网页用不了时才手动把 config.example.json 复制成 config.json 并填 allowedProjects`
      + `（也可以用 --config=<路径> 或环境变量 ZENTAO_SYNC_CONFIG 指向别的文件）。`);
  }
  return cfg;
}

/** 读执行 → 校验项目在允许清单里。所有对禅道的读写命令都从这过。 */
async function loadAllowedExecution(cfg, executionID, what) {
  if (!executionID) {
    throw new Error('没有指定迭代（--exec=<迭代ID>）。先用 `zentao-sync.exe executions` 列出允许项目下的迭代。');
  }
  const execution = await getExecution(executionID);
  const project = Number(execution.project);
  assertAllowed(cfg, project, what);
  return { execution, project };
}

// ───────────────────────── executions ─────────────────────────

async function cmdExecutions() {
  const cfg = configOrDie('列出迭代');
  const all = await listExecutions();
  const rows = all
    .filter((e) => cfg.allowedProjects.includes(Number(e.project)))
    .map((e) => [e.id, e.name, e.project, e.begin || '', e.end || '', e.status || '']);
  console.log(`允许项目：${cfg.allowedProjects.join(', ')}（来自 ${cfg.configFile}）`);
  console.log('\n迭代（execution）列表：');
  table(['ID', '名称', '项目', '开始', '结束', '状态'], rows);
  return 0;
}

// ───────────────────────── export ─────────────────────────

async function cmdExport() {
  const P = paths();
  const cfg = configOrDie('导出');
  const execID = String(arg('exec', cfg.defaultExecution || ''));
  const outFile = path.resolve(expandPath(arg('out', P.planXml)));
  const { execution, project } = await loadAllowedExecution(cfg, execID, '导出');
  console.log(`[export] 项目 ${project} · 执行 ${execID} ${execution.name} → ${outFile}`);

  const rawTasks = await listTasks(execID);
  const users = await userAccounts();
  console.log(`[export] 禅道任务 ${rawTasks.length} 条，用户 ${users.length} 位`);

  const { xml, validation } = buildMSPDI({ execution, tasks: rawTasks, users, projectID: project });
  ensureDir(path.dirname(outFile));
  fs.writeFileSync(outFile, xml, 'utf8');
  console.log(`[export] 写出 ${outFile}（${xml.length} 字节）`);
  console.log(`[export] dproject 结构校验：${validation.ok ? '通过' : '失败 ' + JSON.stringify(validation.errors)}`);

  const baseTasks = {};
  for (const t of rawTasks) baseTasks[String(t.id)] = snapshot(t);
  const stateData = {
    execution: execID, project, executionName: execution.name,
    executionBegin: execution.begin || '', executionEnd: execution.end || '',
    exportedAt: nowStr(), file: outFile, tasks: baseTasks,
  };
  ensureDir(P.data);
  fs.writeFileSync(P.stateFile, JSON.stringify(stateData, null, 2), 'utf8');
  console.log(`[export] 基线写入 ${P.stateFile}（${Object.keys(baseTasks).length} 条任务）`);

  // 用系统默认程序打开导出的 XML；--no-open 或 ZENTAO_SYNC_NO_OPEN=1 不打开
  if (cliFlag('no-open') || process.env.ZENTAO_SYNC_NO_OPEN === '1') {
    console.log(`[export] 已按 --no-open 不自动打开；用 MS Project 打开 ${outFile} 改排期。`);
  } else if (await openWithDefaultApp(outFile)) {
    console.log('[export] 已用默认程序打开导出的文件。');
    announceXmlProgram();
  } else {
    console.log(`[export] 没能自动打开文件；用 MS Project 打开 ${outFile} 改排期。`);
  }
  console.log(`[export] 改完在 Project 里「文件 → 另存为」XML，再跑 plan --file=<改过的文件>`);
  return 0;
}

// ───────────────────── 读 XML + 基线 + 现状 → 差异 ─────────────────────

/** 参与双向同步比较的字段。 */
const FIELDS = [
  ['estStarted', '预计开始', 'str'],
  ['deadline', '截止日期', 'str'],
  ['estimate', '预计工时(h)', 'num'],
  ['left', '预计剩余(h)', 'num'],
  ['consumed', '已消耗(h)', 'num'],
  ['assignedTo', '指派人', 'str'],
];

function fileValuesOf(ft) {
  return {
    estStarted: ft.start || '',
    // 禅道「截止日期」对应 Project 的「完成时间」Finish；文件里的 Deadline 元素不读（见 mspdi.js taskFromZentao 注释）
    deadline: ft.finish || '',
    estimate: minutesToHours(ft.workMin),
    left: minutesToHours(ft.remainingWorkMin),
    consumed: minutesToHours(ft.actualWorkMin),
    assignedTo: ft.assignedTo || '',
  };
}

/** 解析 XML：返回带禅道 ID 的任务 + 不支持的条目（依赖、父任务、改名等）。 */
function parseXmlTasks(xmlPath) {
  const xmlText = fs.readFileSync(xmlPath, 'utf8');
  const parsed = readMSPDI(xmlText);
  const uidToZentaoID = new Map();
  for (const t of parsed.tasks) if (t.zentaoID) uidToZentaoID.set(t.uid, t.zentaoID);

  const tasks = [];
  for (const dpT of parsed.project.tasks) {
    const zentaoID = (dpT.extendedAttributes || []).find((x) => String(x.fieldId) === ZENTAO_ID_FIELD)?.value;
    if (!zentaoID) continue;
    const originalName = (dpT.extendedAttributes || []).find((x) => String(x.fieldId) === ZENTAO_NAME_FIELD)?.value || '';
    const parentZentaoID = dpT.parentUid != null ? (uidToZentaoID.get(dpT.parentUid) || null) : null;
    tasks.push({
      uid: dpT.uid,
      zentaoID: String(zentaoID),
      name: dpT.name ?? '',
      originalName,
      start: (dpT.start || '').slice(0, 10),
      finish: (dpT.finish || '').slice(0, 10),
      workMin: Number(dpT.work) || 0,
      remainingWorkMin: Number(dpT.remainingWork) || 0,
      actualWorkMin: Number(dpT.actualWork) || 0,
      percentComplete: Number(dpT.percentComplete) || 0,
      assignedTo: resourceOfTask(parsed.project, dpT.uid),
      parentZentaoID,
      predecessors: (dpT.predecessors || []).map((p) => ({ uid: p.predecessorUid, type: p.typeName })),
      milestone: Boolean(dpT.milestone),
      constraintType: Number(dpT.constraintType) || 0,
    });
  }
  return { tasks, parsed, xmlText };
}

function resourceOfTask(project, taskUid) {
  const a = project.assignments.find((x) => x.taskUid === taskUid);
  if (!a) return '';
  return project.resources.find((r) => r.uid === a.resourceUid)?.name || '';
}

async function loadCurrent(execID) {
  const currentRaw = await listTasks(execID);
  const current = new Map();
  const rawByID = new Map();
  for (const t of currentRaw) {
    current.set(String(t.id), snapshot(t));
    rawByID.set(String(t.id), t);
  }
  return { current, rawByID, count: currentRaw.length };
}

/**
 * 三方比对：基线（上次同步时的禅道值）、文件（Project 改过的值）、禅道现值。
 * 判定：project-changed=可写；zentao-changed=不动；both-same=无需写；conflict=不写并列清单。
 */
function computeDiff(fileTasks, stateData, current, rawByID) {
  const diffs = [];
  const unsupported = [];

  for (const ft of fileTasks) {
    const id = ft.zentaoID;
    const cur = current.get(id);
    const base = stateData.tasks[id];
    const rawName = rawByID.get(id)?.name;
    const displayName = rawName ?? ft.name;

    if (!cur) {
      diffs.push({ id, name: displayName, missing: true, fields: [], conflicts: [] });
      continue;
    }
    if (!base) {
      diffs.push({ id, name: displayName, unknownBase: true, fields: [], conflicts: [] });
      continue;
    }

    const fileVals = fileValuesOf(ft);
    const baseVals = {
      estStarted: base.estStarted,
      deadline: base.deadline,
      estimate: base.estimate,
      left: base.left,
      consumed: base.consumed,
      assignedTo: base.assignedTo === 'closed' ? '' : base.assignedTo,
      progress: base.progress,
    };
    const curVals = {
      estStarted: cur.estStarted,
      deadline: cur.deadline,
      estimate: cur.estimate,
      left: cur.left,
      consumed: cur.consumed,
      assignedTo: cur.assignedTo === 'closed' ? '' : cur.assignedTo,
      progress: cur.progress,
    };

    const fields = [];
    const conflicts = [];
    for (const [key, label, kind] of FIELDS) {
      const fv = fileVals[key];
      const bv = baseVals[key];
      const cv = curVals[key];
      const fileChanged = !equalByType(kind, fv, bv);
      const zentaoChanged = !equalByType(kind, cv, bv);
      let verdict;
      if (!fileChanged && !zentaoChanged) verdict = 'same';
      else if (fileChanged && !zentaoChanged) verdict = 'project-changed';
      else if (!fileChanged && zentaoChanged) verdict = 'zentao-changed';
      else if (equalByType(kind, fv, cv)) verdict = 'both-same';
      else { verdict = 'conflict'; conflicts.push({ key, label, base: bv, file: fv, zentao: cv }); }
      fields.push({ key, label, kind, base: bv, file: fv, zentao: cv, verdict });
    }

    // ── 三个状态动作：只在「文件相对基线确有对应改动」时触发，相关字段有冲突时不触发 ──
    // 只看文件当前状态不行：导出后别人在禅道把剩余改成 4，文件没动仍是 0，
    // 旧写法会把它判成「完成」。基线是唯一能回答「文件改过没有」的依据。
    const conflictKeys = new Set(conflicts.map((c) => c.key));
    // 基线里没有完成度（早于本版导出的 state.json）：完成度相关的触发条件一律不成立，
    // 没有基准就判断不了「改过没有」；剩余工时那两条按基线里的剩余照样能判断。
    const baseHasPct = String(baseVals.progress ?? '') !== '';
    const basePct = Number(baseVals.progress);
    const filePct = ft.percentComplete;

    // 完成：文件完成度从不到 100 改成 100，或文件剩余从大于 0 改成 0
    const finishRaw = ((baseHasPct && basePct < 100 && filePct >= 100)
      || (Number(baseVals.left) > 0 && Number(fileVals.left) <= 0))
      && !['done', 'closed', 'cancel'].includes(cur.status);
    // 开始：禅道还是待开始，且文件已消耗相对基线增加了（仅改剩余不算开始，那是改预计）
    const startRaw = cur.status === 'wait'
      && !equalByType('num', fileVals.consumed, baseVals.consumed)
      && Number(fileVals.consumed) > Number(baseVals.consumed || 0);
    // 重新激活：禅道已完成，文件完成度从 100 改小，或剩余从 0 改成大于 0。
    // closed / cancel 是终态，不能反激活，也不进这条判定。
    const reactRaw = cur.status === 'done'
      && ((baseHasPct && basePct >= 100 && filePct < 100)
        || (Number(baseVals.left) === 0 && Number(fileVals.left) > 0));

    // 动作要写剩余、已消耗；这两项有冲突时动作不触发（任务本身已进冲突清单）
    const finishIntent = finishRaw && !conflictKeys.has('left') && !conflictKeys.has('consumed');
    const startIntent = !finishIntent && startRaw && !conflictKeys.has('consumed') && !conflictKeys.has('left');
    const reactivateIntent = !finishIntent && !startIntent && reactRaw && !conflictKeys.has('left');

    // 项目独有 / 禅道改不动的东西，列出来不悄悄丢
    if (ft.predecessors.length > 0) {
      unsupported.push({ id, name: displayName, item: '任务依赖（PredecessorLink）', detail: `${ft.predecessors.length} 条` });
    }
    if (ft.milestone) unsupported.push({ id, name: displayName, item: '里程碑标记', detail: 'Project 独有' });
    if (ft.constraintType !== 0) unsupported.push({ id, name: displayName, item: '约束类型（ConstraintType）', detail: String(ft.constraintType) });
    if (String(ft.parentZentaoID || '0') !== String(base.parent || '0')) {
      unsupported.push({ id, name: displayName, item: '任务层级（父任务）', detail: `文件父=${ft.parentZentaoID || '无'}，禅道父=${base.parent}` });
    }
    if (ft.name && ft.originalName && ft.name !== ft.originalName) {
      unsupported.push({ id, name: displayName, item: '任务改名', detail: `文件改成了「${ft.name}」，原型不回写名称` });
    }
    if (cur.status !== base.status) {
      unsupported.push({ id, name: displayName, item: '状态（禅道侧）', detail: `禅道 ${base.status} → ${cur.status}，Project 里无单一字段对应（见 README）` });
    }

    // 已关闭/已完成任务：禅道对 closed 任务把指派人写成占位、进度只读，
    // 这几项天然与文件不同，不是「Project 里改的」，不列为可写差异。
    const readOnly = ['closed', 'cancel'].includes(cur.status);
    if (readOnly) {
      const silent = new Set(['assignedTo', 'progress', 'consumed']);
      for (const f of fields) {
        if (f.verdict === 'project-changed' && silent.has(f.key)) {
          f.verdict = 'same';
          f.explain = '已关闭任务：该字段只读';
        }
      }
    }

    diffs.push({
      id, name: displayName, fields, conflicts, conflictKeys,
      finishIntent, startIntent, reactivateIntent, file: ft, cur, base,
    });
  }

  const fileIDs = new Set(fileTasks.map((t) => t.zentaoID));
  const missingInFile = [];
  for (const id of current.keys()) {
    if (!fileIDs.has(id) && stateData.tasks[id]) missingInFile.push(id);
  }

  return { diffs, unsupported, missingInFile };
}

function interestingDiffs(diffs) {
  return diffs.filter((d) => d.missing || d.unknownBase || d.conflicts.length > 0
    || d.fields.some((f) => f.verdict !== 'same')
    || d.finishIntent || d.startIntent || d.reactivateIntent);
}

/**
 * 三个状态动作实际要写的值。预演表和写回清单共用这一份，
 * 预演表显示的就是写回时要写的；下限值（0.01、按预计工时兜底等）原样显示，不悄悄替换。
 */
function plannedIntentValues(d, kind) {
  const fv = fileValuesOf(d.file);
  if (kind === 'finish') {
    const beforeConsumed = Number(d.cur.consumed) || 0;
    const targetConsumed = Math.max(Number(fv.consumed) || 0, beforeConsumed, Number(fv.estimate) || 0);
    const currentConsumed = Math.max(0.01, Number((targetConsumed - beforeConsumed).toFixed(2)));
    return { consumed: targetConsumed, currentConsumed, left: 0 };
  }
  if (kind === 'start') {
    return {
      consumed: Math.max(Number(d.cur.consumed) || 0, Number(fv.consumed) || 0),
      left: Math.max(Number(fv.left) || 0, 0.01),
    };
  }
  if (kind === 'reactivate') {
    return { left: Math.max(Number(fv.left) || Number(fv.estimate) || 1, 0.01) };
  }
  return null;
}

function printDiffReport(diffs, unsupported, missingInFile) {
  const interesting = interestingDiffs(diffs);

  if (!interesting.length) {
    console.log('\n（没有可写的差异）');
  } else {
    console.log('\n逐条差异（「→ 可写」= Project 侧改了且禅道侧没动；「✗ 冲突」= 两边都改了，不写）');
    const rows = [];
    for (const d of interesting) {
      if (d.missing) { rows.push(['✗', d.id, d.name, '(禅道已不存在该任务)', '—', '—', '—']); continue; }
      if (d.unknownBase) { rows.push(['?', d.id, d.name, '(基线里没有该任务)', '—', '—', '无法判断，不写']); continue; }
      for (const f of d.fields) {
        if (f.verdict === 'same') continue;
        let mark;
        if (f.verdict === 'project-changed') {
          if (f.key === 'consumed' && Number(f.file) < Number(f.zentao)) mark = '✗ 不支持：消耗只能增不能减·不写';
          else if (f.key === 'left' && Number(f.file) <= 0 && !d.finishIntent && !d.startIntent && !d.reactivateIntent) mark = '✗ 不支持：剩余不能为 0，要完成请把完成度改成 100';
          else if (d.finishIntent && (f.key === 'left' || f.key === 'consumed')) mark = '→ 并入「完成」动作';
          else if (d.startIntent && (f.key === 'left' || f.key === 'consumed')) mark = '→ 并入「开始」动作';
          else if (d.reactivateIntent && f.key === 'left') mark = '→ 并入「重新激活」动作';
          else mark = '→ 可写';
        }
        else if (f.verdict === 'zentao-changed') mark = '禅道已改·不动';
        else if (f.verdict === 'conflict') mark = '✗ 冲突·不写';
        else mark = '两边同值·无需写';
        rows.push(['•', d.id, d.name, f.label, `${f.base} → ${f.file}`, `禅道现=${f.zentao}`, mark]);
      }
      if (d.finishIntent) {
        const pv = plannedIntentValues(d, 'finish');
        rows.push(['•', d.id, d.name, '(完成)', `完成度=${d.file.percentComplete}% 剩余=${fileValuesOf(d.file).left}h`, `状态=${d.cur.status}`,
          `→ 走 finish 置完成：已消耗写 ${pv.consumed}h（本次消耗 ${pv.currentConsumed}h），剩余写 0`]);
      } else if (d.startIntent && d.cur.status === 'wait') {
        const pv = plannedIntentValues(d, 'start');
        rows.push(['•', d.id, d.name, '(开始)', `已消耗=${fileValuesOf(d.file).consumed}h`, `状态=${d.cur.status}`,
          `→ 走 start 置进行中：已消耗写 ${pv.consumed}h，剩余写 ${pv.left}h`]);
      } else if (d.reactivateIntent) {
        const pv = plannedIntentValues(d, 'reactivate');
        rows.push(['•', d.id, d.name, '(重新激活)', `完成度=${d.file.percentComplete}% 剩余=${fileValuesOf(d.file).left}h`, `状态=${d.cur.status}`,
          `→ 走 activate 退回进行中：剩余写 ${pv.left}h`]);
      }
    }
    table(['', 'ID', '任务', '字段', '基线 → 文件', '禅道现状', '判定'], rows);
  }

  const conflictRows = [];
  for (const d of diffs) {
    for (const c of d.conflicts || []) {
      conflictRows.push([d.id, d.name, c.label, String(c.base), String(c.file), String(c.zentao), '不写，留给人工']);
    }
  }
  console.log('\n冲突清单（自上次同步以来同一任务同一字段两边都改过 → 不写）');
  if (conflictRows.length) table(['ID', '任务', '字段', '上次同步值', 'Project 值', '禅道现值', '处理'], conflictRows);
  else console.log('（无）');

  if (missingInFile.length) {
    console.log(`\n注意：${missingInFile.length} 条基线里的禅道任务不在文件中（原型不处理「Project 里删除任务」）：`
      + `${missingInFile.slice(0, 10).join(', ')}${missingInFile.length > 10 ? ' …' : ''}`);
  }

  console.log('\n同步不了的东西（不悄悄丢）：');
  if (unsupported.length) table(['ID', '任务', '条目', '明细'], unsupported.map((u) => [u.id, u.name, u.item, u.detail]));
  else console.log('  （本次没有出现依赖/里程碑/约束/层级/改名/状态变动等条目）');
  console.log('  · 任务依赖：禅道 22.2 无前置/后置接口 → 只展现在 Project，写不回去');
  console.log('  · 直接 PUT status/progress：静默忽略（返回成功，读回不变）→ 状态与完成度只能经 start/finish/activate 推');
  console.log('  · 已消耗工时只能增不能减；进行中任务「预计剩余」不能为 0（要完成必须走 finish）');
  console.log('  · 不回写：任务名称（Text2 保留原名）、描述 desc、模块、关联需求、优先级（只导出）、跨迭代移动');
  console.log('  · Project 独有、原型不读：资源费率与成本、日历改动、约束类型、实际工期、基线');
}

// ─────────────── 差异 → 写回清单（plan 的机器可读产物） ───────────────

/**
 * 把三方比对结果变成「可写条目」和「跳过条目」。
 * 每条可写条目都带上预演时刻的现场值（zentaoAtPlan / statusAtPlan），apply 时逐条复核。
 */
function buildManifestEntries(diffs) {
  const entries = [];
  const skipped = [];

  for (const d of diffs) {
    if (d.missing) { skipped.push({ id: d.id, name: d.name, reason: '禅道里已不存在该任务' }); continue; }
    if (d.unknownBase) { skipped.push({ id: d.id, name: d.name, reason: '基线里没有该任务（不是上次 export 的那份），无法判断哪边改过' }); continue; }

    for (const c of d.conflicts) {
      skipped.push({ id: d.id, name: d.name, field: c.label, reason: '冲突：自上次同步以来两边都改过，不写，留给人工' });
    }

    const finish = d.finishIntent;
    const start = !finish && d.startIntent;
    const react = !finish && !start && d.reactivateIntent;

    for (const f of d.fields) {
      if (f.verdict === 'conflict') continue; // 已进 skipped
      if (f.verdict !== 'project-changed') continue;
      if (finish && (f.key === 'left' || f.key === 'consumed')) continue; // 并入 finish
      if (start && (f.key === 'left' || f.key === 'consumed')) continue; // 并入 start
      if (react && f.key === 'left') continue; // 并入 activate
      if (f.key === 'consumed' && Number(f.file) < Number(f.zentao)) {
        skipped.push({ id: d.id, name: d.name, field: f.label, reason: '不支持：已消耗只能增不能减' });
        continue;
      }
      if (f.key === 'left' && Number(f.file) <= 0 && !finish) {
        skipped.push({ id: d.id, name: d.name, field: f.label, reason: '不支持：进行中任务剩余不能为 0，要完成请把完成度改成 100' });
        continue;
      }
      entries.push({
        kind: 'field', id: d.id, name: d.name,
        key: f.key, label: f.label, dtype: f.kind,
        from: String(f.base), to: String(f.file), zentaoAtPlan: String(f.zentao),
        statusAtPlan: d.cur.status,
      });
    }

    const fv = fileValuesOf(d.file);
    // 动作条目带上「预演时算好的实际写入值」：apply 照这些值写，预演表显示的就是真写的，
    // 不等到写回时再按现场值重算（那样预演显示的和真写下去的会不一致）。
    if (finish) {
      const pv = plannedIntentValues(d, 'finish');
      entries.push({
        kind: 'finish', id: d.id, name: d.name, statusAtPlan: d.cur.status,
        filePercent: d.file.percentComplete, fileLeft: fv.left, fileConsumed: fv.consumed,
        fileEstimate: fv.estimate, fileEstStarted: fv.estStarted, fileDeadline: fv.deadline,
        plannedConsumed: pv.consumed, plannedCurrentConsumed: pv.currentConsumed,
        consumedAtPlan: String(d.cur.consumed ?? ''), leftAtPlan: String(d.cur.left ?? ''),
        basePercent: String(d.base?.progress ?? ''), baseLeft: String(d.base?.left ?? ''), baseConsumed: String(d.base?.consumed ?? ''),
      });
    } else if (start) {
      const pv = plannedIntentValues(d, 'start');
      entries.push({
        kind: 'start', id: d.id, name: d.name, statusAtPlan: d.cur.status,
        fileConsumed: fv.consumed, fileLeft: fv.left, fileEstStarted: fv.estStarted,
        assignedToAtPlan: d.cur.assignedTo, fileAssignedTo: fv.assignedTo,
        plannedConsumed: pv.consumed, plannedLeft: pv.left,
        consumedAtPlan: String(d.cur.consumed ?? ''), leftAtPlan: String(d.cur.left ?? ''),
        basePercent: String(d.base?.progress ?? ''), baseLeft: String(d.base?.left ?? ''), baseConsumed: String(d.base?.consumed ?? ''),
      });
    } else if (react) {
      const pv = plannedIntentValues(d, 'reactivate');
      entries.push({
        kind: 'reactivate', id: d.id, name: d.name, statusAtPlan: d.cur.status,
        fileLeft: fv.left, fileEstimate: fv.estimate,
        assignedToAtPlan: d.cur.assignedTo, fileAssignedTo: fv.assignedTo,
        plannedLeft: pv.left,
        basePercent: String(d.base?.progress ?? ''), baseLeft: String(d.base?.left ?? ''), baseConsumed: String(d.base?.consumed ?? ''),
      });
    }
  }
  return { entries, skipped };
}

// ───────────────────────── plan / verify ─────────────────────────

async function cmdPlan(xmlPath, { writeManifest }) {
  const P = paths();
  const cfg = configOrDie(writeManifest ? '预演' : '核对');
  if (!xmlPath) {
    throw new Error(`${writeManifest ? '预演' : '核对'}必须显式给 --file=<在 Project 里改完另存的 XML>（约定放在 ${P.planEditedXml}）`);
  }
  if (!fs.existsSync(P.stateFile)) throw new Error(`${P.stateFile} 不存在，先跑 export（基线是判定「哪边改过」的依据）`);
  if (!fs.existsSync(xmlPath)) throw new Error(`${xmlPath} 不存在`);
  const stateData = JSON.parse(fs.readFileSync(P.stateFile, 'utf8'));
  const { execution } = await loadAllowedExecution(cfg, stateData.execution, writeManifest ? '预演' : '核对');

  const { tasks, xmlText } = readPlanFile(xmlPath);
  if (tasks.length === 0) throw new Error('XML 里没有带禅道任务 ID 的任务（不是本原型导出的文件？）');

  const { current, rawByID } = await loadCurrent(stateData.execution);
  const { diffs, unsupported, missingInFile } = computeDiff(tasks, stateData, current, rawByID);
  console.log(`[plan] 文件 ${xmlPath}（sha256 ${sha256(xmlText).slice(0, 16)}…）`);
  console.log(`[plan] 项目 ${stateData.project} · 执行 ${stateData.execution} ${execution.name} · 禅道任务 ${current.size} 条`);
  printDiffReport(diffs, unsupported, missingInFile);

  if (!writeManifest) {
    console.log('\n本步骤只做核对，没有写禅道、没有写清单。');
    return 0;
  }

  const { entries, skipped } = buildManifestEntries(diffs);
  const manifestPath = path.resolve(expandPath(arg('manifest', path.join(P.out, `plan-${stamp()}.json`))));
  ensureDir(path.dirname(manifestPath));
  const manifest = {
    version: MANIFEST_VERSION,
    createdAt: nowStr(),
    project: stateData.project,
    execution: stateData.execution,
    executionName: execution.name,
    file: path.resolve(xmlPath),
    fileSha256: sha256(xmlText),
    entries,
    skipped,
    unsupported,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  // ── 预演报告：单文件 HTML，清单写完随即生成；不阻塞主流程 ──
  let reportPath = '';
  try {
    reportPath = writePreviewReport({
      P, entries, conflicts: collectConflicts(diffs), unsynced: collectUnsynced(diffs, unsupported),
      taskCount: tasks.length, stateData, execution, xmlPath,
    });
    console.log(`[plan] 预演报告：${reportPath}`);
    if (cliFlag('no-open') || process.env.ZENTAO_SYNC_NO_OPEN === '1') {
      console.log('[plan] 已按 --no-open 不自动打开；要看报告，用浏览器打开上面这个文件。');
    } else if (await openWithDefaultApp(reportPath)) {
      console.log('[plan] 已用默认浏览器打开预演报告。');
    } else {
      console.log('[plan] 没能自动打开浏览器，请用浏览器打开上面这个文件。');
    }
  } catch (e) {
    console.log(`[plan] 预演报告没生成：${e.message}（写回清单不受影响）`);
  }

  console.log(`\n[plan] 写回清单：${manifestPath}`);
  console.log(`[plan] 清单里 ${entries.length} 条可写条目、${skipped.length} 条跳过。`);
  console.log('[plan] 本步骤没有写禅道。确认清单内容（预演给人看）后执行：');
  console.log(`         zentao-sync.exe apply --plan=${path.relative(process.cwd(), manifestPath)}`);
  return 0;
}

function readPlanFile(xmlPath) {
  const { tasks, xmlText } = parseXmlTasks(xmlPath);
  return { tasks, xmlText };
}

/** 汇总冲突（带任务 ID 和名称），给预演报告用。 */
function collectConflicts(diffs) {
  const out = [];
  for (const d of diffs) {
    for (const c of d.conflicts || []) {
      out.push({ id: d.id, name: d.name, label: c.label, base: c.base, file: c.file, zentao: c.zentao });
    }
  }
  return out;
}

/**
 * 汇总「同步不了」：computeDiff 里的 unsupported + 各任务按字段判定算出来的不支持条目
 * （消耗只能增不能减、剩余不能为 0）。和预演表的说法保持一致。
 */
function collectUnsynced(diffs, unsupported) {
  const out = [...unsupported.map((u) => ({ id: u.id, name: u.name, item: u.item, reason: u.detail }))];
  for (const d of diffs) {
    if (d.missing) { out.push({ id: d.id, name: d.name, item: '禅道里已不存在该任务', reason: '不从文件重建' }); continue; }
    if (d.unknownBase) { out.push({ id: d.id, name: d.name, item: '基线里没有该任务', reason: '无法判断哪边改过，不写' }); continue; }
    for (const f of d.fields) {
      if (f.verdict !== 'project-changed') continue;
      if (f.key === 'consumed' && Number(f.file) < Number(f.zentao)) {
        out.push({ id: d.id, name: d.name, item: f.label, reason: '已消耗只能增不能减，不写' });
      } else if (f.key === 'left' && Number(f.file) <= 0 && !d.finishIntent
        && !d.startIntent && !d.reactivateIntent) {
        // 剩余=0 但构成开始/重新激活的子集时，这个字段由状态动作按计划值写入，
        // 不能同时列进「同步不了」。
        out.push({ id: d.id, name: d.name, item: f.label, reason: '进行中任务剩余不能为 0，要完成请把完成度改成 100' });
      }
    }
  }
  return out;
}

/**
 * 写预演报告 out/预演报告-<时间>.html，返回文件路径。
 * 内容：总结一句 + 三块（将写回、冲突、同步不了）+ 底部「只是预演」。
 */
function writePreviewReport({ P, entries, conflicts, unsynced, taskCount, stateData, execution, xmlPath }) {
  const file = path.join(P.out, `预演报告-${stamp()}.html`);
  ensureDir(path.dirname(file));
  const html = buildReportHtml({
    createdAt: nowStr(),
    project: String(stateData.project),
    executionID: String(stateData.execution),
    executionName: execution.name,
    filePath: path.resolve(xmlPath),
    entries,
    conflicts,
    unsynced,
    taskCount,
  });
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

// ───────────────────────── apply ─────────────────────────

/**
 * 返回 null=通过；字符串=拒绝原因。逐条复核「预演之后文件或禅道是否变了」。
 * 先查具体的值变化（给出精确原因），最后查状态变化（兜底防状态动作失效）。
 */
function validateEntry(e, curNow, fileNow) {
  if (!curNow) return '禅道里已不存在该任务';
  const statusChanged = () => (curNow.status !== e.statusAtPlan
    ? `任务状态已变（预演时 ${e.statusAtPlan}，现在 ${curNow.status}），不写` : null);
  // 动作按「文件相对基线改过」才在预演时触发；apply 时用清单里记的基线值重放同样的判定，
  // 文件在预演之后改回去（例如完成度又从 100 改回 50）也能识别出来。
  const baseLeft = Number(e.baseLeft);
  const basePct = Number(e.basePercent);
  const hasPct = String(e.basePercent ?? '') !== '';

  if (e.kind === 'field') {
    if (!equalByType(e.dtype, curNow[e.key], e.zentaoAtPlan)) {
      return `预演后禅道该字段已变（预演时 ${e.zentaoAtPlan}，现在 ${curNow[e.key] ?? ''}），不写`;
    }
    if (!fileNow) return '文件里已没有该任务';
    const fvNow = fileValuesOf(fileNow);
    if (!equalByType(e.dtype, fvNow[e.key], e.to)) {
      return `预演后文件该字段已变（预演时文件写 ${e.to}，现在 ${fvNow[e.key] ?? ''}），不写`;
    }
    return statusChanged();
  }
  if (e.kind === 'finish') {
    const fv = fileNow ? fileValuesOf(fileNow) : null;
    if (!fv) return '文件里已没有该任务';
    const stillFinish = ((hasPct && basePct < 100 && fileNow.percentComplete >= 100)
      || (baseLeft > 0 && Number(fv.left) <= 0));
    if (!stillFinish) return '预演后文件不再是「完成」意图，不写';
    if (Number(fv.consumed) !== Number(e.fileConsumed)) return `预演后文件已消耗变了（预演 ${e.fileConsumed}，现在 ${fv.consumed}），不写`;
    if (!equalByType('num', curNow.consumed, e.consumedAtPlan)) {
      return `预演后禅道已消耗已变（预演时 ${e.consumedAtPlan}，现在 ${curNow.consumed ?? ''}），不写`;
    }
    return statusChanged();
  }
  if (e.kind === 'start') {
    const fv = fileNow ? fileValuesOf(fileNow) : null;
    if (!fv) return '文件里已没有该任务';
    if (!(Number(fv.consumed) > Number(e.baseConsumed ?? 0))) return '预演后文件不再是「开始」意图，不写';
    if (Number(fv.consumed) < Number(e.fileConsumed) || Number(fv.consumed) <= 0) return '预演后文件已消耗变了，不写';
    if (!equalByType('num', curNow.consumed, e.consumedAtPlan)) {
      return `预演后禅道已消耗已变（预演时 ${e.consumedAtPlan}，现在 ${curNow.consumed ?? ''}），不写`;
    }
    return statusChanged();
  }
  if (e.kind === 'reactivate') {
    if (!fileNow) return '文件里已没有该任务';
    const fvNow = fileValuesOf(fileNow);
    const stillReact = (hasPct && basePct >= 100 && fileNow.percentComplete < 100)
      || (baseLeft === 0 && Number(fvNow.left) > 0);
    if (!stillReact) return '预演后文件不再是「未完成」意图，不写';
    return statusChanged();
  }
  return '未知条目类型';
}

async function cmdApply() {
  const planPath = expandPath(arg('plan', ''));
  if (!planPath) {
    throw new Error('拒绝写回：没有指定清单。正式写回只认「先前预演产出的那份清单」。'
      + '先跑 `zentao-sync.exe plan --file=<在 Project 里改完的文件>`，给人看过清单，再 `zentao-sync.exe apply --plan=<清单文件>`。');
  }
  if (!fs.existsSync(planPath)) throw new Error(`清单文件 ${planPath} 不存在`);
  const manifest = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  if (manifest.version !== MANIFEST_VERSION) throw new Error(`清单版本 ${manifest.version} 不认识（本工具要 ${MANIFEST_VERSION}）`);

  const cfg = configOrDie('写回');
  // 项目校验在发出任何写请求之前
  const { execution, project } = await loadAllowedExecution(cfg, manifest.execution, '写回');
  if (Number(manifest.project) !== project) {
    throw new Error(`清单记录的项目 ${manifest.project} 与禅道执行 ${manifest.execution} 现在的项目 ${project} 不一致，拒绝写回`);
  }
  if (!fs.existsSync(manifest.file)) throw new Error(`清单里记录的文件 ${manifest.file} 不存在，拒绝写回`);
  const xmlText = fs.readFileSync(manifest.file, 'utf8');
  const fileSha = sha256(xmlText);
  const { tasks: fileTasks } = readPlanFile(manifest.file);
  const fileById = new Map(fileTasks.map((t) => [t.zentaoID, t]));

  const { current, rawByID } = await loadCurrent(manifest.execution);
  void rawByID;

  console.log(`[apply] 清单 ${planPath}（预演于 ${manifest.createdAt}）`);
  console.log(`[apply] 项目 ${project} · 执行 ${manifest.execution} ${execution.name} · 文件 ${manifest.file}`);
  console.log(`[apply] 文件 sha256 ${fileSha === manifest.fileSha256 ? '与预演时一致' : '与预演时不一致（逐条按字段值复核）'}`);

  // ── 逐条复核（不写任何东西）
  const accepted = [];
  const rejected = [];
  for (const e of manifest.entries) {
    const curNow = current.get(String(e.id));
    const fileNow = fileById.get(String(e.id));
    const why = validateEntry(e, curNow, fileNow);
    if (why) rejected.push({ ...e, why, zentaoNow: curNow ? curNow[e.key ?? ''] : undefined });
    else accepted.push(e);
  }

  // ── 被拒绝的先说清楚
  if (rejected.length) {
    console.log(`\n[apply] ${rejected.length} 条条目在预演之后变了，本次不写（其余照常）：`);
    table(['ID', '任务', '条目', '预演时', '现在', '拒绝原因'],
      rejected.map((r) => [
        r.id, r.name,
        r.kind === 'field' ? r.label : `(${r.kind})`,
        r.kind === 'field' ? r.zentaoAtPlan : r.statusAtPlan,
        r.kind === 'field' ? String(r.zentaoNow ?? '') : '(见原因)',
        r.why,
      ]));
  }

  if (accepted.length === 0) {
    console.log('\n[apply] 没有可写的条目，禅道无变化。');
    return 2;
  }

  // ── 按任务分组执行
  const byTask = new Map();
  for (const e of accepted) {
    const id = String(e.id);
    if (!byTask.has(id)) byTask.set(id, []);
    byTask.get(id).push(e);
  }

  const results = [];
  console.log(`\n[apply] 开始写回 ${accepted.length} 条条目（${byTask.size} 条任务）……`);
  for (const [id, entries] of byTask) {
    results.push(await executeTask(entries));
  }

  // ── 读回比对
  console.log('\n[apply] 读回比对（预演值 = 清单里的目标值；读回 = 写后重新 GET 到的禅道值）');
  const rows = [];
  let failed = 0;
  for (const r of results) {
    if (r.error) {
      rows.push([r.id, r.name, '(整体)', '—', '—', '—', `✗ 失败：${r.error}`]);
      failed++;
      continue;
    }
    for (const c of r.checks) {
      if (!c.ok) failed++;
      rows.push([r.id, r.name, c.label, c.wrote, c.read, c.ok ? '✓ 对上' : `✗ ${c.note || '对不上'}`]);
    }
  }
  if (rows.length) table(['ID', '任务', '条目', '写入/目标', '读回(禅道)', '判定'], rows);
  else console.log('（没有发生任何写入）');

  // ── 被拒条目再读一遍，证明没被这次写回覆盖
  if (rejected.length) {
    console.log('\n[apply] 被拒条目复核（本次写回之后）');
    const rows2 = [];
    for (const r of rejected) {
      if (r.kind !== 'field') { rows2.push([r.id, r.name, `(${r.kind})`, r.statusAtPlan, '(状态动作未执行)']); continue; }
      const after = await getTask(r.id);
      const same = equalByType(r.dtype, after[r.key], r.zentaoNow);
      rows2.push([r.id, r.name, r.label, `判定时 ${r.zentaoNow}`, `${after[r.key] ?? ''}${same ? '（未被覆盖）' : '（注意：值又变了，不是本工具写的）'}`]);
    }
    table(['ID', '任务', '字段', '判定时禅道值', '写回后禅道值'], rows2);
  }

  // ── 基线推进：只推进「本次被接受、写入成功、读回一致」的字段，其余字段保留原基线值。
  // 旧写法整条任务用写后快照覆盖，没写过的字段也一起推进——同一任务的 X 若是「只有禅道改了」
  // 或冲突，下次预演就会被判成「只有文件改了」，覆盖掉禅道里别人的改动。
  const P = paths();
  const stateData = fs.existsSync(P.stateFile) ? JSON.parse(fs.readFileSync(P.stateFile, 'utf8')) : null;
  let baseTasksUpdated = 0;
  let baseFieldsUpdated = 0;
  if (stateData && String(stateData.execution) === String(manifest.execution)) {
    for (const r of results) {
      // advance 里只有「写入成功且读回一致」的字段；失败的字段不在里面，基线保留原值
      const cur = stateData.tasks[String(r.id)];
      if (!cur) continue;
      for (const [key, value] of (r.advance || [])) {
        if (String(cur[key] ?? '') === String(value ?? '')) continue;
        cur[key] = value;
        baseFieldsUpdated++;
      }
      baseTasksUpdated++;
    }
    stateData.syncedAt = nowStr();
    fs.writeFileSync(P.stateFile, JSON.stringify(stateData, null, 2), 'utf8');
    console.log(`\n[apply] 基线推进：${baseTasksUpdated} 条任务里写入成功的 ${baseFieldsUpdated} 个字段（其余字段保留原基线值，${P.stateFile}）`);
  } else {
    console.log('\n[apply] 没有匹配的基线 state.json，本次不推进基线（下次 export 会重建）');
  }

  const skipped = manifest.skipped?.length || 0;
  console.log(`\n[apply] 结果：写入 ${accepted.length} 条、读回失败 ${failed} 条、预演后变更被拒 ${rejected.length} 条、清单里跳过 ${skipped} 条`);
  if (failed > 0) {
    console.log('✗ 存在失败或读回对不上的字段，本次不能算全部成功。');
    return 2;
  }
  if (rejected.length > 0) {
    console.log('部分条目因预演后变更未写；其余条目已写入并读回一致。');
    return 2;
  }
  return 0;
}

/**
 * 执行一条任务的所有已接受条目：先状态动作（start/finish/activate），再普通 PUT 字段。
 * checks 每项 {label, wrote, read, ok, note}；advance 是「写入成功且读回一致」的字段→读回值，
 * 供基线推进用（只推进这些字段，其余字段保留原基线值）。
 */
async function executeTask(entries) {
  const id = String(entries[0].id);
  const name = entries[0].name;
  const checks = [];
  const advance = new Map();
  const fieldEntries = entries.filter((e) => e.kind === 'field');
  const intent = entries.find((e) => e.kind !== 'field');
  const snap = (t, key) => snapshot(t)[key];

  try {
    let before = await getTask(id);

    if (intent?.kind === 'start') {
      const realStart = before.realStarted || `${intent.fileEstStarted || today()} 09:00:00`;
      // 写入值用清单里预演时算好的，和预演表显示的一致
      const startConsumed = Number(intent.plannedConsumed);
      const startLeft = Number(intent.plannedLeft);
      const payload = { realStarted: realStart, consumed: startConsumed, left: startLeft };
      if (intent.fileAssignedTo && intent.fileAssignedTo !== before.assignedTo) payload.assignedTo = intent.fileAssignedTo;
      const r = await startTask(id, payload);
      if (!r.ok) {
        return { id, name, checks: [{ label: '(start)', wrote: 'start', read: '—', ok: false, note: `start 失败：${JSON.stringify(r.body).slice(0, 200)}` }], advance, error: 'start 失败' };
      }
      const after = await getTask(id);
      const statusOk = after.status === 'doing';
      checks.push({ label: '(start) 状态', wrote: 'doing', read: after.status, ok: statusOk });
      const cOk = approximateEqual(after.consumed, startConsumed);
      checks.push({ label: '(start) 已消耗(h)', wrote: String(startConsumed), read: after.consumed, ok: cOk, note: cOk ? '' : '读回不是预演的值' });
      const lOk = approximateEqual(after.left, startLeft);
      checks.push({ label: '(start) 预计剩余(h)', wrote: String(startLeft), read: after.left, ok: lOk, note: lOk ? '' : '读回不是预演的值' });
      // 状态动作实际写入的字段推进到读回值；读回不一致的字段一律不推进
      if (statusOk) advance.set('status', snap(after, 'status'));
      advance.set('progress', snap(after, 'progress'));
      advance.set('realStarted', snap(after, 'realStarted'));
      if (cOk) advance.set('consumed', snap(after, 'consumed'));
      if (lOk) advance.set('left', snap(after, 'left'));
      if (payload.assignedTo && after.assignedTo === payload.assignedTo) advance.set('assignedTo', snap(after, 'assignedTo'));
      before = after;
    }

    if (intent?.kind === 'finish') {
      // 写入值（目标已消耗、本次消耗）用清单里预演时算好的
      const targetConsumed = Number(intent.plannedConsumed);
      const currentConsumed = Number(intent.plannedCurrentConsumed);
      const finishedDate = `${before.deadline || intent.fileDeadline || today()} 17:00:00`;
      const payload = {
        currentConsumed,
        consumed: targetConsumed,
        realStarted: before.realStarted || `${intent.fileEstStarted || today()} 09:00:00`,
        finishedDate,
      };
      const r = await finishTask(id, payload);
      if (!r.ok) {
        return { id, name, checks: [{ label: '(finish)', wrote: 'finish', read: '—', ok: false, note: `finish 失败：${JSON.stringify(r.body).slice(0, 200)}` }], advance, error: 'finish 失败' };
      }
      const after = await getTask(id);
      const statusOk = after.status === 'done';
      checks.push({ label: '(finish) 状态', wrote: 'done', read: after.status, ok: statusOk });
      const lOk = approximateEqual(after.left, 0);
      checks.push({ label: '(finish) 预计剩余(h)', wrote: '0', read: after.left, ok: lOk });
      const cOk = approximateEqual(after.consumed, targetConsumed);
      checks.push({ label: '(finish) 已消耗(h)', wrote: String(targetConsumed), read: after.consumed, ok: cOk, note: cOk ? '' : '禅道不允许消耗下降，已按不低于现值处理' });
      if (statusOk) advance.set('status', snap(after, 'status'));
      advance.set('progress', snap(after, 'progress'));
      advance.set('realStarted', snap(after, 'realStarted'));
      advance.set('finishedDate', snap(after, 'finishedDate'));
      if (cOk) advance.set('consumed', snap(after, 'consumed'));
      if (lOk) advance.set('left', snap(after, 'left'));
      before = after;
    }

    if (intent?.kind === 'reactivate') {
      const leftForActivate = Number(intent.plannedLeft);
      const assignee = intent.fileAssignedTo || (before.assignedTo && before.assignedTo !== 'closed' ? before.assignedTo : '');
      const payload = { left: leftForActivate };
      if (assignee) payload.assignedTo = assignee;
      const r = await activateTask(id, payload);
      if (!r.ok) {
        return { id, name, checks: [{ label: '(activate)', wrote: `left=${leftForActivate}`, read: '—', ok: false, note: `activate 失败：${JSON.stringify(r.body).slice(0, 160)}` }], advance, error: 'activate 失败' };
      }
      const after = await getTask(id);
      const statusOk = after.status === 'doing';
      checks.push({ label: '(activate) 状态', wrote: 'doing', read: after.status, ok: statusOk });
      const lOk = approximateEqual(after.left, leftForActivate);
      checks.push({ label: '(activate) 预计剩余(h)', wrote: String(leftForActivate), read: after.left, ok: lOk });
      if (statusOk) advance.set('status', snap(after, 'status'));
      advance.set('progress', snap(after, 'progress'));
      advance.set('realStarted', snap(after, 'realStarted'));
      if (lOk) advance.set('left', snap(after, 'left'));
      if (payload.assignedTo && after.assignedTo === payload.assignedTo) advance.set('assignedTo', snap(after, 'assignedTo'));
      before = after;
    }

    if (fieldEntries.length) {
      const put = {};
      for (const e of fieldEntries) put[e.key] = e.dtype === 'num' ? Number(e.to) : e.to;
      // 保护字段：不传 realStarted 会被清空，不传 pri 会归 0（实测）
      if (before.realStarted) put.realStarted = before.realStarted;
      put.pri = Number(before.pri) || 0;

      const r = await putTask(id, put);
      if (!r.ok) {
        return { id, name, partial: true, checks: [...checks, { label: '(PUT)', wrote: JSON.stringify(put), read: '—', ok: false, note: `PUT 失败：${JSON.stringify(r.body).slice(0, 200)}` }], advance, error: 'PUT 失败' };
      }
      const after = await getTask(id);
      for (const e of fieldEntries) {
        const ok = equalByType(e.dtype, after[e.key], e.to);
        checks.push({ label: e.label, wrote: e.to, read: String(after[e.key] ?? ''), ok });
        if (ok) advance.set(e.key, snap(after, e.key));
      }
      if (before.realStarted && !after.realStarted) checks.push({ label: '实际开始(realStarted)', wrote: before.realStarted, read: '被清空', ok: false, note: 'realStarted 被清空' });
      if (Number(before.pri) > 0 && Number(after.pri) === 0) checks.push({ label: '优先级(pri)', wrote: before.pri, read: after.pri, ok: false, note: 'pri 被重置为 0' });
    }

    return { id, name, checks, advance };
  } catch (e) {
    return { id, name, checks, advance, error: String(e.message || e) };
  }
}

// ───────────────────────── validate ─────────────────────────

async function cmdValidate() {
  const P = paths();
  const explicit = expandPath(arg('file', ''));
  const files = explicit
    ? [explicit]
    : [P.planXml, P.planEditedXml, path.join(P.out, 'reverse.xml')].filter((f) => fs.existsSync(f));
  if (files.length === 0) throw new Error('没有可校验的 XML，先跑 export');
  let bad = 0;
  for (const f of files) {
    console.log(`\n[validate] ${f}`);
    const xmlText = fs.readFileSync(f, 'utf8');
    try {
      const p = DProject.parse(xmlText);
      const v = DProject.validate(p);
      console.log(`  dproject 解析：任务 ${p.tasks.length}，资源 ${p.resources.length}，分配 ${p.assignments.length}`);
      console.log(`  dproject 结构校验：${v.ok ? '通过' : '失败'}`);
      if (!v.ok) { bad++; console.log('   ', JSON.stringify(v.errors).slice(0, 500)); }
      const withID = p.tasks.filter((t) => (t.extendedAttributes || []).some((x) => String(x.fieldId) === ZENTAO_ID_FIELD)).length;
      console.log(`  带禅道任务 ID 的任务：${withID}/${p.tasks.length}`);
    } catch (e) {
      bad++; console.log(`  dproject 解析失败：${e.message}`);
    }
    try {
      // check_mspdi.py 在仓库里放在 dev/（试用包不带 dev/）；在试用包里则不提供第二套校验
      const pyCheck = [path.join(ROOT, 'check_mspdi.py'), path.join(ROOT, 'dev', 'check_mspdi.py')]
        .find((f) => fs.existsSync(f));
      if (!pyCheck) {
        console.log('  （没有找到 check_mspdi.py，跳过第二套校验；dproject 校验通过即可用）');
        continue;
      }
      // Windows 上 Python 输出到管道的默认编码是 GBK；`-I` 会忽略 PYTHONIOENCODING，
      // 所以用 `-X utf8` 开 UTF-8 模式，否则中文路径和输出变乱码
      const out = execFileSync('python', ['-I', '-X', 'utf8', pyCheck, path.resolve(f)], {
        encoding: 'utf8',
      });
      console.log(out.trim().split('\n').map((l) => '  ' + l).join('\n'));
    } catch (e) {
      if (e.code === 'ENOENT') {
        console.log('  （本机没有 Python，跳过第二套校验；dproject 校验通过即可用）');
      } else {
        bad++;
        console.log(`  python 结构校验失败：${((e.stdout || '') + (e.stderr || '')).trim() || e.message}`);
      }
    }
  }
  console.log('\n[validate] 可用的独立实现（npm 第三方库 dproject、Python 标准库 ElementTree 自写检查）都通过才算格式合法；MS Project 真机打开：未验证。');
  return bad ? 2 : 0;
}

// ───────────────────────── main ─────────────────────────

/** 命令入口。argv[2] 是子命令。 */
export async function main(argv) {
  const cmd = argv[2];
  switch (cmd) {
    case 'login': return runLogin();
    case 'setup': return runLogin({ alreadyLoggedIn: true });
    case 'executions': return cmdExecutions();
    case 'export': return cmdExport();
    // --file 必须显式给（文档和用例都按这个写）：默默去读 plan-edited.xml，
    // 容易拿一份过期的文件算出假差异。空值时不能先 path.resolve——
    // resolve('') 是当前目录，existsSync 对目录返回真，会拿目录当文件读。
    case 'plan':
    case 'verify': {
      const f = expandPath(arg('file', ''));
      if (!f) {
        throw new Error(`${cmd === 'plan' ? '预演' : '核对'}必须显式给 --file=<在 Project 里改完另存的 XML>`
          + `（约定放在 ${paths().planEditedXml}）：不带 --file 时不会自己去读某个文件，免得拿过期文件算出假差异。`);
      }
      return cmdPlan(path.resolve(f), { writeManifest: cmd === 'plan' });
    }
    case 'apply': return cmdApply();
    case 'validate': return cmdValidate();
    case '--help':
    case 'help':
      printUsage();
      return 0;
    default:
      printUsage();
      return 1;
  }
}

function printUsage() {
  console.log('用法: zentao-sync.exe <login|setup|executions|export|plan|apply|verify|validate>');
  console.log('  login                              在浏览器里登录禅道并选要同步的项目和迭代');
  console.log('  setup                              重新选项目和迭代（已登录直接进选择页）');
  console.log('  executions                         列出允许项目下的迭代');
  console.log('  export   [--exec=<迭代ID>] [--out=out/plan.xml] [--no-open]   （默认打开 plan.xml）');
  console.log('  plan     --file=<改过的XML> [--manifest=out/plan-时间.json] [--no-open]   （预演，产出写回清单和预演报告）');
  console.log('  apply    --plan=<清单文件>                                    （只执行清单，逐条复核）');
  console.log('  verify   --file=<改过的XML>                                   （只核对，不写）');
  console.log('  validate [--file=<XML>]                       （文件在 dev/ 时才有第二套 Python 校验）');
  console.log('  --help                                       显示这段用法');
}

// `node scripts/sync.js` 直接运行时自己跑；exe 的入口是 scripts/cli.js。
// 判据：argv[1] 的真实路径就是本文件。bun 编译后 argv[1] 是 B:/~BUN/... 虚拟路径，
// realpath 解析失败（不会等于本文件）；`node scripts/cli.js` 时 argv[1] 是 cli.js，也不等。
const invoked = process.argv[1];
const isEntry = Boolean(invoked) && (() => {
  try {
    return fs.realpathSync(invoked) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntry) {
  main(process.argv)
    .then((code) => process.exit(code ?? 0)).catch((e) => {
      console.error(`[sync] 失败：${e.message || e}`);
      process.exit(1);
    });
}
