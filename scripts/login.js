/**
 * Windows 用户在独立窗口登录，父进程只接收退出码。
 * 密码不进入命令行、环境变量、结果文件或工具输出。
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { authFile, normalizeServer, readAuthFile } from './zentao-rest.js';
import { dataDir } from './config.js';

const errors = {
  10: '登录已取消或窗口已关闭，请重新运行 login',
  11: '请在交互终端中登录，不接受管道或文件输入的密码',
  12: '地址无效，请填写禅道根地址，例如 https://example.org/zentao',
  13: '请填写有效的账号和密码',
  14: '连接失败，请检查服务器地址、网络和证书',
  15: '请求超时，请检查网络后重新登录',
  16: '登录请求被拒绝，请核对凭据或登录权限',
  17: '服务器要求跳转，请直接填写最终的禅道根地址',
  18: '令牌或账号核对失败，请检查站点、接口版本和权限',
  19: '登录信息保存失败，请检查数据目录的写权限和可用空间',
  20: '禅道服务暂时不可用，请稍后重新登录',
  21: '无法打开登录窗口，请检查系统终端和 PowerShell 是否可用',
};
function failure(code) { return Object.assign(new Error(errors[code]), { loginCode: code }); }

function makePrompt() {
  let muted = false;
  const echo = new Writable({
    write(chunk, _encoding, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output: echo, terminal: true, historySize: 0 });
  rl.on('SIGINT', () => rl.close());
  const ask = (question, password = false) => new Promise((resolve, reject) => {
    const canceled = () => reject(failure(10));
    rl.once('close', canceled);
    muted = password;
    process.stdout.write(question);
    rl.question('', answer => {
      rl.off('close', canceled);
      if (password) process.stdout.write('\n');
      resolve(password ? answer : answer.trim());
    });
  });
  ask.close = () => rl.close();
  return ask;
}

async function loginRequest(url, options, optional = false) {
  const signal = AbortSignal.timeout(20000);
  let response, text;
  try {
    response = await fetch(url, { ...options, redirect: 'manual', signal });
    text = await response.text();
  } catch (e) {
    throw failure(signal.aborted || ['TimeoutError', 'AbortError'].includes(e?.name) ? 15 : 14);
  }
  if (optional && [404, 405].includes(response.status)) return null;
  if (response.status >= 300 && response.status < 400) throw failure(17);
  if ([400, 401, 403].includes(response.status)) throw failure(16);
  if (response.status === 429 || response.status >= 500) throw failure(20);
  if (!response.ok) throw failure(18);
  let json;
  try { json = JSON.parse(text); } catch { throw failure(18); }
  if (!json || json.error || ['fail', 'error'].includes(json.status)) throw failure(18);
  return json;
}

export async function authenticate(serverInput, account, password) {
  let server;
  try { server = normalizeServer(serverInput); } catch { throw failure(12); }
  if (typeof account !== 'string' || !account.trim() || /[\x00-\x1f\x7f]/.test(account)
      || typeof password !== 'string' || !password) throw failure(13);
  const { token } = await loginRequest(`${server}/api.php/v1/tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account, password }),
  });
  if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token)) throw failure(18);
  const user = await loginRequest(`${server}/api.php/v1/user`, { headers: { Token: token } }, true);
  if (user && (user.profile?.account ?? user.user?.account ?? user.account) !== account) throw failure(18);
  return { server, account, token, savedAt: new Date().toISOString(), verified: user !== null };
}

function saveAuth(auth) {
  const target = authFile();
  const tmp = target + '.' + randomUUID() + '.tmp';
  let created = false;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const fd = fs.openSync(tmp, 'wx', 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, JSON.stringify(auth, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, target);
  } catch {
    if (created) {
      try { fs.unlinkSync(tmp); } catch { /* 仍报保存失败 */ }
    }
    throw failure(19);
  }
}

export async function loginPrompt() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(errors[11]);
    return 11;
  }
  const ask = makePrompt();
  let code = 0;
  try {
    process.title = 'zentao-sync 登录';
    const prev = readAuthFile();
    console.log('请在此窗口输入登录信息，不要在聊天中发送凭据。');
    const input = await ask(`禅道根地址${prev ? '（回车沿用 ' + prev.server + '）' : '（例如 https://example.org/zentao）'}：`);
    let server;
    try { server = normalizeServer(input || prev?.server); } catch { throw failure(12); }
    console.log(`登录站点 ${server}`);
    if (server.startsWith('http:')) console.log('此地址使用未加密的 HTTP，请核对地址和网络。按 Ctrl+C 可取消。');
    const last = prev?.server === server ? prev.account : '';
    const account = (await ask(`账号${last ? '（回车沿用 ' + last + '）' : ''}：`)) || last;
    if (!account) throw failure(13);
    const password = await ask('密码（输入不显示）：', true);
    const auth = await authenticate(server, account, password);
    saveAuth(auth);
    console.log(auth.verified ? '登录成功，账号已核对。' : '登录成功，站点不提供账号核对接口。');
  } catch (error) {
    code = error.loginCode ?? 10;
    console.error(errors[code]);
  } finally { ask.close(); }
  if (process.platform === 'win32') await new Promise(r => setTimeout(r, code ? 3000 : 1000));
  return code;
}

// 固定脚本只启动用户主动请求的登录窗口，地址、账号和密码都不经此处。
// 路径作为环境变量传递，不把空格、&、% 等拼接到命令字符串。
const launch = String.raw`
$ErrorActionPreference = 'Stop'
$arguments = '__login-prompt'
if ($env:ZENTAO_LOGIN_SCRIPT) { $arguments = '"' + $env:ZENTAO_LOGIN_SCRIPT + '" __login-prompt' }
$child = Start-Process -FilePath $env:ZENTAO_LOGIN_BIN -ArgumentList $arguments -Wait -PassThru -WindowStyle Normal
exit $child.ExitCode
`;

export async function runLogin({ self = [] } = {}) {
  if (process.env.ZENTAO_SYNC_AUTH === 'cli') {
    console.error('已选择禅道 CLI 登录态，请在终端执行 zentao auth login --web --select');
    return 1;
  }
  if (process.platform !== 'win32') return (await loginPrompt()) ? 1 : 0;
  const [bin = process.execPath, script = ''] = self;
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const env = { ...process.env, ZENTAO_SYNC_DATA: dataDir(), ZENTAO_LOGIN_BIN: bin, ZENTAO_LOGIN_SCRIPT: script };
  try {
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', launch], {
      env, windowsHide: true, stdio: 'ignore',
    });
  } catch (error) {
    console.error(errors[error.status] ?? (error.status === 1 || error.code ? errors[21] : errors[10]));
    return 1;
  }
  console.log(`登录成功。登录信息已保存到 ${authFile()}`);
  return 0;
}
