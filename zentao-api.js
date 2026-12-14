/**
 * 禅道侧读写。所有对禅道的调用都从这里出，别处不直接敲 zentao CLI。
 *
 * 为什么用 CLI 而不是直接 curl REST：CLI 已经管好登录态（Token）和中文参数分词，
 * 这里不想再碰 Token。写回走 CLI 的 `task update`（底层是 PUT /tasks/{id}）。
 */
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PROJECT_ID = 760;
export const TEST_PREFIX = '[同步原型测试]';

const ZENTAO_JS = join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', 'zentao-cli', 'bin', 'zentao.js');

function runZentao(...args) {
  return execFileSync(process.execPath, [ZENTAO_JS, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1' },
  });
}

/** 跑 zentao CLI，返回解析后的 JSON 的 data。非零退出码或 ok:false 都抛错。 */
export function zentao(...args) {
  const json = JSON.parse(runZentao(...args));
  if (json.ok === false) throw new Error(`zentao ${args.join(' ')} 失败: ${JSON.stringify(json).slice(0, 400)}`);
  return json.data;
}

export function listExecutions(project = PROJECT_ID) {
  const all = zentao('execution', 'list', '--browse-type=all', '--all', '--format=json');
  return all.filter((e) => e.project === project);
}

export function listTasks(executionID) {
  return zentao('task', 'list', String(executionID), '--browse-type=all', '--all', '--format=json');
}

/** 任务详情（--format=json 已含 progress、left 等）。 */
export function getTask(taskID) {
  return zentao('task', 'get', String(taskID));
}

/** 读回用于比对的快照，只取同步关心的字段。 */
export function readTaskSnapshot(taskID) {
  const t = getTask(taskID);
  return {
    id: String(t.id),
    name: t.name,
    assignedTo: t.assignedTo === 'closed' ? '' : t.assignedTo,
    estStarted: t.estStarted || '',
    deadline: t.deadline || '',
    estimate: num(t.estimate),
    left: num(t.left),
    consumed: num(t.consumed),
    progress: String(t.progress ?? ''),
    status: t.status,
  };
}

/** 从任务列表项取同结构快照（导出用，免逐条 get）。 */
export function snapshotFromList(t) {
  return {
    id: String(t.id),
    name: t.name,
    assignedTo: t.assignedTo === 'closed' ? '' : t.assignedTo,
    estStarted: t.estStarted || '',
    deadline: t.deadline || '',
    estimate: num(t.estimate),
    left: num(t.left),
    consumed: num(t.consumed),
    progress: String(t.progress ?? ''),
    status: t.status,
  };
}

export function num(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : String(v);
}

export function createTask(fields) {
  return zentao('task', 'create', '--data', JSON.stringify(fields));
}

/**
 * 写回一条任务。payload 只放发生变化的字段。
 * 返回 {ok, detail}；ok=false 时 detail 是报错原话，让上层决定怎么呈现。
 */
export function updateTask(taskID, payload) {
  try {
    const data = zentao('task', 'update', String(taskID), '--data', JSON.stringify(payload));
    return { ok: true, detail: data };
  } catch (e) {
    return { ok: false, detail: String(e.message || e) };
  }
}
