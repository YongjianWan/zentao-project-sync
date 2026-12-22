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
      'parent',
      'begin',
      'end',
      'days',
      'products',
      'project',
      'PM',
      'code',
      'model',
      'teamMembers',
      'desc',
      'workflowGroup',
    ].includes(k)
  );
  if (typeof json.message === 'string' && /产品|\bproducts?\b/i.test(json.message)) fields.push('产品');
  const labels = {desc: '描述', PM: '负责人', workflowGroup: '项目流程', name: '名称', code:'代号', products: '关联产品', begin:'开始日期', end:'结束日期'};
  const hint = fields.length ? '请检查 ' + fields.map(k=>labels[k] || k).join('、') : '请核对必填字段、任务状态及迭代日期范围';
  return `禅道拒绝了请求（HTTP ${http}），${hint}`;
}

function returnedID(values) {
  try {
    const ids = new Set(values.filter((v) => v != null).map((v) => positiveID(v)));
    if (ids.size === 1) return [...ids][0];
  } catch {
    // 非法或相互矛盾的编号不能用于绑定。
  }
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
    [json.status, json.result].some(s => typeof s === 'string' && ['fail', 'failure', 'failed', 'error'].includes(s.toLowerCase())) ||
    json.success === false ||
    json.ok === false ||
    !!json.error;
  if (failed) {
    const reason = refusal(json, http);
    if (!writing) {
      const error = responseError(reason, http);
      if (http === 200 && /^\/(executions|tasks)\/create$/.test(route) &&
          /^(Execution|Task) does not exist\.?$/i.test(json.message)) error.needsInstance = true;
      throw error;
    }
    const values = [json.id, json.data?.id, json.task?.id, json.project?.id, json.execution?.id];
    if (method === 'POST' && values.some((v) => v != null)) {
      const id = returnedID(values);
      const error = responseError('创建响应同时包含失败和对象编号' + (id ? ' #' + id : ''), http, true);
      if (id) error.id = id;
      throw error;
    }
    return { ok: false, http, body: { error: reason } };
  }
  return { ok: true, http, body: json };
}

export function dateValue(v, field, withTime = false) {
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

// 仅保留可核对的账号和证据类型。完成后指派人可能是验收者，关闭后常为 closed。
const actor = (v) => {
  const a = object(v) ? v.account : v;
  return plainText(a) &&
    !!a &&
    a !== 'closed' &&
    a.length <= 255 &&
    !/[\s,;，；\u202a-\u202e\u2066-\u2069]/.test(a)
    ? a
    : '';
};
const finished = (t) =>
  (t.status === 'done' ||
    (t.status === 'closed' &&
      !['cancel', 'canceled', 'cancelled'].includes(t.closedReason) &&
      (dateValue(t.finishedDate, '实际完成', true) || actor(t.finishedBy)))) &&
  Number(t.left) === 0;
export function completionEvidence(t, actions, users = []) {
  const who = actor(t.finishedBy);
  const result = {
    finishedBy: who,
    closedBy: actor(t.closedBy),
    closedReason: plainText(t.closedReason) ? t.closedReason : '',
    assignedDate: dateValue(t.assignedDate, '指派时间', true),
    ownerEvidence: who ? 'finishedBy' : '',
  };
  if (
    t.status === 'cancel' ||
    (t.status === 'closed' && ['cancel', 'canceled', 'cancelled'].includes(result.closedReason))
  ) {
    return who || dateValue(t.finishedDate, '实际完成', true)
      ? { ...result, ownerEvidence: 'uncertain' }
      : result;
  }
  if (!finished(t)) {
    if (
      ['closed', 'done'].includes(t.status) &&
      (who || t.closedReason === 'done' || dateValue(t.finishedDate, '实际完成', true))
    )
      result.ownerEvidence = 'uncertain';
    if (t.ownerEvidence === 'uncertain') result.ownerEvidence = 'uncertain';
    return result;
  }
  // 不将多成员会签或代理操作自动归于一人。旧站点可能只有动作历史。
  const ambiguous =
    t.ownerEvidence === 'uncertain' ||
    (!!t.finishedBy && !who) ||
    (!!t.mode && t.mode !== 'single') ||
    (typeof t.finishedList === 'string' && t.finishedList.split(',').filter(Boolean).length > 1);
  const log = Array.isArray(actions) ? actions : object(actions) ? Object.values(actions) : [];
  const steps = log.filter(
    (a) =>
      object(a) &&
      a.objectType === 'task' &&
      String(a.objectID) === String(t.id) &&
      ['finished', 'activated', 'reopened', 'cancel', 'canceled', 'cancelled'].includes(a.action)
  );
  // 只采信本轮明确的完成动作。指派、开始、关闭、最后编辑和单条工时均不足以证明完成。
  const ordered = steps
    .slice()
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.id) - Number(b.id));
  const final = ordered.at(-1);
  const last = final?.action === 'finished' ? actor(final.actor) : '';
  const updated =
    last &&
    Array.isArray(final.history) &&
    final.history.filter(
      (h) =>
        h?.field === 'finishedBy' && h.new && !h.old && (!h.action || String(h.action) === String(final.id))
    );
  const samePerson = (v) => {
    if (v === last) return true;
    if (!plainText(v) || !v || !Array.isArray(users) || users.some((u) => u?.account === v)) return false;
    const matches = users.filter((u) => u?.realname === v);
    return matches.length === 1 && matches[0].account === last;
  };
  const confirm =
    updated &&
    updated.length === 1 &&
    samePerson(updated[0].new) &&
    (!updated[0].newValue || samePerson(updated[0].newValue));
  const conflict = ambiguous || (last && who && last !== who) || (final && final.action !== 'finished');
  if (conflict) return { ...result, ownerEvidence: 'uncertain' };
  if (!who && confirm && ordered.filter((a) => a.date === final.date).length === 1) {
    return { ...result, finishedBy: last, ownerEvidence: 'history' };
  }
  if (!who && last && !confirm) result.ownerEvidence = 'uncertain';
  if (t.ownerEvidence === 'uncertain' || (who && t.ownerEvidence === 'history'))
    result.ownerEvidence = t.ownerEvidence;
  return result;
}

