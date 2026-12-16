/**
 * 禅道 REST v2 读写层。
 *
 * 认证来源：用户主目录下的 .zentao-sync/auth.json，由 `zentao-sync.exe login`
 * 写入 {server, account, token}——站点和账号都从这里取，代码里不写死任何人的。
 * 开发便利：auth.json 不存在、且 PATH 里有 zentao CLI 时，回退用它已保存的登录态；
 * 正式分发的包里没有这条路径，SKILL.md 也不提。
 *
 * 为什么绕开 CLI 直接走 REST：CLI 0.4.4 的 `task update` 只接受 name/type/assignedTo/
 * estStarted/deadline/pri/estimate/module/story/desc 十个字段，left/consumed/realStarted
 * 一律 2009 拒收。REST PUT 实测能写 left/consumed/realStarted，并能调 /start /finish
 * /activate 子动作推状态。
 *
 * 实测出的行为坑（2026-12-14 禅道 22.2）：
 * 1. 普通 PUT 不带 realStarted 会把进行中任务的 realStarted 清空 → 每次写回必须回填。
 * 2. 普通 PUT 不带 pri 会把 pri 重置为 0 → 必须回填。
 * 3. 直接 PUT status/progress 静默忽略（返回 success 但读回不变）。
 * 4. PUT consumed 只能增不能减（「总计消耗必须大于之前消耗」）。
 * 5. 进行中任务 left 不能置 0（「预计剩余不能为0」），要完成必须走 /finish。
 * 6. /finish 的 consumed 是「总计消耗」，会覆盖；currentConsumed 是「本次消耗」必须 >0。
 * 7. /start 的 consumed 是「总计消耗」，left 是「预计剩余」。
 * 8. /activate 的 assignedTo 必填，省了报「指派给不能为空」。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 没登录或登录失效时的统一提示（命令入口据此退出码非 0）。 */
export const LOGIN_HINT = '还没登录或登录已过期，请运行 zentao-sync.exe login';

/** 登录态文件位置：用户主目录\.zentao-sync\auth.json（密码不落盘）。 */
export function authFile() {
  return path.join(os.homedir(), '.zentao-sync', 'auth.json');
}

let auth = null;

/** 本进程内清掉缓存的登录态（登录页刚换了令牌时用）。 */
export function resetAuthCache() {
  auth = null;
}

/** 读 auth.json；不存在或内容不完整返回 null。 */
export function readAuthFile() {
  const f = authFile();
  if (!fs.existsSync(f)) return null;
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
  if (!j || !j.token || !j.server) return null;
  return {
    server: String(j.server).replace(/\/+$/, ''),
    account: String(j.account || ''),
    token: String(j.token),
  };
}

/**
 * 取当前登录信息：auth.json 优先；开发便利再回退 zentao CLI；都没有就提示去 login。
 * @returns {{server:string, account:string, token:string}}
 */
export function authInfo({ allowCli = true } = {}) {
  if (auth) return auth;
  const fromFile = readAuthFile();
  if (fromFile) { auth = fromFile; return auth; }
  if (allowCli === false) throw new Error(LOGIN_HINT);

  // 开发便利：auth.json 不存在且 PATH 里有 zentao CLI 时，回退用它的登录态。
  // 正式分发包里没装 CLI，走到这里会抛 ENOENT，转成统一的登录提示。
  let out;
  try {
    out = execFileSync('zentao', ['token', '--format=json'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
      shell: process.platform === 'win32',
    });
  } catch {
    // PATH 里没有 zentao CLI（正式分发时的正常情况）或它本身报错，都按未登录处理
    throw new Error(LOGIN_HINT);
  }
  let j;
  try { j = JSON.parse(out); } catch {
    throw new Error(`${LOGIN_HINT}（zentao CLI 的输出不是 JSON）`);
  }
  if (!j.token || !j.server) throw new Error(LOGIN_HINT);
  auth = { server: String(j.server).replace(/\/+$/, ''), account: String(j.account || ''), token: String(j.token) };
  return auth;
}

