/**
 * 本地网页服务的公共件：一次性口令、只绑 127.0.0.1、Host/Origin 校验、
 * 用系统默认浏览器/程序打开文件、XML 默认程序探测。
 *
 * 口令由每次运行现生成（32 字节随机十六进制），放在 URL 第一段；请求的路径第一段
 * 不等于口令时一律 403。服务只监听 127.0.0.1 的随机端口，运行结束即关闭。
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';

/** 本次运行的一次性口令。 */
export function newSecret() {
  return crypto.randomBytes(32).toString('hex');
}

/** 校验请求：Host 必须是本服务地址、Origin（有的话）必须同源、URL 第一段必须是口令。 */
function authorized(req, secret, port) {
  const host = String(req.headers.host || '');
  if (host !== `127.0.0.1:${port}`) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${port}`) return false;
  let pathname;
  try {
    pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  } catch {
    return false;
  }
  const segs = pathname.split('/').filter(Boolean);
  return segs.length > 0 && segs[0] === secret;
}

/**
 * 在 127.0.0.1 的随机端口起一个服务。
 * handler(restPath, req, res) 里 restPath 是去掉口令段之后的路径（例如 `/login`）。
 * @returns {Promise<{port:number, url:(secret:string)=>string, close:()=>Promise<void>}>}
 */
export function startLocalServer({ secret, handler }) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const port = server.address().port;
      if (!authorized(req, secret, port)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('403：这个地址缺少本次运行的一次性口令，拒绝访问。');
        return;
      }
      let url;
      try {
        url = new URL(req.url, 'http://127.0.0.1');
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('400：请求地址不合法。');
        return;
      }
      const rest = url.pathname.split('/').slice(2).map(decodeURIComponent).join('/');
      const restPath = rest ? `/${rest}` : '/';
      Promise.resolve(handler(restPath, url, req, res)).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: '页面服务内部错误，请回到 AI 助手重试' });
        else res.end();
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        url: (s) => `http://127.0.0.1:${server.address().port}/${s}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

export function sendHtml(res, html) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(html);
}

export function sendJson(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(obj));
}

/** 读 JSON 请求体（上限 64KB；超了按失败处理）。 */
export function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

/**
 * Windows 上用系统默认程序打开 URL 或本地文件。
 *
 * 不用 `cmd /c start`：实测在受限环境（沙箱、某些策略）下 start 会被「拒绝访问」；
 * 改走 rundll32 url.dll,FileProtocolHandler，它按系统默认关联打开，失败时自动退回
 * PowerShell 的 Start-Process。三条路径都只把路径作为独立参数传进去，不拼 shell 字符串。
 */
function openOnWindows(target) {
  // 1) rundll32：Windows 自带，按扩展名/协议走系统默认关联，不经过任何 shell
  try {
    const p = spawn('rundll32', ['url.dll,FileProtocolHandler', target], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    p.on('error', () => { /* 由下面的 PowerShell 兜底 */ });
    p.unref();
    return true;
  } catch {
    // 继续走 PowerShell
  }
  // 2) PowerShell Start-Process：兜底（rundll32 在个别精简系统上被裁掉时）。
  //    路径经环境变量传进去，不拼进命令字符串——文件名里有引号、$ 都不会被解释。
  try {
    spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      'Start-Process -FilePath $env:ZENTAO_SYNC_OPEN_TARGET'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ZENTAO_SYNC_OPEN_TARGET: target },
    }).unref();
    return true;
  } catch {
    return false;
  }
}

/** 用系统默认浏览器打开 URL；启动失败返回 false（调用方打印地址让人手动打开）。 */
export function openUrlInBrowser(url) {
  try {
    if (process.platform === 'win32') return openOnWindows(url);
    if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

/** 用系统默认程序打开本地文件。 */
export function openWithDefaultApp(filePath) {
  try {
    if (process.platform === 'win32') return openOnWindows(filePath);
    if (process.platform === 'darwin') {
      spawn('open', [filePath], { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
    spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' }).unref();
    return true;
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
    const out = execFileSync('reg', [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.xml\\UserChoice',
      '/v', 'ProgId',
    ], { encoding: 'utf8', windowsHide: true });
    const m = out.match(/ProgId\s+REG_SZ\s+(.+)$/m);
    if (m) return m[1].trim();
  } catch {
    // 没有 UserChoice，继续读 HKCR
  }
  try {
    const out = execFileSync('reg', ['query', 'HKCR\\.xml', '/ve'], { encoding: 'utf8', windowsHide: true });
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
