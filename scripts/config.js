/**
 * 配置加载。
 *
 * 仓库里只有示例配置 config.example.json；每个人的真配置放在 config.json（不进版本库）。
 * 配置优先级：--config=<路径> > 环境变量 ZENTAO_SYNC_CONFIG > 本目录 config.json。
 *
 * 配置里没有 personal 信息：站点、账号在 login 时由同事本人在登录窗口输入，令牌存
 * ~/.zentao-sync/auth.json；这里只放「允许动哪些项目」这类策略。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 仓库根 / skill 根（scripts/ 的上一层）
export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_EXAMPLE = path.join(ROOT, 'config.example.json');

/** `--name=x` / `--name x` 两种写法。 */
export function cliArg(name, fallback) {
  const eq = `--${name}=`;
  const eqArg = process.argv.find((a) => a.startsWith(eq));
  if (eqArg !== undefined) return eqArg.slice(eq.length);
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

/**
 * 开关型参数：出现即算开，不带值（`--no-open`），也认 `--no-open=1`。
 * 不能用 cliArg 判开关：`--no-open` 在命令行末尾时 cliArg 会返回空串，看着像没给。
 */
export function cliFlag(name) {
  return process.argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
}

/**
 * 展开开头的 `~`。bash 只在词首展开波浪号，`--file=~/x` 会原样传进来，
 * 所以路径参数一律过这里，文档里就能放心写 `--file=~/.zentao-sync/...`。
 */
export function expandPath(p) {
  const s = String(p ?? '');
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return s;
}

/**
 * 数据目录：state.json、out/（导出、改过的 XML、写回清单）都放这里。
 * 优先级：--data=<目录> > 环境变量 ZENTAO_SYNC_DATA > ~/.zentao-sync
 * 不放脚本目录里：skill 目录可能在版本库里，数据不该混进去。
 */
export function dataDir() {
  const explicit = cliArg('data', '') || process.env.ZENTAO_SYNC_DATA || '';
  const dir = explicit ? path.resolve(expandPath(explicit)) : path.join(os.homedir(), '.zentao-sync');
  if (dir.trim() === '') throw new Error('数据目录解析为空（--data / ZENTAO_SYNC_DATA 传了空值），停止');
  return dir;
}

/**
 * 配置文件的真实位置：--config=<路径> > 环境变量 ZENTAO_SYNC_CONFIG > <数据目录>/config.json。
 * loadConfig、login 的「上次选的迭代」、网页保存，三处必须用同一个解析，否则会出现
 * 「写到 A、读的是 B」。
 */
export function resolveConfigPath() {
  const explicit = cliArg('config', '') || process.env.ZENTAO_SYNC_CONFIG || paths().configFile;
  return path.resolve(expandPath(explicit));
}

export function paths() {
  const data = dataDir();
  const out = path.join(data, 'out');
  return {
    data,
    out,
    stateFile: path.join(data, 'state.json'),
    configFile: path.join(data, 'config.json'),
    planXml: path.join(out, 'plan.xml'),
    planEditedXml: path.join(out, 'plan-edited.xml'),
    demoTasksFile: path.join(out, 'demo-tasks.json'),
  };
}

/** 把示例配置拷到数据目录当起点（不覆盖已有）。 */
export function ensureConfigExample(dataPath) {
  const target = path.join(dataPath, 'config.example.json');
  if (fs.existsSync(target)) return target;
  fs.mkdirSync(dataPath, { recursive: true });
  fs.copyFileSync(CONFIG_EXAMPLE, target);
  return target;
}

/**
 * 演示脚本的总开关。没有 ZENTAO_SYNC_DEMO=1 就拒绝：
 * 演示会在禅道里新建任务、还会督着写回接口跑，不能被随手一条命令触发。
 */
export function demoGate() {
  if (process.env.ZENTAO_SYNC_DEMO !== '1') {
    throw new Error('演示脚本默认关闭：它会在禅道里新建测试任务并执行写回。'
      + '确认要在自己的测试迭代里跑，先设置环境变量 ZENTAO_SYNC_DEMO=1 再执行（完整命令见 README「演示」一节）。');
  }
  return true;
}

/**
 * 读配置。找不到配置就返回 null（调用方据此拒绝写回/导出）。
 * 查找顺序：--config=<路径> > 环境变量 ZENTAO_SYNC_CONFIG > <数据目录>/config.json
 * @returns {{configFile:string, allowedProjects:number[], defaultExecution:string, demoExecution:string, demo?:object}|null}
 */
export function loadConfig() {
  const p = resolveConfigPath();
  if (!fs.existsSync(p)) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`配置文件 ${p} 不是合法 JSON：${e.message}`);
  }
  const allowedProjects = (raw.allowedProjects ?? []).map((v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`配置 allowedProjects 里有非法项目 ID：${JSON.stringify(v)}`);
    return n;
  });
  if (allowedProjects.length === 0) {
    throw new Error(`配置文件 ${p} 的 allowedProjects 为空。至少写一个允许同步的项目 ID（示例见 config.example.json）。`);
  }
  return {
    configFile: p,
    allowedProjects,
    defaultExecution: String(raw.defaultExecution ?? '').trim(),
    demoExecution: String(raw.demoExecution ?? '').trim(),
  };
}

/**
 * 断言某个项目在允许清单里，否则抛错（中文说明原因）。
 * @param {object} cfg loadConfig() 结果
 * @param {number|string} projectID
 * @param {string} what 正在做什么（导出/写回），拼进报错
 */
export function assertAllowed(cfg, projectID, what) {
  const id = Number(projectID);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`项目 ID 不合法：${JSON.stringify(projectID)}`);
  if (!cfg) {
    throw new Error(`没有配置文件（config.json / --config=… / ZENTAO_SYNC_CONFIG），拒绝${what}。先复制 config.example.json 成 config.json 并填 allowedProjects。`);
  }
  if (!cfg.allowedProjects.includes(id)) {
    throw new Error(`项目 ${id} 不在允许清单 allowedProjects (${cfg.allowedProjects.join(', ')}) 里，拒绝${what}。`
      + '要放行请改自己的 config.json（这是每个人自己的白名单，不是工具属性）。');
  }
  return id;
}
