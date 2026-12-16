import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { paths, expandPath, positiveID } from './config.js';
import { authInfo } from './zentao-rest.js';
import { readMSPDI } from './mspdi.js';

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const identity = () => sha(JSON.stringify([authInfo().server, authInfo().account]));
export const absolute = (value) => path.resolve(expandPath(value));
export const serialize = (object) => JSON.stringify(object, null, 2) + '\n';
export function validId(id) {
  if (
    typeof id !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
  ) {
    throw new Error('缺少有效的同步批次。请用本版导出的 XML，旧版未完成的改动请保留对照。');
  }
  return id;
}
export function read(file, ext) {
  if (path.extname(file).toLowerCase() !== '.' + ext)
    throw new Error('请选择 .' + ext + ' 文件，Project 请另存为 XML。');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('找不到文件 ' + file);
  if (fs.statSync(file).size > 128 * 1024 * 1024) throw new Error('文件超过 128 MiB，请先按迭代拆分。');
  return fs.readFileSync(file);
}
export function parse(bytes) {
  try {
    return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('本地 JSON 已损坏，请使用原始清单或恢复备份。');
  }
}
export function decode(bytes) {
  const enc =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  try {
    return new TextDecoder(enc, { fatal: true })
      .decode(bytes)
      .replace(/^(<\?xml[^?]*encoding=["'])UTF-16(?:LE|BE)?/i, '$1UTF-8');
  } catch {
    throw new Error('无法解码 Project 文件，请另存为 UTF-8 或带 BOM 的 UTF-16 XML。');
  }
}
export function inspect(xml) {
  const result = readMSPDI(xml);
  if (!result.validation.ok)
    throw new Error('Project XML 校验未通过 ' + JSON.stringify(result.validation.errors.slice(0, 3)));
  return result;
}
function mkdir(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
}
export function exclusive(file, data) {
  mkdir(file);
  let fd;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error('目标已存在，未覆盖。请选择新文件 ' + file);
    throw e;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}
export function atomic(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  exclusive(tmp, data);
  fs.renameSync(tmp, file);
}
export async function withLock(fn) {
  const file = path.join(paths().data, 'sync.lock');
  if (fs.existsSync(file)) {
    let pid;
    try {
      pid = Number(fs.readFileSync(file, 'utf8'));
    } catch {}
    if (!Number.isSafeInteger(pid) || pid < 1)
      throw new Error('锁文件异常，请确认没有正在运行的同步并备份数据目录。');
    try {
      process.kill(pid, 0);
      throw new Error('另一个同步正在执行，请稍后重试。');
    } catch (e) {
      if (e.code !== 'ESRCH') throw e;
      fs.renameSync(file, file + '.stale-' + randomUUID());
    }
  }
  exclusive(file, String(process.pid));
  try {
    return await fn();
  } finally {
    fs.unlinkSync(file);
  }
}
const statePath = (id) => path.join(paths().data, 'states', validId(id) + '.json');
const headPath = (exec) => path.join(paths().data, 'active', identity() + '-' + positiveID(exec) + '.json');
export function loadState(id) {
  const file = statePath(id);
  if (!fs.existsSync(file)) throw new Error('没有这份 XML 对应的基线。请使用原数据目录和最近一次同步结果。');
  const bytes = read(file, 'json'),
    state = parse(bytes);
  if (state.syncId !== id || state.identity !== identity())
    throw new Error('站点、登录账号或同步批次与基线不符。');
  const head = parse(read(headPath(state.execution), 'json'));
  if (head.id !== id || head.digest !== sha(bytes))
    throw new Error('旧文件或基线已更改，请用最新同步结果 ' + head.file);
  return state;
}
export function saveState(state, xml) {
  const bytes = serialize(state);
  exclusive(state.file, xml);
  exclusive(statePath(state.syncId), bytes);
  atomic(headPath(state.execution), serialize({ id: state.syncId, digest: sha(bytes), file: state.file }));
}
export const receipt = (id) => path.join(paths().data, 'plans', validId(id) + '.json');
export const journal = (id) => path.join(paths().data, 'runs', validId(id) + '.jsonl');
export function event(id, record) {
  const file = journal(id);
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
/** 查上次有效导出，仅接受已登记的路径和与身份、迭代一致的批次。 */
export function activeState(execution) {
  const head = headPath(execution);
  if (!fs.existsSync(head)) return null;
  const { id } = parse(read(head, 'json'));
  const state = loadState(id);
  if (String(state.execution) !== String(execution))
    throw new Error('上次文件的迭代信息不匹配，请核对原数据目录。');
  return state;
}
