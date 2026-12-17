/**
 * 本地网页服务的公共件：一次性口令、只绑 127.0.0.1、Host/Origin 校验、
 * 用系统默认浏览器/程序打开文件、XML 默认程序探测。
 *
 * 口令由每次运行现生成（32 字节随机十六进制），放在 URL 第一段；请求的路径第一段
 * 不等于口令时一律 403。服务只监听 127.0.0.1 的随机端口，运行结束即关闭。
 */
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';

/** 本次运行的一次性口令。 */
export function newSecret() {
  return crypto.randomBytes(32).toString('hex');
}

/** 校验请求：Host 必须是本服务地址、Origin（有的话）必须同源、URL 第一段必须是口令。 */
function authorized(req, secret, port) {
  const host = String(req.headers.host || '');
  if (host !== `127.0.0.1:${port}`) return false;
  const origin = req.headers.origin;
  const local = 'http://127.0.0.1:' + port;
  if ((origin && origin !== local) || (req.method === 'POST' && origin !== local)) return false;
  if (!req.url.startsWith('/' + secret + '/')) return false;
  let pathname;
  try {
    pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  } catch {
    return false;
  }
  const segs = pathname.split('/').filter(Boolean);
  return segs.length > 0 && segs[0] === secret && pathname.startsWith('/' + secret + '/');
}

/**
 * 在 127.0.0.1 的随机端口起一个服务。
 * handler(restPath, req, res) 里 restPath 是去掉口令段之后的路径（例如 `/login`）。
 *
 * 两个关闭期的坑（实测踩到过）：
 * - 关闭后浏览器可能再发请求（刷新、预取）。这时 server.address() 已是 null，
 *   端口必须在 listen 时记下来用，不能现读；端口固定的 127.0.0.1 地址已经不可写，
 *   这类请求直接丢弃，不写响应、不抛错。
 * - close() 只等现有连接结束。浏览器开着 keep-alive 连接时会一直挂着，
 *   所以关闭时主动断开所有空闲连接，并给整体关闭设一个上限。
 *
 * @returns {Promise<{port:number, url:(secret:string)=>string, close:()=>Promise<void>}>}
 */
export function startLocalServer({ secret, handler }) {
  return new Promise((resolve, reject) => {
    let port = 0;
    let closing = false;
    const server = http.createServer((req, res) => {
      if (closing) {
        // 服务正在关闭：这个请求的响应已经没意义，丢弃连接即可（重复调用 destroy 无副作用）
        req.socket?.destroy();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
      );
      let url;
      try {
        url = new URL(req.url, 'http://127.0.0.1');
      } catch {
        writePlain(res, 400, '400：请求地址不合法。');
        return;
      }
      if (!authorized(req, secret, port)) {
        writePlain(res, 403, '403：这个地址缺少本次运行的一次性口令，拒绝访问。');
        return;
      }
      // 口令段之外的路段要解码；畸形百分号编码（%ZZ、%E0%A4%A）会让 decodeURIComponent 抛
      // URIError，在请求回调里抛就是未捕获异常直接崩进程，所以包起来按 400 处理。
      let rest;
      try {
        rest = url.pathname.split('/').slice(2).map(decodeURIComponent).join('/');
      } catch {
        writePlain(res, 400, '400：请求地址里的编码不合法。');
        return;
      }
      const restPath = rest ? `/${rest}` : '/';
      Promise.resolve()
        .then(() => handler(restPath, url, req, res))
        .catch(() => {
          if (!res.headersSent)
            sendJson(res, 500, { ok: false, error: '页面服务内部错误，请回到 AI 助手重试' });
        });
    });
    server.once('error', (e) => {
      if (closing) return; // 关闭过程中 socket 被断开的错误，不影响退出
      reject(e);
    });
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve({
        port,
        url: (s) => `http://127.0.0.1:${port}/${s}`,
        close: () => {
          closing = true;
          server.closeAllConnections?.();
          return new Promise((done) => {
            const t = setTimeout(done, 3000); // 上限：个别环境 closeAllConnections 不生效也不无限等
            t.unref?.();
            server.close(() => {
              clearTimeout(t);
              done();
            });
          });
        },
      });
    });
  });
}

function writePlain(res, code, text) {
  if (res.headersSent) return;
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

export function sendHtml(res, html) {
  if (res.headersSent) return;
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(html);
}

export function sendJson(res, code, obj) {
  if (res.headersSent) return;
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(obj));
}

/**
 * 读 JSON 请求体（上限 64KB）。超限时返回 {tooLarge:true}，由调用方回 413——
 * 原来的写法是先 destroy 请求再回 200，会往已销毁的 socket 写响应。
 * 解析失败或流错误返回 null。
 */
export function readJsonBody(req, limit = 64 * 1024) {
  // 超限时只停止缓存、不 destroy 连接：直接断开会话，客户端看到的是网络错误，
  // 拿不到服务端想回的 413。继续把流读完（上限 4MB），让响应能正常发出去；
  // 攻击性的大包在这个上限之上才彻底断开。
  const hardLimit = 4 * 1024 * 1024;
  return new Promise((resolve) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit && !tooLarge) tooLarge = true;
      if (size > hardLimit) {
        req.destroy();
        resolve({ tooLarge: true });
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) resolve({ tooLarge: true });
      else {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          resolve(null);
        }
      }
    });
    req.on('error', () => resolve({ tooLarge: true }));
  });
}

