/**
 * 演示用测试任务的创建与删除（只在显式开关下运行）。
 *
 * 演示会往禅道里新建 2 条名称前缀固定的测试任务，跑完再删掉它们。
 * 不带环境变量 ZENTAO_SYNC_DEMO=1 时，本脚本（和 demo.js）拒绝执行——
 * 演示脚本不能被随手一条命令跑起来。
 *
 * 直接运行本文件只创建不跑流程（排查用）：
 *   ZENTAO_SYNC_DEMO=1 node dev/prepare-test-tasks.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { authInfo, createTask, deleteTask, getTask, listTasks } from '../scripts/zentao-rest.js';
import { loadConfig, paths, demoGate } from '../scripts/config.js';

export const DEMO_PREFIX = '[同步原型测试]';

export const DEMO_TASKS = [
  {
    key: 'A',
    name: `${DEMO_PREFIX} 演示A·字段写回`,
    estStarted: '2026-11-17',
    deadline: '2026-11-21',
    estimate: 8,
  },
  {
    key: 'B',
    name: `${DEMO_PREFIX} 演示B·预演后变更`,
    estStarted: '2026-11-17',
    deadline: '2026-11-21',
    estimate: 8,
  },
];

function demoExecution(cfg) {
  const P = paths();
  if (cfg.demoExecution) return cfg.demoExecution;
  throw new Error(`配置里没有 demoExecution（演示新建测试任务所用迭代）。
用 \`node scripts/sync.js executions\` 查自己项目的迭代 ID，写进 config.json 的 demoExecution。配置文件：${cfg.configFile}`);
}

/** 创建演示任务，返回 [{id, key, name, ...}]。只建 2 条，名称带前缀。 */
export async function createDemoTasks() {
  demoGate();
  const cfg = loadConfig();
  if (!cfg) throw new Error('没有配置文件，拒绝演示。先配置 config.json（见 config.example.json）');
  const execID = demoExecution(cfg);
  const me = authInfo().account;

  const out = [];
  for (const t of DEMO_TASKS) {
    const r = await createTask({
      name: t.name,
      executionID: Number(execID),
      type: 'test',
      assignedTo: me,
      estStarted: t.estStarted,
      deadline: t.deadline,
      estimate: t.estimate,
      pri: 3,
    });
    if (!r.id) throw new Error(`创建演示任务失败：${JSON.stringify(r).slice(0, 200)}`);
    const cur = await getTask(r.id);
    if (!String(cur.name).startsWith(DEMO_PREFIX)) throw new Error(`新建任务 ${r.id} 名称前缀不对，停止`);
    console.log(`[demo-tasks] 新建 ${r.id} ${cur.name}（${execID}，指派 ${cur.assignedTo}，状态 ${cur.status}）`);
    out.push({ id: String(r.id), key: t.key, name: t.name });
  }
  const P = paths();
  fs.mkdirSync(P.out, { recursive: true });
  fs.writeFileSync(P.demoTasksFile, JSON.stringify({ execution: execID, createdAt: new Date().toISOString(), tasks: out }, null, 2), 'utf8');
  console.log(`[demo-tasks] 记录到 ${P.demoTasksFile}`);
  return { execution: execID, tasks: out };
}

/** 删除演示任务并读回确认不存在。只删记录里的这几条。 */
export async function deleteDemoTasks(demo) {
  demoGate();
  for (const t of demo.tasks) {
    const r = await deleteTask(t.id);
    let exists = true;
    try {
      await getTask(t.id);
    } catch {
      exists = false;
    }
    const ok = !exists;
    console.log(`[demo-tasks] 删除 ${t.id} ${t.name}：${ok ? '✓ 读回确认不存在' : `✗ 仍存在（删除响应 ${JSON.stringify(r.body).slice(0, 120)}）`}`);
    if (!ok) throw new Error(`演示任务 ${t.id} 删除后仍存在，请人工处理`);
  }
}

/** 检查某迭代里是否残留前缀任务（防上次演示中断留下垃圾）。 */
export async function findStaleDemoTasks(executionID) {
  const tasks = await listTasks(executionID);
  return tasks.filter((t) => String(t.name || '').startsWith(DEMO_PREFIX)).map((t) => ({ id: String(t.id), name: t.name }));
}

const runDirect = process.argv[1] && path.basename(process.argv[1]) === 'prepare-test-tasks.js';
if (runDirect) {
  (async () => {
    const demo = await createDemoTasks();
    console.log(`[demo-tasks] 创建完成。跑完请：ZENTAO_SYNC_DEMO=1 node dev/demo.js（会自动清理）`);
    void demo;
  })().catch((e) => { console.error(`[demo-tasks] 失败：${e.message}`); process.exit(1); });
}
