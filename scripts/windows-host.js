// 仅在桌面宿主启动的子进程中使用。页面不能发送本机路径或调用宿主消息。
import { createInterface } from 'node:readline';
import { desktop, validLocalFile, validateSavePath, validateSelection } from './desktop.js';
import { startStudio } from './studio.js';

export function hostedDesktop(request) {
  return {
    desktopShell: true,
    available: desktop.available,
    async savePlan() {
      return validateSavePath(await request('savePlan'));
    },
    async choose(kind) {
      if (!['file', 'handoff'].includes(kind)) throw new Error('请选择有效的文件类型。');
      return validateSelection(await request(kind), kind);
    },
    async open(file) {
      const value = await request('open', { file: validLocalFile(file) });
      if (value !== true) throw new Error('未确认目标文件已显示。请再点「打开计划」。');
    },
  };
}

export async function serveDesktop(input = process.stdin, output = process.stdout) {
  process.env.ZENTAO_SYNC_AUTH = 'file';
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  const pending = new Map();
  let next = 1, stopping = false, startup;
  function send(message) {
    output.write(JSON.stringify(message) + '\n');
  }
  function ask(type, fields = {}) {
    if (stopping) throw new Error('合序正在退出。');
    const id = next++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ type, id, ...fields });
    });
  }
  function terminate() {
    if (stopping) return;
    stopping = true;
    for (const { reject } of pending.values()) reject(new Error('本机窗口已关闭，请重新打开合序。'));
    pending.clear();
    if (startup) void startup.then((service) => service.closeWhenIdle()).catch(() => {});
  }
  const handshake = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('未收到客户端握手。')), 10000);
    lines.once('close', () => {
      clearTimeout(timer);
      if (!startup) reject(new Error('客户端已关闭。'));
      terminate();
    });
    lines.on('line', (line) => {
      if (line.length > 65536) return terminate();
      let m;
      try { m = JSON.parse(line); } catch { return terminate(); }
      if (m?.type === 'start' && !startup && !stopping) {
        clearTimeout(timer);
        startup = startStudio({ native: hostedDesktop(ask) });
        resolve(startup);
      } else if (m?.type === 'reply' && pending.has(m.id)) {
        const entry = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) entry.reject(new Error(String(m.error).slice(0, 256)));
        else entry.resolve(m.value);
      } else if (m?.type === 'stop') {
        terminate();
      }
    });
  });
  try {
    const service = await handshake;
    if (!stopping) send({ type: 'ready', url: service.url });
    await service.finished;
    send({ type: 'stopped' });
  } finally {
    lines.close();
    input.pause();
  }
}
