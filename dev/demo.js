/**
 * 演示链路：一条命令验证工具的全部闸门（需要显式开关）。
 *
 * 运行前提：
 *   - 已配好自己的 config.json（allowedProjects 含要演示的项目；demoExecution 指向测试迭代）
 *   - 环境变量 ZENTAO_SYNC_DEMO=1（不带就拒绝执行——演示会在禅道里新建任务并跑写回）
 *
 * 演示会：新建 2 条「[同步原型测试]」任务 → 导出 → 模拟 Project 改文件 → 预演 →
 * 中途在禅道里改同一字段制造冲突 → 写回（点名拒绝这条）→ 读回比对 → 预演后文件再变 →
 * 再写回（点名拒绝这条）→ 复核 → 删除演示任务。
 *
 * 演示不覆盖的：真实 MS Project 打开、超时和并发；见 README「已知限制」。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths, demoGate } from '../scripts/config.js';
import { getTask, putTask } from '../scripts/zentao-rest.js';
import { createDemoTasks, deleteDemoTasks } from './prepare-test-tasks.js';
import { simulateEdit } from './simulate-project-edit.js';

const NODE = process.execPath;

function run(title, args, expectFail = false) {
  console.log(`\n${'='.repeat(70)}\n${title}\n${'='.repeat(70)}`);
  const r = spawnSync(NODE, args, { encoding: 'utf8', stdio: 'inherit', env: { ...process.env, ZENTAO_SYNC_NO_OPEN: '1' } });
  const code = r.status ?? 1;
  const pass = expectFail ? code !== 0 : code === 0;
  console.log(`\n↑ 退出码 ${code}${expectFail ? `（预期非 0，${pass ? '✓' : '✗'}）` : ''}`);
  return { code, pass };
}

function runCapture(args) {
  const r = spawnSync(NODE, args, { encoding: 'utf8', env: { ...process.env, ZENTAO_SYNC_NO_OPEN: '1' } });
  process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  return { code: r.status ?? 1, out: (r.stdout || '') + (r.stderr || '') };
}

/** 从 plan 输出里找最新清单路径。 */
function findManifest() {
  const P = paths();
  const files = fs.readdirSync(P.out).filter((f) => /^plan-\d{8}-\d{6}\.json$/.test(f));
  if (!files.length) throw new Error('找不到写回清单（plan 没产出？）');
  const latest = files.map((f) => ({ f, t: fs.statSync(path.join(P.out, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
  return path.join(P.out, latest.f);
}

async function main() {
  demoGate();
  const results = [];
  let demo = null;

  try {
    console.log(`[demo] 数据目录：${paths().data}`);
    demo = await createDemoTasks();
    const [A, B] = demo.tasks;
    results.push(['1 创建演示任务', 0]);

    results.push(['2 导出 export', run('【标准 2 前置】禅道 → XML（export）', ['scripts/sync.js', 'export']).pass ? 0 : 1]);
    results.push(['3 校验本次导出', run('【格式】两套解析器校验 out/plan.xml', ['scripts/sync.js', 'validate', '--file=' + paths().planXml]).pass ? 0 : 1]);

    simulateEdit({ demo });
    console.log('\n【标准 2 前置】模拟在 Project 里改完另存（演示A 四类字段全改、演示B 只改预计开始）');
    results.push(['4 模拟 Project 改文件', 0]);

    const plan1 = run('【标准 1、2】预演：列出改什么，产出写回清单（不写禅道）', ['scripts/sync.js', 'plan', '--file=' + paths().planEditedXml]);
    results.push(['5 plan 预演', plan1.pass ? 0 : 1]);
    const manifest1 = findManifest();

    // 标准 3：预演后，在禅道里把演示B 的预计开始改成第三个值（与文件不同）
    console.log(`\n${'='.repeat(70)}\n【标准 3】预演之后在禅道里改演示B 的预计开始（把清单里的条目变成「过期」）\n${'='.repeat(70)}`);
    const bBefore = await getTask(B.id);
    const conflictVal = '2026-11-19';
    const r1 = await putTask(B.id, { estStarted: conflictVal, pri: Number(bBefore.pri) || 0, ...(bBefore.realStarted ? { realStarted: bBefore.realStarted } : {}) });
    const bAfter = await getTask(B.id);
    console.log(`禅道侧改 ${B.id} 预计开始 → ${conflictVal}：${r1.ok && bAfter.estStarted === conflictVal ? '✓ 落库' : '✗ 失败'}`);
    results.push(['6 制造冲突', r1.ok && bAfter.estStarted === conflictVal ? 0 : 1]);

    // 标准 2、3：应用清单
    const apply1 = run('【标准 2、3】写回（只执行清单；演示B 那条应被点名拒绝，演示A 照常写）', ['scripts/sync.js', 'apply', '--plan=' + manifest1], true);
    results.push(['7 apply 写回', apply1.pass ? 0 : 1]);

    // 标准 3 证据：被拒那条的禅道值没被覆盖
    const bCheck = await getTask(B.id);
    const notOverwritten = bCheck.estStarted === conflictVal;
    console.log(`\n演示B ${B.id} 预计开始读回：${bCheck.estStarted}（${notOverwritten ? '✓ 仍是禅道侧改的值，没被文件覆盖' : '✗ 被覆盖了'}）`);
    results.push(['8 被拒条目未被覆盖', notOverwritten ? 0 : 1]);

    // 标准 3 的另一半：预演之后文件又变（改演示A 的预计工时）
    console.log(`\n${'='.repeat(70)}\n【标准 3】预演之后文件又变（把演示A 的预计工时再 +1），写回时该条应被拒\n${'='.repeat(70)}`);
    await bumpAWork(A);
    const apply2 = run('【标准 3】用同一份清单再写回：演示A 这条应被点名拒绝，不得静默照写', ['scripts/sync.js', 'apply', '--plan=' + manifest1], true);
    results.push(['9 文件变更后拒绝', apply2.pass ? 0 : 1]);

    const verify1 = run('【标准 2】复核：apply 之后核对剩余差异', ['scripts/sync.js', 'verify', '--file=' + paths().planEditedXml]);
    results.push(['10 verify 复核', verify1.pass ? 0 : 1]);

    // 标准 1：不给清单直接写回
    const bare = run('【标准 1】没跑预演直接写回：必须拒绝（退出码非 0）', ['scripts/sync.js', 'apply'], true);
    results.push(['11 无清单拒绝', bare.pass ? 0 : 1]);

    // 标准 4：不在允许清单的项目。挑一个「别的项目」里真实存在的执行（只读它的元数据，
    // 不读它的任务、不发任何写请求）——在发出任何写请求之前就被拒。
    const other = await pickForeignExecution();
    if (other) {
      const deny = run(`【标准 4】导出不属于允许清单的项目里的执行（${other.id} 属于项目 ${other.project}）：必须拒绝`,
        ['scripts/sync.js', 'export', '--exec=' + other.id], true);
      results.push(['12 不允许项目拒绝', deny.pass ? 0 : 1]);
    } else {
      console.log('（本机禅道没有「不在允许清单里的项目」，跳过标准 4 演示）');
      results.push(['12 不允许项目拒绝（跳过）', 1]);
    }
  } finally {
    if (demo) {
      console.log(`\n${'='.repeat(70)}\n【标准 9】清理：删除本次新建的演示任务并读回\n${'='.repeat(70)}`);
      await deleteDemoTasks(demo);
      results.push(['13 清理演示任务', 0]);
    }
  }

  console.log(`\n${'='.repeat(70)}\n汇总\n${'='.repeat(70)}`);
  for (const [name, code] of results) console.log(`${code === 0 ? '✓' : '✗'} ${name}`);
  const failed = results.filter(([, c]) => c !== 0).length;
  console.log(failed === 0 ? '\n全部步骤通过。' : `\n${failed} 个步骤未通过，见上方输出。`);
  process.exit(failed ? 2 : 0);
}

/** 找一个不属于允许清单项目的执行（只读执行列表，不碰它的任务）。 */
async function pickForeignExecution() {
  const { listExecutions } = await import('../scripts/zentao-rest.js');
  const cfg = JSON.parse(fs.readFileSync(paths().configFile, 'utf8'));
  const allowed = (cfg.allowedProjects || []).map(Number);
  const all = await listExecutions();
  const foreign = all.find((e) => !allowed.includes(Number(e.project)));
  return foreign ? { id: String(foreign.id), project: String(foreign.project) } : null;
}

/** 预演之后改文件里演示A 的预计工时（直接改 XML 文本里的 Work，避免依赖 dproject 写回细节）。 */
async function bumpAWork(A) {
  const P = paths();
  const fsMod = await import('node:fs');
  const xmlPath = P.planEditedXml;
  const DProject = (await import('../vendor/dproject/dproject.js')).default;
  const project = DProject.parse(fsMod.readFileSync(xmlPath, 'utf8'));
  const task = project.tasks.find((t) => t.extendedAttributes?.some((x) => String(x.fieldId) === '188743731' && x.value === String(A.id)));
  if (!task) throw new Error(`文件里找不到演示A ${A.id}`);
  task.work = (Number(task.work) || 0) + 60;
  if (task.duration < task.work) task.duration = task.work;
  fsMod.writeFileSync(xmlPath, DProject.serialize(project, { pretty: true, declaration: true }), 'utf8');
  console.log(`演示A ${A.id} 预计工时 +1h（写在文件里），文件已在预演之后变更。`);
}

main().catch((e) => { console.error(`[demo] 失败：${e.stack || e.message}`); process.exit(1); });
