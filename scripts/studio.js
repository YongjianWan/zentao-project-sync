import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { newSecret, startLocalServer, sendJson, readJsonBody, openUrlInBrowser } from './webui.js';
import { requestLoginToken, requireManagerAccess } from './login.js';
import * as z from './zentao-rest.js';
import { sha, atomic } from './storage.js';
import { dataDir, positiveID } from './config.js';
import { desktop, resource, remember, recall, forget, validLocalFile, openWindow } from './desktop.js';
import * as office from './office.js';
import * as tx from './transaction.js';
import { showcase } from './showcase.js';
import { commitNew, makePlan, previewNew, projectFolder, provisionState, reconcilePublication } from './project-start.js';
import { sameFile, fileVersion, readBytes, references, scope as fileScope } from './transaction-store.js';
import { delaysFor } from './schedule.js';

const files = new Map([
  ['/', ['assets/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['assets/app.js', 'text/javascript; charset=utf-8']],
  ['/icons.js', ['assets/icons.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['assets/style.css', 'text/css; charset=utf-8']],
  ['/ribbon.png', ['assets/ribbon.png', 'image/png']],
  ['/mark.svg', ['assets/mark.svg', 'image/svg+xml']],
  ['/Manrope.ttf', ['assets/Manrope.ttf', 'font/ttf']],
  ['/NotoSansSC.ttf', ['assets/NotoSansSC.ttf', 'font/ttf']],
  ...['Manrope-OFL.txt', 'NotoSansSC-OFL.txt', 'Lucide-LICENSE.txt'].map((name) => [
    '/' + name,
    ['assets/' + name, 'text/plain; charset=utf-8'],
  ]),
  ['/DProject.txt', ['vendor/dproject/LICENSE', 'text/plain; charset=utf-8']],
  ['/template', ['templates/标准项目计划.mpp', 'application/vnd.ms-project', '标准项目计划.mpp']],
  ['/example', ['templates/示例项目计划.mpp', 'application/vnd.ms-project', '示例项目计划.mpp']],
]);
function offer(res, data, type, name) {
  const headers = { 'Content-Type': type, 'Content-Length': data.length };
  if (name) headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(name);
  res.writeHead(200, headers);
  res.end(data);
}
function requireThat(valid, why, http = 400) {
  if (!valid) throw Object.assign(new Error(why), { http });
}
function cleanError(e) {
  const known = {
    ENOENT: '找不到文件，请检查文件是否已移动或重新选择。',
    ENOSPC: '磁盘空间不足，请保留原件并腾出空间。',
    EPERM: '文件无法写入，请保存并退出 Project，再检查目录权限。',
    EBUSY: '文件被占用，请退出 Project 后重试。',
    EACCES: '当前账号无法访问这个文件，请核对读写权限。',
  };
  if (e.http === 401) return '登录已失效，请重新登录，再次检查改动。';
  if (Object.hasOwn(known, e.code)) return known[e.code];
  // 明确的业务提示可保留，未分类的系统错误、路径和服务原文不回传。
  const text = typeof e.message === 'string' ? e.message.trim() : '';
  if (e.code || e.syscall || e.path || e instanceof TypeError || e instanceof SyntaxError ||
      !/[\u3400-\u9fff]/.test(text) || /[a-z]:[\\/]|\\\\|(?:^|[\s"'(（])\/[^/]|[\r\n]|https?:|[a-f0-9]{40,}/i.test(text))
    return '操作未完成。请核对文件、连接和权限，再重新检查已生效的内容。';
  return text.slice(0, 450);
}
function normalizeItem(t) {
  return { ...t, id: String(t.id) };
}
function validateChoices(map, kind) {
  requireThat(map && typeof map === 'object' && !Array.isArray(map), '提交的选择无效，请重新检查。');
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (kind === 'mapping') {
      positiveID(k, '阶段');
      out[k] = positiveID(v, '执行');
    } else {
      requireThat(
        /^[a-zA-Z0-9._:-]{1,180}$/.test(k) &&
          !['__proto__', 'constructor', 'prototype'].includes(k) &&
          ['accept', 'project', 'zentao', 'skip'].includes(v),
        '处理选择无效，请重新检查。'
      );
      out[k] = v;
    }
  }
  return out;
}
function readLast(profile) {
  if (!fs.existsSync(profile)) return '';
  try {
    return positiveID(fs.readFileSync(profile, 'utf8'));
  } catch {
    return '';
  }
}
function execSignature(executions) {
  return sha(
    JSON.stringify(executions.map(({ id, begin, end, status }) => [String(id), begin, end, status]).sort())
  );
}
const api = {
  async childrenOf(id) {
    const t = await z.getTask(id);
    if (!Object.hasOwn(t, 'children')) return null;
    const items = Object.values(t.children || {});
    return items.map((c) => ({
      id: positiveID(c.id, '子任务'),
      parent: String(c.parent),
      execution: String(c.execution),
    }));
  },
  async getTask(id, users) {
    return z.snapshot(await z.getTask(id, users));
  },
  async listTasks(eid) {
    return (await z.listTasks(eid)).map(z.snapshot);
  },
  createTask: z.createTask,
  putTask: z.putTask,
};
function publicRows(rows) {
  return rows?.map(({ key, stamp, ...row }) => row);
}

// 选择路径必须来自本机原生对话框。依赖注入只用于隔离验收，网页无法设置文件名或服务地址以外的本机参数。
export async function startStudio({
  native = desktop,
  bridge = office,
  provision,
  root = path.join(dataDir(), 'hexu-3'),
  demoOnly = false,
  rememberLogin = true,
  ttl = 3600000,
} = {}) {
  const secret = newSecret();
  let auth,
    remembered,
    project,
    executions = [],
    file,
    session = randomUUID(),
    checked,
    imported,
    sim,
    progress = null,
    busy = false,
    closing = false,
    closed = false,
    timeout,
    finish;
  let lastResult,
    latestPreview,
    restoreId,
    selectedPlan,
    newReview,
    inspection,
    previewStore = {};
  const finished = new Promise((done) => {
    finish = done;
  });
  const invalidate = () => {
    if (checked?.scope) tx.invalidate(checked.scope);
    checked = latestPreview = restoreId = newReview = inspection = undefined;
  };
  const clear = () => {
    invalidate();
    session = randomUUID();
    previewStore = {};
    lastResult = project = imported = file = selectedPlan = undefined;
    executions = [];
  };
  const enterDemo = () => {
    clear();
    sim = showcase();
    project = sim.project;
    executions = sim.executions;
    file = sim.file;
  };
  const profile = () => path.join(root, 'last', sha(JSON.stringify([auth.server, auth.account])) + '.txt');
  if (demoOnly) enterDemo();
  else if (rememberLogin) remembered = await recall(root);
  function ensure() {
    requireThat(!closed, '本次会话已结束，请重新打开合序。', 410);
    if (sim) return;
    requireThat(
      auth &&
        z.authInfo().token === auth.token &&
        z.authInfo().account === auth.account &&
        z.authInfo().server === auth.server,
      '请重新登录。',
      401
    );
  }
  async function listProjects() {
    ensure();
    return sim ? [sim.project] : (await z.listMyProjects()).map(normalizeItem);
  }
  function localRecord(id) {
    const dir = projectFolder(root, auth.server, id);
    return fs.existsSync(dir)
      ? tx.status({ dir, projectId: id, site: auth.server, owner: auth.account })
      : null;
  }
  const metaFor = candidate => ({ root, site: auth.server, owner: auth.account, file: candidate });
  const registration = (id, candidate) => fileScope({
    ...metaFor(candidate), dir: projectFolder(root, auth.server, id), projectId: id,
  });
  // 仅作当前账号的列表展示提示，不参与任何写入、恢复或交接授权。
  const mismatches = new Map();
  const selectionKey = id => sha(JSON.stringify([auth.server, auth.account, id]));
  function noteIdentity(id, candidate, matches) {
    const key = selectionKey(id);
    if (matches) mismatches.delete(key);
    else mismatches.set(key, fileVersion(candidate, true));
  }
  // 同一位置后来已用于另一个项目，保留原记录和备份，不能再把新文件交给旧项目。
  function displaced(id, candidate) {
    const rec = provisionState(metaFor(candidate));
    return !!(rec?.projectId && String(rec.projectId) !== String(id));
  }
  // 旧路径由新项目占用时，仅缓存已经核实的证据。每次交易重新读取版本和摘要。
  const verifiedOccupants = new Map();
  function occupant(id, original) {
    const rec = provisionState(metaFor(original));
    if (!rec?.complete || String(rec.projectId) === String(id)) return null;
    const s = registration(rec.projectId, original);
    const { head, pending } = references(s);
    if (!head || pending || head.owner !== s.owner || !sameFile(head.file, original)) return null;
    const source = readBytes(original);
    const proof = sha(JSON.stringify([s.id, original, head.stamp, head.sha, source.version, source.sha]));
    return { head, proof, unchanged: source.sha === head.sha };
  }
  async function verifyOccupant(id, original) {
    const current = occupant(id, original);
    if (!current) return false;
    const key = selectionKey(id);
    if (current.proof === verifiedOccupants.get(key)) return true;
    if (!current.unchanged) {
      const { rows } = await bridge.readPlan(original);
      const bound = rows.filter(r => r.id || r.key || r.stamp);
      if (!bound.length || new Set(bound.map(r => r.id)).size !== bound.length ||
          bound.length !== Object.keys(current.head.bindings).length ||
          !bound.every(r => validBinding(current.head, r)) ||
          current.proof !== occupant(id, original)?.proof) return false;
    }
    verifiedOccupants.set(key, current.proof);
    return true;
  }
  function validBinding(head, row) {
    const old = head.bindings[row.id]?.local;
    return old && row.stamp === head.stamp && row.key === old.key && row.uid === old.uid;
  }
  // 快速路径校验上次成功落盘的原件。正常另存或编辑后，按任务永久标识和批次核实。
  async function matchesPlan(id, candidate, inspected) {
    const s = registration(id, candidate);
    const { head, pending } = references(s);
    const active = pending || head;
    if (!active || active.owner !== s.owner) return false;
    const same = sameFile(candidate, active.file);
    if (!same && (pending || (fs.existsSync(active.file) && !(await verifyOccupant(id, active.file))))) return false;
    const before = fileVersion(candidate);
    if (!inspected || pending) {
      const sha = readBytes(candidate).sha;
      if (sha === head?.sha || sha === pending?.source) return true;
    }
    const { rows } = inspected || await bridge.readPlan(candidate);
    requireThat(before === fileVersion(candidate), '读取时计划已变化，请重新选择。', 409);
    const linked = rows.filter(r => r.id || r.key || r.stamp);
    if (pending?.ready && linked.length && linked.every(r => r.id && r.key && r.stamp === pending.ready.stamp))
      return true;
    return !!(head && linked.length && linked.every(r => validBinding(head, r)));
  }
  async function requireCurrentFile(candidate, data, restoring = false) {
    if (sim || !candidate || (imported && !restoring)) return;
    const record = localRecord(project.id);
    if (!record?.ownerMatch || !record.file) return;
    const empty = restoring && !fs.lstatSync(candidate, { throwIfNoEntry: false })?.size;
    requireThat(!displaced(project.id, candidate) && (empty || await matchesPlan(project.id, candidate, data)),
      '该位置的文件与本项目的原有绑定不一致。请核对原件或从工作台打开新计划。', 409);
  }
  // 列表只提供本账号已核实记录的摘要。选择文件本身不构成绑定。
  function planSummary(record, id) {
    if (!record) return { state: 'unlinked' };
    if (!record.ownerMatch) return { state: record.active ? 'transfer' : 'unknown' };
    if (!record.file) return { state: 'unlinked' };
    try {
      const mismatch = mismatches.get(selectionKey(id));
      const exists = !displaced(id, record.file) && fs.existsSync(record.file) &&
        (!mismatch || mismatch !== fileVersion(record.file, true));
      return {
        state: !exists ? 'missing' : record.pending ? 'pending' : 'linked',
        fileName: path.basename(record.file),
        lastSync: record.lastSync || null,
      };
    } catch {
      return { state: 'unknown' };
    }
  }
  function projectIndex(visible) {
    if (sim) return visible;
    return visible.map(item => {
      try {
        return { ...item, localPlan: planSummary(localRecord(item.id), item.id) };
      } catch {
        // 单项文件或校验异常不能导致整个列表不可用。
        return { ...item, localPlan: { state: 'unknown' } };
      }
    });
  }
  async function verifyProjectFile(candidate) {
    validLocalFile(candidate);
    const registered = localRecord(project.id);
    const conflict = '这份主计划已用于其他项目，请在「项目列表」切换到对应项目。当前选择未变。';
    const known = provisionState({ root, site: auth.server, owner: auth.account, file: candidate });
    requireThat(!known?.projectId || String(known.projectId) === project.id, conflict, 409);
    if (registered?.file && sameFile(registered.file, candidate)) {
      await requireCurrentFile(registered.file);
      return registered.file;
    }
    // 历史同步只允许原件继续。交接及找回已移动原件仍按原流程校验。
    requireThat(!registered?.file || !fs.existsSync(registered.file) || imported ||
      (!registered.pending && await verifyOccupant(project.id, registered.file)),
      '本项目已有主计划「' + path.basename(registered?.file || '') +
      '」。请使用原件继续。选择其他项目请从「项目列表」切换。', 409);
    const visible = await listProjects();
    for (const item of visible) {
      if (item.id === project.id) continue;
      let other;
      try { other = localRecord(item.id); } catch { continue; }
      requireThat(!other?.file || !sameFile(candidate, other.file) || displaced(item.id, other.file), conflict, 409);
    }
    await requireCurrentFile(candidate);
    return candidate;
  }
  async function listExecutions(pid) {
    return sim ? sim.executions : (await z.listProjectExecutions(pid)).map(normalizeItem);
  }
  async function checkScope(target) {
    ensure();
    const visible = await listProjects();
    const p = visible.find((t) => t.id === target);
    requireThat(p, '当前账号无法访问这个项目，请刷新后重选。', 403);
    return { project: p, executions: await listExecutions(target), visible };
  }
  function ctx() {
    ensure();
    requireThat(project, '请先选择项目。');
    const projectId = project.id,
      scope = session;
    const site = sim?.site ?? auth.server,
      owner = sim?.owner ?? auth.account;
    const proof = !sim && !imported && verifiedOccupants.get(selectionKey(projectId));
    return {
      site,
      owner,
      projectId,
      file,
      dir: sim?.dir || path.join(root, 'projects', sha(JSON.stringify([site, projectId]))),
      executions,
      api: sim?.api || api,
      office: sim?.office || bridge,
      previewStore,
      handoff: imported,
      displacedPlan: proof ? original => proof === occupant(projectId, original)?.proof : undefined,
      check(mode) {
        ensure();
        requireThat(scope === session, '项目或账号已改变，请重新核对。', 409);
        if (mode === 'remote' && !sim) {
          return checkScope(projectId).then((v) => {
            requireThat(
              v.project.status === project.status &&
                execSignature(executions) === execSignature(v.executions),
              '执行范围或项目状态变化，请刷新项目并重新检查。',
              409
            );
          });
        }
      },
    };
  }
  async function chooseProject(id, validatedFile, restoringSession = false) {
    const chosen = await checkScope(positiveID(id));
    // 先检查目标记录。读不到目标时，仍可在原项目继续操作。
    let record;
    if (!sim) {
      try {
        record = localRecord(chosen.project.id);
      } catch (e) {
        // 恢复最近项目时即使单个项目版本损坏，也保留已核验的账号和其余项目入口。
        if (restoringSession) return chosen.visible;
        throw e;
      }
    }
    let bound = validatedFile || (record?.ownerMatch && record.file ? record.file : undefined);
    if (record?.ownerMatch && record.file && planSummary(record, id).state === 'unknown') {
      if (restoringSession) return chosen.visible;
      requireThat(false, '该项目的本机记录无法核实，已保留当前选择。请检查原计划及首发记录。', 409);
    }
    if (!validatedFile && bound && fs.existsSync(bound)) {
      try {
        const empty = fs.lstatSync(bound).size === 0;
        const belongs = !displaced(id, bound) && (empty || await matchesPlan(id, bound));
        noteIdentity(id, bound, belongs);
        if (!belongs) bound = undefined;
      } catch {
        // 上次的本机计划不可读时，不能把本次成功的登录判为失败。
        bound = undefined;
      }
    }
    if (!sim && bound) await reconcilePublication(metaFor(bound)).catch(() => {});
    clear();
    project = chosen.project;
    executions = chosen.executions;
    file = bound;
    if (!sim) {
      atomic(profile(), String(id));
      rememberDraft();
    }
    return chosen.visible;
  }
  const provider = async () => provision || (await import('./site-provision.js'));
  const activePlan = () =>
    !sim && file && project
      ? {
          kind: 'bound',
          fileName: path.basename(file),
          projectId: project.id,
          available: fs.existsSync(file),
          canOpen: fs.existsSync(file),
        }
      : null;
  function planDetails() {
    if (!file || sim) return null;
    if (project) return activePlan();
    return {
      ...selectedPlan,
      fileName: path.basename(file),
      available: fs.existsSync(file),
      canOpen: fs.existsSync(file),
    };
  }
  function firstScope(siteApi) {
    const captured = session;
    return {
      root,
      file,
      site: auth.server,
      owner: auth.account,
      office: bridge,
      siteApi,
      previewStore,
      api,
      ensure() {
        ensure();
        requireThat(!sim && session === captured, '账号或主计划已变更，请重试。', 409);
      },
      listProjects,
      listExecutions,
    };
  }
  function draftProfile() {
    return profile() + '.plan.json';
  }
  function rememberDraft() {
    if (!auth || sim) return;
    atomic(
      draftProfile(),
      JSON.stringify({ file: project ? '' : file || '', kind: selectedPlan?.kind || '' })
    );
  }
  function restoreDraft() {
    if (sim || !auth || !fs.existsSync(draftProfile())) return false;
    try {
      const raw = JSON.parse(fs.readFileSync(draftProfile(), 'utf8'));
      if (!raw.file || !['new', 'empty', 'blocked'].includes(raw.kind)) return false;
      file = validLocalFile(raw.file);
      // 仅恢复路径。MPP 在程序关闭期间可能被编辑，等待用户触发重新读取。
      selectedPlan = { kind: raw.kind, needsInspection: true };
      return true;
    } catch {
      return false;
    }
  }
  async function identify(candidate) {
    ensure();
    validLocalFile(candidate);
    const before = fileVersion(candidate);
    const data = await bridge.readPlan(candidate);
    requireThat(before === fileVersion(candidate), '读取时计划已变化，请重新选择。', 409);
    const rows = data.rows;
    requireThat(Array.isArray(rows), '未能读取主计划内容。');
    const stamps = new Set(rows.map((r) => r.stamp).filter(Boolean));
    const assigned = rows.some((r) => r.id || r.key || r.stamp);
    const possible = await listProjects();
    const matches = [];
    const occupants = new Set();
    for (const item of possible) {
      const dir = projectFolder(root, auth.server, item.id);
      if (!fs.existsSync(dir)) continue;
      let status;
      try {
        status = tx.status({ dir, projectId: item.id, site: auth.server, owner: auth.account, file: candidate });
      } catch (e) {
        // 有完整身份的原件可独立匹配其他正常项目。新文件不能跳过未知归属检查。
        if (assigned) continue;
        throw e;
      }
      if (status.ownerMatch === false || !status.file) continue;
      const same = sameFile(candidate, status.file);
      if (same) {
        occupants.add(item.id);
        candidate = status.file;
      }
      if (same || (status.stamp && stamps.has(status.stamp))) {
        const belongs = await matchesPlan(item.id, candidate, data);
        if (same) noteIdentity(item.id, candidate, belongs);
        if (belongs) matches.push(item.id);
      }
    }
    const meta = metaFor(candidate);
    const history = provisionState(meta);
    const prior = !assigned && history?.complete ? provisionState(meta, data) : history;
    requireThat(before === fileVersion(candidate), '核对期间主计划已改变，请重新选择。', 409);
    if (matches.length === 1 && (!prior?.projectId || String(prior.projectId) === matches[0])) {
      await chooseProject(matches[0], candidate);
    } else {
      let issue = '';
      if (matches.length > 1) issue = '这份主计划对应多份同步记录，请核对项目及历史。';
      else if (assigned || prior?.complete || (occupants.size && !history))
        issue = '已有任务绑定，不能再次建项。请在原项目继续，换人或换电脑时请连同交接记录一起接收。';
      else if (prior?.projectId && !possible.some((p) => String(p.id) === prior.projectId))
        issue = '上次发布已创建项目 #' + prior.projectId + '，当前不可见。请核对访问权限，不会重复创建。';
      if (!project && !sim && selectedPlan && file && sameFile(file, candidate)) {
        invalidate();
        lastResult = undefined;
      } else clear();
      file = candidate;
      selectedPlan = {
        kind: issue ? 'blocked' : rows.length ? 'new' : 'empty',
        issue: issue || undefined,
        directoryCount: data.resources?.filter((r) => r.managed).length,
      };
      if (!issue) inspection = { file, version: before, data };
      rememberDraft();
    }
    return data;
  }
  async function refreshDirectory(scope) {
    if (scope.team) scope.users = await scope.team.listInternalUsers();
    else scope.users = await z.userAccounts();
  }

  function details() {
    const base = {
      session,
      desktop: native.available(),
      demo: !!sim,
      demoOnly,
      phase: sim?.phase,
      loggedIn: !!(sim || auth),
      account: sim?.owner || auth?.account,
      server: sim ? '' : auth?.server,
      rememberLogin,
      capabilities: { projectFirst: !sim, desktopShell: native.desktopShell === true },
      selectedPlan: planDetails(),
    };
    if (!project) return base;
    let state;
    try {
      state = tx.status(ctx());
    } catch (error) {
      if (sim || error.http === 401) throw error;
      invalidate();
      restoreId = null;
      return {
        ...base, selectedPlan: null, project: { ...project, localPlan: { state:'unknown' } },
        fileName: '', filePath: '', available: false, executions, mapping: {},
        active: false, pending: false, transfer: false, restoreId: null, restoreKind: '', lastSync: null,
      };
    }
    const summary = sim ? null : planSummary(state, project.id);
    const unknown = summary?.state === 'unknown';
    const own = state.ownerMatch !== false,
      active = state.active && own;
    restoreId = !unknown && own && state.canRestore && state.file === file && !imported ? state.restoreToken : null;
    return {
      ...base,
      ...(unknown && { selectedPlan: null }),
      project: sim ? project : { ...project, localPlan: summary },
      fileSelectionPending: !sim && !!file && (!state.file || !sameFile(file, state.file)),
      executions,
      fileName: file ? path.basename(file) : '',
      filePath: sim ? '' : file,
      available: !unknown && !!file && fs.existsSync(file),
      mapping: !own ? {} : state.mapping || {},
      handoff: !!imported,
      pending: !!state.pending && own,
      active,
      transfer: !!state.active && !own,
      restoreId,
      restoreKind: state.restoreKind,
      lastSync: own ? state.lastSync : null,
    };
  }
  async function boot(candidate = auth || remembered, saveChoice) {
    if (sim) return workspace();
    if (!candidate) return details();
    const restoring = candidate === remembered;
    remembered = undefined;
    try {
      tick({ message: '正在核对禅道项目、迭代和任务权限' });
      await requireManagerAccess(candidate);
      if (candidate !== auth) {
        z.useSession(candidate);
        auth = candidate;
      }
      tick({ message: '正在读取可访问的项目' });
      const view = await workspace();
      if (rememberLogin && saveChoice !== undefined) {
        if (saveChoice) await remember(root, candidate);
        else forget(root);
      }
      return view;
    } catch (error) {
      error.loginRequired = true;
      // 断网不抹掉旧登录。确认已失效或失权才清除被拒绝的恢复凭据。
      if (restoring && [401, 403].includes(error.http)) {
        try { forget(root); } catch { /* 即使磁盘不可写也必须拒绝本次登录。 */ }
      }
      throw error;
    }
  }
  async function workspace() {
    const projects = await listProjects();
    if (!sim && project) {
      const current = projects.find((t) => t.id === project.id);
      if (current) {
        const fresh = await listExecutions(current.id);
        if (project.status !== current.status || execSignature(fresh) !== execSignature(executions))
          invalidate();
        project = current;
        executions = fresh;
      }
    }
    if (!sim && !project && !selectedPlan && !restoreDraft()) {
      const last = readLast(profile());
      if (last && projects.some((p) => p.id === last)) await chooseProject(last, undefined, true);
    }
    if (project && !projects.some((p) => p.id === project.id)) clear();
    return { ...details(), projects: projectIndex(projects) };
  }
  const tick = (data) => {
    progress = data;
  };
  let server;
  async function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    await server?.close();
    finish();
  }
  function touch() {
    clearTimeout(timeout);
    if (native.desktopShell || closing) return;
    timeout = setTimeout(() => {
      if (busy) touch();
      else void stop();
    }, ttl);
  }
  async function makeContext(body) {
    if (!sim && !imported && file) {
      const record = localRecord(project.id);
      if (record?.file && !sameFile(file, record.file) && fs.existsSync(record.file))
        await requireCurrentFile(file);
    }
    const values = ctx();
    requireThat(file && fs.existsSync(file), '请选择保存好的主计划。');
    requireThat(sim || native.available(), '需要在安装 Microsoft Project 的 Windows 电脑上打开计划。');
    if (!sim) validLocalFile(file);
    requireThat(executions.length, '项目下暂无可访问的执行（迭代）。请核对迭代和「添加执行」权限。');
    if (['closed', 'suspended', 'cancel', 'pause', 'canceled', 'cancelled'].includes(project.status)) {
      // 项目结束后仍允许有权限的经理收回已发生的执行事实，禁止新建和修改线上记录。
      const local = tx.status(values);
      requireThat(
        (local.active && local.ownerMatch) || imported || local.pending,
        '项目已结束或暂停，只能选取已绑定的主计划收回执行记录。'
      );
      values.executions = executions.map((e) => ({ ...e, status: 'closed' }));
      values.readOnlySite = true;
    }
    values.mapping = validateChoices(body.mapping || {}, 'mapping');
    values.choices = validateChoices(body.choices || {}, 'choices');
    if (sim) values.users = sim.users;
    else {
      await reconcilePublication(metaFor(file)).catch(() => {});
      const linked = provisionState({ root, file, site: auth.server, owner: auth.account });
      if (linked?.projectId && linked.projectId !== String(project.id))
        throw new Error('主计划已在其他项目开始发布，请回到原项目核对。');
      values.protocol = 31;
      const schema31 = linked?.ready || (await bridge.readPlan(file)).schema31 === true;
      if (schema31) values.team = await provider();
      await refreshDirectory(values);
    }
    return values;
  }

  server = await startLocalServer({
    secret,
    handler: async (route, url, req, res) => {
      const json = (obj = {}, status = 200) => sendJson(res, status, { ok: true, ...obj });
      let hold = false;
      try {
        const get = req.method === 'GET',
          post = req.method === 'POST';
        requireThat(get || post, '不支持该操作。', 405);
        if (get && files.has(route)) {
          const [rel, type, name] = files.get(route);
          return offer(res, resource(rel), type, name);
        }
        if (get && route === '/progress') return json({ busy, progress });
        requireThat(!closing, '本次会话正在退出。', 410);
        requireThat(!busy, '上一次操作仍在进行，请稍后再试。', 409);
        hold = busy = true;
        touch();
        tick(null);
        if (get && route === '/state') return json(await boot());
        if (get && route === '/handoff') {
          ensure();
          requireThat(
            project && !sim && url.searchParams.get('session') === session,
            '项目已切换，请重新检查。',
            409
          );
          await ctx().check('remote');
          return offer(
            res,
            await tx.exportHandoff(ctx()),
            'application/json',
            '合序交接记录-' + project.id + '.json'
          );
        }
        requireThat(post, '没有这个页面。', 404);
        const body = await readJsonBody(req, route === '/preview' ? 2 * 1024 * 1024 : undefined);
        requireThat(
          body && !body.tooLarge && typeof body === 'object' && !Array.isArray(body),
          '请重新选择，提交内容无效或过大。'
        );
        requireThat(body.session === session, '会话已更新，请刷新此页。', 409);
        if (route === '/exit') {
          res.once('finish', () => void stop());
          return json({ closed: true });
        }
        if (route === '/demo') {
          enterDemo();
          return json(await boot());
        }
        requireThat(!demoOnly || sim, '演示环境无法连接真实站点。', 403);
        if (route === '/leave') {
          requireThat(sim && !demoOnly, '请先退出本次演示。');
          sim = undefined;
          clear();
          return json(await boot());
        }
        if (route === '/logout') {
          requireThat(!sim, '演示中请使用退出演示。');
          if (rememberLogin) forget(root);
          clear();
          auth = remembered = undefined;
          z.resetAuthCache();
          return json(details());
        }
        if (route === '/login') {
          requireThat(!sim && typeof body.account === 'string', '请先退出演示。');
          clear();
          auth = remembered = undefined;
          z.resetAuthCache();
          const candidate = await requestLoginToken(body.server, body.account.trim(), body.password);
          return json(await boot(candidate, body.remember === true));
        }
        ensure();
        if (route === '/select') {
          const visible = await chooseProject(body.projectId);
          if (sim) file = sim.file;
          return json({ ...details(), projects: projectIndex(visible) });
        }
        // 新建主计划不以禅道项目为前置条件。页面不能传路径或远程写入载荷。
        if (
          route === '/plan/create' ||
          (route === '/file' && body.discover === true) ||
          route.startsWith('/project/')
        ) {
          requireThat(!sim, '演示不更改本机文件或连接真实站点。');
          requireThat(native.available(), '需要已安装 Microsoft Project 的 Windows 电脑。');
          if (route === '/plan/create') {
            requireThat(body.confirm === true && native.savePlan, '请从本机保存窗口创建主计划。');
            const candidate = await native.savePlan();
            if (!candidate) return json({ cancelled: true });
            tick({ message: '正在核对 Project 状态' });
            if (native.desktopShell) await bridge.assertReady();
            tick({ message: '正在读取禅道人员目录' });
            const { directoryCount } = await makePlan(
              firstScope(await provider()),
              resource('templates/标准项目计划.mpp'),
              candidate,
              tick
            );
            clear();
            file = candidate;
            selectedPlan = { kind: 'empty', directoryCount };
            rememberDraft();
            tick({ message: '主计划已保存，正在切换到 Project' });
            let opened = false,
              issue;
            try {
              await native.open(file);
              opened = true;
            } catch (e) {
              issue = '主计划已保存。' + (native.desktopShell ? cleanError(e) : '请手动在 Project 中打开，编排后保存并退出。');
            }
            return json({ ...details(), directoryCount, opened, issue });
          }
          if (route === '/file') {
            const candidate = await native.choose('file');
            if (!candidate) return json({ cancelled: true });
            tick({ message: '正在核对文件和项目归属' });
            await identify(candidate);
            return json(details());
          }
          requireThat(file && !project && selectedPlan, '请先打开一份未发布的主计划。');
          validLocalFile(file);
          const scope = firstScope(await provider());
          if (route === '/project/preview') {
            newReview = undefined;
            if (!inspection || inspection.file !== file || inspection.version !== fileVersion(file))
              await identify(file);
            if (project || selectedPlan?.kind !== 'new') return json(details());
            const freshScope = firstScope(await provider());
            freshScope.inspection = inspection;
            const p = await previewNew(freshScope, body);
            newReview = p.draft.canApply ? p : undefined;
            return json({ ...details(), draft: p.draft });
          }
          if (route === '/project/commit') {
            requireThat(
              body.confirm === true && newReview?.draft.token && newReview.draft.token === body.token,
              '首次发布的确认已过期，请重新检查。',
              409
            );
            const p = newReview;
            newReview = inspection = undefined;
            await requireManagerAccess(auth);
            const result = await commitNew(scope, p, body.token, tick);
            const saved = file;
            clear();
            file = saved;
            project = result.project;
            executions = result.executions;
            try {
              atomic(profile(), String(project.id));
              rememberDraft();
            } catch {
              result.result.issues.push({
                kind: 'warning', field: 'publication', name: project.name,
                reason: '项目发布已完成，未能保存最近打开的项目。下次可从项目列表进入，无需重复发布。',
              });
            }
            lastResult = {
              ...result.result,
              rows: publicRows(result.result.rows),
              backup: result.result.backup,
            };
            let projects;
            try {
              projects = await listProjects();
            } catch {
              projects = [project];
            }
            return json({ result: lastResult, projects: projectIndex(projects), ...details() });
          }
          requireThat(false, '未找到对应的主计划操作。', 404);
        }
        if (!project && !sim && file && (route === '/open' || route === '/inspect')) {
          if (route === '/open') {
            await native.open(file);
            return json();
          }
          const data = await identify(file);
          return json({
            ...details(),
            rows: publicRows(data.rows),
            projectSummary: data.projectSummary,
            directoryCount: data.resources?.filter((r) => r.managed).length,
          });
        }

        requireThat(project, '请先选择项目。');
        if (route === '/advance') {
          requireThat(sim, '此操作只用于隔离演示。');
          invalidate();
          await sim.advance();
          lastResult = null;
          return json(details());
        }
        if (route === '/file' || route === '/import') {
          requireThat(!sim, '演示不读取实际文件。');
          const selected = await native.choose(route === '/file' ? 'file' : 'handoff');
          if (!selected) return json({ cancelled: true });
          tick({ message: route === '/file' ? '正在核对所选主计划' : '正在读取交接记录' });
          const verified = route === '/file' ? await verifyProjectFile(selected) : undefined;
          invalidate();
          lastResult = null;
          if (route === '/file') {
            file = verified;
          } else imported = fs.readFileSync(selected);
          return json(details());
        }
        if (route === '/forget-import') {
          invalidate();
          imported = null;
          return json(details());
        }
        if (route === '/open') {
          requireThat(file && !sim, '请选择主计划。');
          await requireCurrentFile(file);
          await native.open(file);
          return json();
        }
        if (route === '/inspect') {
          const scope = ctx();
          requireThat(file && fs.existsSync(file), '请选择保存好的主计划。');
          if (!sim) validLocalFile(file);
          const { rows, projectSummary } = await scope.office.readPlan(file);
          await scope.check();
          await requireCurrentFile(file, { rows });
          const view = publicRows(tx.inspectRows(scope, rows));
          return json({ rows: view, projectSummary, delays: delaysFor(view), ...details() });
        }
        if (route === '/receipt') {
          const scope = ctx();
          await scope.check('remote');
          const receipt = tx.lastReceipt(scope);
          return json({
            receipt: !receipt
              ? null
              : { ...receipt, backup: sim ? '' : receipt.backup, rows: publicRows(receipt.rows) },
            ...details(),
          });
        }
        if (route === '/restore') {
          requireThat(
            !sim && restoreId && body.restoreId === restoreId && body.confirm === true,
            '请重新确认要恢复的主文件。',
            409
          );
          const token = restoreId;
          invalidate();
          lastResult = null;
          await ctx().check('remote');
          await requireCurrentFile(file, undefined, true);
          const restored = await tx.restore(ctx(), token);
          return json({ ...details(), restoreBackup: restored.backup || '' });
        }
        if (route === '/preview') {
          invalidate();
          tick({ message: '读取计划并检查项目归属' });
          const scope = await makeContext(body);
          tick({ message: '逐项核对计划与执行情况' });
          const result = await tx.prepare(scope);
          checked = result.canApply ? { scope, token: result.token, createdAt: Date.now() } : undefined;
          latestPreview = { ...result, rows: publicRows(result.rows) };
          return json({ preview: latestPreview, ...details() });
        }
        if (route === '/commit') {
          const p = checked;
          requireThat(
            p?.token &&
              p.token === body.token &&
              body.confirm === true &&
              Date.now() - p.createdAt < tx.PREVIEW_TTL_MS,
            '本轮确认已失效，请重新检查改动。',
            409
          );
          checked = undefined;
          tick({ message: '复核文件、账号和禅道最新数据' });
          if (!sim) {
            await requireManagerAccess(auth);
            await refreshDirectory(p.scope);
          }
          const result = await tx.commit(p.scope, p.token, tick);
          previewStore = {};
          imported = undefined;
          lastResult = { ...result, rows: publicRows(result.rows), backup: sim ? '' : result.backup };
          return json({ result: lastResult, ...details() });
        }
        requireThat(false, '未找到此操作。', 404);
      } catch (e) {
        const login = e.http === 401 || e.loginRequired === true;
        if (login && !sim) {
          clear();
          auth = remembered = undefined;
          z.resetAuthCache();
        }
        const status = [400, 401, 403, 404, 405, 409, 410, 429, 503].includes(e.http) ? e.http : 400;
        if (!res.headersSent)
          sendJson(res, status, {
            ok: false,
            error: cleanError(e),
            login,
            session: route === '/login' || login ? session : undefined,
            partial: e.partial
              ? {
                  created: e.partial.created,
                  updated: e.partial.updated,
                  pending: !!e.partial.pending,
                  step: e.partial.step,
                  projectId: e.partial.projectId,
                  executionIds: e.partial.executionIds,
                  members: e.partial.members,
                }
              : undefined,
          });
      } finally {
        if (hold) {
          busy = false;
          progress = null;
          if (closing) void stop();
          else if (!closed) touch();
        }
      }
    },
  });
  touch();
  function closeWhenIdle() {
    closing = true;
    if (!busy) void stop();
    return finished;
  }
  return { url: server.url(secret) + '/', finished, stop, closeWhenIdle };
}

export async function launch(argv = process.argv) {
  const args = argv.slice(2);
  if (args.includes('--version')) {
    console.log('3.1.7');
    return;
  }
  if (args.includes('--help') || args.includes('help')) {
    console.log('合序 3.1 · 项目同步助手\n双击启动，或使用 start [--demo] [--no-open] [--data=目录]');
    return;
  }
  requireThat(
    args.every((a) => ['start', '--no-open', '--demo'].includes(a) || a.startsWith('--data=')),
    '此版本统一从 Project 主计划开始，请双击打开合序。'
  );
  process.env.ZENTAO_SYNC_AUTH = 'file';
  const ttl = Number(process.env.ZENTAO_SYNC_TIMEOUT_SEC);
  const instance = await startStudio({
    demoOnly: args.includes('--demo'),
    ttl: ttl > 0 ? Math.min(ttl, 86400) * 1000 : 3600000,
  });
  if (
    args.includes('--no-open') ||
    process.env.ZENTAO_SYNC_NO_OPEN === '1' ||
    (!(await openWindow(instance.url)) && !(await openUrlInBrowser(instance.url)))
  )
    console.log(instance.url);
  await instance.finished;
}
