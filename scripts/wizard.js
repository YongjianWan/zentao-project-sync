/** 本机向导。浏览器选择任务和文件，程序保有登录态、清单和执行权。 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths } from './config.js';
import {
  readAuthFile,
  authInfo,
  resetAuthCache,
  listMyProjects,
  listProjectExecutions,
  getExecution,
} from './zentao-rest.js';
import { authenticate, saveAuth, lastSetup, saveSelection } from './login.js';
import { activeState, loadState, read, sha, identity, decode, inspect, exclusive } from './storage.js';
import { apply, preview, exportProject } from './engine.js';
import { labels } from './planner.js';
import { reportView, writeReport } from './report.js';
import { wizardPage, states } from './pages.js';
import { client } from './client.js';
import {
  newSecret,
  startLocalServer,
  sendHtml,
  sendJson,
  readJsonBody,
  readUpload,
  projectApp,
  openUrlInBrowser,
  openInProject,
} from './webui.js';

function assert(value, message) {
  if (!value) throw new Error(message);
}
function setName(value) {
  const name = String(value || '');
  assert(
    name.length <= 256 && /^[^\\/\x00-\x1f<>:|?*]+\.xml$/i.test(name),
    '请选择从 Project 另存的 .xml 文件。原始 .mpp 文件请先在 Project 中另存为 XML。'
  );
  return name;
}
function describeError(e) {
  const io = {
    ENOSPC: '电脑空间不足，请检查可用空间。',
    EACCES: '没有文件读写权限，请检查本机数据目录。',
    EPERM: '无法访问文件，请关闭占用该文件的程序后再试。',
    ENOENT: '找不到所选文件，请重新选择。',
  };
  if (e?.http === 401) return '禅道登录已过期，请在这里重新登录，再核对文件。';
  if (e?.http === 403) return '当前账号没有操作权限，请确认登录的账号和项目范围。';
  return io[e?.code] || e?.message || '暂时未能完成，请重试。';
}
function scopeFor(project, execution) {
  return { key: randomUUID(), project, execution };
}
function bindFile(scope, bytes) {
  const parsed = inspect(decode(bytes));
  const base = loadState(parsed.syncId);
  assert(
    String(base.execution) === String(scope.execution.id) && Number(base.project) === Number(scope.project.id),
    '这份 XML 对应另一个项目或迭代。请切换到对应迭代，或选择当前迭代的文件。'
  );
  return base;
}
function safeOptions(raw = {}) {
  const out = { direction: raw.direction || 'both' };
  for (const name of ['direction', 'resolve', 'create', 'type', 'link']) {
    if (raw[name] == null || raw[name] === '') continue;
    assert(typeof raw[name] === 'string', '选择格式有误，请重新核对。');
    out[name] = raw[name];
  }
  return out;
}
function latest(scope) {
  const state = activeState(scope.execution.id);
  if (!state) return null;
  assert(state.project === Number(scope.project.id), '迭代所属项目已变化，请先核对原文件。');
  return {
    key: state.syncId,
    file: state.file,
    name: path.basename(state.file),
    total: Object.keys(state.tasks).length,
    at: state.createdAt,
    available: fs.existsSync(state.file),
  };
}
function offer(res, file, name, type) {
  const ext = path.extname(name);
  const bytes = read(file, ext.slice(1));
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': bytes.length,
    'Content-Disposition':
      'attachment; filename="project' + ext + "\"; filename*=UTF-8''" + encodeURIComponent(name),
  });
  res.end(bytes);
}
function completed(result, check) {
  const verified = check && !check.error && check.effective === 0 && check.plan.issues.length === 0;
  const pending = check?.plan?.issues || result.issues;
  return {
    verified: !!verified,
    verifyError: check?.error,
    remaining: check?.effective || 0,
    success: !!result.file,
    written: result.written,
    created: result.created,
    pulled: result.pulled,
    imported: result.imported,
    failures: result.failures,
    links: result.links,
    results: result.results.map((row) => ({ ...row, label: labels[row.field] || row.field })),
    issues: pending,
    journal: result.journal,
  };
}

/**
 * start 保留整个会话，login/setup 保存选择后退出，方便助手继续调用其他命令。
 * 只在本机临时地址处理请求。当前清单一旦失效，用户需再次看见新预览后才能执行。
 */
