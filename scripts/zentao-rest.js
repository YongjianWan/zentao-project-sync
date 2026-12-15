/**
 * 禅道 REST v2 读写层。
 *
 * 认证来源：zentao CLI 管着登录态。每轮启动时调一次 `zentao token --format=json`，
 * 返回 {server, account, token}——站点和账号都从这里取，代码里不写死任何人的。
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

let auth = null;

/**
 * 取 zentao CLI 的当前登录信息。CLI 不在 PATH 里时给出中文引导。
 * @returns {{server:string, account:string, token:string}}
 */
export function authInfo() {
  if (auth) return auth;
  let out;
  try {
    out = execFileSync('zentao', ['token', '--format=json'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
      shell: process.platform === 'win32',
    });
  } catch (e) {
    throw new Error('调用 zentao CLI 失败：先确认已装 zentao-cli 并用 `zentao login --web` 登录（AI 不碰密码）。'
      + `原始错误：${(e.stderr || e.message || '').toString().split('\n')[0]}`);
  }
  let j;
  try { j = JSON.parse(out); } catch {
    throw new Error(`zentao token 输出不是 JSON：${out.slice(0, 200)}`);
  }
  if (!j.token) throw new Error(`zentao token 未返回 token（先 \`zentao login --web\`）：${out.slice(0, 200)}`);
  if (!j.server) throw new Error('zentao token 没返回 server 地址，无法确定禅道站点');
  auth = { server: String(j.server).replace(/\/+$/, ''), account: String(j.account || ''), token: String(j.token) };
  return auth;
}

function apiBase() {
  return `${authInfo().server}/api.php/v2`;
}

function headers() {
  return { Token: authInfo().token, 'Content-Type': 'application/json' };
}

async function request(method, path, body) {
  const res = await fetch(apiBase() + path, {
    method,
    headers: headers(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json, text };
}

export async function getExecution(executionID) {
  const r = await request('GET', `/executions/${executionID}`);
  if (r.json?.execution) return r.json.execution;
  if (r.json?.id) return r.json;
  throw new Error(`读执行 ${executionID} 失败: ${r.text.slice(0, 300)}`);
}

/** 拉执行下全部任务（browseType=all 含已关闭）。一次 1000 条足够一般项目量。 */
export async function listTasks(executionID) {
  const r = await request('GET', `/executions/${executionID}/tasks?browseType=all&recPerPage=1000`);
  if (r.json?.tasks) return r.json.tasks;
  throw new Error(`读任务列表失败: ${r.text.slice(0, 300)}`);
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
