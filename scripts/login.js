/**
 * `zentao-sync.exe login`：登录禅道并保存令牌。
 *
 * 做法：主进程用 `cmd /c start /wait` 另开一个独立控制台窗口（子进程模式
 * `__login-prompt`）。窗口里问禅道地址（上次填过的回车沿用）、账号、密码；
 * 密码输入不回显，只在内存里过手一次：不当命令行参数、不打印、不落盘。
 * 窗口调禅道 REST 换 token，把 {server, account, token} 写到
 * 用户主目录\.zentao-sync\auth.json。
 *
 * 主进程等窗口关闭后读结果文件：成功打印「登录成功：<账号>」，失败打印原因，
 * 退出码非 0。AI 助手的终端里看不到输入，只看得到这一行结果。
 *
 * 登录接口（禅道 22.2 实测）：POST {server}/api.php/v1/tokens，JSON
 * {account, password}；成功返回 {"token": "..."}，凭据错返回 400 {"error": "..."}。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';

import { authFile } from './zentao-rest.js';
import { cliArg } from './config.js';

/** 读 auth.json 原文（token 可能已失效，但 server/account 仍可用作默认值）。 */
function lastLogin() {
  try {
    const j = JSON.parse(fs.readFileSync(authFile(), 'utf8'));
    return { server: String(j.server || ''), account: String(j.account || '') };
  } catch {
    return { server: '', account: '' };
  }
}

/**
 * 交互问答器：一个 readline 从头用到尾（每次新建在管道输入下会丢行）。
 * echo 开关控制输入回显——密码那一段关掉，输入不显示。
 */
function makePrompt() {
  // 非交互（stdin 是管道/文件）时按行读完再逐行取用：给自动化测试喂答案用
  if (!process.stdin.isTTY) {
    const lines = fs.readFileSync(0, 'utf8').split(/\r?\n/);
    let i = 0;
    const ask = (question) => {
      process.stdout.write(question);
      const answer = String(lines[i++] ?? '').trim();
      if (answer) process.stdout.write('（已从输入读取）\n');
      else process.stdout.write('\n');
      return Promise.resolve(answer);
    };
    ask.mute = () => {};
    ask.close = () => {};
    return ask;
  }

  let muted = false;
  const echo = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output: echo, terminal: true });
  const ask = (question) => new Promise((resolve) => {
    process.stdout.write(question);
    rl.question('', (answer) => {
      if (muted) process.stdout.write('\n'); // 回显被吞了，补换行让下一行从新行起
      resolve(String(answer).trim());
    });
  });
  ask.mute = (mute) => { muted = mute; };
  ask.close = () => rl.close();
  return ask;
}

