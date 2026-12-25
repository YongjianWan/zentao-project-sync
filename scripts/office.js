/**
 * Project 桌面端桥。只把一次性工作副本交给 COM；原件交换和备份由 transaction 管理。
 * PowerShell 是随 Windows 提供的 5.1，所执行的静态命令与用户的文件名、任务文本完全分离。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';

const SIG = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const scriptHash = 'a3e67302822e08a8b2aeea3efa4c6c371bd9f77814d98ec23d02d9ffb64f1075';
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
  'vendor',
  'resourceAccount',
]);
const amounts = new Set(['estimate', 'consumed', 'left', 'progress', 'vendorHours']);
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
  'schema31',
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
const hTolerance = 1 / 120 + 1e-8;
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= hTolerance;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const wall = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(s) &&
  validDay(s.slice(0, 10));
const seconds = (s) => Date.parse(s.replace(' ', 'T') + 'Z') / 1000;
const sameMoment = (a, b) => (!a && !b) || (wall(a) && wall(b) && Math.abs(seconds(a) - seconds(b)) <= 5);
function checkAllocation(ok, message) {
  if (!ok) throw Object.assign(new Error('【工时归属】' + message), { allocation: true });
}
function validateAllocations(fields, people) {
  const { allocations, consumed, left, status, realStarted, finishedDate } = fields.native;
  const hours = (n) => Number.isFinite(n) && n >= 0 && Number.isSafeInteger(Math.round(n * 60000));
  const accounts = new Set();
  let used = 0, remaining = 0;
  checkAllocation(
    Array.isArray(allocations) && allocations.length > 0 &&
      !fields.resourceAccount && !fields.vendor && consumed > 0 &&
      (status === 'doing' || status === 'pause' || status === 'done' || (status === 'closed' && finishedDate)),
    '仅支持已核实的内部执行明细，不能同时替换原资源。'
  );
  for (const entry of allocations) {
    const { account, actual, remaining: rest, days } = entry || {};
    checkAllocation(
      people.has(account) && !accounts.has(account) && Array.isArray(days) &&
        Object.keys(entry).every((k) => ['account', 'actual', 'remaining', 'days'].includes(k)) &&
        hours(actual) && hours(rest) && actual + rest > 0 && (!rest || !remaining),
      '分配账号缺失或重复、工时无效、或多人分担未核实的剩余工作。'
    );
    accounts.add(account);
    let sum = 0;
    const dates = new Set();
    for (const day of days) {
      checkAllocation(
        validDay(day?.date) && Object.keys(day).length === 2 && !dates.has(day.date) &&
          day.date >= realStarted.slice(0, 10) && (!finishedDate || day.date <= finishedDate.slice(0, 10)) &&
          hours(day.hours) && day.hours > 0,
        '个人工时的日志日期、消耗或实际起止不符。'
      );
      dates.add(day.date);
      sum += day.hours;
    }
    checkAllocation(Math.abs(sum - actual) < 0.00001, '个人每日工时合计与个人已耗不符。');
    used += actual;
    remaining += rest;
  }
  checkAllocation(Math.abs(used - consumed) < 0.00001 && Math.abs(remaining - left) < 0.00001,
    '个人分配与任务的累计消耗或剩余不符。');
}
function validateNative(value, newRow) {
  guard(value && typeof value === 'object' && !Array.isArray(value), '原生进度资料缺失。');
  if (value.splitConfirmed === true) {
    guard(!newRow && Object.keys(value).length === 1, '拆分核实仅适用于原任务。');
    return;
  }
  const { consumed, left, status, realStarted, finishedDate, closedReason } = value;
  guard(
    Object.keys(value).every((k) =>
      [
        'consumed',
        'left',
        'status',
        'realStarted',
        'finishedDate',
        'closedReason',
        'historyConfirmed',
        'allocations',
      ].includes(k)
    ),
    '原生更新仅接受禅道执行数据，禁止直接写百分比或汇总工时。'
  );
  if (has(value, 'historyConfirmed'))
    guard(!newRow && value.historyConfirmed === true, '历史时刻调整须经明确核对且仅适用于已有任务。');
  if (has(value, 'allocations'))
    checkAllocation(!newRow && !value.historyConfirmed, '不能在新增子项或调整历史时刻时改写个人投入。');
  guard(['wait', 'doing', 'pause', 'done', 'cancel', 'closed'].includes(status), '禅道执行状态无效。');
  guard(
    [consumed, left].every(
      (n) => Number.isFinite(n) && n >= 0 && Number.isSafeInteger(Math.round(n * 60000))
    ),
    '实际或剩余工时无效。'
  );
  guard(realStarted === '' || wall(realStarted), '缺少准确的实际开始时刻。请在禅道核实原始记录。');
  guard(finishedDate === '' || wall(finishedDate), '缺少准确的实际完成时刻。请在禅道核实原始记录。');
  if (closedReason != null)
    guard(typeof closedReason === 'string' && closedReason.length <= 64, '关闭原因格式无效。');
  const canceled =
    status === 'cancel' ||
    (status === 'closed' && ['cancel', 'canceled', 'cancelled'].includes(closedReason));
  const done = status === 'done' || (status === 'closed' && !!finishedDate && !canceled);
  if (status === 'closed')
    guard(canceled || (done && (!closedReason || closedReason === 'done')), '关闭记录缺少有效完成依据。');
  if (canceled)
    guard(!finishedDate && consumed === 0 && left === 0, '已取消任务无法无损重现，不得自动标记为完成。');
  if (status === 'wait')
    guard(!consumed && !realStarted && !finishedDate, '待开始任务不能包含实际执行记录。');
  // 禅道 22.2 的未开始任务取消后再激活，状态可能已是进行中，实际开始仍为空。
  // 仅在未报工且还有剩余工作时允许恢复剩余，不能据此创建一个实际开始时刻。
  if (consumed > 0 || done || (['doing', 'pause'].includes(status) && left === 0))
    guard(realStarted, '请先核实实际开始时刻，不能用计划时间补齐。');
  if (done)
    guard(
      left === 0 &&
        finishedDate &&
        realStarted < finishedDate &&
        !['cancel', 'canceled', 'cancelled'].includes(closedReason),
      '实际完成日期、关闭原因与剩余工时存在冲突。'
    );
  else
    guard(
      !finishedDate && (left > 0 || consumed === 0),
      '不能将已耗且剩余为零的未完成任务自动标记为完成，请核对禅道状态及真实时刻。'
    );
}
function verifyNative(row, target) {
  if (!target) return;
  const note = '任务 UID ' + row.uid + '「' + row.name + '」';
  if (target.splitConfirmed) {
    guard(row.summary, note + '的拆分未生成汇总行。');
    return;
  }
  guard(!row.summary && !row.milestone && row.active, note + '重算后不再是活动执行明细，已停止。');
  guard(
    near(row.actual, target.consumed) &&
      near(row.remaining, target.left) &&
      near(row.work, target.consumed + target.left),
    note + '的原生工时在重算后与禅道不符，请检查资源分配。'
  );
  guard(
    sameMoment(row.actualStart, target.realStarted) && sameMoment(row.actualFinish, target.finishedDate),
    note + '的实际时刻被 Project 调整，请核对资源日历、排期或实际记录。'
  );
  if (target.finishedDate)
    guard(
      row.percent === 100 && (target.consumed === 0 || row.workPercent === 100),
      note + '的完成记录未能在 Project 中复现。'
    );
  else
    guard(
      row.percent < 100 && row.workPercent < 100,
      note + '被 Project 重算为完成，原始执行记录未确认完成，请检查剩余工时。'
    );
  if (row.work > 0) {
    const fraction = (100 * row.actual) / row.work;
    guard(
      Math.abs(row.workPercent - fraction) <= 1.01,
      note + '的原生工时完成率与实际投入不符，请核对分配记录。'
    );
  }
}

function verifyDirectory(directory) {
  guard(
    directory && typeof directory.siteKey === 'string' && /^[0-9a-f]{64}$/.test(directory.siteKey),
    '人员目录缺少有效的禅道站点指纹。'
  );
  guard(Array.isArray(directory.users) && directory.users.length, '未获得可用的内部人员目录。');
  const seen = new Set();
  const users = directory.users.map((user) => {
    const { account, realname = '' } = user || {};
    guard(
      typeof account === 'string' &&
        account &&
        account === account.trim() &&
        account.length <= 180 &&
        !/[\x00-\x1f\x7f,;|[\]\u202a-\u202e\u2066-\u2069]/.test(account) &&
        account.toLowerCase() !== 'closed',
      '人员目录中有无效账号，无法写入 Project 资源表。'
    );
    guard(
      typeof realname === 'string' &&
        realname.length <= 255 &&
        !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(realname),
      '人员目录中的姓名无效。'
    );
    guard(!seen.has(account.toLowerCase()), '人员目录中有重复或仅大小写不同的账号，请先核实。');
    seen.add(account.toLowerCase());
    // 仅将人名、账号和站点摘要交给 Project，不传递 /users 的其余字段。
    return { account, realname: realname.trim() };
  });
  return { users, siteKey: directory.siteKey };
}
function verifyPatch(patch, newRow) {
  guard(patch && typeof patch === 'object' && !Array.isArray(patch), '计划更新参数无效。');
  if (has(patch, 'releaseSummary'))
    guard(
      !newRow && patch.releaseSummary === true && !patch.resourceAccount && !patch.native,
      '释放父项分配仅适用于已核实的汇总行，不能同时改派或写入明细进度。'
    );
  for (const [key, value] of Object.entries(patch)) {
    if (newRow && native.has(key)) continue;
    if (key === 'releaseSummary') continue;
    if (key === 'planStart' || key === 'planFinish') {
      guard(value === '' || validDay(value), '禅道预计日期必须为空或有效的 yyyy-MM-dd 日期。');
      continue;
    }
    if (key === 'vendorProgress') {
      guard(
        value === null || (Number.isFinite(value) && value >= 0 && value <= 100),
        '外部交付进度必须为空或 0 到 100。'
      );
      continue;
    }
    if (key === 'native') {
      validateNative(value, newRow);
      continue;
    }
    if (textKeys.has(key)) {
      guard(
        typeof value === 'string' && value.length <= 255 && !/[\x00-\x1f\x7f]/.test(value),
        '任务名称或文本列超过 255 个字符，或包含无效控制字符。'
      );
      if (['name', 'key', 'stamp', 'type', 'id', 'resourceAccount'].includes(key))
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
function verifyChanges({ updates, additions, directory }) {
  guard(Array.isArray(updates) && Array.isArray(additions), '计划变更清单无效。');
  const seen = new Set(),
    ids = new Set(),
    keys = new Set();
  const people = new Set(directory?.users?.map((person) => person.account));
  function identity({ id, key, resourceAccount }) {
    if (resourceAccount) guard(people.has(resourceAccount), '分配的账号不在本次核实的站点人员目录中。');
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
    if (fields.native && has(fields.native, 'allocations')) validateAllocations(fields, people);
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
  if (process.platform === 'win32')
    guard(
      /^[a-z]:[/\\]/i.test(file) && !file.slice(2).includes(':') && !/[\x00-\x1f]/.test(file),
      '请将主计划保存到本机磁盘，再选择这份 MPP。'
    );
  return path.resolve(file);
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
// The bridge's regular stdout is a single JSON result. The optional progress
// stream only accepts the fixed, numeric protocol, never an Office error or a name.
export function templateProgress(total, notify) {
  let rest = '', stage = -1, count = -1;
  const phases = ['write', 'save', 'read', 'check'];
  return (chunk) => {
    const lines = (rest + String(chunk)).split(/\r?\n/);
    rest = lines.pop().slice(-96);
    for (const line of lines) {
      const match = /^HEXU_PROGRESS (write|save|read|check) (\d{1,8})$/.exec(line);
      if (!match) continue;
      const index = phases.indexOf(match[1]), done = Number(match[2]);
      if (index < stage || done > total || (index === stage && done <= count)) continue;
      stage = index;
      count = done;
      if (index === 1) notify({ message: '正在保存并重新打开计划副本' });
      else if (index === 3) notify({ message: '正在核对主计划和资源表' });
      else notify({ done, total, message: (index === 0 ? '正在写入人员' : '正在回读人员') + '　' + done + ' / ' + total });
    }
  };
}
// 只重试本进程登记的副本。目录名或文件名本身不能作为清理依据。
const officeLimit = 240000;
const pendingCopies = new Set();
const identity = (s) => [s.dev, s.ino, s.birthtimeMs].join(':');

function putPrivate(run, name, contents) {
  const fd = fs.openSync(path.join(run.dir, name), 'wx', 0o600);
  try {
    fs.writeFileSync(fd, contents);
  } finally {
    try {
      const stat = fs.fstatSync(fd);
      run.files.set(name, { id: identity(stat), size: stat.size, modified: stat.mtimeMs });
    } finally {
      fs.closeSync(fd);
    }
  }
}
function releasePrivate(run) {
  if (run.active) return; // 超时后桥仍可能持有副本。
  pendingCopies.delete(run);
  clearTimeout(run.retry);
  try {
    const current = fs.lstatSync(run.dir);
    if (!current.isDirectory() || current.isSymbolicLink() || identity(current) !== run.id) return;
    if (run.empty) {
      fs.rmdirSync(run.dir);
      return;
    }
    const marker = path.join(run.dir, '.hexu-run');
    const info = fs.lstatSync(marker);
    if (!info.isFile() || info.nlink !== 1 || identity(info) !== run.files.get('.hexu-run')?.id ||
        info.size !== run.nonce.length || fs.readFileSync(marker, 'utf8') !== run.nonce) return;
    for (const name of ['working.mpp', 'bridge.ps1']) {
      const original = run.files.get(name);
      if (!original) continue;
      const file = path.join(run.dir, name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      // FileSave 可能以新文件替换副本，只接受桥在保存后核实的同一份内容。
      if (!stat.isFile() || stat.nlink !== 1) return;
      if (identity(stat) !== original.id || stat.size !== original.size || stat.mtimeMs !== original.modified) {
        const known = name === 'working.mpp' ? run.saved || run.source : scriptHash;
        if (stat.size > 128 * 1024 * 1024 || hash(fs.readFileSync(file)) !== known) return;
      }
      fs.unlinkSync(file);
    }
    fs.unlinkSync(marker);
    run.empty = true;
    fs.rmdirSync(run.dir); // 只移除空目录，不递归处理额外文件。
  } catch (e) {
    if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) return;
    pendingCopies.add(run);
    if (run.attempt < 6) {
      run.retry = setTimeout(() => releasePrivate(run), 200 * 3 ** run.attempt++);
      run.retry.unref?.();
    }
  }
}
function retryCopies() {
  for (const run of [...pendingCopies]) releasePrivate(run);
}
process.once('exit', retryCopies);

function callOffice(payload, progress, run) {
  guard(process.platform === 'win32', '直接读取 MPP 需要 Windows 和桌面版 Microsoft Project。');
  const binary = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const source = bridgeSource();
  // Windows 进程命令行存在 32767 字符限制。仅从本次隔离目录加载逐字节复核的静态脚本，
  // 启动命令没有文件名、账号或计划字段的插值。严格在校验后的同一字节数组上执行。
  putPrivate(run, 'bridge.ps1', source);
  const bootstrap = [
    "$ErrorActionPreference='Stop'",
    "$b=[IO.File]::ReadAllBytes([IO.Path]::Combine([Environment]::CurrentDirectory,'bridge.ps1'))",
    "$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','')",
    "if ($h -ne '" + scriptHash + "') { throw 'Office bridge checksum mismatch' }",
    '. ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($b)))',
  ].join(';');
  const started = Date.now();
  const data = JSON.stringify({
    ...payload,
    control: { host: process.pid, nonce: run.nonce, started, deadline: started + officeLimit,
      source: run.source, script: scriptHash },
  });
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
    let expired = false, timer;
    const timeoutError = () => new Error(
      'Project 处理超时，主计划未替换。正在等待本轮副本安全关闭，请确认 Project 已退出后再试。'
    );
    const child = execFile(
      binary,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-STA', '-Command', bootstrap],
      {
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env,
        cwd: path.dirname(payload.file),
      },
      (error, stdout, stderr) => {
        clearTimeout(timer);
        run.active = false;
        let value;
        try {
          value = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
          run.saved = value?.savedDigest;
        } catch {
          /* 不回显文件或脚本文本。 */
        }
        if (expired) {
          releasePrivate(run);
          return;
        }
        if (Date.now() - started >= officeLimit || error?.killed) return reject(timeoutError());
        if (process.env.HS_OFFICE_DEV === '1' && stderr) process.stderr.write(stderr);
        if (error) return reject(new Error('无法启动本机 Project 组件。请检查 Windows PowerShell 5.1、桌面 Project 和本机执行策略。'));
        if (!value?.ok || !Array.isArray(value.rows)) {
          const error = new Error(value?.error || '未收到完整的 Project 结果，请重试。');
          if (Number.isSafeInteger(value?.allocationUid)) {
            error.allocation = true;
            error.allocationUid = value.allocationUid;
          }
          return reject(error);
        }
        resolve({
          rows: value.rows,
          version: value.version,
          projectSummary: value.projectSummary,
          schema31: value.schema31,
          resources: value.resources,
          ...(value.priorRows && { priorRows: value.priorRows }),
          ...(value.priorResources && { priorResources: value.priorResources }),
        });
      }
    );
    run.active = true;
    // 硬超时会强制终止 PowerShell，绕过关闭本轮隐藏实例的 finally。
    // 先结束调用，桥按同一截止时间主动退出。失去响应时不阻塞后续操作或宿主退出。
    timer = setTimeout(() => {
      expired = true;
      child.unref?.();
      child.stdin?.unref?.();
      child.stdout?.unref?.();
      child.stderr?.unref?.();
      reject(timeoutError());
    }, officeLimit);
    if (payload.reportProgress && progress) {
      child.stderr.on('data', templateProgress(payload.directory.users.length, (event) => {
        if (!expired) progress(event);
      }));
    }
    child.stdin.on('error', () => {}); // 启动失败时 stdin 会先于退出事件关闭，由回调统一报错。
    child.stdin.end(data, 'utf8');
  });
}
function verifyAllocations(prior, current, parts, directory, siteKey, label) {
  const expected = new Map(parts.map((p) => [p.account, p]));
  checkAllocation(
    prior.schema31 && !prior.vendor && !prior.manual && prior.taskType === current.taskType &&
      current.constraintType === prior.constraintType && current.constraintDate === prior.constraintDate &&
      current.nativeAssignments === expected.size && current.nativeResources.length === expected.size &&
      (expected.size === 1 || (current.allocationSafe && current.allocationShape)),
    label + '的排程约束或分配重开后无法安全续写。'
  );
  for (const assignment of current.nativeResources) {
    const resource = directory.get(assignment.uid);
    const part = expected.get(resource?.account);
    checkAllocation(
      resource?.managed && resource.siteKey === siteKey && part && assignment.units === 1 &&
        near(assignment.actual, part.actual) && near(assignment.remaining, part.remaining) &&
        near(assignment.work, part.actual + part.remaining),
      label + '的账号、分配比例或逐人投入与预期不符。'
    );
    expected.delete(resource.account);
  }
  for (const old of prior.nativeResources) {
    const saved = current.nativeResources.find((a) => a.assignmentUid === old.assignmentUid);
    checkAllocation(
      saved?.uid === old.uid && saved.units === old.units && saved.actual + hTolerance >= old.actual,
      label + '出现资源替换、比例变化或工时减少，已保留原计划。'
    );
  }
}

