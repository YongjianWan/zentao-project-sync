import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { newSecret, startLocalServer, sendJson, readJsonBody, openUrlInBrowser } from './webui.js';
import { authenticate } from './login.js';
import * as z from './zentao-rest.js';
import { sha, atomic } from './storage.js';
import { dataDir, positiveID } from './config.js';
import { desktop, resource, remember, recall, forget, validLocalFile, openWindow } from './desktop.js';
import * as office from './office.js';
import * as tx from './transaction.js';
import { showcase } from './showcase.js';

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
  return (
    known[e.code] ||
    (e.http === 401
      ? '登录已失效，请重新登录，再次检查改动。'
      : String(e.message || '暂时无法完成，请重新检查。').slice(0, 450))
  );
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
  async getTask(id) {
    return z.snapshot(await z.getTask(id));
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
  root = path.join(dataDir(), 'hexu-3'),
  demoOnly = false,
  rememberLogin = true,
  ttl = 3600000,
} = {}) {
  const secret = newSecret();
  let auth,
    project,
    executions = [],
    file,
    session = randomUUID(),
    checked,
    imported,
    sim,
    progress = null,
    busy = false,
    closed = false,
    timeout,
    finish;
  let lastResult, latestPreview, restoreId;
  const finished = new Promise((done) => {
    finish = done;
  });
  const invalidate = () => {
    if (checked?.scope) tx.invalidate(checked.scope);
    checked = latestPreview = restoreId = undefined;
  };
  const clear = () => {
    invalidate();
    session = randomUUID();
    lastResult = project = imported = file = undefined;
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
  else if (rememberLogin) {
    auth = await recall(root);
    if (auth)
      try {
        z.useSession(auth);
      } catch {
        auth = null;
      }
  }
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
  async function listExecutions(pid) {
    return sim ? sim.executions : (await z.listProjectExecutions(pid)).map(normalizeItem);
  }
  async function checkScope(target) {
    ensure();
    const p = (await listProjects()).find((t) => t.id === target);
    requireThat(p, '当前账号无法访问这个项目，请刷新后重选。', 403);
    return { project: p, executions: await listExecutions(target) };
  }
  function ctx() {
    ensure();
    requireThat(project, '请先选择项目。');
    const projectId = project.id,
      scope = session;
    const site = sim?.site ?? auth.server,
      owner = sim?.owner ?? auth.account;
    return {
      site,
      owner,
      projectId,
      file,
      dir: sim?.dir || path.join(root, 'projects', sha(JSON.stringify([site, projectId]))),
      executions,
      api: sim?.api || api,
      office: sim?.office || bridge,
      handoff: imported,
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
  async function chooseProject(id) {
    const chosen = await checkScope(positiveID(id));
    clear();
    project = chosen.project;
    executions = chosen.executions;
    const status = tx.status(ctx());
    if (status.ownerMatch && status.file) file = status.file;
    if (!sim) atomic(profile(), String(id));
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
    };
    if (!project) return base;
    const state = tx.status(ctx());
    const own = state.ownerMatch !== false,
      active = state.active && own;
    restoreId = own && state.canRestore && state.file === file ? state.restoreToken : null;
    return {
      ...base,
      project,
      executions,
      fileName: file ? path.basename(file) : '',
      filePath: sim ? '' : file,
      available: !!file && fs.existsSync(file),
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
  async function boot() {
    if (!auth && !sim) return details();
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
    if (!sim && !project) {
      const last = readLast(profile());
      if (last && projects.some((p) => p.id === last)) await chooseProject(last);
    }
    if (project && !projects.some((p) => p.id === project.id)) clear();
    return { ...details(), projects };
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
    timeout = setTimeout(() => {
      if (busy) touch();
      else void stop();
    }, ttl);
  }
  async function makeContext(body) {
    const values = ctx();
    requireThat(file && fs.existsSync(file), '请选择保存好的主计划。');
    requireThat(sim || native.available(), '需要在安装 Microsoft Project 的 Windows 电脑上打开计划。');
    if (!sim) validLocalFile(file);
    requireThat(executions.length, '项目下暂无可用执行，请在禅道建立执行或核对权限。');
    requireThat(
      !['closed', 'suspended', 'cancel'].includes(project.status),
      '项目已关闭或暂停，请在禅道核对项目状态。'
    );
    values.mapping = validateChoices(body.mapping || {}, 'mapping');
    values.choices = validateChoices(body.choices || {}, 'choices');
    values.users = sim?.users || (await z.userAccounts());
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
        const body = await readJsonBody(req);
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
          auth = undefined;
          z.resetAuthCache();
          return json(details());
        }
        if (route === '/login') {
          requireThat(!sim && typeof body.account === 'string', '请先退出演示。');
          clear();
          auth = undefined;
          z.resetAuthCache();
          const signed = await authenticate(body.server, body.account.trim(), body.password);
          if (rememberLogin) {
            if (body.remember === true) await remember(root, signed);
            else forget(root);
          }
          z.useSession(signed);
          auth = signed;
          return json(await boot());
        }
        ensure();
        if (route === '/select') {
          await chooseProject(body.projectId);
          if (sim) file = sim.file;
          return json(details());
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
          invalidate();
          lastResult = null;
          if (route === '/file') {
            file = selected;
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
          await native.open(file);
          return json();
        }
        if (route === '/inspect') {
          const scope = ctx();
          requireThat(file && fs.existsSync(file), '请选择保存好的主计划。');
          if (!sim) validLocalFile(file);
          const { rows } = await scope.office.readPlan(file);
          await scope.check();
          return json({ rows: publicRows(rows), ...details() });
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
          await tx.restore(ctx(), token);
          return json(details());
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
              Date.now() - p.createdAt < 15 * 60000,
            '本轮确认已失效，请重新检查改动。',
            409
          );
          checked = undefined;
          tick({ message: '复核文件、账号和禅道最新数据' });
          if (!sim) p.scope.users = await z.userAccounts();
          const result = await tx.commit(p.scope, p.token, tick);
          imported = undefined;
          lastResult = { ...result, rows: publicRows(result.rows), backup: sim ? '' : result.backup };
          return json({ result: lastResult, ...details() });
        }
        requireThat(false, '未找到此操作。', 404);
      } catch (e) {
        const login = e.http === 401;
        if (login && !sim) {
          clear();
          auth = null;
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
              ? { created: e.partial.created, updated: e.partial.updated, pending: !!e.partial.pending }
              : undefined,
          });
      } finally {
        if (hold) {
          busy = false;
          progress = null;
          if (!closed) touch();
        }
      }
    },
  });
  touch();
  return { url: server.url(secret) + '/', finished, stop };
}

export async function launch(argv = process.argv) {
  const args = argv.slice(2);
  if (args.includes('--version')) {
    console.log('3.0.0');
    return;
  }
  if (args.includes('--help') || args.includes('help')) {
    console.log('合序 3.0 · 项目同步助手\n双击启动，或使用 start [--demo] [--no-open] [--data=目录]');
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
