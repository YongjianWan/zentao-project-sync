/**
 * `zentao-sync.exe login` / `setup`：在浏览器里登录禅道，然后选要同步的项目和迭代。
 *
 * 做法：在 127.0.0.1 的随机端口起一个只收本机访问的网页服务，URL 带一次性随机口令
 * （路径第一段，对不上的一律 403），用系统默认浏览器打开。页面上填禅道地址、账号、密码，
 * 地址和账号预填上次用过的；密码只在这次请求的内存里过一手，换到令牌就扔掉：
 * 不当命令行参数、不打印、不写文件、不进日志。
 *
 * 登录成功 → 写 ~/.zentao-sync/auth.json（只有 server / account / token / savedAt），
 * 页面接着显示「选择要同步的项目和迭代」：项目列表按当前账号在禅道里能看到的项目现拉
 * （REST v2 /projects，22.2 实测），选中项目后拉它下面的迭代（/executions?project=）。
 * 点保存写 ~/.zentao-sync/config.json：allowedProjects 追加所选项目（已有的保留），
 * defaultExecution 设为所选迭代，其他键不动。
 *
 * `setup`：已有登录态就直接进选择页；没有就先进登录页，登完接着选。
 *
 * 5 分钟没完成：页面倒计时归零、终端提示超时，服务关闭，退出码 1。
 *
 * 登录接口（禅道 22.2 实测）：POST {server}/api.php/v1/tokens，JSON
 * {account, password}；成功返回 {"token": "..."}，凭据错返回 400 {"error": "..."}。
 */
import fs from 'node:fs';
import path from 'node:path';

import { authFile, readAuthFile, authInfo, resetAuthCache, listMyProjects, listProjectExecutions } from './zentao-rest.js';
import { resolveConfigPath } from './config.js';
import {
  newSecret, startLocalServer, sendHtml, sendJson, readJsonBody,
  openUrlInBrowser, defaultXmlProgram, isProjectProgram,
} from './webui.js';
import { loginPage, selectPage, resultPage } from './pages.js';

/**
 * 整个流程的超时（毫秒）。默认 5 分钟；ZENTAO_SYNC_TIMEOUT_SEC 只在开发和自测时
 * 用来把等待缩短（正式交付包不设这个变量）。
 */
const TIMEOUT_MS = Number(process.env.ZENTAO_SYNC_TIMEOUT_SEC) > 0
  ? Number(process.env.ZENTAO_SYNC_TIMEOUT_SEC) * 1000
  : 5 * 60 * 1000;

function normalizeServer(raw) {
  let s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s;
}

/** 读 auth.json 原文里的地址和账号（作登录页预填；令牌是否还有效不管）。 */
function lastLogin() {
  try {
    const j = JSON.parse(fs.readFileSync(authFile(), 'utf8'));
    return { server: String(j.server || ''), account: String(j.account || '') };
  } catch {
    return { server: '', account: '' };
  }
}

/**
 * 开发便利：只有 ZENTAO_SYNC_DEV=1 时才启用。没有 auth.json、但 PATH 里的 zentao CLI
 * 有登录态时，把 CLI 的登录态当作已登录，能直接进选择页。正式交付包没有这条路径，
 * SKILL.md 不提。
 */
function devCliAuth() {
  if (process.env.ZENTAO_SYNC_DEV !== '1') return null;
  try {
    const a = authInfo();
    return a?.token ? a : null;
  } catch {
    return null;
  }
}

/** 当前登录态：auth.json 优先，DEV 模式下再允许 CLI 回退。 */
function currentAuth() {
  return readAuthFile() || devCliAuth();
}

/**
 * 配置里的「上次选过的迭代」和允许清单里的项目。读原文不校验：
 * loadConfig 在 allowedProjects 为空时会抛错，这里不能用它。
 */
function lastSetup() {
  try {
    const j = JSON.parse(fs.readFileSync(resolveConfigPath(), 'utf8'));
    return {
      execution: String(j.defaultExecution || '').trim(),
      projects: (j.allowedProjects ?? []).map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0),
    };
  } catch {
    return { execution: '', projects: [] };
  }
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

/** 写 auth.json（只存 server/account/token/savedAt，密码不落盘）。 */
function saveAuth(server, account, token) {
  const file = authFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ server, account, token, savedAt: new Date().toISOString() }, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  resetAuthCache();
  return file;
}

/**
 * 保存项目/迭代选择：allowedProjects 追加、defaultExecution 覆盖，其他键原样保留。
 *
 * 三条保护：
 * - 已有一份配置就逐项校验 allowedProjects，有非法值（字符串、NaN、0、负数）就拒绝保存，
 *   不当成 null 写回去把别人手写的配置弄坏。
 * - 顶层不是对象（数组、标量）时拒绝保存，不静默清空。
 * - 先写临时文件再改名，写到一半被杀不会留下截断的 JSON。
 *
 * @returns {{ok:boolean, added?:boolean, configFile?:string, error?:string}}
 */
