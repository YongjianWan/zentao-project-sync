// 3.0 的同步记录只存必要业务字段，不持有登录信息。所有文件名由本机模块生成。
import fs from 'node:fs';
import { acquireLocalLock } from './local-lock.js';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function check(value, message, http = 409) {
  if (!value) throw Object.assign(new Error(message), { http });
}
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const hash = (value) => digest(JSON.stringify(value));
export const copy = (value) => JSON.parse(JSON.stringify(value));
export const validId = (id) => /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
const uuid = (value) => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(String(value));
const stamp = (value) => {
  check(uuid(value), '批次标识异常，请检查本机记录或恢复交接件。');
  return value;
};
const maxFile = 128 * 1024 * 1024;
const key = (file) => (process.platform === 'win32' ? file.toLowerCase() : file);
export function sameFile(one, two) {
  if (key(path.resolve(one)) === key(path.resolve(two))) return true;
  try {
    const a = fs.statSync(one, { bigint: true });
    const b = fs.statSync(two, { bigint: true });
    if (a.ino && b.ino) return a.dev === b.dev && a.ino === b.ino;
    return key(fs.realpathSync.native(one)) === key(fs.realpathSync.native(two));
  } catch {
    // 文件不存在或不可访问时不推断两个不同路径为同一文件。
    return false;
  }
}
const header = 'hexu-v3';
const now = () => new Date().toISOString();