/**
 * 跑一个「启动后就该退出」的 Windows 命令，按退出码判成功。
 * execFile 走进程池、不阻塞事件循环；超时或启动失败（ENOENT）都算失败。
 * 为什么不用 spawn：spawn 的 ENOENT 只发异步 'error'，同步永远拿不到失败，
 * 结果就是「明明没打开，却告诉同事已打开」。
 */
function runLauncher(cmd, args, env) {
  return new Promise((done) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true, env }, (e) => {
      done(!e && true);
    });
  });
}

/**
 * Windows 上用系统默认程序打开 URL 或本地文件，返回 Promise<boolean>。
 *
 * 不用 `cmd /c start`：实测在受限环境（沙箱、某些策略）下 start 会被「拒绝访问」；
 * 改走 rundll32 url.dll,FileProtocolHandler（Windows 自带，按扩展名/协议走系统默认关联，
 * 实测 0.2 秒内以退出码 0 结束；找不到目标时给 ENOENT 或非零退出码），失败再兜底
 * PowerShell 的 Start-Process。三条路径都只把目标作为独立参数传，不拼 shell 字符串。
 */
async function openOnWindows(target) {
  // 1) rundll32
  if (await runLauncher(systemBinary('rundll32.exe'), ['url.dll,FileProtocolHandler', target])) return true;
  // 2) PowerShell Start-Process：路径经环境变量传，不拼进命令字符串——
  //    文件名里有引号、$ 都不会被解释。
  return runLauncher(
    systemBinary('WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command',
      'Start-Process -FilePath $env:ZENTAO_SYNC_OPEN_TARGET',
    ],
    { ...process.env, ZENTAO_SYNC_OPEN_TARGET: target }
  );
}

/** 用系统默认浏览器打开 URL；打开失败返回 false（调用方打印地址让人手动打开）。 */
export async function openUrlInBrowser(url) {
  try {
    if (process.platform === 'win32') return await openOnWindows(url);
    if (process.platform === 'darwin') return await runLauncher('open', [url]);
    return await runLauncher('xdg-open', [url]);
  } catch {
    return false;
  }
}

/** 用系统默认程序打开本地文件；打开失败返回 false。 */
export async function openWithDefaultApp(filePath) {
  try {
    if (process.platform === 'win32') return await openOnWindows(filePath);
    if (process.platform === 'darwin') return await runLauncher('open', [filePath]);
    return await runLauncher('xdg-open', [filePath]);
  } catch {
    return false;
  }
}

/**
 * 本机 .xml 的默认打开程序（ProgId）。读用户选择的 ProgId（UserChoice）优先，
 * 没有时读 HKCR\.xml 的默认值；都读不到返回空字符串。
 */
export function defaultXmlProgram() {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync(
      systemBinary('reg.exe'),
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.xml\\UserChoice',
        '/v',
        'ProgId',
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    const m = out.match(/ProgId\s+REG_SZ\s+(.+)$/m);
    if (m) return m[1].trim();
  } catch {
    // 没有 UserChoice，继续读 HKCR
  }
  try {
    const out = execFileSync(systemBinary('reg.exe'), ['query', 'HKCR\\.xml', '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const m = out.match(/REG_SZ\s+(.+)$/m);
    if (m) return m[1].trim();
  } catch {
    // 读不到就按未知处理
  }
  return '';
}

/** ProgId 看起来是不是 MS Project。 */
export function isProjectProgram(progId) {
  return /msproject|ms-project|microsoft project|project\./i.test(String(progId || ''));
}
function systemBinary(name) {
  return path.resolve(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
}

/** XML 不是 Project 的专用扩展名，优先调用本机应用注册的 WINPROJ。 */
let application;
export function projectApp() {
  if (process.platform !== 'win32') return '';
  if (application !== undefined) return application;
  application = '';
  try {
    const key = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WINPROJ.EXE';
    const text = execFileSync(systemBinary('reg.exe'), ['query', key, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const binary = text.match(/REG_SZ\s+"?([a-z]:\\[^"\r\n]+?\\WINPROJ\.EXE)"?\s*$/im)?.[1];
    if (binary && fs.statSync(binary).isFile()) application = binary;
  } catch {
    /* 未安装或系统禁止读取注册表，仍可下载 XML。 */
  }
  return application;
}

export async function openInProject(file) {
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.xml' || !fs.existsSync(file))
    return false;
  const binary = projectApp();
  if (!binary) return isProjectProgram(defaultXmlProgram()) ? openWithDefaultApp(file) : false;
  return new Promise((resolve) => {
    const child = spawn(binary, [file], { stdio: 'ignore', detached: true, windowsHide: false, shell: false });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

// 只接收用户在文件选择器交给本机网页的内容。不能让网页指定程序去读取的路径。
export async function readUpload(req) {
  const limit = 128 * 1024 * 1024;
  if (req.headers['content-type'] !== 'application/octet-stream')
    throw new Error('请从电脑选择 Project XML 文件。');
  const size = Number(req.headers['content-length']);
  if (!Number.isInteger(size) || size <= 0 || size > limit)
    throw new Error('文件为空或超过 128 MiB。请另存为 XML，必要时按迭代拆分。');
  const chunks = [];
  let read = 0;
  for await (const chunk of req) {
    read += chunk.length;
    if (read > size) throw new Error('文件大小发生变化，请重新选择。');
    chunks.push(chunk);
  }
  if (read !== size) throw new Error('文件没有读完，请重新选择。');
  return Buffer.concat(chunks);
}
