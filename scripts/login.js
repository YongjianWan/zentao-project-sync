/**
 * 网页登录仅在本机进程交换凭据。认证信息不进入页面响应、命令行和运行日志。
 * 项目和迭代按已登录账号可见的范围选择，保存前重新核对。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  authFile,
  normalizeServer,
  resetAuthCache,
  listMyProjects,
  listProjectExecutions,
} from './zentao-rest.js';
import { resolveConfigPath, configSource, configValue, positiveID, paths } from './config.js';
import { atomic, serialize, withLock, identity, read, exclusive, sha } from './storage.js';

const errors = {
  12: '地址无效，请填写禅道根地址，例如 https://example.org/zentao',
  13: '请填写有效的账号和密码',
  14: '连接失败，请检查服务器地址、网络和证书',
  15: '请求超时，请检查网络后重新登录',
  16: '登录请求被拒绝，请核对凭据或登录权限',
  17: '服务器要求跳转，请直接填写最终的禅道根地址',
  18: '令牌或账号核对失败，请检查站点、接口版本和权限',
  19: '登录信息保存失败，请检查数据目录的写权限和可用空间',
  20: '禅道服务暂时不可用，请稍后重新登录',
};
function failure(code) {
  return Object.assign(new Error(errors[code]), { loginCode: code });
}

async function loginRequest(url, options, optional = false, lifetime) {
  const timeout = AbortSignal.timeout(20000);
  const signal =
    lifetime && typeof AbortSignal.any === 'function' ? AbortSignal.any([lifetime, timeout]) : timeout;
  let response, text;
  try {
    response = await fetch(url, { ...options, redirect: 'manual', signal });
    text = await response.text();
  } catch (e) {
    throw failure(signal.aborted || ['TimeoutError', 'AbortError'].includes(e?.name) ? 15 : 14);
  }
  if (optional && [404, 405].includes(response.status)) return null;
  if (response.status >= 300 && response.status < 400) throw failure(17);
  if ([400, 401, 403].includes(response.status))
    throw Object.assign(failure(16), { remoteStatus: response.status });
  if (response.status === 429 || response.status >= 500) throw failure(20);
  if (!response.ok) throw failure(18);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw failure(18);
  }
  if (!json || json.error || ['fail', 'error'].includes(json.status)) throw failure(18);
  return json;
}

// 返回的只是候选会话。调用方核对身份及所需权限后才能使用或记住它。
export async function requestLoginToken(serverInput, account, password, lifetime) {
  let server;
  try {
    server = normalizeServer(serverInput);
  } catch {
    throw failure(12);
  }
  if (
    typeof account !== 'string' ||
    !account.trim() ||
    /[\x00-\x1f\x7f]/.test(account) ||
    typeof password !== 'string' ||
    !password
  )
    throw failure(13);
  const { token } = await loginRequest(
    `${server}/api.php/v1/tokens`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, password }),
    },
    false,
    lifetime
  );
  if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token)) throw failure(18);
  return { server, account, token };
}

export async function authenticate(serverInput, account, password, lifetime) {
  const { server, token } = await requestLoginToken(serverInput, account, password, lifetime);
  const user = await loginRequest(`${server}/api.php/v1/user`, { headers: { Token: token } }, true, lifetime);
  if (user && (user.profile?.account ?? user.user?.account ?? user.account) !== account) throw failure(18);
  return { server, account, token, savedAt: new Date().toISOString(), verified: user !== null };
}

const managerActions = [
  ['project', '创建项目'],
  ['execution', '添加执行（迭代）'],
  ['task', '创建任务'],
];

function accessError(message, http = 503) {
  return Object.assign(new Error(message), { http, loginRequired: true });
}

// 只读当前账号的权限。不能按角色名称、管理组标志、项目归属或创建表单的 HTTP 200 判断。
export async function requireManagerAccess(candidate, lifetime) {
  const { account, token, server } = candidate || {};
  let current;
  try {
    if (typeof account !== 'string' || !account.trim() || typeof token !== 'string' ||
        !/^[\x21-\x7e]+$/.test(token) || normalizeServer(server) !== server) throw failure(18);
    current = await loginRequest(
      server + '/api.php/v1/user?fields=rights',
      { method: 'GET', headers: { Token: token }, cache: 'no-store' },
      false,
      lifetime
    );
  } catch (e) {
    if (e.remoteStatus === 401) throw accessError('登录已失效，请重新登录。', 401);
    if (e.remoteStatus === 403) throw accessError('禅道不允许读取当前账号权限，请联系禅道管理员。', 403);
    if ([14, 15, 17, 20].includes(e.loginCode)) throw accessError('暂时无法核验禅道权限。' + e.message);
    throw accessError('未能读取禅道权限，请核对站点地址及权限接口后重新登录。');
  }
  if (current.profile?.account !== account)
    throw accessError('禅道返回的身份与登录账号不一致，请重新登录。', 403);
  const table = current.rights?.rights;
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const invalid = () => accessError('禅道未返回有效的权限清单，请联系管理员核对权限接口。');
  if (current.success === false || current.ok === false ||
      [current.status, current.result].some(v => v != null && v !== 'success')) throw invalid();
  // profile.admin 代表站点超级管理员。rights.admin 也可能仅代表管理组成员。
  if (current.profile.admin === true) return;
  if (!record(table) && !(Array.isArray(table) && table.length === 0)) throw invalid();
  const missing = [];
  for (const [key, label] of managerActions) {
    const actions = table[key];
    if (actions !== undefined && !record(actions) && !(Array.isArray(actions) && !actions.length))
      throw invalid();
    const value = actions?.create;
    if ([true, 1, '1'].includes(value)) continue;
    if (![false, 0, '0', undefined, null].includes(value)) throw invalid();
    missing.push(label);
  }
  if (missing.length)
    throw accessError('此账号缺少「' + missing.join('」「') +
      '」权限，无法登录合序。请换用有权限的项目经理账号或联系禅道管理员。', 403);
}

export function saveAuth(auth) {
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
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
    resetAuthCache();
  } catch {
    if (created) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 仍报保存失败 */
      }
    }
    throw failure(19);
  }
}

