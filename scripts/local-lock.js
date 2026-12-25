/** 只在确认原进程已退出时回收本机锁。兼容旧的 PID 和 3.x 带批次的锁。 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const gone = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
};
const removeFile = (p) => {
  try { fs.unlinkSync(p); } catch { /* 下次只清理能够识别的临时标记。 */ }
};
const removeEmpty = (dir) => {
  try { fs.rmdirSync(dir); } catch { /* 不清理非空目录，也不递归删除。 */ }
};
const marker = /^owner-([1-9]\d*)-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// 本进程已完成、但释放时暂被其他程序占用的 3.x 锁。只认这一份完整的唯一批次记录。
const retired = new Set();

// 先写带唯一所有者标记的非空目录，再同卷重命名。并发者不能替换非空目录。
// 回收者自己崩溃时，下一轮只移除该已退出进程留下的唯一标记。旧版空目录也可复用。
function claimRecovery(dir, fn) {
  const name = 'owner-' + process.pid + '-' + randomUUID();
  const staging = dir + '.' + name;
  const current = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (current) {
    if (!current.isDirectory() || current.isSymbolicLink()) throw new Error('回收标记异常');
    const names = fs.readdirSync(dir);
    if (names.length) {
      const old = marker.exec(names[0]);
      if (names.length !== 1 || !old || !gone(Number(old[1]))) throw new Error('已有回收操作');
      const file = path.join(dir, names[0]);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size !== 0) throw new Error('回收标记异常');
      fs.unlinkSync(file);
    }
    // 即使竞争者已经发布了新认领，此处也不会移除含有新标记的目录。
    fs.rmdirSync(dir);
  }
  fs.mkdirSync(staging, { mode: 0o700 });
  let claimed = false;
  try {
    fs.writeFileSync(path.join(staging, name), '', { flag: 'wx', mode: 0o600 });
    fs.renameSync(staging, dir);
    claimed = true;
    fn();
  } finally {
    const own = claimed ? dir : staging;
    removeFile(path.join(own, name));
    removeEmpty(own);
  }
}

function publish(file, bytes) {
  const temp = file + '.' + randomUUID() + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    try {
      fs.linkSync(temp, file);
    } catch (e) {
      if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EINVAL'].includes(e.code)) throw e;
      // 不支持硬链接的卷仍必须独占创建，不能覆盖其他进程。
      const dest = fs.openSync(file, 'wx', 0o600);
      try {
        fs.writeFileSync(dest, bytes);
        fs.fsyncSync(dest);
      } finally { fs.closeSync(dest); }
    }
  } finally { removeFile(temp); }
}

function lockBytes(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw new Error('锁记录异常');
  return fs.readFileSync(file);
}

export function acquireLocalLock(file, bytes, busy, decode) {
  const fail = () => { throw Object.assign(new Error(busy), { http: 409 }); };
  try {
    const old = lockBytes(file);
    if (old) {
      const owner = decode ? decode(old) : { pid: Number(old.toString('utf8')), nonce: 'legacy' };
      if (Number.isSafeInteger(owner.pid) && owner.pid > 0 && owner.pid <= 0x7fffffff) {
        if (!(decode && owner.pid === process.pid && retired.has(owner.nonce)) && !gone(owner.pid)) fail();
      } else {
        // 旧 PID 格式存在创建后再写入的时间窗，刚出现的空锁或异常文件不能立即抢占。
        if (decode || Date.now() - fs.lstatSync(file).mtimeMs < 5000) fail();
      }
      claimRecovery(file + '.stale-' + owner.nonce, () => {
        if (!lockBytes(file)?.equals(old)) fail();
        fs.unlinkSync(file);
        if (decode) retired.delete(owner.nonce);
      });
    }
  } catch {
    fail();
  }
  try {
    publish(file, bytes);
  } catch (e) {
    if (e.code === 'EEXIST') fail();
    throw e;
  }
  return async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        if (lockBytes(file)?.equals(bytes)) fs.unlinkSync(file);
        return;
      } catch (e) {
        if (e.code === 'ENOENT') return;
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
        if (attempt >= 3) {
          if (!decode) throw e;
          retired.add(decode(bytes).nonce);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  };
}
