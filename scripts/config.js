/**
 * 配置加载。
 *
 * 仓库里只有示例配置 config.example.json；每个人的真配置放在 config.json（不进版本库）。
 * 配置优先级：--config=<路径> > 环境变量 ZENTAO_SYNC_CONFIG > 数据目录 config.json。
 *
 * 登录信息默认来自数据目录下的 auth.json。显式选择 CLI 时，使用其当前登录态。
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
  const flag = `--${name}`;
  let found;
  for (let i = 1; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a !== flag && !a.startsWith(flag + '=')) continue;
    if (found !== undefined) throw new Error(`${flag} 重复指定，请只保留一个值`);
    found = a === flag ? process.argv[i + 1] : a.slice(flag.length + 1);
    if (!found?.trim() || found.startsWith('--')) throw new Error(`${flag} 缺少参数值`);
  }
  return found ?? fallback;
}

/** 不让 true、1e3、负数及超过精度范围的数字成为项目或任务 ID。 */
export function positiveID(value, label = 'ID') {
  if (
    !['string', 'number'].includes(typeof value) ||
    !/^[1-9]\d*$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value))
  ) {
    throw new Error(`${label} 必须是正整数`);
  }
  return String(value);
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
 * 数据目录保存登录信息、基线、运行记录、输出 XML 和预演清单。
 * 优先级：--data=<目录> > 环境变量 ZENTAO_SYNC_DATA > ~/.zentao-sync
 * 不放脚本目录里：skill 目录可能在版本库里，数据不该混进去。
 */
export function dataDir() {
  const explicit = cliArg('data', process.env.ZENTAO_SYNC_DATA);
  if (explicit === undefined) return path.join(os.homedir(), '.zentao-sync');
  if (!explicit.trim()) throw new Error('数据目录不能为空，请核对 --data 或 ZENTAO_SYNC_DATA');
  return path.resolve(expandPath(explicit));
}

export function paths() {
  const data = dataDir();
  const out = path.join(data, 'out');
  return {
    data,
    out,
    authFile: path.join(data, 'auth.json'),
    configFile: path.join(data, 'config.json'),
  };
}

/** 把示例配置拷到数据目录当起点（不覆盖已有）。 */
export function ensureConfigExample(dataPath) {
  const target = path.join(dataPath, 'config.example.json');
  if (fs.existsSync(target)) return target;
  fs.mkdirSync(dataPath, { recursive: true });
  fs.copyFileSync(CONFIG_EXAMPLE, target, fs.constants.COPYFILE_EXCL);
  return target;
}

/** 网页保存与命令行读取共用同一路径。 */
export function resolveConfigPath() {
  const explicit = cliArg('config', process.env.ZENTAO_SYNC_CONFIG ?? paths().configFile);
  if (!explicit.trim()) throw new Error('配置路径不能为空，请核对 --config 或 ZENTAO_SYNC_CONFIG');
  return path.resolve(expandPath(explicit));
}

export function configSource() {
  const p = resolveConfigPath();
  if (!fs.existsSync(p)) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    if (e instanceof SyntaxError)
      throw new Error(`配置文件 ${p} 不是合法 JSON，请检查引号、逗号和编码（UTF-8）`);
    throw new Error(`配置文件 ${p} 读取失败，请检查文件路径和读取权限`);
  }
  if (!raw || Array.isArray(raw) || typeof raw !== 'object')
    throw new Error('配置文件应为 JSON 对象，请保留原件并核对格式。');
  return raw;
}

export function configValue(raw, allowEmpty = false) {
  const p = resolveConfigPath();
  if (!Array.isArray(raw?.allowedProjects)) throw new Error('配置 allowedProjects 必须是正整数数组');
  const allowedProjects = [
    ...new Set(raw.allowedProjects.map((v, i) => Number(positiveID(v, `allowedProjects[${i}]`)))),
  ];
  if (!allowEmpty && allowedProjects.length === 0) {
    throw new Error(`配置文件 ${p} 的 allowedProjects 为空。请打开排期助手选择项目和迭代。`);
  }
  return {
    configFile: p,
    allowedProjects,
    syncIdentity: raw.syncIdentity || '',
    defaultProject: raw.defaultProject ? positiveID(raw.defaultProject, '默认项目') : '',
    defaultExecution:
      raw.defaultExecution == null || raw.defaultExecution === ''
        ? ''
        : positiveID(raw.defaultExecution, 'defaultExecution'),
  };
}

export function loadConfig() {
  const raw = configSource();
  return raw && configValue(raw);
}

/**
 * 断言某个项目在允许清单里，否则抛错（中文说明原因）。
 * @param {object} cfg loadConfig() 结果
 * @param {number|string} projectID
 * @param {string} what 正在做什么（导出/写回），拼进报错
 */
export function assertAllowed(cfg, projectID, what) {
  const id = Number(positiveID(projectID, '项目 ID'));
  if (!cfg) {
    throw new Error(
      `没有配置文件（config.json / --config=… / ZENTAO_SYNC_CONFIG），拒绝${what}。请先在网页上选择项目和迭代。`
    );
  }
  if (!cfg.allowedProjects.includes(id)) {
    throw new Error(
      `项目 ${id} 不在允许清单 allowedProjects (${cfg.allowedProjects.join(', ')}) 里，拒绝${what}。` +
        '请在网页上选择本次要使用的项目和迭代。'
    );
  }
  return id;
}