const scopeKeys = ['allowedProjects', 'defaultProject', 'defaultExecution'];
const onlyScope = (raw) => Object.fromEntries(scopeKeys.map((k) => [k, raw[k]]));
function previousScope(raw, owner) {
  if (!raw) return { allowedProjects: [] };
  if (raw.syncIdentity && raw.syncIdentity !== owner)
    return raw.syncAccounts?.[owner] ?? { allowedProjects: [] };
  return raw;
}

function checkProfiles(raw) {
  if (!raw) return;
  const scopes = raw.syncAccounts ?? {};
  if (
    typeof scopes !== 'object' ||
    Array.isArray(scopes) ||
    (raw.syncIdentity != null && !/^[a-f0-9]{64}$/.test(raw.syncIdentity))
  )
    throw new Error('账号配置格式有误，请先恢复原配置。');
  if (raw.allowedProjects !== undefined) configValue(raw, true);
}

export function lastSetup() {
  const owner = identity();
  let raw;
  try {
    raw = configSource();
    checkProfiles(raw);
  } catch (e) {
    // 只允许恢复本机默认配置。自定义配置可能由管理员统一维护，保留并提示。
    if (resolveConfigPath() !== paths().configFile) throw e;
    const bytes = read(paths().configFile, 'json');
    return { allowedProjects: [], active: false, repair: sha(bytes) };
  }
  const previous = previousScope(raw, owner);
  const selected = configValue({ ...previous, allowedProjects: previous.allowedProjects ?? [] }, true);
  return { ...selected, active: raw?.syncIdentity === owner };
}

export async function saveSelection(projectID, executionID, { check = () => {}, previousOwner, repair } = {}) {
  const pid = Number(positiveID(projectID, '项目编号'));
  const eid = positiveID(executionID, '迭代编号');
  const projects = await listMyProjects();
  const project = projects.find((p) => p.id === pid);
  if (!project) throw new Error('当前账号无法访问这个项目，请刷新列表并重新选择。');
  const executions = await listProjectExecutions(pid);
  const execution = executions.find((e) => String(e.id) === eid);
  if (!execution) throw new Error('迭代已不属于所选项目，请重新选择。');
  return withLock(async () => {
    const current = identity(),
      file = resolveConfigPath();
    if (
      path.extname(file).toLowerCase() !== '.json' ||
      file.toLowerCase() === path.resolve(authFile()).toLowerCase()
    ) {
      throw new Error('配置文件路径无效，请使用独立的 JSON 配置文件。');
    }
    let raw;
    if (repair) {
      if (file !== paths().configFile || lastSetup().repair !== repair)
        throw new Error('配置已更新，请刷新页面重新核对。');
      const bytes = read(file, 'json');
      if (sha(bytes) !== repair) throw new Error('配置已更新，请刷新页面重新核对。');
      check();
      exclusive(path.join(paths().data, 'backups', 'config-' + randomUUID() + '.json'), bytes);
      raw = {};
    } else {
      raw = configSource() ?? {};
      checkProfiles(raw);
    }
    const scopes = raw.syncAccounts ?? {};
    if (!raw.syncIdentity && previousOwner && raw.allowedProjects) raw.syncIdentity = previousOwner;
    if (raw.syncIdentity && raw.syncIdentity !== current) scopes[raw.syncIdentity] = onlyScope(raw);
    const prev = previousScope(raw, current);
    const { allowedProjects } = configValue({ ...prev, allowedProjects: prev.allowedProjects ?? [] }, true);
    const added = !allowedProjects.includes(pid);
    raw.allowedProjects = added ? [...allowedProjects, pid] : allowedProjects;
    raw.defaultProject = String(pid);
    raw.defaultExecution = eid;
    raw.syncIdentity = current;
    delete scopes[current];
    if (Object.keys(scopes).length) raw.syncAccounts = scopes;
    else delete raw.syncAccounts;
    check();
    atomic(file, serialize(raw));
    return { project, execution, added };
  });
}
