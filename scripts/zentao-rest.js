/**
 * 禅道 REST v2。按数据目录固定本次命令的身份，拒绝重定向和非预期响应。
 * 登录令牌、服务端原文、底层异常均不进入清单或报错。任何写请求都不自动重试。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { paths, positiveID } from './config.js';

export const LOGIN_HINT = '还没登录或登录已过期，请在同一数据目录运行 zentao-sync.exe login';
const CLI_HINT = '禅道 CLI 登录态无效，请核对 CLI 安装并执行 zentao auth login --web --select';
export function authFile() {
  return paths().authFile;
}

function object(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function plainText(v) {
  return typeof v === 'string' && !/[\x00-\x1f\x7f]/.test(v);
}

/** 地址是部署根目录，不能含账号密码、查询串、片段或本地文件协议。 */
export function normalizeServer(raw) {
  const err = new Error(
    '请填写禅道根地址，例如 https://example.org/zentao，不含账号、密码、查询参数或页面路径'
  );
  if (!plainText(raw) || !raw.trim() || /[\\?#@\s]/.test(raw.trim())) throw err;
  const s = raw.trim();
  if (s.includes('://') && !/^https?:\/\/[^/]/i.test(s)) throw err;
  let url;
  try {
    url = new URL(s.includes('://') ? s : 'https://' + s);
  } catch {
    throw err;
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    /\/(?:api\.php(?:\/|$)|[^/]*\.(?:html?|php)\/?$)/i.test(url.pathname)
  )
    throw err;
  return url.href.replace(/\/+$/, '');
}

function credentials(j) {
  if (
    !plainText(j?.account) ||
    !j.account.trim() ||
    typeof j.token !== 'string' ||
    !/^[\x21-\x7e]+$/.test(j.token)
  )
    return null;
  return { server: normalizeServer(j.server), account: j.account, token: j.token };
}

export function readAuthFile() {
  const file = authFile();
  if (!fs.existsSync(file)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return credentials(j);
  } catch {
    return null;
  }
}

/** CLI 0.4.4 的 token 命令读取默认 Profile。Windows npm 包直接由 Node 启动，避免 cmd 解析路径。 */
function readCliAuth() {
  const dirs = (process.env.PATH || process.env.Path || '')
    .split(path.delimiter)
    .map((s) => s.replace(/^"|"$/g, ''))
    .filter((dir) => path.isAbsolute(dir));
  const win = process.platform === 'win32';
  const args = ['token', '--format=json', '--no-input'];
  try {
    for (const dir of dirs) {
      let bin = path.join(dir, win ? 'zentao.exe' : 'zentao');
      if (!fs.existsSync(bin)) {
        if (!win || !fs.existsSync(path.join(dir, 'zentao.cmd'))) continue;
        const script = path.join(dir, 'node_modules', 'zentao-cli', 'bin', 'zentao.js');
        if (!fs.existsSync(script)) break;
        bin = [dir, ...dirs].map((d) => path.join(d, 'node.exe')).find((p) => fs.existsSync(p));
        if (!bin) break;
        args.unshift(script);
      }
      const out = execFileSync(bin, args, {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1' },
      });
      const j = JSON.parse(out);
      if (j?.ok === false || j?.status === 'fail') break;
      const result = credentials(j?.data ?? j);
      if (result) return result;
      break;
    }
  } catch {
    /* 子进程错误中可能带令牌，不能透传 */
  }
  throw new Error(CLI_HINT);
}

// 即使另一个窗口中途更新了登录信息，本次命令也不会切换站点或账号。
let session;
export function resetAuthCache() {
  session = undefined;
}
/** 桌面版默认只在本次进程保有凭据，不回落至其它用户的文件。 */
export function useSession(value) {
  const auth = credentials(value);
  if (!auth) throw new Error('登录信息不完整，请重新登录。');
  session = { file: authFile(), auth: Object.freeze(auth) };
}
export function authInfo() {
  const mode = process.env.ZENTAO_SYNC_AUTH ?? 'file';
  if (!['file', 'cli'].includes(mode)) throw new Error('ZENTAO_SYNC_AUTH 只允许 file 或 cli');
  const file = mode === 'cli' ? 'cli' : authFile();
  if (file !== session?.file) {
    const auth = mode === 'cli' ? readCliAuth() : readAuthFile();
    if (!auth) throw new Error(LOGIN_HINT);
    session = { file, auth: Object.freeze(auth) };
  }
  return session.auth;
}

const httpHints = {
  401: LOGIN_HINT,
  403: '账号无权执行此操作，请核对项目及迭代权限',
  404: '资源不存在或不可见，请检查地址、ID 及访问权限',
  409: '数据存在冲突，请重新预演',
  429: '请求过于频繁，请稍后再试',
};

function responseError(message, http, uncertain = false) {
  const hint = uncertain ? '。写入结果未确认，请先读回核对，不要直接重试' : '';
  return Object.assign(new Error(message + hint), { http, uncertain });
}

/** 只传递已知字段名和处理建议，不向终端回显可能包含凭据、HTML 和任务内容的原文。 */
function refusal(json, http) {
  const fields = Object.keys(
    object(json.error) ? json.error : object(json.message) ? json.message : {}
  ).filter((k) =>
    [
      'assignedTo',
      'estStarted',
      'deadline',
      'estimate',
      'consumed',
      'left',
      'realStarted',
      'currentConsumed',
      'finishedDate',
      'name',
      'executionID',
      'pri',
      'type',
    ].includes(k)
  );
  const hint = fields.length ? '请检查 ' + fields.join('、') : '请核对必填字段、任务状态及迭代日期范围';
  return `禅道拒绝了请求（HTTP ${http}），${hint}`;
}

async function request(method, route, body) {
  const { server, token } = authInfo();
  const writing = method !== 'GET';
  const signal = AbortSignal.timeout(20000);
  let res, text;
  try {
    res = await fetch(server + '/api.php/v2' + route, {
      method,
      signal,
      redirect: 'manual',
      headers: { Token: token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    text = await res.text();
  } catch (error) {
    const why =
      signal.aborted || ['TimeoutError', 'AbortError'].includes(error?.name) ? '请求超时' : '连接失败或中断';
    throw responseError(`禅道${why}，请检查网络、证书和服务器地址`, res?.status, writing);
  }

  const http = res.status;
  if (http >= 300 && http < 400) {
    throw responseError('禅道返回重定向，已阻止转发令牌，请核对站点地址并重新登录', http, writing);
  }
  if (http === 401 && process.env.ZENTAO_SYNC_AUTH === 'cli') throw responseError(CLI_HINT, http);
  if (httpHints[http]) throw responseError(`HTTP ${http}，${httpHints[http]}`, http);
  if (http >= 500 || http === 408) {
    throw responseError(`禅道服务异常（HTTP ${http}），请检查服务状态`, http, writing);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    /* 包括代理返回的 HTML 登录页 */
  }
  if (!object(json)) {
    throw responseError(`禅道响应不是有效的 JSON 对象（HTTP ${http}），请核对站点和登录状态`, http, writing);
  }
  const failed =
    !res.ok ||
    ['fail', 'failure', 'failed', 'error'].includes(json.status) ||
    json.success === false ||
    json.ok === false ||
    !!json.error;
  if (failed) {
    const reason = refusal(json, http);
    if (!writing) throw responseError(reason, http);
    if (method === 'POST' && [json.id, json.data?.id, json.task?.id].some((id) => id != null)) {
      throw responseError('创建响应同时包含失败和任务 ID', http, true);
    }
    return { ok: false, http, body: { error: reason } };
  }
  return { ok: true, http, body: json };
}

function dateValue(v, field, withTime = false) {
  if (v == null || v === '' || /^0000-00-00(?:[T ]00:00:00)?$/.test(v)) return '';
  const match =
    typeof v === 'string' &&
    /^(\d{4}-\d{2}-\d{2})(?:[T ]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)?$/.exec(v);
  const date = match && new Date(match[1] + 'T00:00:00Z');
  if (!match || !Number.isFinite(date.getTime()) || !date.toISOString().startsWith(match[1])) {
    throw new Error(`${field} 日期无效，请检查年月日`);
  }
  return match[1] + (withTime && match[2] ? ' ' + match[2] : '');
}

export function numStr(v, field = '工时') {
  if (v === null || v === undefined || v === '') return '';
  if (
    !['string', 'number'].includes(typeof v) ||
    !/^\d+(?:\.\d+)?$/.test(String(v)) ||
    !Number.isSafeInteger(Math.round(Number(v) * 10000))
  ) {
    throw new Error(`${field} 必须是有限非负数`);
  }
  return String(Number(Number(v).toFixed(4)));
}

function accountOf(v) {
  const account = object(v) ? v.account : (v ?? '');
  if (!plainText(account) || account.trim() !== account)
    throw new Error('指派人账号格式无效，请核对任务分配');
  return account;
}

/** 供三方比对使用。空日期、百分号和数值统一，但不将缺失工时解释成 0。 */
export function snapshot(t) {
  const id = positiveID(t?.id, '禅道任务 ID');
  let progress = numStr(typeof t.progress === 'string' ? t.progress.replace(/%$/, '') : t.progress, '完成度');
  const left = numStr(t.left, '剩余工时');
  const consumed = numStr(t.consumed, '已消耗');
  if (progress === '') {
    const total = Number(left) + Number(consumed);
    if (t.status === 'done' || (t.status === 'closed' && dateValue(t.finishedDate, '实际完成', true)))
      progress = '100';
    else if (left !== '' && consumed !== '') {
      // 剩余大于零时避免四舍五入为 100，误发完成动作。
      progress = String(
        total ? Math.min(Number(left) > 0 ? 99 : 100, Math.round((Number(consumed) * 100) / total)) : 0
      );
    }
  }
  if (Number(progress) > 100) throw new Error(`禅道任务 ${id} 完成度超出 0 到 100`);
  return {
    id,
    name: t.name ?? '',
    type: typeof t.type === 'string' ? t.type : '',
    execution: t.execution == null ? '' : positiveID(t.execution, '迭代 ID'),
    parent: String(t.parent ?? 0),
    isParent: String(t.isParent ?? 0),
    status: t.status ?? '',
    assignedTo: accountOf(t.assignedTo),
    estStarted: dateValue(t.estStarted, '预计开始'),
    deadline: dateValue(t.deadline, '截止日期'),
    estimate: numStr(t.estimate, '预计工时'),
    left,
    consumed,
    progress,
    realStarted: dateValue(t.realStarted, '实际开始', true),
    finishedDate: dateValue(t.finishedDate, '实际完成', true),
    pri: numStr(t.pri, '优先级'),
    lastEditedDate: t.lastEditedDate ?? '',
  };
}

function normalizeTask(t, executionID) {
  const id = positiveID(t?.id, '禅道任务 ID');
  if ([t?.deleted, t?.isTpl].some((v) => v != null && !['0', '', false, 0].includes(v)))
    throw new Error('禅道任务 #' + id + ' 已删除、属于模板或状态异常，请核查任务列表后重试。');
  const required = [
    'execution',
    'name',
    'status',
    'estStarted',
    'deadline',
    'assignedTo',
    'estimate',
    'left',
    'consumed',
  ];
  if (!executionID) required.push('pri', 'realStarted'); // 普通 PUT 须回填当前保护字段
  const missing = required.filter((k) => !Object.hasOwn(t, k));
  if (missing.length) throw new Error(`禅道任务 ${id} 缺少字段 ${missing.join('、')}，请核对接口版本和权限`);
  let snap;
  try {
    snap = snapshot(t);
  } catch (e) {
    throw new Error(`禅道任务 ${id} 的${e.message}`);
  }
  if (!snap.execution || (executionID && snap.execution !== executionID)) {
    throw new Error(`任务 ${id} 不属于本次迭代，请重新核对范围`);
  }
  if (
    !plainText(snap.name) ||
    !snap.name.trim() ||
    !plainText(snap.status) ||
    !snap.status ||
    [snap.estimate, snap.consumed, snap.left].includes('') ||
    (!executionID && snap.pri === '')
  ) {
    throw new Error(`禅道任务 ${id} 名称、状态、工时或优先级不完整，请核对任务详情`);
  }
  return { ...t, ...snap };
}

async function detail(kind, id) {
  const { body } = await request('GET', `/${kind}s/${id}`);
  const item = object(body[kind]) ? body[kind] : body;
  if (!object(item) || String(item.id) !== id)
    throw new Error(`禅道返回的 ${kind} ID 与请求的 ${id} 不符，请核对站点和权限`);
  return item;
}

function normalizeExecution(e) {
  positiveID(e.id, '迭代 ID');
  positiveID(e.project, '迭代所属项目 ID');
  return { ...e, begin: dateValue(e.begin, '迭代开始'), end: dateValue(e.end, '迭代结束') };
}

export async function getExecution(executionID) {
  return normalizeExecution(await detail('execution', positiveID(executionID, '迭代 ID')));
}
export async function getTask(taskID) {
  return normalizeTask(await detail('task', positiveID(taskID, '任务 ID')));
}
export async function getProject(projectID) {
  return detail('project', positiveID(projectID, '项目 ID'));
}

function pageCount(v) {
  if (v === undefined) return undefined;
  if (v === '0' || v === 0) return 0;
  return Number(positiveID(v, '分页计数'));
}

/** 整次分页须完整一致。中途重复、页数变化或条数不符时，不能拿半份列表推断任务消失。 */
async function list(route, key, size, label) {
  const items = [];
  const ids = new Set();
  let pages = 1;
  let total;
  for (let page = 1; page <= pages; page++) {
    const sep = route.includes('?') ? '&' : '?';
    const { body } = await request('GET', `${route}${sep}recPerPage=${size}&pageID=${page}`);
    const rows = body[key];
    const pager = body.pager ?? {};
    const fail = (reason) => {
      throw new Error(`${label}第 ${page} 页${reason}，已停止，请重新读取完整列表`);
    };
    if (!Array.isArray(rows) || !object(pager)) fail('格式错误');
    if (pager.pageID !== undefined && pageCount(pager.pageID) !== page) fail('页码不符');
    const count = pageCount(pager.recTotal ?? body.total);
    const limit = pageCount(pager.recPerPage) ?? size;
    const reported = pageCount(pager.pageTotal);
    if (limit < 1 || rows.length > limit) fail('每页条数异常');
    if (reported === undefined && count === undefined && rows.length >= limit) fail('已满且缺少分页信息');
    const expected = reported ?? (count === undefined ? 1 : Math.ceil(count / limit));
    if (expected > 10000 || (expected === 0 && rows.length > 0)) fail('页数异常');
    if (page === 1) {
      pages = Math.max(expected, 1);
      total = count;
    } else if (expected !== pages || total !== count) fail('分页总数变化或丢失');
    if (pages > 1 && !rows.length) fail('为空');
    for (const row of rows) {
      if (!object(row)) fail('记录格式错误');
      const id = key === 'users' ? accountOf(row.account) : positiveID(row.id, label + ' ID');
      if (!id || ids.has(id)) fail('记录重复或缺少标识');
      ids.add(id);
      items.push(row);
    }
  }
  if (total !== undefined && items.length !== total) {
    throw new Error(`${label}条数不符，预计 ${total} 条，实际 ${items.length} 条，请重新读取完整列表`);
  }
  return items;
}

// 仅把名称、状态、日期和标识传给选择页。旧站点未按项目筛选时再在本机过滤。
function option(row) {
  return {
    id: Number(positiveID(row.id)),
    name: String(row.name || ''),
    status: String(row.status || ''),
    begin: dateValue(row.begin, '开始'),
    end: row.end === '长期' ? '长期' : dateValue(row.end, '结束'),
  };
}
export async function listMyProjects() {
  const rows = await list('/projects?browseType=all', 'projects', 200, '项目列表');
  return rows.map(option);
}
export async function listProjectExecutions(projectID) {
  const pid = positiveID(projectID, '项目 ID');
  const rows = await list(
    '/executions?project=' + pid + '&status=all&browseType=all',
    'executions',
    200,
    '迭代列表'
  );
  return rows.filter((e) => String(e.project) === pid).map(option);
}

export async function listTasks(executionID) {
  const id = positiveID(executionID, '迭代 ID');
  const rows = await list(
    `/executions/${id}/tasks?status=all&browseType=all&orderBy=id_asc`,
    'tasks',
    1000,
    '任务列表'
  );
  return rows.map((t) => normalizeTask(t, id));
}
export async function userAccounts() {
  const users = await list('/users', 'users', 600, '用户列表');
  return users.map((u) => ({ account: u.account, realname: u.realname ?? '' }));
}
export async function listExecutions() {
  const rows = await list('/executions?browseType=all', 'executions', 1000, '迭代列表');
  return rows.map(normalizeExecution);
}

// 禅道 22.2 的普通 PUT 会重置未传的 pri 和 realStarted。调用方必须依据刚读回的详情回填。
// 状态和完成度仅通过专门动作改变，不接受直接写 status 或 progress。
const fieldsByAction = {
  update: [
    'name',
    'estStarted',
    'deadline',
    'estimate',
    'consumed',
    'left',
    'assignedTo',
    'pri',
    'realStarted',
  ],
  start: ['realStarted', 'consumed', 'left', 'assignedTo'],
  finish: ['currentConsumed', 'consumed', 'realStarted', 'finishedDate', 'assignedTo'],
  activate: ['left', 'assignedTo'],
  create: [
    'executionID',
    'type',
    'name',
    'assignedTo',
    'estStarted',
    'deadline',
    'estimate',
    'pri',
    'module',
    'story',
    'desc',
  ],
};

function checkFields(fields, action) {
  if (!object(fields) || !Object.keys(fields).length || typeof fields.toJSON === 'function') {
    throw new Error('写入字段为空或格式错误');
  }
  for (const [key, value] of Object.entries(fields)) {
    if (!fieldsByAction[action].includes(key)) throw new Error('写入包含不支持的字段，请重新预演');
    if (['estimate', 'consumed', 'currentConsumed', 'left'].includes(key)) {
      if (numStr(value, key) === '') throw new Error(`${key} 不能为空`);
    } else if (['realStarted', 'finishedDate', 'estStarted', 'deadline'].includes(key)) {
      const parsed = dateValue(value, key, ['realStarted', 'finishedDate'].includes(key));
      if (value !== parsed) throw new Error(`${key} 日期格式不符合要求`);
    } else if (key === 'assignedTo') {
      if (accountOf(value) !== value || value === 'closed') throw new Error('指派人须填写有效账号');
    } else if (['executionID', 'pri', 'module', 'story'].includes(key)) {
      if (key === 'executionID' || (value !== '0' && value !== 0)) positiveID(value, key);
    } else if (key === 'desc' ? typeof value !== 'string' : !plainText(value) || !value.trim()) {
      throw new Error(`${key} 字段无效`);
    }
  }
  if (fields.estStarted && fields.deadline && fields.estStarted > fields.deadline)
    throw new Error('预计开始不能晚于截止日期');
  if (action === 'create' && (!fields.executionID || !fields.name || !fields.type))
    throw new Error('创建任务需指定迭代、名称和类型');
  if (action === 'activate' && !fields.assignedTo) throw new Error('重新激活必须填写指派人');
  if (['start', 'activate'].includes(action) && !(Number(fields.left) > 0))
    throw new Error('剩余工时必须大于 0');
  if (action === 'finish' && !(Number(fields.currentConsumed) > 0)) throw new Error('本次消耗必须大于 0');
}

async function change(taskID, action, fields) {
  const id = positiveID(taskID, '任务 ID');
  checkFields(fields, action);
  const suffix = action === 'update' ? '' : '/' + action;
  const result = await request('PUT', `/tasks/${id}${suffix}`, fields);
  if (!result.ok) return result;
  if (result.body.status !== 'success') throw responseError('禅道未明确返回写入成功', result.http, true);
  return { ok: true, http: result.http, body: { status: 'success' } };
}
export async function putTask(id, payload) {
  return change(id, 'update', payload);
}
export async function startTask(id, payload) {
  return change(id, 'start', payload);
}
export async function finishTask(id, payload) {
  return change(id, 'finish', payload);
}
export async function activateTask(id, payload) {
  return change(id, 'activate', payload);
}

export async function createTask(fields) {
  checkFields(fields, 'create');
  const { ok, http, body } = await request('POST', '/tasks', fields);
  if (!ok) throw Object.assign(responseError(body.error, http), { rejected: true });
  const values = [body.id, body.task?.id, body.data?.id].filter((v) => v != null);
  try {
    const ids = new Set(values.map((v) => positiveID(v, '新任务 ID')));
    if (ids.size === 1) return { id: [...ids][0] };
  } catch {
    /* ID 非法与缺失都无法安全建立关联 */
  }
  throw responseError('未收到唯一有效的新任务 ID', http, true);
}