export async function runWizard({ mode = 'start', noOpen = false, format = 'text' } = {}) {
  const setupOnly = mode !== 'start';
  const secret = newSecret();
  const ttl = Number(process.env.ZENTAO_SYNC_TIMEOUT_SEC);
  const lifetime = Number.isFinite(ttl) && ttl > 0 ? Math.min(86400, ttl) * 1000 : (setupOnly ? 5 : 30) * 60000;
  let deadline = Date.now() + lifetime;
  let timer,
    finish,
    closed = false,
    busy = false,
    writing = false;
  const finished = new Promise((r) => {
    finish = r;
  });
  let loggedIn = false,
    previousOwner,
    scope = null,
    uploaded = null,
    pending = null,
    lastReport = null;
  const lifetimeSignal = new AbortController();
  const previous = readAuthFile();
  const prefill = { server: previous?.server || '', account: previous?.account || '' };
  const desktop = !noOpen && !!projectApp();
  try {
    const active = authInfo();
    loggedIn = mode !== 'login';
    previousOwner = identity();
    prefill.server = active.server;
    prefill.account = active.account;
  } catch {
    /* 首次使用，由页面引导登录 */
  }
  function invalidate() {
    pending = null;
    lastReport = null;
  }
  function clearScope() {
    scope = null;
    uploaded = null;
    invalidate();
  }
  function close(code) {
    if (closed) return;
    closed = true;
    lifetimeSignal.abort();
    clearTimeout(timer);
    finish(code);
  }
  function afterResponse(res, code) {
    res.once('finish', () => close(code));
    res.once('close', () => close(code));
  }
  function expire() {
    if (writing) {
      timer = setTimeout(expire, 1000);
      return;
    }
    close(1);
  }
  function ensureActive() {
    assert(!closed && Date.now() < deadline, '本次页面已过期，请重新打开排期助手。');
  }
  function touch() {
    ensureActive();
    deadline = Date.now() + lifetime;
    clearTimeout(timer);
    timer = setTimeout(expire, lifetime);
  }
  function checkScope(key) {
    assert(scope && scope.key === key, '项目或迭代已切换，请刷新页面。');
    if (process.env.ZENTAO_SYNC_AUTH !== 'cli') {
      const saved = readAuthFile(),
        current = authInfo();
      if (
        !saved ||
        saved.token !== current.token ||
        saved.server !== current.server ||
        saved.account !== current.account
      ) {
        throw Object.assign(new Error('登录信息已更换，请重新登录。'), { http: 401 });
      }
    }
  }
  function checkLatest(key) {
    const file = latest(scope);
    assert(file?.key === key && file?.available, '文件已变动或已移走，请重新打开最近的排期或选择另存的 XML。');
    bindFile(scope, read(file.file, 'xml'));
    return file;
  }
  function context() {
    const data = { scope, latest: null, desktop };
    if (scope) {
      try {
        data.latest = latest(scope);
      } catch (e) {
        data.historyError = '无法核实上次的同步记录。请保留原文件，切换回原账号和数据目录，或从备份恢复。';
      }
      data.legacy = !data.latest && fs.existsSync(path.join(paths().data, 'state.json'));
    }
    return data;
  }
  async function selection() {
    const projects = await listMyProjects();
    const saved = lastSetup();
    if (saved.repair) clearScope();
    const project = projects.find((p) => p.id === Number(saved.defaultProject));
    let execution;
    if (saved.defaultExecution && (project || !saved.defaultProject)) {
      try {
        const e = await getExecution(saved.defaultExecution);
        if (
          saved.allowedProjects.includes(Number(e.project)) &&
          projects.some((p) => p.id === Number(e.project))
        ) {
          execution = {
            id: Number(e.id),
            name: e.name,
            begin: e.begin,
            end: e.end,
            status: e.status,
            project: Number(e.project),
          };
        }
      } catch (e) {
        if (e.http === 401) throw e;
      }
    }
    if (!setupOnly && !scope && saved.active && project && execution?.project === project.id)
      scope = scopeFor(project, execution);
    return {
      projects,
      repair: saved.repair,
      defaultExecution: execution?.id,
      defaultProject: execution?.project,
      ...context(),
    };
  }
  async function boot() {
    const base = { prefill, loggedIn, setupOnly, mode };
    if (!loggedIn) return base;
    try {
      return { ...base, ...(await selection()) };
    } catch (e) {
      if (e.http === 401) throw e;
      return { ...base, projects: [], loadError: describeError(e) };
    }
  }

  async function makePlan(body) {
    checkScope(body.scope);
    invalidate();
    const source = body.upload ? uploaded : checkLatest(body.latest);
    assert(source && (body.upload ? source.key === body.upload : true), '请重新选择有效的排期文件。');
    const plan = await preview(source.file, safeOptions(body.options));
    assert(
      plan.execution.id === String(scope.execution.id) && plan.execution.project === Number(scope.project.id),
      '所选文件不属于当前迭代。'
    );
    ensureActive();
    const key = randomUUID();
    const display = reportView(plan, true);
    try {
      const file = writeReport(plan, { name: source.name, projectName: scope.project.name });
      lastReport = { file, key };
    } catch {
      lastReport = null;
    }
    pending = { key, plan, source, upload: !!body.upload };
    return {
      ...display,
      key,
      canApply: !!plan.manifest,
      canDownload: !!lastReport,
      writeCount: plan.writeCount,
      issueCount: plan.plan.issues.length,
      name: source.name,
      options: plan.options,
    };
  }
  async function submit(req) {
    checkScope(req.headers['x-scope']);
    const current = pending;
    assert(
      current && current.key === req.headers['x-preview'] && current.plan.manifest,
      '请重新核对改动。旧预览不能执行。'
    );
    const { plan } = current;
    assert(req.headers['x-decision'] === (plan.writeCount ? 'write' : 'local'), '请确认本次操作的具体范围。');
    invalidate();
    if (current.upload) {
      const bytes = await readUpload(req);
      assert(sha(bytes) === plan.fileSha, '文件已重新保存，请重新选择并核对改动。');
    } else {
      assert(
        req.headers['content-length'] === '0' || req.headers['content-length'] == null,
        '请重新核对文件来源。'
      );
      checkLatest(current.source.key);
    }
    ensureActive();
    writing = true;
    try {
      const result = await apply(plan.manifest, plan.confirm);
      let check;
      if (result.file) {
        try {
          check = await preview(result.file, { direction: 'both' }, undefined, true);
        } catch (e) {
          check = { error: describeError(e) };
        }
      }
      const value = { ...context(), result: completed(result, check) };
      if (result.file) uploaded = null;
      return value;
    } finally {
      writing = false;
      if (!closed) deadline = Date.now() + lifetime;
    }
  }

  const server = await startLocalServer({
    secret,
    handler: async (route, url, req, res) => {
      const json = (data, status = 200) => sendJson(res, status, { ok: true, deadline, ...data });
      const fail = (err, status = 400) => {
        if (err.http === 401) {
          clearScope();
          loggedIn = false;
        }
        const error = describeError(err);
        sendJson(res, status, {
          ok: false,
          deadline,
          error,
          login: err.http === 401,
          prefill: err.http === 401 ? prefill : undefined,
        });
      };
      const get = req.method === 'GET',
        post = req.method === 'POST';
      if (!get && !post) {
        fail(new Error('不支持此操作。'), 405);
        return;
      }
      if (busy && (post || route === '/state')) {
        fail(new Error('正在处理上一次操作，请稍后再试。'), 409);
        return;
      }
      if (post) busy = true;
      try {
        ensureActive();
        if (get && route === '/') {
          sendHtml(res, wizardPage());
          return;
        }
        if (get && route === '/app.js') {
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
          res.end('(' + client.toString() + ')(' + JSON.stringify(states) + ');');
          return;
        }
        if (get && route === '/state') {
          json(await boot());
          return;
        }
        if (post && route === '/exit') {
          afterResponse(res, setupOnly ? 2 : 0);
          json({ closed: true });
          return;
        }
        if (post && route === '/login') {
          const body = await readJsonBody(req);
          assert(!body?.tooLarge && body && typeof body.account === 'string', '登录信息不完整，请检查输入。');
          const auth = await authenticate(
            body.server,
            body.account.trim(),
            body.password,
            lifetimeSignal.signal
          );
          ensureActive();
          saveAuth(auth);
          process.env.ZENTAO_SYNC_AUTH = 'file';
          resetAuthCache();
          prefill.server = auth.server;
          prefill.account = auth.account;
          clearScope();
          loggedIn = true;
          touch();
          json({ loggedIn: true, prefill });
          return;
        }
        if (!loggedIn) {
          fail(Object.assign(new Error('请先登录。'), { http: 401 }), 401);
          return;
        }
        if (get && route === '/executions') {
          const executions = await listProjectExecutions(url.searchParams.get('project'));
          json({ executions });
          return;
        }
        if (get && route === '/projects') {
          json(await selection());
          return;
        }
        if (post && route === '/save') {
          const body = await readJsonBody(req);
          const saved = await saveSelection(body?.projectID, body?.executionID, {
            check: ensureActive,
            previousOwner,
            repair: body?.repair,
          });
          previousOwner = identity();
          clearScope();
          scope = scopeFor(saved.project, saved.execution);
          if (setupOnly) {
            afterResponse(res, 0);
            json({ closed: true });
            return;
          }
          touch();
          json(context());
          return;
        }
        assert(!setupOnly && scope, '请先选择项目和迭代。');
        if (get && route === '/download') {
          checkScope(url.searchParams.get('scope'));
          const file = checkLatest(url.searchParams.get('key'));
          offer(res, file.file, file.name, 'application/xml');
          return;
        }
        if (get && route === '/report') {
          checkScope(url.searchParams.get('scope'));
          assert(lastReport && lastReport.key === url.searchParams.get('key'), '预览已经更新，请重新核对。');
          offer(res, lastReport.file, path.basename(lastReport.file), 'text/html; charset=utf-8');
          return;
        }
        if (!post) {
          fail(new Error('找不到此页面，请重新打开排期助手。'), 404);
          return;
        }
        if (route === '/input') {
          checkScope(req.headers['x-scope']);
          uploaded = null;
          invalidate();
          const name = setName(url.searchParams.get('name'));
          const bytes = await readUpload(req);
          bindFile(scope, bytes);
          ensureActive();
          const key = randomUUID(),
            digest = sha(bytes);
          const file = path.join(paths().data, 'incoming', digest + '.xml');
          if (fs.existsSync(file)) assert(sha(read(file, 'xml')) === digest, '临时副本异常，请重新选择文件。');
          else exclusive(file, bytes);
          uploaded = { key, file, name };
          touch();
          json({ key });
          return;
        }
        if (route === '/apply') {
          const value = await submit(req);
          touch();
          json(value);
          return;
        }
        const body = await readJsonBody(req);
        assert(body && !body.tooLarge, '请求过大或不完整，请减少本次选择。');
        checkScope(body.scope);
        if (route === '/export') {
          const current = latest(scope);
          assert((current?.key ?? null) === (body.replace ?? null), '已存在更新的排期，请先回到文件页核对。');
          invalidate();
          uploaded = null;
          const r = await exportProject(scope.execution.id, undefined, { check: ensureActive });
          const opened = body.open === true && desktop && !noOpen ? await openInProject(r.file) : false;
          touch();
          json({ ...context(), warnings: r.warnings, opened });
          return;
        }
        if (route === '/open') {
          const current = checkLatest(body.latest);
          assert(
            desktop && !noOpen && (await openInProject(current.file)),
            '无法启动 Project。请下载 XML，再从 Project 的“文件 → 打开”中选择它。'
          );
          json({ opened: true });
          return;
        }
        if (route === '/plan') {
          const r = await makePlan(body);
          touch();
          json(r);
          return;
        }
        fail(new Error('找不到此操作。'), 404);
      } catch (e) {
        fail(e);
      } finally {
        if (post) busy = false;
      }
    },
  });
  const url = server.url(secret) + '/';
  touch();
  try {
    if (noOpen || !(await openUrlInBrowser(url))) {
      if (format === 'json') console.log(JSON.stringify({ ok: true, event: 'ready', url }));
      else console.log('请在这台电脑的浏览器打开本次临时页面，不要转发地址。\n' + url);
    } else if (format !== 'json') console.log('已打开本机排期助手。请保留此窗口，完成后在网页上点“退出”。');
    const code = await finished;
    if (format === 'json') console.log(JSON.stringify({ ok: code === 0, command: mode, code }));
    else if (code === 1) console.error('本次页面已超时。请重新打开排期助手。');
    else
      console.log(
        setupOnly
          ? scope
            ? '项目和迭代已保存，可继续导出。'
            : '已取消选择，没有保存项目设置。'
          : '排期助手已关闭。'
      );
    return code;
  } finally {
    clearTimeout(timer);
    await server.close();
  }
}
