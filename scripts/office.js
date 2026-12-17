/**
 * Project 桌面端桥。只把一次性工作副本交给 COM；原件交换和备份由 transaction 管理。
 * PowerShell 是随 Windows 提供的 5.1，所执行的静态命令与用户的文件名、任务文本完全分离。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';

const SIG = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const scriptHash = '39f87d4f92b59b0d7fe2509d8365385c332953d0366e2a04dc166b12db7b2672';
const hash = (data) => createHash('sha256').update(data).digest('hex');
const textKeys = new Set([
  'name',
  'type',
  'owner',
  'id',
  'key',
  'stamp',
  'status',
  'assignee',
  'realStarted',
  'finishedDate',
]);
const amounts = new Set(['estimate', 'consumed', 'left', 'progress']);
const calendar = new Set(['start', 'finish']);
const native = new Set([
  'uid',
  'parentUid',
  'parentId',
  'level',
  'summary',
  'milestone',
  'notes',
  'actual',
  'percent',
]);
const positive = (value) =>
  typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
function guard(condition, message) {
  if (!condition) throw new Error(message);
}
function validDay(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function verifyPatch(patch, newRow) {
  guard(patch && typeof patch === 'object' && !Array.isArray(patch), '计划更新参数无效。');
  for (const [key, value] of Object.entries(patch)) {
    if (newRow && native.has(key)) continue;
    if (textKeys.has(key)) {
      guard(
        typeof value === 'string' && value.length <= 255 && !/[\x00-\x1f\x7f]/.test(value),
        '任务名称或文本列超过 255 个字符，或包含无效控制字符。'
      );
      if (['name', 'key', 'stamp', 'type', 'id'].includes(key))
        guard(value.trim(), '不能清空任务名称、业务类型或绑定编号。');
      if (key === 'id') guard(positive(value), '禅道任务 ID 必须为正整数。');
    } else if (amounts.has(key)) {
      guard(
        Number.isFinite(value) && value >= 0 && (key !== 'progress' || value <= 100),
        '任务的工时或进度无效。'
      );
    } else if (calendar.has(key)) {
      guard(validDay(value), '任务日期无效，请核对年月日。');
    } else throw new Error('计划更新包含不允许写入的字段。');
  }
  if (newRow) {
    guard(
      positive(patch.id) &&
        positive(patch.parentId) &&
        patch.name &&
        patch.key &&
        patch.stamp &&
        validDay(patch.start) &&
        validDay(patch.finish) &&
        patch.start <= patch.finish &&
        (patch.notes == null || typeof patch.notes === 'string'),
      '新增子任务的父编号、任务信息或日期不完整。'
    );
  }
}
function verifyChanges({ updates, additions }) {
  guard(Array.isArray(updates) && Array.isArray(additions), '计划变更清单无效。');
  const seen = new Set(),
    ids = new Set(),
    keys = new Set();
  function identity({ id, key }) {
    if (id != null) {
      guard(!ids.has(id), '同一禅道任务编号不能重复绑定。');
      ids.add(id);
    }
    if (key != null) {
      guard(!keys.has(key), '永久任务标识重复。');
      keys.add(key);
    }
  }
  for (const { uid, fields } of updates) {
    guard(Number.isSafeInteger(uid) && uid > 0 && !seen.has(uid), 'Project 任务 UID 无效或重复。');
    seen.add(uid);
    verifyPatch(fields, false);
    identity(fields);
  }
  for (const row of additions) {
    verifyPatch(row, true);
    identity(row);
  }
}

function canonical(file) {
  guard(
    typeof file === 'string' && file && !file.includes('\0') && path.extname(file).toLowerCase() === '.mpp',
    '请选择扩展名为 .mpp 的标准项目计划。'
  );
  const actual = path.resolve(file);
  if (process.platform === 'win32')
    guard(
      /^[a-z]:\\/i.test(actual) && !actual.slice(2).includes(':'),
      '请将主计划保存到本机磁盘，再选择这份 MPP。'
    );
  return actual;
}
function input(file) {
  const info = fs.lstatSync(file);
  guard(info.isFile() && !info.isSymbolicLink(), '请直接选择本机主计划文件，不能使用链接或目录。');
  guard(info.size >= 512 && info.size <= 128 * 1024 * 1024, 'MPP 文件为空、已损坏或超过 128 MiB。');
  const data = fs.readFileSync(file);
  guard(
    data.subarray(0, SIG.length).equals(SIG),
    '这不是可识别的 MPP，请使用桌面版 Project 另存，不能只改扩展名。'
  );
  // Office 旧格式都可能使用同一文件头。先排除误选的其他文档、加密文件和非标准计划。
  // 一个名称可能正好横跨存储块，保留另一名称作为冗余。最终仍由 COM 核实所有列。
  guard(
    ['合序标识', '合序批次', '禅道编号'].some((alias) => data.includes(Buffer.from(alias, 'utf16le'))),
    '没有找到合序标准列。请从标准模板另存为未加密的 .mpp 主计划。'
  );
  return data;
}
function bridgeSource() {
  const packed = globalThis.hexuResources?.['scripts/office-bridge.ps1'];
  let body;
  if (packed) body = Buffer.from(packed, 'base64').toString('utf8');
  else {
    const bundled =
      import.meta.url.includes('$bunfs') ||
      import.meta.url.startsWith('bun:') ||
      (typeof Bun !== 'undefined' &&
        /[.]exe$/i.test(process.execPath) &&
        !/[/\\]bun[.]exe$/i.test(process.execPath));
    const file = bundled
      ? path.join(path.dirname(process.execPath), 'scripts', 'office-bridge.ps1')
      : fileURLToPath(new URL('./office-bridge.ps1', import.meta.url));
    guard(fs.existsSync(file), '缺少 Project 连接组件，请完整解压程序包并保留 scripts 目录。');
    body = fs.readFileSync(file, 'utf8');
  }
  const source = body.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  guard(hash(source) === scriptHash, 'Project 连接组件版本不一致，请重新解压同一版本的完整程序包。');
  return source;
}
function callOffice(payload) {
  guard(process.platform === 'win32', '直接读取 MPP 需要 Windows 和桌面版 Microsoft Project。');
  const binary = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const source = bridgeSource();
  const data = JSON.stringify(payload);
  // 只传递 Office 进程需要的系统环境。不要把访问令牌或站点口令传给子进程。
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(APPDATA|LOCALAPPDATA|TEMP|TMP|USERPROFILE|SystemDrive|SystemRoot|ProgramFiles(\(x86\))?|ProgramW6432|CommonProgramFiles(\(x86\))?|CommonProgramW6432|ProgramData|ComSpec|windir|HOMEDRIVE|HOMEPATH|USERDOMAIN|USERNAME|COMPUTERNAME|ALLUSERSPROFILE|PUBLIC|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|HS_OFFICE_DEV)$/i.test(
        name
      )
    )
  );
  env.Path = [path.dirname(binary), path.dirname(path.dirname(path.dirname(binary)))].join(';');
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-STA', '-Command', source],
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 240000,
        maxBuffer: 64 * 1024 * 1024,
        env,
        cwd: path.dirname(payload.file),
      },
      (error, stdout, stderr) => {
        if (process.env.HS_OFFICE_DEV === '1' && stderr) process.stderr.write(stderr);
        if (error)
          return reject(
            new Error(
              error.killed
                ? 'Project 处理超时，主计划未替换。请确认 Project 已退出，检查文件保护和打开提示后重试。'
                : '无法启动本机 Project 组件。请检查 Windows PowerShell 5.1、桌面 Project 和本机执行策略。'
            )
          );
        let value;
        try {
          value = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
        } catch {
          /* 不回显文件或脚本文本。 */
        }
        if (!value?.ok || !Array.isArray(value.rows))
          return reject(new Error(value?.error || '未收到完整的 Project 结果，请重试。'));
        resolve({ rows: value.rows, version: value.version });
      }
    );
    child.stdin.on('error', () => {}); // 启动失败时 stdin 会先于退出事件关闭，由回调统一报错。
    child.stdin.end(data, 'utf8');
  });
}
function verifyResult(before, after, edits) {
  const byId = new Map(),
    byKey = new Set(),
    byUid = new Map();
  for (const row of after) {
    guard(row.uid > 0 && !byUid.has(row.uid), '保存后 Project 任务 UID 缺失或重复。');
    byUid.set(row.uid, row);
    if (!row.id && !row.key && !row.stamp) continue;
    guard(
      positive(row.id) && row.key && row.stamp && !byId.has(row.id) && !byKey.has(row.key),
      '保存后的绑定不完整或重复，主计划未替换。'
    );
    byId.set(row.id, row);
    byKey.add(row.key);
  }
  const compare = (row, fields) => {
    for (const [key, value] of Object.entries(fields)) {
      if (native.has(key) || (row.summary && calendar.has(key))) continue;
      guard(
        amounts.has(key) ? Math.abs(row[key] - value) < 0.00005 : row[key] === value,
        'Project 重开后第 ' + row.uid + ' 号任务的字段与预览不符。请检查排期重算和字段格式。'
      );
    }
  };
  for (const { uid, fields } of edits.updates) {
    const row = byUid.get(uid);
    guard(row, '更新后无法按 UID 定位原始任务。');
    compare(row, fields);
  }
  for (const added of edits.additions) {
    const row = byId.get(added.id),
      parent = byId.get(added.parentId);
    guard(row && parent?.summary && row.parentUid === parent.uid, '子任务层级复核失败。');
    compare(row, added);
  }
  if (before) {
    guard(before.length + edits.additions.length === after.length, '副本保存后任务总数不符。');
    for (const prior of before) {
      const current = byUid.get(prior.uid);
      guard(
        current &&
          current.parentUid === prior.parentUid &&
          current.notes === prior.notes &&
          current.milestone === prior.milestone &&
          JSON.stringify(current.predecessors) === JSON.stringify(prior.predecessors),
        '原有任务、层级、里程碑、前置关系或备注发生非预期变化。'
      );
    }
  }
}
let lastRead;
let busy = false;
async function operate(file, target, edits) {
  guard(!busy, 'Project 正在处理另一份计划，请稍后重试。');
  busy = true;
  let dir;
  try {
    const source = input(file);
    const digest = hash(source);
    const before = lastRead?.digest === digest ? lastRead.result : null;
    // 预览、选取冲突来源、重新核对可能连续读取同一个文件。只有逐字节相同时才复用。
    if (!target && before) {
      await assertReady();
      return structuredClone(before);
    }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexu-office-'));
    const working = path.join(dir, 'working.mpp');
    fs.writeFileSync(working, source, { flag: 'wx', mode: 0o600 });
    const result = await callOffice({ file: working, write: !!target, ...edits });
    guard(hash(input(file)) === digest, '处理期间主计划文件发生变化，请重新检查。');
    let finalDigest = digest;
    if (target) {
      verifyResult(before?.rows, result.rows, edits);
      const output = input(working);
      finalDigest = hash(output);
      fs.writeFileSync(target, output, { flag: 'wx', mode: 0o600 });
      guard(hash(input(target)) === finalDigest, '磁盘上的副本校验失败。');
    }
    lastRead = { digest: finalDigest, result: structuredClone(result) };
    return result;
  } catch (error) {
    const messages = {
      EEXIST: '目标 MPP 已存在，请重新核对并使用新副本。',
      ENOENT: '找不到主计划或目标目录，请重新选择。',
      EACCES: '文件访问受限，请检查权限并退出桌面 Project。',
      EBUSY: '计划文件正在使用中，请保存并退出 Project 后重试。',
      ENOSPC: '磁盘空间不足，主计划未替换。请释放空间后重试。',
      EPERM: '文件无法读写，请退出 Project 并检查文件夹权限。',
    };
    if (error.code) throw new Error(messages[error.code] || '读取或保存 MPP 失败，请检查磁盘和文件权限。');
    throw error;
  } finally {
    busy = false;
    if (dir) {
      // 只清理本次创建的单个隔离文件和空目录。绝不递归清理传入路径。
      try {
        fs.unlinkSync(path.join(dir, 'working.mpp'));
      } catch {}
      try {
        fs.rmdirSync(dir);
      } catch {}
    }
  }
}
// 在下发第一条任务之前做快速检查。预览后用户可能重新打开了 Project。
export async function assertReady() {
  guard(process.platform === 'win32', '需要 Windows 桌面版 Microsoft Project。');
  bridgeSource();
  const binary = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe');
  const running = () =>
    new Promise((resolve, reject) => {
      execFile(
        binary,
        ['/fi', 'IMAGENAME eq WINPROJ.EXE', '/fo', 'csv', '/nh'],
        { windowsHide: true, timeout: 10000, encoding: 'utf8' },
        (error, data) => {
          if (error) reject(new Error('无法核实 Project 是否已退出，请检查系统策略。'));
          else resolve(/WINPROJ\.EXE/i.test(data));
        }
      );
    });
  // 部分机器上 COM 返回后，WINPROJ 需要数百毫秒才能完全退出。
  const until = Date.now() + 1600;
  while (await running()) {
    guard(Date.now() < until, '请先保存并退出 Project，再点击重新核对。');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
export async function readPlan(file) {
  return operate(canonical(file));
}
export async function writePlan(source, target, { updates = [], additions = [] } = {}) {
  const file = canonical(source),
    out = canonical(target);
  guard(file.toLowerCase() !== out.toLowerCase() && !fs.existsSync(out), '目标 MPP 已存在，不能覆盖原件。');
  const edits = structuredClone({ updates, additions });
  verifyChanges(edits);
  return operate(file, out, edits);
}