function apiBase() {
  return `${authInfo().server}/api.php/v2`;
}

function headers() {
  return { Token: authInfo().token, 'Content-Type': 'application/json' };
}

/** 单次 REST 请求的超时（毫秒）。禅道在 VPN 掉线时会「连上了但不回包」，没有超时就会永久挂着。 */
const REQUEST_TIMEOUT_MS = 30 * 1000;

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(apiBase() + path, {
      method,
      headers: headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new Error(`禅道接口 ${Math.round(REQUEST_TIMEOUT_MS / 1000)} 秒没有响应，网络或禅道服务可能不通，请稍后重试`);
    }
    throw e;
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  if (res.status === 401) throw new Error(LOGIN_HINT);
  return { status: res.status, json, text };
}

export async function getExecution(executionID) {
  const r = await request('GET', `/executions/${executionID}`);
  if (r.json?.execution) return r.json.execution;
  if (r.json?.id) return r.json;
  throw new Error(`读执行 ${executionID} 失败: ${r.text.slice(0, 300)}`);
}

/** 拉执行下全部任务（browseType=all 含已关闭）。按 pager.pageTotal 翻页，任务超过 1000 条也不漏。 */
export async function listTasks(executionID) {
  const perPage = 1000;
  const all = [];
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const r = await request('GET', `/executions/${executionID}/tasks?browseType=all&recPerPage=${perPage}&pageID=${page}`);
    if (!r.json?.tasks) throw new Error(`读任务列表失败: ${r.text.slice(0, 300)}`);
    all.push(...r.json.tasks);
    if (r.json.pager?.pageTotal) pages = r.json.pager.pageTotal;
  }
  return all;
}

export async function getTask(taskID) {
  const r = await request('GET', `/tasks/${taskID}`);
  if (r.json?.task) return r.json.task;
  throw new Error(`读任务 ${taskID} 失败: ${r.text.slice(0, 300)}`);
}

/** 读回用于比对的字段快照（统一成字符串/数字，方便和 XML 里的值比）。 */
export function snapshot(t) {
  return {
    id: String(t.id),
    name: t.name ?? '',
    execution: String(t.execution ?? ''),
    parent: String(t.parent ?? 0),
    isParent: String(t.isParent ?? 0),
    status: t.status ?? '',
    assignedTo: t.assignedTo === 'closed' ? 'closed' : (t.assignedTo ?? ''),
    estStarted: t.estStarted ?? '',
    deadline: t.deadline ?? '',
    estimate: numStr(t.estimate),
    left: numStr(t.left),
    consumed: numStr(t.consumed),
    progress: String(t.progress ?? ''),
    realStarted: t.realStarted ?? '',
    finishedDate: t.finishedDate ?? '',
    pri: String(t.pri ?? ''),
    lastEditedDate: t.lastEditedDate ?? '',
  };
}

export function numStr(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? String(Number(n.toFixed(4))) : String(v);
}

/**
 * 普通 PUT。payload 只放本次要改的字段；调用方负责回填 realStarted/pri 等保护字段。
 * 返回 {ok, status, body}，ok 看服务端 status==='success'。
 */
export async function putTask(taskID, payload) {
  const r = await request('PUT', `/tasks/${taskID}`, payload);
  return { ok: r.json?.status === 'success', http: r.status, body: r.json ?? r.text.slice(0, 300) };
}

export async function startTask(taskID, payload) {
  const r = await request('PUT', `/tasks/${taskID}/start`, payload);
  return { ok: r.json?.status === 'success', http: r.status, body: r.json ?? r.text.slice(0, 300) };
}

export async function finishTask(taskID, payload) {
  const r = await request('PUT', `/tasks/${taskID}/finish`, payload);
  return { ok: r.json?.status === 'success', http: r.status, body: r.json ?? r.text.slice(0, 300) };
}