function verifyResult(before, after, edits, resources, priorResources) {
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
    verifyNative(row, fields.native);
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'native' || key === 'releaseSummary' || (fields.native && calendar.has(key))) continue;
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
    try {
      compare(row, fields);
    } catch (e) {
      if (fields.native?.allocations) Object.assign(e, { allocation: true, allocationUid: uid });
      throw e;
    }
  }
  for (const added of edits.additions) {
    const row = byId.get(added.id),
      parent = byId.get(added.parentId);
    guard(row && parent?.summary && row.parentUid === parent.uid, '子任务层级复核失败。');
    compare(row, added);
  }
  if (edits.directory) {
    const managed = new Map(resources.filter((r) => r.managed).map((r) => [r.account, r]));
    for (const { account } of edits.directory.users)
      guard(
        managed.get(account)?.siteKey === edits.directory.siteKey,
        '保存后人员账号无法按站点核实，主计划未替换。'
      );
  }
  const directory = new Map(resources.map((r) => [r.uid, r]));
  for (const old of priorResources || []) {
    const current = directory.get(old.uid);
    guard(
      current &&
        current.account === old.account &&
        current.siteKey === old.siteKey &&
        current.maxUnits === old.maxUnits &&
        current.calendar === old.calendar &&
        (current.name === old.name || (old.managed && edits.directory)),
      '原资源的标识、名称、最大单位或个人日历发生了意外变化。'
    );
  }
  if (before) {
    guard(before.length + edits.additions.length === after.length, '副本保存后任务总数不符。');
    const intended = new Map(edits.updates.map((e) => [e.uid, e.fields]));
    for (const prior of before) {
      const current = byUid.get(prior.uid);
      const change = intended.get(prior.uid) || {};
      const label = '任务 UID ' + prior.uid + '「' + prior.name + '」';
      guard(current, label + '保存后丢失。');
      for (const key of [
        'baselineWork',
        'baselineStart',
        'baselineFinish',
        'calendar',
        'active',
        'manual',
        'schema31',
      ]) {
        guard(current[key] === prior[key], label + '的比较基准、日历或排程模式发生了额外变化。');
      }
      for (const key of [
        'vendor',
        'vendorProgress',
        'vendorHours',
        'planStart',
        'planFinish',
        'id',
        'key',
        'stamp',
        'ownerText',
      ]) {
        if (!has(change, key === 'ownerText' ? 'owner' : key))
          guard(current[key] === prior[key], label + '原有业务字段发生额外变化。');
      }
      if (change.releaseSummary || (!prior.summary && current.summary && prior.nativeAssignments === 1)) {
        const children = after.filter((r) => r.parentUid === prior.uid);
        guard(
          current.summary &&
            children.length &&
            current.nativeResources.every((a) => near(a.work, 0) && near(a.actual, 0) && near(a.units, 0)) &&
            ['work', 'actual', 'remaining'].every((k) =>
              near(
                children.reduce((s, r) => s + r[k], 0),
                current[k]
              )
            ),
          label + '没有正确汇总直接子项或父项仍在重复计算工时，请检查历史分配。'
        );
      }
      for (const previous of prior.nativeResources) {
        const a = current.nativeResources.find((r) => r.assignmentUid === previous.assignmentUid);
        guard(
          a &&
            a.baselineStart === previous.baselineStart &&
            a.baselineFinish === previous.baselineFinish &&
            near(a.baselineWork, previous.baselineWork),
          label + '的资源分配编号或比较基准发生变化。'
        );
      }
      if (change.native?.allocations) {
        try {
          verifyAllocations(prior, current, change.native.allocations, directory, edits.directory.siteKey, label);
        } catch (e) {
          e.allocationUid = prior.uid;
          throw e;
        }
      } else {
        const allocations = (r) => r.nativeResources.map((a) => [a.uid, a.assignmentUid]);
        guard(
          change.resourceAccount
            ? current.nativeAssignments === 1 && current.resourceAccount === change.resourceAccount
            : JSON.stringify(allocations(current)) === JSON.stringify(allocations(prior)),
          label + '的原生资源分配发生了额外变化。'
        );
      }
      if (!change.native && !current.summary) {
        guard(
          near(prior.actual, current.actual) &&
            sameMoment(prior.actualStart, current.actualStart) &&
            sameMoment(prior.actualFinish, current.actualFinish),
          label + '的原有实际日期或工时发生变化。'
        );
        if (prior.vendor && current.vendor && !change.resourceAccount && (change.start || change.finish))
          guard(
            near(prior.remaining, current.remaining) &&
              (change.start ||
                (prior.constraintType === current.constraintType &&
                  prior.constraintDate === current.constraintDate)),
            label + '的外部交付期调整影响了内部跟进工时或约束，请核对资源和排期。'
          );
        if (!has(change, 'start') && !has(change, 'finish') && !change.resourceAccount) {
          guard(
            near(prior.remaining, current.remaining) &&
              prior.percent === current.percent &&
              prior.workPercent === current.workPercent &&
              JSON.stringify(prior.nativeResources) === JSON.stringify(current.nativeResources),
            label + '的原有进度或资源分配发生变化。'
          );
        }
      }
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
async function operate(file, target, edits, trial = false, progress) {
  guard(!busy, 'Project 正在处理另一份计划，请稍后重试。');
  busy = true;
  let run;
  try {
    retryCopies();
    const source = input(file);
    const digest = hash(source);
    const before = lastRead?.digest === digest ? lastRead.result : null;
    // 预览、选取冲突来源、重新核对可能连续读取同一个文件。只有逐字节相同时才复用。
    if (!target && !trial && before) {
      await assertReady();
      return structuredClone(before);
    }
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'hexu-office-'));
    run = { dir, id: identity(fs.lstatSync(dir)), nonce: randomUUID(), files: new Map(), attempt: 0, source: digest };
    putPrivate(run, '.hexu-run', run.nonce);
    const working = path.join(dir, 'working.mpp');
    putPrivate(run, 'working.mpp', source);
    const write = !!target || trial;
    const { priorRows, priorResources, ...result } = await callOffice({
      file: working,
      write,
      includePrior: write && !before,
      ...edits,
    }, progress, run);
    guard(hash(input(file)) === digest, '处理期间主计划文件发生变化，请重新检查。');
    let finalDigest = digest;
    if (target || trial) {
      guard(before?.rows || Array.isArray(priorRows), '没有原件记录，不能验证保存结果。');
      try {
        verifyResult(
          before?.rows || priorRows,
          result.rows,
          edits,
          result.resources,
          before?.resources || priorResources
        );
      } catch (error) {
        if (!error.allocation && edits.updates.some((u) => u.fields.native?.allocations))
          checkAllocation(false, error.message);
        throw error;
      }
      if (trial) return result;
      const output = input(working);
      finalDigest = hash(output);
      guard(finalDigest === run.saved, '核对后 Project 副本已变化，原计划未替换。');
      fs.writeFileSync(target, output, { flag: 'wx', mode: 0o600 });
      guard(hash(input(target)) === finalDigest, '磁盘上的副本校验失败。');
    }
    lastRead = { digest: finalDigest, result: structuredClone(result) };
    return result;
  } catch (error) {
    if (error.message?.includes('【工时归属】')) error.allocation = true;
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
    if (run) releasePrivate(run);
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
// 预演与实际保存使用同一 COM 代码。预演返回重开后的真实值，不改主计划、缓存或绑定记录。
export async function previewPlan(source, { updates = [], additions = [], directory } = {}) {
  const edits = structuredClone({ updates, additions });
  if (directory != null) edits.directory = verifyDirectory(directory);
  for (const t of edits.additions) {
    if (!t.stamp) t.stamp = 'preview';
    if (!t.key) t.key = 'preview-' + t.id;
  }
  verifyChanges(edits);
  return operate(canonical(source), null, edits, true);
}
export async function writePlan(source, target, { updates = [], additions = [], directory } = {}) {
  const file = canonical(source),
    out = canonical(target);
  guard(file.toLowerCase() !== out.toLowerCase() && !fs.existsSync(out), '目标 MPP 已存在，不能覆盖原件。');
  const edits = structuredClone({ updates, additions });
  if (directory != null) edits.directory = verifyDirectory(directory);
  verifyChanges(edits);
  return operate(file, out, edits);
}

export async function prepareTemplate(source, target, directory, progress) {
  const file = canonical(source),
    out = canonical(target);
  guard(file.toLowerCase() !== out.toLowerCase() && !fs.existsSync(out), '目标 MPP 已存在，不能覆盖原件。');
  return operate(file, out, {
    updates: [],
    additions: [],
    directory: verifyDirectory(directory),
    prepare: true,
    reportProgress: Boolean(progress),
  }, false, progress);
}