function normalizeServer(raw) {
  let s = String(raw || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s;
}

/** 调 v1 tokens 换令牌；返回 token 字符串，失败抛中文错误。 */
async function requestToken(server, account, password) {
  let res;
  try {
    res = await fetch(`${server}/api.php/v1/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, password }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new Error(`连不上禅道（${server}）：${e.message}`);
  }
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* 非 JSON */ }
  if (res.ok && j?.token) return String(j.token);
  const why = j?.error || j?.message || (text ? text.slice(0, 200) : '');
  throw new Error(`禅道拒绝了登录（HTTP ${res.status}）${why ? `：${why}` : ''}`);
}

/** 用令牌读 /api.php/v1/user，确认令牌真的能用。验证不了也放行（网络抖动不该卡登录）。 */
async function verifyToken(server, token, account) {
  try {
    const res = await fetch(`${server}/api.php/v1/user`, {
      headers: { Token: token },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 401) throw new Error('拿到的令牌无效（401）');
    const j = await res.json().catch(() => null);
    const got = j?.profile?.account;
    if (got && String(got) !== account) throw new Error(`令牌对应的账号是 ${got}，不是 ${account}`);
  } catch (e) {
    if (String(e.message || '').includes('令牌')) throw e;
    // 连不上就不做二次验证，登录结果以 tokens 接口为准
  }
}

/**
 * 子进程：独立窗口里的登录交互。结果写到 resultFile，供主进程读取。
 * @param {string} resultFile
 */
export async function loginPrompt(resultFile) {
  if (!resultFile) {
    console.error('登录窗口缺少结果文件参数，无法启动');
    process.exit(1);
  }
  const writeResult = (obj) => {
    try {
      fs.mkdirSync(path.dirname(resultFile), { recursive: true });
      fs.writeFileSync(resultFile, JSON.stringify(obj), 'utf8');
    } catch (e) {
      console.error(`写登录结果失败：${e.message}`);
    }
  };

  const prompt = makePrompt();
  try {
    process.title = 'zentao-sync 登录';
    const prev = lastLogin();
    console.log('禅道登录（在这个窗口里输入，AI 对话里看不到内容）\n');

    const serverIn = await prompt(`禅道地址${prev.server ? `（回车沿用 ${prev.server}）` : '（形如 http://<禅道服务器>/zentao）'}：`);
    const server = normalizeServer(serverIn || prev.server);
    if (!server) throw new Error('没有填禅道地址');

    const accountIn = await prompt(`账号${prev.account ? `（回车沿用 ${prev.account}）` : ''}：`);
    const account = accountIn || prev.account;
    if (!account) throw new Error('没有填账号');

    prompt.mute(true);
    const password = await prompt('密码（输入不显示）：');
    prompt.mute(false);
    if (!password) throw new Error('没有填密码');

    const token = await requestToken(server, account, password);
    await verifyToken(server, token, account);

    const file = authFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ server, account, token, savedAt: new Date().toISOString() }, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });

    writeResult({ ok: true, account });
    console.log(`\n登录成功：${account}`);
    console.log(`登录信息已保存到 ${file}`);
    console.log('窗口即将关闭。');
    prompt.close();
    await new Promise((r) => setTimeout(r, 1500));
    process.exit(0);
  } catch (e) {
    const reason = String(e.message || e);
    writeResult({ ok: false, error: reason });
    console.log(`\n登录失败：${reason}`);
    console.log('窗口 3 秒后关闭，可以回到 AI 助手重试。');
    prompt.close();
    await new Promise((r) => setTimeout(r, 3000));
    process.exit(1);
  }
}

/**
 * 主进程：另开窗口登录，等结果。
 * 命令前缀用 {self}：exe 传 [exe 路径]；开发时传 node 前缀。
 * Windows 用 `cmd /c start /wait` 起独立控制台；其他平台在当前终端交互。
 * @param {{self?: string[]}} opts
 * @returns {number} 退出码
 */
export async function runLogin({ self = [] } = {}) {
  const prefix = self.length ? self : [process.execPath];
  if (process.platform !== 'win32') {
    await loginPrompt(cliArg('result', path.join(os.tmpdir(), `zentao-sync-login-${Date.now()}.json`)));
    return 0;
  }

  const resultFile = path.join(os.tmpdir(), `zentao-sync-login-${process.pid}-${Date.now()}.json`);
  if (!resultFile) throw new Error('登录结果文件路径为空，停止');
  try {
    execFileSync(process.env.ComSpec || 'cmd.exe',
      ['/d', '/c', 'start', '', '/wait', ...prefix, '__login-prompt', `--result=${resultFile}`],
      { stdio: 'ignore', windowsHide: true });
  } catch {
    // start /wait 的退出码不可靠（子进程 Ctrl+C 等），统一以结果文件为准
  }

  if (!fs.existsSync(resultFile)) {
    console.log('登录窗口已关闭，没有完成登录。');
    return 1;
  }
  let result;
  try {
    result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  } catch {
    console.log('登录窗口的结果读不出来，请重跑 zentao-sync.exe login。');
    return 1;
  } finally {
    fs.rmSync(resultFile, { force: true }); // 本次运行自建的临时结果文件
  }
  if (result.ok) {
    console.log(`登录成功：${result.account}`);
    console.log(`登录信息已保存到 ${authFile()}`);
    return 0;
  }
  console.log(`登录失败：${result.error || '原因未知'}`);
  return 1;
}