function saveSelection(projectID, executionID) {
  const configFile = resolveConfigPath();
  let raw = {};
  if (fs.existsSync(configFile)) {
    let text;
    try {
      text = fs.readFileSync(configFile, 'utf8');
      raw = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: `配置文件 ${configFile} 不是合法 JSON（${e.message}），先改好它再保存` };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `配置文件 ${configFile} 的内容不是 JSON 对象，先改好它再保存` };
    }
  }
  const listed = raw.allowedProjects ?? [];
  if (!Array.isArray(listed)) {
    return { ok: false, error: `配置文件 ${configFile} 的 allowedProjects 不是数组，先改好它再保存` };
  }
  const before = [];
  for (const v of listed) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, error: `配置文件 ${configFile} 的 allowedProjects 里有非法项目 ID（${JSON.stringify(v)}），先改好它再保存` };
    }
    before.push(n);
  }
  const after = before.includes(projectID) ? before.slice() : [...before, projectID];
  raw.allowedProjects = after;
  raw.defaultExecution = String(executionID);
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  const tmp = `${configFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
  fs.renameSync(tmp, configFile);
  return { ok: true, added: !before.includes(projectID), configFile };
}

/**
 * 网页登录 + 选项目迭代。
 * @param {{alreadyLoggedIn?:boolean}} opts alreadyLoggedIn：setup 且已有登录态，直接进选择页
 * @returns {Promise<number>} 退出码
 */
export async function runLogin({ alreadyLoggedIn = false } = {}) {
  const secret = newSecret();
  const deadline = Date.now() + TIMEOUT_MS;
  const prev = lastLogin();
  const cfgNow = lastSetup();
  const startSetup = alreadyLoggedIn && Boolean(currentAuth());

  let session = startSetup ? currentAuth() : null; // 登录成功后：{server, account, token}
  let closed = false;
  let finish;
  const result = new Promise((r) => { finish = r; });
  const expired = () => Date.now() >= deadline;

  const server = await startLocalServer({
    secret,
    handler: async (restPath, url, req, res) => {
      if (req.method === 'GET' && (restPath === '/' || restPath === '/setup')) {
        const s = session;
        if (s) {
          sendHtml(res, selectPage({
            account: s.account || '',
            server: s.server || '',
            defaultExecution: cfgNow.execution,
            cardId: startSetup ? 'setup-card' : 'card',
          }));
          return;
        }
        sendHtml(res, loginPage({
          prefill: prev,
          deadline,
          ttlMinutes: TIMEOUT_MS >= 60000 ? Math.round(TIMEOUT_MS / 60000) : `${Math.round(TIMEOUT_MS / 1000)} 秒`,
        }));
        return;
      }

      if (req.method === 'POST' && restPath === '/login') {
        if (session) { sendJson(res, 200, { ok: true, account: session.account, next: 'reload' }); return; }
        const body = await readJsonBody(req);
        if (body?.tooLarge) { sendJson(res, 413, { ok: false, error: '提交内容太大，请刷新页面重试。' }); return; }
        if (!body) { sendJson(res, 200, { ok: false, error: '提交内容读不出来，请刷新页面重试。' }); return; }
        const srv = normalizeServer(body.server);
        const account = String(body.account || '').trim();
        const password = String(body.password || '');
        if (!srv) { sendJson(res, 200, { ok: false, error: '请填写禅道地址。' }); return; }
        if (!account) { sendJson(res, 200, { ok: false, error: '请填写账号。' }); return; }
        if (!password) { sendJson(res, 200, { ok: false, error: '请填写密码。' }); return; }
        if (expired()) {
          sendJson(res, 200, { ok: false, error: '本次登录已超时，请回到 AI 助手重新运行登录。' });
          return;
        }
        try {
          const token = await requestToken(srv, account, password);
          await verifyToken(srv, token, account);
          // 换令牌可能跨过截止时间：超时后再写 auth.json，会让「终端说失败」和「其实登录好了」对不上
          if (expired()) {
            sendJson(res, 200, { ok: false, error: '本次登录已超时，请回到 AI 助手重新运行登录。' });
            return;
          }
          const file = saveAuth(srv, account, token);
          session = { server: srv, account, token };
          console.log(`登录成功：${account}（登录信息已保存到 ${file}）`);
          // 登录成功后页面刷新，进入选择项目和迭代
          sendJson(res, 200, { ok: true, account, next: 'reload' });
        } catch (e) {
          sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
        return;
      }

      if (req.method === 'GET' && restPath === '/projects') {
        if (!session) { sendJson(res, 200, { ok: false, error: '还没登录，请先登录。' }); return; }
        if (expired()) { sendJson(res, 200, { ok: false, error: '本次操作已超时，请回到 AI 助手重新运行命令。' }); return; }
        try {
          const list = await listMyProjects();
          // 标出「上次的默认迭代」在哪个项目下：只查配置里允许的项目，不逐个拉全部 39 个
          const hasDefault = new Set();
          if (cfgNow.execution) {
            for (const pid of cfgNow.projects) {
              try {
                const es = await listProjectExecutions(pid);
                if (es.some((e) => String(e.id) === cfgNow.execution)) hasDefault.add(String(pid));
              } catch { /* 单个项目读失败不影响列表 */ }
            }
          }
          sendJson(res, 200, {
            ok: true,
            projects: list.map((p) => ({ ...p, hasDefaultExec: hasDefault.has(String(p.id)) })),
          });
        } catch (e) {
          sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
        return;
      }

      if (req.method === 'GET' && restPath === '/executions') {
        if (!session) { sendJson(res, 200, { ok: false, error: '还没登录，请先登录。' }); return; }
        const pid = Number(url.searchParams.get('project') || '');
        if (!Number.isInteger(pid) || pid <= 0) { sendJson(res, 200, { ok: false, error: '项目 ID 不合法。' }); return; }
        try {
          sendJson(res, 200, { ok: true, executions: await listProjectExecutions(pid) });
        } catch (e) {
          sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
        return;
      }

      if (req.method === 'POST' && restPath === '/save') {
        if (!session) { sendJson(res, 200, { ok: false, error: '还没登录，请先登录。' }); return; }
        const body = await readJsonBody(req);
        if (body?.tooLarge) { sendJson(res, 413, { ok: false, error: '提交内容太大，请刷新页面重试。' }); return; }
        const pid = Number(body?.projectID);
        const eid = String(body?.executionID ?? '').trim();
        if (!Number.isInteger(pid) || pid <= 0 || !eid) {
          sendJson(res, 200, { ok: false, error: '项目或迭代选择不完整。' });
          return;
        }
        try {
          // 服务端再核一遍：只接受当前账号能看到、且迭代确实挂在该项目下的组合
          const projects = await listMyProjects();
          if (!projects.some((p) => Number(p.id) === pid)) {
            sendJson(res, 200, { ok: false, error: '这个项目不在列出的项目里，不能保存。' });
            return;
          }
          const es = await listProjectExecutions(pid);
          if (!es.some((e) => String(e.id) === eid)) {
            sendJson(res, 200, { ok: false, error: '这个迭代不在所选项目下面，不能保存。' });
            return;
          }
          // 网络往返可能跨过截止时间：超时后再保存会让「终端说超时失败」和「配置其实写好了」对不上
          if (expired()) {
            sendJson(res, 200, { ok: false, error: '本次操作已超时，请回到 AI 助手重新运行命令。' });
            return;
          }
          const r = saveSelection(pid, eid);
          if (!r.ok) { sendJson(res, 200, r); return; }
          console.log(`[setup] 已保存：allowedProjects ${r.added ? '追加' : '已有'} ${pid}，defaultExecution=${eid}（${r.configFile}）`);
          // 等响应真正写完再通知主流程关服务：否则响应可能被关掉，页面上看到的是「没返回结果」
          res.once('finish', () => finish(0));
          res.once('close', () => finish(0));
          sendJson(res, 200, { ok: true });
        } catch (e) {
          sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
        return;
      }

      sendHtml(res, resultPage({ title: '页面不存在', kind: 'error', text: '这个地址没有对应的页面，请回到 AI 助手重新运行命令。' }));
    },
  });

  const openUrl = server.url(secret) + (startSetup ? '/setup' : '/');
  if (startSetup) {
    const s = currentAuth();
    console.log(`[setup] 已登录：${s.account}（${s.server}）。浏览器会打开选择项目和迭代的页面：`);
  } else {
    console.log('浏览器会打开禅道登录页面，请在页面里填写禅道地址、账号、密码。');
  }
  console.log(`  ${openUrl}`);
  if (!(await openUrlInBrowser(openUrl))) {
    console.log('没能自动打开浏览器，请把上面这个地址复制到浏览器地址栏打开。');
  }

  const timer = setTimeout(() => {
    if (closed) return;
    const minutes = TIMEOUT_MS / 60000;
    const ttl = minutes >= 1 ? `${Math.round(minutes)} 分钟` : `${Math.round(TIMEOUT_MS / 1000)} 秒`;
    console.log(`\n超时：${ttl}内没有完成，网页服务已关闭。可以重新运行这个命令。`);
    console.log(`（刚才那个地址已经不能用了：${openUrl}）`);
    finish(1);
  }, TIMEOUT_MS);

  const code = await result;
  closed = true;
  clearTimeout(timer);
  await server.close();
  if (code === 0) {
    const cfg = lastSetup();
    console.log(`完成。登录账号：${session?.account || ''}；同步的项目：${cfg.projects.join(', ')}；默认迭代：${cfg.execution}`);
  }
  return code;
}

/**
 * export 成功后「用默认程序打开 plan.xml」的提示。`.xml` 的默认程序不是 MS Project 时，
 * 打印一句让人在 Project 里手动打开的提示。
 * @returns {string} 探测到的 ProgId（探测不到为空）
 */
export function announceXmlProgram() {
  const prog = defaultXmlProgram();
  if (prog && !isProjectProgram(prog)) {
    console.log('[export] 提示：这台电脑上 .xml 的默认打开程序不是 MS Project；请在 MS Project 里用「文件 → 打开」选这个文件。');
  }
  return prog;
}