/** 供三方比对使用。空日期、百分号和数值统一，但不将缺失工时解释成 0。 */
export function snapshot(t) {
  const id = positiveID(t?.id, '禅道任务 ID');
  let progress = numStr(typeof t.progress === 'string' ? t.progress.replace(/%$/, '') : t.progress, '完成度');
  const left = numStr(t.left, '剩余工时');
  const consumed = numStr(t.consumed, '已消耗');
  if (progress === '') {
    const total = Number(left) + Number(consumed);
    if (finished(t)) progress = '100';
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
    status: ['canceled', 'cancelled'].includes(t.status) ? 'cancel' : (t.status ?? ''),
    assignedTo: accountOf(t.assignedTo),
    ...completionEvidence(t),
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

async function detail(kind, id, users) {
  const { body } = await request('GET', `/${kind}s/${id}`);
  const item = object(body[kind]) ? body[kind] : body;
  if (!object(item) || String(item.id) !== id)
    throw new Error(`禅道返回的 ${kind} ID 与请求的 ${id} 不符，请核对站点和权限`);
  return kind === 'task' ? { ...item, ...completionEvidence(item, body.actions, users) } : item;
}

function normalizeExecution(e) {
  positiveID(e.id, '迭代 ID');
  positiveID(e.project, '迭代所属项目 ID');
  return { ...e, begin: dateValue(e.begin, '迭代开始'), end: dateValue(e.end, '迭代结束') };
}

export async function getExecution(executionID) {
  return normalizeExecution(await detail('execution', positiveID(executionID, '迭代 ID')));
}
export async function getTask(taskID, users) {
  return normalizeTask(await detail('task', positiveID(taskID, '任务 ID'), users));
}
async function parentDetail(id) {
  const raw = await detail('task', id);
  if (raw.parent == null || !['0', '1'].includes(String(raw.isParent))) {
    throw responseError('任务 #' + id + ' 缺少可核实的层级信息，不能安全拆分。', 409);
  }
  return normalizeTask(raw);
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
  const owner = authInfo();
  const items = [];
  const ids = new Set();
  let counted = 0;
  let pages = 1;
  let total;
  for (let page = 1; page <= pages; page++) {
    const sep = route.includes('?') ? '&' : '?';
    const { body } = await request('GET', `${route}${sep}recPerPage=${size}&pageID=${page}`);
    if (authInfo() !== owner) throw responseError('分页读取期间登录身份已变化，请重新核对。', 409);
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
    // 开源版项目集分页按顶层对象计数，当前页还会附带层级内的项目及下级项目集。
    const roots = key === 'programs' && new Set(rows.map((r) => String(r?.id)));
    const length = roots ? rows.filter((r) => !roots.has(String(r?.parent ?? 0))).length : rows.length;
    if (limit < 1 || length > limit || (rows.length && !length)) fail('每页条数异常');
    if (reported === undefined && count === undefined && length >= limit) fail('已满且缺少分页信息');
    counted += length;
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
  if (total !== undefined && counted !== total) {
    throw new Error(`${label}条数不符，预计 ${total} 条，实际 ${counted} 条，请重新读取完整列表`);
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

// 站点模块只开放固定路由。沿用同一登录态、分页完整性、禁止重定向和写入不重试的约定。
// 22.2 在 GET 动作路由中需要显式指明对象参数，否则会回到当前默认的项目或执行。
export const provisionApi = Object.freeze({
  async checkCreate(kind) {
    const paths = { project: '/projects/create?model=scrum', execution:'/executions/create', task:'/tasks/create' };
    if (!Object.hasOwn(paths, kind)) throw new Error('不支持的权限检查对象。');
    // In ZenTao 22.2 GET may require an object, even when POST is permitted.
    // A successful probe is not a grant and never replaces server side checks.
    try {
      await request('GET', paths[kind]);
    } catch (error) {
      if (error.needsInstance || [400, 404, 405].includes(error.http)) return;
      throw error;
    }
  },
  directory: () => list('/users?browseType=inside&orderBy=id_asc', 'users', 200, '公司人员'),
  programs: () => list('/programs?status=all&orderBy=id_asc', 'programs', 100, '项目集'),
  products: () => list('/products?browseType=all&orderBy=id_asc', 'products', 100, '产品'),
  createProject: (body) => postObject('project', '项目', body),
  createExecution: (body) => postObject('execution', '执行', body),
  async projectProducts(id) {
    const pid = positiveID(id, '项目 ID');
    return (await request('GET', `/projects/${pid}/manageProducts?projectID=${pid}`)).body;
  },
  async team(kind, id, edit = false, payload) {
    if (kind !== 'project' && kind !== 'execution') throw new Error('团队对象无效。');
    const target = positiveID(id, '团队所属编号');
    const route = `/${kind}s/${target}/${edit ? 'manageMembers' : 'team'}`;
    if (payload !== undefined) {
      if (!edit) throw new Error('团队操作无效。');
      return request('POST', route, payload);
    }
    return (await request('GET', route + '?' + kind + 'ID=' + target)).body;
  },
  async efforts(id) {
    const task = positiveID(id, '禅道任务 ID');
    return (await request('GET', `/tasks/${task}/recordWorkhour?taskID=${task}`)).body;
  },
});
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
    'parent',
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
    } else if (['executionID', 'parent', 'pri', 'module', 'story'].includes(key)) {
      if (key === 'executionID' || key === 'parent' || (value !== '0' && value !== 0)) positiveID(value, key);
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

async function postObject(kind, label, args) {
  let result;
  try {
    result = await request('POST', '/' + kind + 's', args);
  } catch (error) {
    if (!error.uncertain) error.rejected = true;
    throw error;
  }
  const { ok, http, body } = result;
  if (!ok) throw Object.assign(responseError(body.error, http >= 400 ? http : 400), { rejected: true });
  const id = returnedID([body.id, body[kind]?.id, body.data?.id]);
  if (!id) {
    const info = typeof body.message === 'object' && body.message ? body.message : body;
    const safeFields = { desc:'描述', name:'名称', code:'代号', PM:'负责人', products:'关联产品', workflowGroup:'项目流程' };
    const clues = Object.keys(info).filter(k=>Object.hasOwn(safeFields,k)).map(k=>safeFields[k]);
    const extra = clues.length ? '，请核实' + clues.join('、') : '';
    throw responseError('未收到唯一有效的新' + label + ' ID' + extra, http, true);
  }
  return { id };
}

export async function createTask(fields, expectedChildren = undefined) {
  let owner, args, parentID, previous;
  try {
    checkFields(fields, 'create');
    args = { ...fields };
    parentID = Object.hasOwn(args, 'parent') ? positiveID(args.parent, '父任务 ID') : undefined;
    owner = authInfo();
    if (parentID) {
      const parent = await parentDetail(parentID);
      previous = checkChildParent(parent, args);
      if (
        expectedChildren &&
        (expectedChildren.size !== previous.size || [...expectedChildren].some((id) => !previous.has(id)))
      ) {
        throw responseError('父任务下的明细已变化，未继续创建，请重新核对。', 409);
      }
      if (authInfo() !== owner) throw responseError('登录身份已改变，未创建子任务，请重新核对。', 409);
      args.parent = Number(parentID);
    }
  } catch (error) {
    error.rejected = true; // 参数与父项校验阶段还未发送写请求。
    error.uncertain = false;
    throw error;
  }
  const { id } = await postObject('task', '任务', args);
  if (!parentID) {
    if (session?.auth !== owner)
      throw Object.assign(responseError(`已收到任务 #${id}，但登录身份已改变`, 409, true), { id });
    return { id };
  }
  try {
    if (previous.has(id) || id === parentID || authInfo() !== owner) throw new Error();
    const child = await getTask(id);
    if (authInfo() !== owner) throw new Error();
    const parent = await parentDetail(parentID);
    const children = childIndex(parent);
    if (
      authInfo() !== owner ||
      child.parent !== parentID ||
      child.execution !== parent.execution ||
      parent.execution !== String(args.executionID) ||
      !['0', '-1'].includes(parent.parent) ||
      child.name !== args.name ||
      child.type !== args.type ||
      (args.assignedTo !== undefined && args.assignedTo !== child.assignedTo) ||
      (args.estimate !== undefined && numStr(args.estimate) !== child.estimate) ||
      (args.estStarted && args.estStarted !== child.estStarted) ||
      (args.deadline && args.deadline !== child.deadline) ||
      children.size !== previous.size + 1 ||
      !children.has(id) ||
      !Object.values(parent.children).some((c) => String(c.id) === id && c.name === args.name) ||
      [...previous].some((old) => !children.has(old))
    )
      throw new Error();
  } catch (err) {
    // 返回 ID 只是一条线索。不可将未挂入父任务的对象当成成功，也不可补发为普通任务。
    throw Object.assign(
      responseError(
        `已收到任务 #${id}，但未核实它与父任务 #${parentID} 的关系及内容`,
        err?.http ?? 409,
        true
      ),
      { id, parent: parentID }
    );
  }
  return { id };
}

function childIndex(parent) {
  if (!Array.isArray(parent.children) && !object(parent.children))
    throw responseError('当前禅道未返回可核实的子任务清单，不能安全拆分。', 409);
  const ids = new Set();
  for (const child of Object.values(parent.children)) {
    const id = positiveID(child?.id, '子任务 ID');
    if (
      id === parent.id ||
      ids.has(id) ||
      String(child.parent) !== parent.id ||
      String(child.execution) !== parent.execution ||
      !plainText(child.name) ||
      !child.name.trim()
    )
      throw responseError(`父任务 #${parent.id} 的子任务清单不完整或关系异常，请先核对。`, 409);
    ids.add(id);
  }
  if ((parent.isParent === '1' || parent.parent === '-1') !== Boolean(ids.size))
    throw responseError(`父任务 #${parent.id} 的子任务标识与清单不一致，请先核对。`, 409);
  return ids;
}

/** 22.2 单项创建使用原生 parent 字段。已有独立耗时的父项转汇总会重算消耗，不能静默拆分。 */
export function checkChildParent(parent, item) {
  checkFields(item, 'create');
  const fail = (reason) => {
    throw Object.assign(responseError(`父任务 #${parent.id} ${reason}，请先核对后再发布。`, 409), {
      rejected: true,
    });
  };
  if (item.parent != null && String(item.parent) !== parent.id) fail('与所选父任务编号不一致');
  if (parent.execution !== String(item.executionID)) fail('不属于本次执行');
  if (parent.parent !== '0' && parent.parent !== '-1') fail('本身已经是子任务，当前不支持继续拆成孙任务');
  if (!['wait', 'doing'].includes(parent.status) || Number(parent.deleted || 0) !== 0)
    fail('当前状态不可拆分');
  if (parent.mode && parent.mode !== 'single') fail('有多人协作或会签记录');
  const ids = childIndex(parent);
  if (!ids.size && Number(parent.consumed) > 0) fail('已有直接报工，拆分可能重算历史工时');
  const children = Object.values(parent.children);
  if (
    ids.size &&
    Number(parent.consumed) > 0 &&
    (children.some((c) => numStr(c.consumed) === '') ||
      Math.abs(children.reduce((sum, c) => sum + Number(c.consumed), 0) - Number(parent.consumed)) > 0.00001)
  )
    fail('已有消耗与子任务合计不一致，可能包含独立报工');
  if (children.some((c) => c.name.trim().toLowerCase() === item.name.trim().toLowerCase()))
    fail('已有同名子任务，不能重复创建');
  return ids;
}