function mkdir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}
function plainFile(file, label, allowEmpty = false) {
  const stat = fs.lstatSync(file);
  check(
    stat.isFile() && !stat.isSymbolicLink() && (allowEmpty || stat.size > 0) && stat.size <= maxFile,
    label + '为空、不是普通文件或超过 128 MiB，请重新选择。'
  );
  return stat;
}
export function fileVersion(file, allowEmpty = false) {
  check(fs.existsSync(file), '找不到主计划。请重新选择原文件，或恢复最近一次完整副本。');
  const s = plainFile(file, '主计划', allowEmpty);
  return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');
}
export function readBytes(file) {
  const version = fileVersion(file);
  const bytes = fs.readFileSync(file);
  check(fileVersion(file) === version, '读取时主计划有变化，请关闭 Project 后重新核对。');
  return { version, bytes, sha: digest(bytes) };
}
export function ensureWritable(file, allowEmpty = false) {
  // 不截断文件。尽早发现只读、文件占用和缺少主文件权限，避免先写入禅道。
  if (fs.existsSync(file)) {
    const info = plainFile(file, '主计划', allowEmpty);
    check(info.nlink <= 1, '主计划有多个硬链接，替换文件会分出不同版本。已保留原件，请核实主计划路径。');
    fs.closeSync(fs.openSync(file, 'r+'));
  }
}
function exclusive(file, bytes, created) {
  mkdir(path.dirname(file));
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    created?.(fs.fstatSync(fd, { bigint: true }));
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
// 校验用于发现意外破损。不会将校验和当授权，接管前仍须核实站点、权限、文件与在线任务。
function seal(kind, data) {
  return Buffer.from(
    JSON.stringify({ version: header, kind, data, digest: hash([header, kind, data]) }),
    'utf8'
  );
}
function open(bytes, kind) {
  let object;
  try {
    object = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    /* 统一报错，不暴露原始内容。 */
  }
  check(
    object?.version === header &&
      object.kind === kind &&
      object.data &&
      hash([header, kind, object.data]) === object.digest,
    '同步记录或交接件损坏、版本不符，请保留当前主计划并恢复匹配的完整记录。'
  );
  return object.data;
}
function store(file, kind, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  exclusive(temp, seal(kind, data));
  fs.renameSync(temp, file);
}
function load(file, kind) {
  if (!fs.existsSync(file)) return null;
  plainFile(file, '同步记录');
  return open(fs.readFileSync(file), kind);
}

function lock(file) {
  const bytes = seal('lock', { pid: process.pid, nonce: randomUUID() });
  return acquireLocalLock(file, bytes, '另一窗口正在处理这份计划，请在处理结束后重新核对。', (raw) => {
    const previous = open(raw, 'lock');
    check(previous && validId(previous.pid) && uuid(previous.nonce), '本机锁记录异常。');
    return { pid: Number(previous.pid), nonce: previous.nonce };
  });
}

export function scope(ctx, requireFile = true) {
  check(
    typeof ctx.dir === 'string' &&
      path.isAbsolute(ctx.dir) &&
      typeof ctx.site === 'string' &&
      ctx.site.trim() &&
      typeof ctx.owner === 'string' &&
      ctx.owner.trim() &&
      validId(ctx.projectId),
    '请先登录并选择有效的禅道项目。',
    400
  );
  const file = ctx.file ? path.resolve(ctx.file) : '';
  if (requireFile)
    check(
      file &&
        path.isAbsolute(ctx.file) &&
        path.extname(file).toLowerCase() === '.mpp' &&
        (process.platform !== 'win32' || (/^[a-z]:[\\/]/i.test(ctx.file) && !ctx.file.slice(2).includes(':'))),
      '请选择本机的 .mpp 主计划。',
      400
    );
  const site = digest(ctx.site.trim().replace(/\/+$/, ''));
  const owner = hash([site, ctx.owner]);
  const dir = path.resolve(ctx.dir);
  const project = String(ctx.projectId);
  return { file, dir, site, owner, project, id: hash([key(dir), project, site]) };
}
export async function locked(s, fn, lockFile = false) {
  const release = lock(path.join(s.dir, 'sync-v3.lock'));
  let releaseFile;
  try {
    if (lockFile) {
      check(fs.existsSync(path.dirname(s.file)), '原主计划目录已移动，请先恢复原目录。');
      let target = s.file;
      if (fs.existsSync(target)) {
        plainFile(target, '主计划', true);
        target = fs.realpathSync.native(target);
      }
      releaseFile = lock(
        path.join(path.dirname(target), '.hexu-' + digest(key(path.basename(target))).slice(0, 16) + '.lock')
      );
    }
    return await fn();
  } finally {
    try {
      if (releaseFile) await releaseFile();
    } finally {
      await release();
    }
  }
}
const activePath = (s) => path.join(s.dir, 'active-v3.json');
const pendingPath = (s) => path.join(s.dir, 'pending-v3.json');
const auditPath = (s) => path.join(s.dir, 'requests-v3.jsonl');
const statePath = (s, id) => path.join(s.dir, 'versions', stamp(id) + '.json');
const snapshot = (s, id) => path.join(s.dir, 'versions', stamp(id) + '.mpp');
const original = (s, id) => path.join(s.dir, 'backups', stamp(id) + '.mpp');
const runPath = (s, id) => path.join(s.dir, 'transactions', stamp(id));
const isScope = (s, entry) => entry.site === s.site && entry.project === s.project;
const assertScope = (s, entry) => check(isScope(s, entry), '站点或项目与记录不符，请返回重新选择。');
const provenance = (s) => ({ site: s.site, project: s.project, owner: s.owner, file: s.file });
const loadState = (s, ref) => {
  const file = statePath(s, ref.stamp);
  const entry = load(file, 'version');
  check(
    entry && hash(entry) === ref.sha && entry.stamp === ref.stamp,
    '最新同步记录缺失或损坏，请恢复版本记录。'
  );
  assertScope(s, entry);
  validateBindings(entry);
  return entry;
};
export function references(s) {
  const pointer = load(activePath(s), 'active');
  const head = pointer ? loadState(s, pointer) : null;
  const pending = load(pendingPath(s), 'pending');
  check(
    pending || !fs.existsSync(auditPath(s)),
    '上次写入的批次记录缺失，请保留主计划，恢复完整工作目录后再核对。'
  );
  if (pending) {
    assertScope(s, pending);
    check(fs.existsSync(runPath(s, pending.id)), '未完成批次的日志缺失，请恢复完整工作目录，勿重新发布。');
  }
  return { head, pending };
}

export function validateBindings(data) {
  const map = data?.bindings;
  check(
    map &&
      typeof map === 'object' &&
      !Array.isArray(map) &&
      Object.keys(map).length &&
      Object.entries(map).every(
        ([id, pair]) =>
          validId(id) &&
          pair?.local?.id === id &&
          pair.local.stamp === data.stamp &&
          validId(pair.local.uid) &&
          uuid(pair.local.key) &&
          pair.remote?.id === id &&
          validId(pair.remote.execution)
      ),
    '交接件或本地记录中的任务身份不完整，请使用原始记录。'
  );
}
function savePending(s, run) {
  store(pendingPath(s), 'pending', run);
}
export function startBatch(s, refs, bytes, mapping, imported, ids) {
  const batch = randomUUID();
  const run = refs.pending || {
    id: randomUUID(),
    ...provenance(s),
    previous: refs.head?.stamp || '',
    started: now(),
    ...(imported && { imported }),
  };
  const backup = original(s, batch);
  exclusive(backup, bytes);
  const dir = runPath(s, run.id);
  exclusive(path.join(dir, 'seen-' + batch + '.json'), seal('seen', { ids }));
  const pending = { ...run, file: s.file, batch, mapping, source: digest(bytes), ready: null };
  savePending(s, pending);
  return { pending, backup };
}
function operationPath(s, run, op) {
  check((op.kind === 'create' || op.kind === 'update') && validId(op.uid), '无效的任务写入记录。');
  return path.join(runPath(s, run.id), op.kind + '-' + op.uid + '.json');
}
export function record(s, run, operation) {
  store(operationPath(s, run, operation), 'operation', { ...operation, updatedAt: now() });
  if (operation.phase !== 'intent') return;
  // 每个外部请求前追加一条不能被下一次重试覆盖的记录。操作回执缺失时宁可停止，
  // 也不能仅因当前任务没有 ID 就将已发送的行再次下发。
  const fd = fs.openSync(auditPath(s), 'a', 0o600);
  try {
    const line = seal('request', { run: run.id, at: now(), operation });
    fs.writeFileSync(fd, Buffer.concat([line, Buffer.from('\n')]));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
export function operations(s, run) {
  if (!run) return [];
  const dir = runPath(s, run.id),
    seen = new Map(),
    result = [];
  if (fs.existsSync(auditPath(s))) {
    plainFile(auditPath(s), '请求日志');
    const entries = fs.readFileSync(auditPath(s), 'utf8').trim().split('\n');
    for (const line of entries) {
      const entry = open(Buffer.from(line), 'request');
      check(
        entry.run === run.id && fs.existsSync(operationPath(s, run, entry.operation)),
        '上轮已发送请求的回执记录缺失，请恢复完整工作目录，勿重复发布。'
      );
    }
  }
  for (const file of fs.readdirSync(dir).sort()) {
    if (!/^(create|update)-[1-9]\d*\.json$/.test(file)) continue;
    const op = load(path.join(dir, file), 'operation');
    check(op && operationPath(s, run, op) === path.join(dir, file), '未完成写入日志与原任务不一致。');
    if (op.phase === 'rejected' || op.phase === 'released') continue;
    if (!seen.has(op.batch)) {
      const ids = load(path.join(dir, 'seen-' + stamp(op.batch) + '.json'), 'seen');
      check(Array.isArray(ids?.ids), '未完成批次的范围记录不完整，请勿重新发布。');
      seen.set(op.batch, new Set(ids.ids));
    }
    result.push({ op, seen: seen.get(op.batch) });
  }
  return result;
}
export function closeBatch(s, run) {
  check(load(pendingPath(s), 'pending')?.id === run.id, '本机提交批次已变更。');
  if (fs.existsSync(auditPath(s)))
    fs.renameSync(auditPath(s), path.join(runPath(s, run.id), 'requests-' + run.batch + '.jsonl'));
  fs.renameSync(pendingPath(s), path.join(runPath(s, run.id), 'finished.json'));
}
// 主文件与本机记录可能分属不同卷。先将版本、快照及即将切换的目标写入日志，
// 再进行同卷原子替换。若断电恰好发生在切换之后，下次根据文件散列补齐版本指针。
export function finalize(s, run, candidate, state, candidateSha) {
  const changed = '同步期间主计划已被修改，未替换文件。请重新核对。';
  const badCopy = '待提交副本已变化，原计划未替换。';
  const { sha, version: sourceVersion } = readBytes(s.file);
  check(sha === run.source, changed);
  const bytes = readBytes(candidate);
  check(!candidateSha || bytes.sha === candidateSha, badCopy);
  const version = { ...state, ...provenance(s), lastSync: now(), sha: bytes.sha };
  exclusive(snapshot(s, version.stamp), bytes.bytes);
  exclusive(statePath(s, version.stamp), seal('version', version));
  const ready = { stamp: version.stamp, sha: hash(version), sourceVersion };
  savePending(s, { ...run, ready });
  try {
    const { sha: copySha, version: copyVersion } = readBytes(candidate);
    check(copySha === version.sha && copyVersion === bytes.version, badCopy);
    const { sha: currentSha, version: currentVersion } = readBytes(s.file);
    check(currentSha === run.source && currentVersion === sourceVersion, changed);
  } catch (error) {
    // 用户在日志落盘期间又编辑了计划。保留请求回执，不把旧快照标成待切换版本。
    savePending(s, { ...run, ready: null });
    throw error;
  }
  fs.renameSync(candidate, s.file);
  store(activePath(s), 'active', ready);
  closeBatch(s, run);
  return version.lastSync;
}
export function reconcile(s, refs, fileSha) {
  const { pending, head } = refs;
  if (!pending) return refs;
  check(pending.owner === s.owner, '该项目有其他账号未完成的提交，请原账号先恢复。');
  if (pending.ready) {
    const ready = loadState(s, pending.ready);
    if (head?.stamp === ready.stamp || (sameFile(pending.file, s.file) && ready.sha === fileSha)) {
      check(
        head?.stamp === ready.stamp || (head?.stamp || '') === pending.previous,
        '最新版本已变化，请核对交接记录。'
      );
      if (head?.stamp !== ready.stamp) store(activePath(s), 'active', pending.ready);
      closeBatch(s, pending);
      return { head: ready, pending: null };
    }
  }
  check((head?.stamp || '') === pending.previous, '上轮操作后同步记录发生变化，请先恢复完整工作目录。');
  return refs;
}
export function targetPath(s) {
  return path.join(path.dirname(s.file), '.hexu-' + randomUUID() + '.mpp');
}

function recoverySource(s, refs) {
  const { pending, head } = refs;
  if (pending && (!pending.ready || head?.stamp !== pending.ready.stamp)) {
    if (pending.ready) {
      const state = loadState(s, pending.ready);
      return { file: snapshot(s, state.stamp), sha: state.sha, ready: pending.ready };
    }
    return { file: original(s, pending.batch), sha: pending.source };
  }
  if (head) return { file: snapshot(s, head.stamp), sha: head.sha };
  return null;
}
function overview(s, refs) {
  const { pending, head } = refs,
    active = !!head;
  const record = pending || head;
  const empty = {
    active,
    pending: !!pending,
    mapping: {},
    file: '',
    stamp: '',
    canRestore: false,
    restoreKind: '',
    restoreToken: '',
    lastSync: '',
  };
  if (!record || record.owner !== s.owner) return { ...empty, ownerMatch: !record };
  const master = s.file || record.file;
  const restoreSource = recoverySource(s, refs);
  const available = sameFile(master, record.file) && !!restoreSource?.file && fs.existsSync(restoreSource.file);
  const masterVersion = available && fs.existsSync(master) ? fileVersion(master, true) : 'missing';
  // 进程可能在写入 ready 后、撤回过时版本之前退出。此时应先重新核对。
  const stale = restoreSource?.ready?.sourceVersion &&
    masterVersion !== 'missing' && masterVersion !== restoreSource.ready.sourceVersion;
  const canRestore = available && !stale;
  const restoreToken = canRestore
    ? hash([
        s.id,
        record.owner,
        record.file,
        head?.stamp,
        pending?.batch,
        restoreSource.sha,
        masterVersion,
      ])
    : '';
  return {
    ...empty,
    ownerMatch: true,
    canRestore,
    restoreKind: stale ? '' : restoreSource?.ready ? 'verified' : pending && !pending.ready ? 'before' : 'latest',
    restoreToken,
    mapping: record.mapping,
    file: record.file,
    stamp: head?.stamp || '',
    lastSync: head?.lastSync || '',
  };
}
export function status(ctx) {
  const s = scope(ctx, false);
  return overview(s, references(s));
}
// 只查看本机最近一次已提交批次。中断中的计数、交接件和其他账号的结果都不作历史回执。
export function lastReceipt(ctx) {
  try {
    const s = scope(ctx, false);
    const { head, pending } = references(s);
    if (
      head?.owner !== s.owner ||
      (pending && pending.owner !== s.owner) ||
      !head.receipt ||
      (s.file && !sameFile(s.file, head.file))
    )
      return null;
    const { batch, ...details } = head.receipt;
    const backup = original(s, batch);
    return {
      ...details,
      stamp: head.stamp,
      lastSync: head.lastSync,
      backup: fs.existsSync(backup) ? backup : '',
    };
  } catch {
    // 主计划入口仍由 status 负责报告损坏或权限错误。历史页不得回退到未核实的数据。
    return null;
  }
}
async function discardTarget(file, created) {
  for (let attempt = 0; ; attempt++) {
    try {
      const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!stat || !stat.isFile() || stat.isSymbolicLink() ||
          stat.dev !== created.dev || stat.ino !== created.ino || stat.birthtimeNs !== created.birthtimeNs) return;
      fs.unlinkSync(file);
      return;
    } catch (e) {
      if (e.code === 'ENOENT') return;
      if (attempt < 3 && ['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) {
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
        continue;
      }
      throw new Error('主计划未替换。临时恢复副本仍被占用，请检查主计划目录中的 ' + path.basename(file));
    }
  }
}

export async function restore(ctx, restoreToken) {
  const s = scope(ctx);
  return locked(
    s,
    async () => {
      await ctx.check?.('remote');
      const refs = references(s);
      const current = overview(s, refs);
      check(
        current.canRestore && current.restoreToken === restoreToken,
        '最新记录或文件发生变化，请重新查看可恢复版本。'
      );
      const source = recoverySource(s, refs);
      const copyOf = readBytes(source.file);
      check(copyOf.sha === source.sha, '恢复副本校验失败，保留原文件。');
      const exists = fs.existsSync(s.file);
      await ctx.office?.assertReady?.();
      ensureWritable(s.file, true);
      const backup = exists ? original(s, randomUUID()) : '';
      if (backup) exclusive(backup, fs.readFileSync(s.file));
      await ctx.check?.();
      const target = targetPath(s);
      let created;
      try {
        exclusive(target, copyOf.bytes, (stat) => { created = stat; });
        check(
          readBytes(target).sha === source.sha && overview(s, references(s)).restoreToken === restoreToken,
          '文件或恢复副本发生变化，保留原文件。'
        );
        fs.renameSync(target, s.file);
        created = null;
      } finally {
        if (created) await discardTarget(target, created);
      }
      if (source.ready) {
        store(activePath(s), 'active', source.ready);
        closeBatch(s, refs.pending);
      }
      return {
        file: s.file,
        backup,
        stamp: source.ready?.stamp || current.stamp,
        pending: current.pending && !source.ready,
      };
    },
    true
  );
}
export async function exportHandoff(ctx) {
  const s = scope(ctx);
  return locked(s, async () => {
    await ctx.check?.('remote');
    const { head, pending } = references(s);
    check(
      !pending && head?.owner === s.owner && sameFile(head.file, s.file),
      '请使用当前账号和主计划完成本轮同步，再导出交接记录。'
    );
    const { site, project, stamp: current, lastSync, mapping, bindings } = head;
    const { sha, version } = readBytes(s.file);
    if (sha !== head.sha) {
      // 仅更改备注、依赖或图表时没有同步动作。仍允许交接这份文件，前提是身份完整。
      const { rows } = await ctx.office.readPlan(s.file);
      const linked = rows.filter((row) => row.id || row.key || row.stamp);
      check(
        linked.length === Object.keys(bindings).length &&
          new Set(linked.map((t) => t.id)).size === linked.length &&
          linked.every(
            (t) =>
              t.stamp === current &&
              bindings[t.id]?.local?.uid === t.uid &&
              bindings[t.id]?.local?.key === t.key
          ),
        '主计划与绑定记录不一致，请恢复正确版本，完成同步后再交接。'
      );
      check(fileVersion(s.file) === version, '核实交接件时主计划已变化，请重试。');
    }
    await ctx.check?.();
    return seal('handoff', { site, project, stamp: current, lastSync, sha, mapping, bindings });
  });
}
export function handoff(s, input, sha) {
  check(Buffer.isBuffer(input) && input.length <= maxFile, '请选择有效的交接记录。');
  const data = open(input, 'handoff');
  assertScope(s, data);
  stamp(data.stamp);
  validateBindings(data);
  check(data.sha === sha, '主计划与交接记录不配套，请使用同一次交接的两份文件。');
  return data;
}