export async function activateTask(taskID, payload) {
  const r = await request('PUT', `/tasks/${taskID}/activate`, payload);
  return { ok: r.json?.status === 'success', http: r.status, body: r.json ?? r.text.slice(0, 300) };
}

export async function createTask(fields) {
  const r = await request('POST', '/tasks', fields);
  if (r.json?.status === 'success' || r.json?.id) return r.json;
  throw new Error(`创建任务失败：${r.text.slice(0, 300)}`);
}

export async function deleteTask(taskID) {
  const r = await request('DELETE', `/tasks/${taskID}`);
  return { ok: r.json?.status === 'success', http: r.status, body: r.json ?? r.text.slice(0, 300) };
}

/** 用户 id → account 映射（资源分配表用）。分页按 pager.pageTotal 翻。 */
export async function userAccounts() {
  const perPage = 600;
  const all = [];
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const r = await request('GET', `/users?recPerPage=${perPage}&pageID=${page}`);
    if (!r.json?.users) throw new Error(`读用户列表失败: ${r.text.slice(0, 300)}`);
    all.push(...r.json.users);
    if (r.json.pager?.pageTotal) pages = r.json.pager.pageTotal;
  }
  return all.map((u) => ({ account: u.account, realname: u.realname }));
}

/**
 * 当前登录账号能看到的项目列表（REST v2 `/projects`，实测 22.2：只列当前账号有权限的项目，
 * 含已关闭；按 pager.pageTotal 翻页读全）。
 * 返回 [{id, name, status, begin, end}]。
 */
export async function listMyProjects() {
  const perPage = 200;
  const all = [];
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const r = await request('GET', `/projects?recPerPage=${perPage}&pageID=${page}`);
    if (!r.json?.projects) throw new Error(`读项目列表失败: ${r.text.slice(0, 300)}`);
    all.push(...r.json.projects);
    if (r.json.pager?.pageTotal) pages = r.json.pager.pageTotal;
  }
  return all.map((p) => ({
    id: Number(p.id),
    name: String(p.name ?? ''),
    status: String(p.status ?? ''),
    begin: String(p.begin ?? ''),
    end: String(p.end ?? ''),
  }));
}

/** 某个项目下的迭代（REST v2 `/executions` 按项目筛，实测 22.2）。返回 [{id,name,begin,end,status}]。 */
export async function listProjectExecutions(projectID) {
  const perPage = 200;
  const all = [];
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const r = await request('GET', `/executions?project=${Number(projectID)}&recPerPage=${perPage}&pageID=${page}`);
    if (!r.json?.executions) throw new Error(`读迭代列表失败: ${r.text.slice(0, 300)}`);
    all.push(...r.json.executions);
    if (r.json.pager?.pageTotal) pages = r.json.pager.pageTotal;
  }
  return all
    .filter((e) => Number(e.project) === Number(projectID))
    .map((e) => ({
      id: Number(e.id),
      name: String(e.name ?? ''),
      begin: String(e.begin ?? ''),
      end: String(e.end ?? ''),
      status: String(e.status ?? ''),
    }));
}

/** 项目详情（确认 ID 对应哪个项目、归属哪个产品）。 */
export async function getProject(projectID) {
  const r = await request('GET', `/projects/${projectID}`);
  if (r.json?.project) return r.json.project;
  if (r.json?.id) return r.json;
  throw new Error(`读项目 ${projectID} 失败: ${r.text.slice(0, 300)}`);
}

/** 执行（迭代）列表里筛出某项目的，执行列表接口本身也能拿来列出迭代。 */
export async function listExecutions() {
  const r = await request('GET', '/executions?recPerPage=1000');
  if (r.json?.executions) return r.json.executions;
  throw new Error(`读执行列表失败: ${r.text.slice(0, 300)}`);
}
