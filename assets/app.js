'use strict';
const $ = (s) => document.querySelector(s),
  app = $('#app'),
  dialog = $('#dialog'),
  working = $('#working');
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );
const ico = (name, size = 18, cls = '') =>
  `<svg aria-hidden="true" class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${window.Glyphs[name] || ''}</svg>`;
const brand = `<div class="brand"><img alt="" src="mark.svg"><strong>合序</strong><span>项目同步助手</span></div>`;
const btn = (act, label, icon = '', cls = 'soft', extra = '') =>
  `<button type="button" class="btn ${cls}" data-act="${act}" ${extra}>${icon ? ico(icon) : ''}${label}</button>`;
const ib = (act, title, icon, cls = '') =>
  btn(act, '', icon, 'icononly ' + cls, `aria-label="${title}" title="${title}"`);
const link = (url, txt, icon) => `<a class="btn text" href="${url}" download>${ico(icon, 16)}${txt}</a>`;
const readable = (v, empty = '未填写') => (v === null || v === undefined || v === '' ? empty : String(v));
const showDate = (d) =>
  d
    ? String(d)
        .replace(/^\d{4}-/, '')
        .replace('-', '/')
    : '未定';
const timeOf = (dt) =>
  dt
    ? new Date(dt).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '';
const statusNames = {
  doing: '进行中',
  closed: '已关闭',
  wait: '未开始',
  suspended: '已挂起',
  pause: '已暂停',
  cancel: '已取消',
  done: '已完成',
};
const titles = {
  name: '任务名称',
  finish: '计划完成',
  start: '计划开始',
  owner: '计划负责人',
  assignee: '当前处理人',
  status: '执行状态',
  consumed: '已耗工时',
  left: '剩余工时',
  progress: '执行进度',
  realStarted: '实际开始',
  finishedDate: '实际完成',
  estimate: '估算工时',
  split: '拆分',
};
const kinds = {
  create: ['新建', 'CirclePlus', 'blue'],
  push: ['写入禅道', 'ArrowUpRight', 'blue'],
  pull: ['更新计划', 'ArrowDownLeft', 'teal'],
  split: ['接收拆分', 'GitFork', 'teal'],
  issue: ['暂不处理', 'CircleAlert', 'amber'],
  conflict: ['有冲突', 'ArrowLeftRight', 'amber'],
  warning: ['提示', 'Info', 'amber'],
  same: ['已一致', 'Check', 'muted'],
  local: ['仅本地', 'Monitor', 'muted'],
  recover: ['恢复绑定', 'Link2', 'teal'],
  recovery: ['恢复绑定', 'Link2', 'teal'],
};
const phaseLabel = ['模拟团队更新', '模拟紧急补录', '模拟工时补报', '重新演示'];
let state = {},
  projects = [],
  screen = 'login',
  preview = null,
  result = null,
  choices = {},
  mapping = {},
  projectSearch = '',
  filter = 'all',
  search = '',
  page = 1,
  waiting = false,
  noticeTimer;
const actions = {},
  pageSize = 40;
const dateRange = (from, to) => `${esc(showDate(from))} – ${esc(showDate(to))}`;
function notify(message, bad = false) {
  const holder = $('#toasts');
  clearTimeout(noticeTimer);
  holder.innerHTML = `<div class="toast ${bad ? 'alert' : ''}">${ico(bad ? 'CircleAlert' : 'CircleCheck', 19)}<span>${esc(message)}</span></div>`;
  noticeTimer = setTimeout(
    () => {
      holder.textContent = '';
    },
    bad ? 7000 : 3200
  );
}
function panel(title, body, footer = '', cls = '') {
  if (dialog.open) dialog.close();
  dialog.className = cls;
  dialog.innerHTML = `<div class="modal-head"><h2 id="modal-title">${title}</h2>${ib('close', '关闭', 'X')}</div><div class="modal-content">${body}</div>${footer ? `<div class="modal-foot">${footer}</div>` : ''}`;
  dialog.showModal();
}
function hide() {
  if (dialog.open) dialog.close();
}
function trouble(e) {
  if (e.session && screen === 'login') state.session = e.session;
  if (e.login || e.expired) {
    hide();
    resetView();
    state = { session: e.session, rememberLogin: state.rememberLogin };
    screen = e.expired ? 'stopped' : 'login';
    render();
  }
  const msg = e.message || '连接中断，请重新检查。';
  if ($('#login-error') && !e.expired) {
    $('#login-error').textContent = msg;
    return;
  }
  panel(
    e.partial ? '已暂停，保留本次记录' : '需要处理',
    `<div class="callout caution">${ico('CircleAlert')}<div>${esc(msg)}</div></div>
    ${e.partial ? `<p>本次已新建 ${Number(e.partial.created) || 0} 项、更新 ${Number(e.partial.updated) || 0} 项。请保留原主计划，再次检查时先核对服务器记录。</p>` : ''}
    ${e.expired ? '<p>请重新打开合序后继续。若刚才正在提交，先核对上次结果。</p>' : ''}`,
    btn('close', '知道了') +
      (state.restoreId && !state.demo ? btn('restore', '恢复主计划', 'History', 'outline') : '') +
      (!e.expired ? btn('reload', '重新连接', 'RefreshCw', 'primary') : '')
  );
}
function resetView() {
  preview = result = null;
  choices = {};
  mapping = {};
  cachedRows = [];
  fixes = [];
  folded.clear();
  tableQuery = '';
  tablePage = 1;
  planError = '';
  filter = 'all';
  page = 1;
  search = projectSearch = '';
  view = 'gantt';
  projects = [];
}
function accept(data) {
  if (data.projects) projects = data.projects;
  state = { ...data, projects };
  mapping = { ...(data.mapping || {}) };
  if (data.demo && !data.active && !Object.keys(mapping).length) mapping = { 1: '21', 8: '22' };
}
async function api(url, body) {
  let response, data;
  try {
    response = await fetch(
      url,
      body === undefined
        ? { cache: 'no-store' }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, session: state.session }),
          }
    );
    data = await response.json();
  } catch {
    throw Object.assign(new Error('未能连接本机助手。请重新打开合序，如果正在提交，请核对任务后再继续。'), {
      expired: true,
    });
  }
  if (!data.ok) throw Object.assign(new Error(data.error || '请求未完成。'), data);
  return data;
}
async function busy(title, fn, { commit = false } = {}) {
  if (waiting) return;
  waiting = true;
  let started = false,
    inFlight = false,
    poll;
  const wait = setTimeout(() => {
    started = true;
    working.innerHTML = `<div class="loading"><div class="orbit"><img src="mark.svg" width="48" alt=""></div><h2 id="wait-title">${esc(title)}</h2><div id="ticker" aria-live="polite">${commit ? '请保留本页，助手会逐项核对结果。' : '请稍候'}</div><progress aria-label="处理进度"></progress></div>`;
    working.showModal();
    poll = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const { progress: p } = await api('progress');
        if (started && p) {
          $('#ticker').textContent = p.message || title;
          if (p.total > 0) {
            $('#working progress').max = p.total;
            $('#working progress').value = p.done || 0;
          }
        }
      } catch {
      } finally {
        inFlight = false;
      }
    }, 900);
  }, 250);
  try {
    return await fn();
  } finally {
    started = false;
    clearTimeout(wait);
    clearInterval(poll);
    if (working.open) working.close();
    waiting = false;
  }
}
working.addEventListener('cancel', (event) => event.preventDefault());
function jump(to) {
  hide();
  clearTimeout(noticeTimer);
  $('#toasts').textContent = '';
  screen = to;
  render();
  window.scrollTo(0, 0);
  app.querySelector('h1')?.focus({ preventScroll: true });
}
async function boot() {
  const data = await busy('正在连接', () => api('state'));
  resetView();
  accept(data);
  if (state.project) await workspace();
  else jump(!state.loggedIn ? 'login' : 'projects');
}

function login() {
  return `<div class="login"><section class="cover"><div>${brand}</div>
    <div class="cover-text"><h1 tabindex="-1">一份计划，双向同步。</h1><p>在 Project 编排计划，在禅道跟进执行。</p></div>
    <div class="cover-foot"><span>Microsoft Project</span><span class="threads"></span>${ico('ArrowLeftRight', 17)}<span class="threads"></span><span>禅道</span></div>
  </section>
  <div class="access">
    <div class="login-menu">${btn('help', '帮助', 'CircleHelp', 'text')}${btn('exit', '退出', 'Power', 'text')}</div>
    <div class="access-body"><div class="small-brand">${brand}</div>
    <h2>连接禅道</h2><p>使用你的工作账号登录</p>
    <form id="signin">
      <label>禅道站点<div class="input">${ico('Globe')}<input required name="server" placeholder="https://example.com/zentao" autocomplete="url" spellcheck="false" maxlength="1500"></div></label>
      <small id="insecure" hidden>HTTP 会明文传输登录信息，请优先使用 HTTPS。</small>
      <label>账号<div class="input">${ico('UserRound')}<input required name="account" autocomplete="username" placeholder="输入禅道账号" maxlength="180"></div></label>
      <label>密码<div class="input">${ico('LockKeyhole')}<input required name="password" type="password" autocomplete="current-password" placeholder="输入登录密码" maxlength="2048">${ib('reveal', '显示密码', 'Eye')}</div></label>
      ${state.rememberLogin ? `<label class="checkline"><input name="remember" type="checkbox">在此电脑记住登录</label>` : ''}
      <div class="form-error" id="login-error" role="alert"></div>
      <button type="submit" class="btn primary large">登录并继续 ${ico('ArrowRight')}</button>
    </form>
    <div class="or"><span>或</span></div>
    ${btn('demo', '体验离线演示', 'CirclePlay', 'outline large')}
    <div class="disclaimer">${ico('ShieldCheck', 15)}演示使用模拟数据，无需连接公司网络</div></div>
    <footer>${link('template', '下载标准模板', 'Download')}<span>合序 3.0</span></footer>
  </div></div>`;
}

function projectList() {
  const matches = projects.filter((p) =>
    (p.name + ' ' + p.id).toLowerCase().includes(projectSearch.trim().toLowerCase())
  );
  if (!matches.length)
    return empty(
      'FolderOpen',
      projects.length ? '没有匹配的项目' : '没有可访问的项目',
      projects.length ? '换个名称或编号试试。' : '请确认禅道账号权限，再刷新列表。'
    );
  return matches
    .map(
      (p) => `<button class="project-row" data-act="choose-project" data-id="${esc(p.id)}">
    <span class="file-icon sm">${ico('FolderKanban', 22)}</span><span class="grow"><strong>${esc(p.name || '未命名')}</strong>
    <small>#${esc(p.id)}${p.begin ? '　' + esc(p.begin) + ' – ' + esc(p.end || '未定') : ''}</small></span>
    <span class="pill ${p.status === 'doing' ? 'teal' : 'muted'}">${esc(statusNames[p.status] || p.status || '未标记')}</span>${ico('ChevronRight')}</button>`
    )
    .join('');
}
function empty(icon, title, msg) {
  return `<div class="empty"><span>${ico(icon, 28)}</span><b>${title}</b><p>${msg}</p></div>`;
}
function listProjects() {
  return `<div class="section narrow"><div class="heading"><div><h1 tabindex="-1">选择禅道项目</h1><p>使用该项目的执行接收主计划中的任务。</p></div>${btn('reload', '刷新', 'RotateCw', 'outline')}</div>
    <div class="card"><div class="finder"><div class="input">${ico('Search')}<input id="project-search" type="search" placeholder="搜索项目名称或编号" aria-label="搜索项目名称或编号" value="${esc(projectSearch)}"></div></div>
    <div id="project-list">${projectList()}</div></div></div>`;
}
const workRows = () =>
  screen === 'result' ? result.rows : screen === 'setup' ? cachedRows : preview?.rows || cachedRows;
const local = (r) => r.summary || r.milestone || r.type === '管理';
function groups(rows) {
  const roots = [];
  for (const r of rows) {
    if (r.level === 1 || !roots.length) roots.push({ row: r, tasks: [] });
    const parent = roots[roots.length - 1];
    if (!local(r) || r.id) parent.tasks.push(r);
  }
  return roots.filter((g) => g.tasks.length);
}
function execSelect(uid, value, label) {
  return `<select aria-label="${esc(label)}" data-map="${uid}" class="exec-select ${!value ? 'unmapped' : ''}"><option value="">选择执行</option>${state.executions.map((e) => `<option value="${e.id}" ${String(value) === String(e.id) ? 'selected' : ''}>${esc(e.name)} · #${e.id}${!['doing', 'wait'].includes(e.status) ? '（' + esc(statusNames[e.status] || e.status) + '）' : ''}</option>`).join('')}</select>`;
}
function ranges(rows) {
  const list = groups(rows);
  return `<div class="stage-body">
    ${state.executions.length > 1 && list.length > 1 ? `<div class="set-all"><span>统一设置</span>${execSelect('all', '', '为全部阶段选择执行')}</div>` : ''}
    ${list
      .map(
        ({
          row: r,
          tasks,
        }) => `<div class="stage"><div><strong>${esc(r.name)}</strong><small>${tasks.length} 项 · ${dateRange(r.start, r.finish)}</small></div>${ico('ArrowRight', 15)}
      ${execSelect(r.uid, mapping[r.uid], '为' + r.name + '选择执行')}</div>`
      )
      .join('')}
    ${list.length ? '' : empty('ListTodo', '暂无可发布的执行任务', '请在 Project 中添加任务后重新检查。')}</div>`;
}
function showStage() {
  const rows = workRows(),
    count = groups(rows).length;
  return `<div class="section"><div class="heading">
    <div><h1 tabindex="-1">确认阶段对应关系</h1><p>${suggested ? '已按唯一同名执行预填 ' + suggested + ' 个阶段，请核对日期和执行后继续。' : '选择每个阶段的禅道执行，下属任务自动沿用。'}</p></div>
    <div class="rowtools">${btn('setup', '返回', '', 'outline')}${btn('check-range', '检查改动', 'ScanSearch', 'primary')}</div></div>
    <div class="setup-grid"><div class="card"><div class="card-head"><h2>计划阶段</h2><span>${count} 个阶段</span></div>
      ${ranges(rows)}</div><div class="card"><div class="card-head"><h2>禅道执行</h2></div>${executionList()}</div></div></div>`;
}
function executionList() {
  return state.executions.length
    ? `<div class="executions">${state.executions.map((e) => `<div class="exec"><span class="dot ${e.status === 'doing' ? 'green' : ''}"></span><div class="grow"><b>${esc(e.name)}</b><small>${esc(e.begin || '未定')} – ${esc(e.end || '未定')}</small></div><span class="pill muted">${esc(statusNames[e.status] || e.status)}</span></div>`).join('')}</div>`
    : empty('Layers', '未找到可用执行', '请在禅道创建执行，或核对权限后刷新。');
}

function category(item) {
  return item.code && ['conflict', 'warning'].includes(item.kind)
    ? 'decision'
    : ['issue', 'warning'].includes(item.kind)
      ? 'other'
      : ['local', 'same'].includes(item.kind)
        ? 'keep'
        : ['create', 'push'].includes(item.kind)
          ? 'out'
          : 'in';
}
const styleOf = (item) =>
  item.kind === 'warning' && item.code
    ? ['待确认', 'CircleAlert', 'amber']
    : kinds[item.kind] || ['待核实', 'Info', 'muted'];
function labelFor(item) {
  const [name, icon, cls] = styleOf(item);
  return `<span class="pill ${cls}">${ico(icon, 14)}${name}</span>`;
}
const value = (field, x) =>
  `${esc(readable(x, '—'))}${x == null || x === '' ? '' : field === 'progress' ? '%' : ['consumed', 'estimate', 'left'].includes(field) ? ' h' : ''}`;

function showDetail(i) {
  const t = preview.items[i];
  const r = preview.rows.find((r) => (t.uid && t.uid === r.uid) || (t.id && t.id === r.id));
  const stage = state.executions.find((e) => String(e.id) === String(t.execution));
  const details = {
    禅道编号: t.id ? '#' + t.id : '',
    执行: stage?.name,
    业务类型: r?.type,
    计划负责人: r?.owner,
    计划开始: r?.start,
    计划完成: r?.finish,
    估算工时: r?.estimate ? r.estimate + ' 小时' : '',
    当前处理人: r?.assignee,
    父任务: t.parentId ? '#' + t.parentId : '',
  };
  const id = t.id || t.parentId;
  panel(
    '变更详情',
    `${labelFor(t)}<h3>${esc(t.name)}</h3>${t.kind === 'create' ? '' : '<p>' + esc(t.reason) + '</p>'}
    ${'project' in t ? `<div class="compare"><div>Project<b>${value(t.field, t.project)}</b></div><div>禅道<b>${value(t.field, t.zentao)}</b></div></div>` : ''}
    <dl>${Object.entries(details)
      .filter(([, v]) => v)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
      .join('')}</dl>
    ${r?.notes ? `<div class="annotation"><b>Project 备注</b><p>${esc(r.notes)}</p></div>` : ''}`,
    siteTask(id) + btn('close', '完成', '', 'primary')
  );
}
function siteTask(id) {
  return state.server && !state.demo && /^[1-9]\d*$/.test(id)
    ? `<a class="btn outline" href="${esc(state.server)}/task-view-${id}.html" target="_blank" rel="noopener noreferrer">${ico('ArrowUpRight')}禅道任务 #${id}</a>`
    : '';
}

function selectedRow(i) {
  const r = workRows()[i];
  const fields = {
    禅道任务: r.id && '#' + r.id,
    业务类型: r.summary ? '汇总任务' : r.milestone ? '里程碑' : r.type,
    计划负责人: r.owner,
    计划开始: r.start,
    计划完成: r.finish,
    估算小时: r.estimate || '',
    执行状态: r.status,
    当前处理人: r.assignee,
    '已耗 / 剩余': r.id ? `${r.consumed} / ${r.left} 小时` : '',
    执行进度: r.id ? r.progress + '%' : '',
    实际开始: r.realStarted,
    实际完成: r.finishedDate,
  };
  if (r.predecessors?.length) {
    const rows = workRows();
    fields['前置任务'] = r.predecessors
      .map((uid) => rows.find((t) => t.uid === uid)?.name)
      .filter(Boolean)
      .join('、');
  }
  panel(
    '任务详情',
    `<h3>${esc(r.name)}</h3><dl>${Object.entries(fields)
      .filter(([, v]) => v)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
      .join(
        ''
      )}</dl>${r.notes ? `<div class="annotation"><b>Project 备注</b><p>${esc(r.notes)}</p></div>` : ''}`,
    siteTask(r.id) + btn('close', '完成', '', 'primary')
  );
}

function showHelp() {
  const guide = state.demo
    ? [
        ['发布计划', '本次演示从两期项目主计划开始。检查范围后确认发布，观察任务编号回填。'],
        ['模拟团队更新', '选择模拟更新，看看禅道拆分的登录任务和团队填报的工时如何回到 Project。'],
        ['处理冲突', '两端调整了同一截止日期。选择保留哪一端，重新核对并同步。'],
        ['补录紧急工作', '在结果页继续模拟补录与实际工时回传，随时可以重新开始演示。'],
      ]
    : [
        [
          '从标准模板开始',
          '在 Microsoft Project 打开模板，另存为本项目的 .mpp。填任务名称、业务类型、计划负责人、计划起止与估算小时。负责人填禅道账号或可唯一识别的姓名。',
        ],
        [
          '组织计划',
          '通过缩进组织阶段。汇总行、里程碑和管理事项留在本地。多执行按顶层阶段设置一次。同步前保存并退出 Project。',
        ],
        [
          '发布与检查',
          '核对本次新建和更新，确认后自动备份并更新原文件。可跳过有冲突的任务，下次继续。不要复制或清空编号。',
        ],
        [
          '执行与变更',
          '新增工作和紧急补录都从这份主计划发起。工时、状态和实际日期在禅道填报。需拆分时在禅道原任务下创建子任务。暂停、取消或关闭保留编号。',
        ],
        [
          '恢复与交接',
          '中断后先重新检查。交接时导出记录，与最近一次成功同步的原文件一起交给接任人。接任人选择该 MPP 并导入记录，然后重新核对。原负责人应停止写入。',
        ],
      ];
  panel(
    '使用帮助',
    `<div class="guide">${guide.map(([h, p], i) => `<div><span>${i + 1}</span><section><b>${h}</b><p>${p}</p></section></div>`).join('')}</div>
   <details class="licenses"><summary>合序 3.0.0　·　开源许可</summary><div>
   ${[
     ['Manrope', 'Manrope-OFL'],
     ['Noto Sans SC', 'NotoSansSC-OFL'],
     ['Lucide', 'Lucide-LICENSE'],
     ['DProject', 'DProject'],
   ]
     .map(([title, url]) => `<a href="${url}.txt" rel="noopener" target="_blank">${title}</a>`)
     .join('')}</div></details>`,
    link('template', '标准模板', 'Download') +
      link('example', '示例计划', 'Download') +
      btn('close', '知道了', '', 'primary')
  );
}

function tools() {
  const option = (action, icon, text) => btn(action, text + ico('ChevronRight', 15), icon, 'text option');
  const online = !state.demo && state.project;
  panel(
    '更多操作',
    `<div class="options">
    ${online ? option('projects', 'FolderKanban', '切换项目') : ''}
    ${online && state.active ? option('export', 'FileOutput', '导出交接记录') : ''}
    ${online ? option('import', 'FileUp', '导入交接记录') : ''}
    ${online && state.restoreId ? option('restore', 'History', '恢复主计划') : ''}
    ${state.demo ? option('restart', 'RotateCcw', '重新演示') : option('demo', 'CirclePlay', '体验离线演示')}
    ${!state.demo ? option('logout', 'LogOut', '退出登录') : !state.demoOnly ? option('leave', 'LogOut', '退出演示') : ''}
    ${option('help', 'BookOpen', '使用帮助')}${option('exit', 'Power', '退出助手')}</div>`,
    '',
    'compact'
  );
}
function confirmSync() {
  const c = preview.counts;
  if (!preview.canApply || !preview.token) return;
  const stamp = state.demo
    ? '本次仅处理模拟数据。'
    : c.push + c.create
      ? '此次将写入以下正式项目和本机主计划，操作前将自动备份。'
      : '本次只更新本机主计划和同步记录，不写入禅道。';
  const targets = [...new Set(Object.values(preview.mapping))]
    .map((id) => state.executions.find((e) => e.id === String(id))?.name)
    .filter(Boolean);
  panel(
    preview.first ? '确认发布任务？' : '确认本次同步？',
    `<div class="callout">${ico(state.demo ? 'CirclePlay' : 'ShieldCheck')}<span>${stamp}</span></div>
   <dl><dt>禅道项目</dt><dd>${esc(state.project.name)} · #${esc(state.project.id)}</dd>
   ${!state.demo ? `<dt>站点及账号</dt><dd>${esc(state.server)} · ${esc(state.account)}</dd>` : ''}
   <dt>执行范围</dt><dd>${targets.map(esc).join('、') || '仅更新记录'}</dd><dt>主计划</dt><dd>${esc(state.filePath || state.fileName)}</dd>
   <dt>写入禅道</dt><dd>新建 ${c.create} 项，更新 ${c.push} 项</dd>
   <dt>更新计划</dt><dd>回传 ${c.pull} 项，接收 ${c.split} 条子任务${c.recover ? '，恢复 ' + c.recover + ' 项绑定' : ''}</dd></dl>
   ${c.issue ? `<div class="callout caution">${ico('CircleAlert')}本次保留 ${c.issue} 项待处理，不会删除任务。</div>` : ''}`,
    btn('close', '取消', '', 'outline') +
      btn(
        'commit',
        state.demo ? '确认模拟同步' : preview.first ? '发布到禅道' : '执行同步',
        'Check',
        'primary'
      )
  );
}
async function check(recheck = false) {
  hide();
  if (!recheck) {
    choices = {};
    fixes = [];
  }
  const oldMapping = mapping,
    oldChoices = choices;
  const data = await busy('正在核对两端数据', () => api('preview', { mapping, choices }));
  accept(data);
  preview = data.preview;
  result = null;
  cachedRows = preview.rows;
  planError = '';
  mapping = { ...oldMapping, ...preview.mapping };
  choices = oldChoices;
  filter = 'all';
  page = 1;
  search = '';
  if (
    !preview.pending &&
    state.executions.length > 1 &&
    groups(preview.rows).some((g) => !mapping[g.row.uid])
  ) {
    rangeFrom = 'setup';
    rangeSaved = { ...mapping };
    suggested = 0;
    for (const { row, tasks } of groups(preview.rows)) {
      if (mapping[row.uid] || tasks.some((t) => t.id)) continue;
      const matched = state.executions.filter(
        (e) =>
          e.name.trim() === row.name.trim() &&
          ['wait', 'doing'].includes(e.status) &&
          tasks.every(
            (r) =>
              r.start &&
              r.finish &&
              (!e.begin || r.start >= e.begin) &&
              (!e.end || e.end === '长期' || r.finish <= e.end)
          )
      );
      if (matched.length === 1) {
        mapping[row.uid] = matched[0].id;
        suggested++;
      }
    }
    return jump('ranges');
  }
  jump('review');
}
async function demo() {
  hide();
  const data = await busy('正在准备演示', () => api('demo', {}));
  resetView();
  accept(data);
  await workspace();
}
function report() {
  const data = result.rows
    .map(
      (r) =>
        `<tr class="${r.summary ? 'summary' : ''}"><td style="padding-left:${Math.min(r.level || 1, 6) * 14}px">${esc(r.name)}</td><td>${r.id ? '#' + esc(r.id) : '—'}</td><td>${esc(r.owner || '—')}</td><td>${esc(r.start)}</td><td>${esc(r.finish)}</td><td>${esc(r.status || (local(r) ? '仅本地' : '未发布'))}</td><td>${r.id ? esc(r.consumed) + ' / ' + esc(r.left) : '—'}</td></tr>`
    )
    .join('');
  const html = `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>合序 · 同步报告</title>
  <style>body{font:14px/1.65 Manrope,"Noto Sans SC","Microsoft YaHei",sans-serif;color:#11203b;background:#f4f8ff;margin:3vw}small{color:#1659ce;font-size:14px;font-weight:600}table{width:100%;border-collapse:collapse}h1{margin:8px 0 0;font-size:30px}h2{font-size:17px;margin-top:30px}th{background:#e7f0ff}th,td{text-align:left;padding:11px;border-bottom:1px solid #e4e9f2;overflow-wrap:anywhere}tr.summary td{font-weight:650;background:#effaf9}p{color:#526580}article{padding:36px;max-width:1160px;min-width:740px;margin:auto;background:linear-gradient(135deg,#e2f9fa,#e6efff 110%) top/100% 180px no-repeat white;box-shadow:0 10px 34px #1b4c8912;border-radius:22px}li{color:#935620}@media print{body{margin:0}article{min-width:0;padding:10px;box-shadow:none;font-size:11px}th,td{padding:6px}tr{break-inside:avoid}}</style>
  <article><small>合序　/　${state.demo ? '模拟数据 · ' : ''}同步报告</small><h1>${esc(state.project.name)}</h1><p>${esc(state.fileName)}　·　${esc(new Date(state.lastSync || Date.now()).toLocaleString('zh-CN'))}</p>
  <h2>本轮处理</h2><p>新建 ${result.created} 项，更新禅道 ${result.updated} 项，更新主计划 ${result.pulled} 项，接收子任务 ${result.added} 项，恢复绑定 ${result.recovered} 项。</p>
  ${result.issues?.length ? `<h2>仍需跟进</h2><ul>${result.issues.map((t) => `<li>${esc(t.name)}　${esc(t.reason)}</li>`).join('')}</ul>` : ''}
  <h2>主计划明细</h2><table><thead><tr><th>任务名称</th><th>禅道 ID</th><th>负责人</th><th>计划开始</th><th>计划完成</th><th>执行状态</th><th>已耗 / 剩余（小时）</th></tr></thead><tbody>${data}</tbody></table>
  <p>汇总行用于核对，统计工作量时只累计最末级执行任务。报告含任务信息，请仅在授权范围内使用。</p></article></html>`;
  download(
    new Blob([html], { type: 'text/html;charset=utf-8' }),
    (state.demo ? '模拟-' : '') + '项目同步报告-' + state.project.id + '.html'
  );
}
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function choose(route) {
  hide();
  const data = await busy('请在系统窗口选择文件', () => api(route, {}));
  if (!data.cancelled) {
    accept(data);
    preview = result = null;
    choices = {};
    await workspace();
  }
}
function swapProfile(action) {
  hide();
  return busy('正在切换', () => api(action, {})).then((data) => {
    resetView();
    accept(data);
    if (state.project) return workspace();
    jump(state.loggedIn ? 'projects' : 'login');
  });
}

function unassignedDecisions() {
  const assigned = new Set(
    preview.items.filter((it) => choices[it.code] && it.code?.startsWith('tx.link.')).map((it) => it.uid)
  );
  return preview.items.filter(
    (it) =>
      category(it) === 'decision' &&
      !choices[it.code] &&
      !(it.code?.startsWith('tx.link.') && assigned.has(it.uid))
  );
}

Object.assign(actions, {
  close: hide,
  help: showHelp,
  more: tools,
  demo,
  report,
  async projects() {
    hide();
    const data = await busy('正在读取项目', () => api('state'));
    accept(data);
    projectSearch = '';
    jump('projects');
  },
  async reload() {
    hide();
    await boot();
  },
  async 'choose-project'(b) {
    const data = await busy('正在读取项目执行', () => api('select', { projectId: b.dataset.id }));
    const visible = projects;
    resetView();
    accept({ ...data, projects: visible });
    await workspace();
  },
  file: () => choose('file'),
  import: () => choose('import'),
  'forget-import': async () => {
    accept(await api('forget-import', {}));
    jump('setup');
  },
  async open() {
    hide();
    await api('open', {});
    notify('已请求打开主计划，编辑后请保存并退出 Project。');
  },
  check: () => check(),
  'check-range'() {
    const missing = groups(preview.rows).find((g) => !mapping[g.row.uid]);
    if (missing) {
      $(`[data-map="${missing.row.uid}"]`)?.focus();
      notify('请为这个阶段选择执行。', true);
      return;
    }
    return check();
  },

  confirm: confirmSync,
  async commit() {
    if (!preview?.canApply) return;
    hide();
    const token = preview.token;
    preview.canApply = false;
    try {
      const data = await busy('正在同步', () => api('commit', { confirm: true, token }), { commit: true });
      accept(data);
      result = data.result;
      preview = null;
      choices = {};
      cachedRows = result.rows;
      tablePage = 1;
      tableQuery = '';
      view = 'list';
      folded.clear();
      jump('result');
    } catch (error) {
      if (screen === 'review') render();
      throw error;
    }
  },
  async advance() {
    if (state.phase >= 3) return actions.restart();
    const data = await busy('正在模拟两端变更', () => api('advance', {}));
    accept(data);
    result = null;
    jump('setup');
    await check();
  },
  restart: () =>
    panel(
      '重新开始演示？',
      '<p>将使用一份全新的模拟计划，当前演示进度不会继续保留。</p>',
      btn('close', '取消', '', 'outline') + btn('demo', '重新演示', 'RotateCcw', 'primary')
    ),
  leave: () => swapProfile('leave'),
  logout: () => swapProfile('logout'),

  row: (b) => selectedRow(+b.dataset.index),

  async export() {
    hide();
    const result = await busy('正在核实交接记录', async () => {
      const r = await fetch('handoff?session=' + encodeURIComponent(state.session));
      if (!r.ok) {
        const data = await r.json();
        throw Object.assign(new Error(data.error), data);
      }
      return r.blob();
    });
    download(result, '合序交接记录-' + state.project.id + '.json');
    panel(
      '交接记录已生成',
      '<p>请将下载的记录与本次同步后的 MPP 原文件一同交给授权接任人。记录不含密码或登录凭据，含内部任务数据，请妥善保存。交接后请停止使用本机旧计划。</p>',
      btn('close', '知道了', '', 'primary')
    );
  },
  restore() {
    panel(
      '恢复这份主计划？',
      `<p>将先备份当前文件，再将 ${esc(state.fileName)} 恢复到${state.restoreKind === 'verified' ? '已经核实但未完成切换时' : state.pending ? '本轮写入前' : '上次同步成功时'}的内容。之后的本地修改不会保留在恢复后的文件中。此操作不撤销禅道记录。</p>`,
      btn('close', '取消', '', 'outline') + btn('restore-confirm', '备份并恢复', 'History', 'primary')
    );
  },
  async 'restore-confirm'() {
    hide();
    const data = await busy('正在恢复主计划', () =>
      api('restore', { restoreId: state.restoreId, confirm: true })
    );
    accept(data);
    preview = result = null;
    await workspace();
    notify('已恢复，请重新检查改动。');
  },
  exit: () =>
    panel(
      '退出本机助手？',
      '<p>尚未确认的改动不会提交。已保存的同步记录将保留。</p>',
      btn('close', '取消', '', 'outline') + btn('end', '退出助手', 'Power', 'primary')
    ),
  async end() {
    await api('exit', {});
    state = {};
    resetView();
    jump('stopped');
  },
  reveal(b) {
    const input = $('[name="password"]'),
      show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    b.innerHTML = ico(show ? 'EyeOff' : 'Eye');
    b.title = show ? '隐藏密码' : '显示密码';
    b.setAttribute('aria-label', b.title);
  },
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || waiting || b.disabled) return;
  e.preventDefault();
  if (b.closest('.rail')) $('.shell')?.classList.remove('side-open');
  try {
    await actions[b.dataset.act]?.(b);
  } catch (error) {
    trouble(error);
  }
});
document.addEventListener('input', (e) => {
  const input = e.target;
  if (input.name === 'server') $('#insecure').hidden = !/^http:\/\//i.test(input.value);
  if (input.id === 'project-search') {
    projectSearch = input.value;
    $('#project-list').innerHTML = projectList();
  }
  if (input.id === 'task-search') {
    tableQuery = input.value;
    tablePage = 1;
    refreshChart();
  }
  if (input.id === 'search') {
    search = input.value;
    page = 1;
    $('#entries').innerHTML = filteredList();
  }
});
document.addEventListener('change', (e) => {
  const select = e.target,
    map = select.dataset.map;
  if (map) {
    if (map === 'all') {
      if (select.value) for (const g of groups(preview.rows)) mapping[g.row.uid] = select.value;
    } else if (select.value) mapping[map] = select.value;
    else delete mapping[map];
    render();
    $(`[data-map="${map}"]`)?.focus({ preventScroll: true });
  }
});
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.id !== 'signin' || waiting) return;
  const form = e.target,
    data = new FormData(form);
  $('#login-error').textContent = '';
  const b = form.querySelector('[type="submit"]');
  b.disabled = true;
  try {
    const info = await busy('正在验证登录', () =>
      api('login', {
        server: data.get('server').trim(),
        account: data.get('account').trim(),
        password: data.get('password'),
        remember: data.get('remember') === 'on',
      })
    );
    resetView();
    accept(info);
    if (info.project) await workspace();
    else jump('projects');
  } catch (error) {
    trouble(error);
  } finally {
    b.disabled = false;
  }
});

let cachedRows = [],
  rangeFrom = 'setup',
  rangeSaved = {},
  folded = new Set(),
  tableQuery = '',
  view = 'gantt',
  planError = '',
  activeIndex = -1,
  proposal = '',
  collapsed = false;
let fixes = [],
  tablePage = 1,
  suggested = 0;
const dayNumber = (d) => (d ? Date.parse(d + 'T00:00:00Z') / 86400000 : NaN);
const formatDay = (d) =>
  /^\d{4}-\d\d-\d\d$/.test(d) ? Number(d.slice(5, 7)) + '月' + Number(d.slice(-2)) + '日' : readable(d, '—');
const calendarText = (v, title = '') => `<span title="${esc(title || v)}">${esc(formatDay(v))}</span>`;
const avatar = (text) => {
  const n = String(text || '').trim();
  return !n
    ? '<span class="ghost">—</span>'
    : `<span class="person"><i class="face" style="--h:${(n.codePointAt(0) * 59 + 200) % 360}">${esc(Array.from(n)[0]?.toUpperCase())}</i>${esc(n)}</span>`;
};
const ownerName = (owner) => (state.demo ? { lin: '林远', chen: '陈意', xu: '许嘉' }[owner] || owner : owner);
function crystal(color = 'blue', badge = '') {
  return `<span aria-hidden="true" class="crystal ${color}"><i></i><i></i><i></i>${badge ? `<span>${ico(badge, 22)}</span>` : ''}</span>`;
}
const paper = `<span class="paper" aria-hidden="true"><i></i><i></i><i><b></b><b></b><b></b></i></span>`;
function threads() {
  const paths = Array.from({ length: 24 }, (_, i) => {
    const n = i - 11.5;
    return `<path d="M-5 ${53 + n * 2.05} C94 ${15 + n * 2},112 ${86 - n * 1.2},203 ${60 - n * 0.42} S332 ${29 + n * 2.35},384 ${52 + n * 0.45} S473 ${83 - n * 2.6},551 ${56 - n * 0.4} S617 ${30 + n * 2},706 ${49 + n * 1.7}" opacity="${(0.38 + 0.46 * (i / 24)).toFixed(2)}"/>`;
  }).join('');
  return `<div class="link-art" aria-hidden="true"><svg viewBox="0 0 700 110" preserveAspectRatio="none">
    <defs><linearGradient id="silk"><stop stop-color="#5fead6" stop-opacity="0"/><stop offset=".18" stop-color="#26d5b6"/>
    <stop offset=".32" stop-color="#2d9af9"/><stop offset=".52" stop-color="#26cee3"/><stop offset=".69" stop-color="#5967fb"/><stop offset=".87" stop-color="#53a1fd"/><stop offset="1" stop-color="#8da8fb" stop-opacity="0"/></linearGradient></defs>
    <g stroke="url(#silk)" stroke-width=".85" fill="none">${paths}</g></svg>
    <span>${ico('ArrowRightLeft', 33)}</span></div>`;
}
function nav() {
  const active = screen === 'ranges' ? 'setup' : screen;
  const item = (id, title, icon, where) => {
    return `<button type="button" class="navitem ${active === where ? 'current' : ''}" data-act="${id}" title="${title}" aria-label="${title}" ${active === where ? 'aria-current="page"' : ''}>${ico(icon, 20)}<span>${title}</span></button>`;
  };
  return `<div class="veil" data-act="sidebar"></div><aside class="rail">
    ${brand}<nav aria-label="工作区">
    ${item('home', '工作台', 'House', 'setup')}${item('nav-review', '同步核对', 'CircleCheck', 'review')}${item('receipt', '同步结果', 'ClipboardCheck', 'result')}
    <hr>${item('templates', '计划模板', 'FileStack')}${item('transfer', '交接与恢复', 'History')}</nav>
    <div class="bottom-rail">${item('help', '帮助中心', 'CircleHelp')}
    <button class="profile" data-act="more" title="账号与更多操作">${avatar(state.account)}${ico('ChevronDown', 15)}</button></div>
  </aside>`;
}
function topbar() {
  const crumb = {
    setup: '工作台',
    ranges: '阶段对应',
    projects: '项目',
    result: '同步结果',
    review: '同步核对',
  }[screen];
  return `<div class="appbar">${ib('sidebar', '切换侧栏', 'PanelLeft')}<span>${crumb}</span>
    ${state.project && screen !== 'projects' ? `<span class="slash">/</span><strong title="${esc(state.project.name)}">${esc(state.project.name)}</strong>` : ''}
    <div class="tools">${state.demo ? `<span class="demo-ind">${ico('CirclePlay', 16)}离线演示</span>${btn(state.demoOnly ? 'restart' : 'leave', state.demoOnly ? '重新开始' : '退出演示', '', 'text small exitdemo')}` : `<span class="connected"><span class="dot green"></span>已连接</span>`}
    ${ib('more', '更多操作', 'Ellipsis')}</div></div>`;
}
function render() {
  const stopped = `<div class="splash"><img src="mark.svg" width="55" alt="合序"><h2>本次会话已结束</h2><p>可以关闭此页。下次双击合序继续。</p></div>`;
  if (screen === 'login' || screen === 'stopped') {
    app.innerHTML = screen === 'login' ? login() : stopped;
    return;
  }
  const content = { projects: listProjects, setup, ranges: showStage, review, result: outcome }[screen]();
  app.innerHTML = `<div class="shell ${collapsed ? 'mini-rail' : ''}">${nav()}<div class="workspace">${topbar()}${content}</div></div>`;
}
function stageName() {
  return state.executions.length === 1 ? state.executions[0].name : state.executions.length + ' 个执行';
}
function newWorkspace() {
  return `<div class="onboard"><div class="card-head"><h2>从 Project 开始</h2>${link('template', '下载标准模板', 'Download')}</div>
    <div class="guide">
    ${[
      ['准备一份主计划', '将模板另存为 .mpp，填入任务、业务类型、负责人、排期与估算小时。'],
      ['选择保存好的文件', '先保存并退出桌面版 Project。助手将检查主计划的任务层级与适用范围。'],
      ['核对后再发布', '确认写入范围后，下发到禅道并自动回填任务编号。'],
    ]
      .map(
        ([title, note], i) =>
          `<div><span>${i + 1}</span><section><b>${title}</b><p>${note}</p></section></div>`
      )
      .join('')}
    </div></div>`;
}
function inspectLabel() {
  if (state.pending) return '检查中断记录';
  return state.active ? '检查改动' : '检查发布范围';
}
function setup() {
  const ready = state.available && state.executions.length && (state.desktop || state.demo);
  const caption = state.pending
    ? '上次同步中断，请先核对已生效的内容。'
    : state.transfer
      ? '需要本机主计划和配套交接记录。'
      : state.lastSync
        ? '上次同步　' + timeOf(state.lastSync)
        : state.available
          ? '首次发布 · 核对前不会写入禅道'
          : '选择已保存并关闭的 Project 主计划';
  return `<div class="section dashboard"><div class="heading"><div>
    <h1 tabindex="-1">${state.demo ? esc(state.project.name) : `<button class="project-switch" data-act="projects" title="切换项目">${esc(state.project.name)}${ico('ChevronDown', 22)}</button>`}</h1>
    <p>${esc(caption)}</p></div>
    <div class="rowtools">
     ${!state.demo && state.available ? btn('open', '打开计划', 'ArrowUpRight', 'outline') : ''}
     ${state.available ? btn('check', inspectLabel(), 'RefreshCw', 'primary large', ready ? '' : 'disabled') : btn('file', '选择主计划', 'FolderOpen', 'primary large')}
    </div></div>
    ${!state.demo && !state.desktop ? `<div class="callout caution">${ico('Monitor')}<div>未检测到桌面版 Microsoft Project。请使用已安装 Project 的 Windows 电脑，或先${btn('demo', '体验演示', '', 'text small')}。</div></div>` : ''}
    ${state.handoff ? `<div class="callout">${ico('Check')}已选择交接记录 ${btn('forget-import', '取消导入', '', 'text small')}</div>` : ''}
    ${!state.executions.length ? `<div class="callout caution">没有可访问的执行，请在禅道建立执行或核对权限。${btn('reload', '刷新', 'RotateCw', 'text')}</div>` : ''}
    <div class="bridge"><button class="side from" data-act="${state.demo ? 'file-info' : 'file'}" title="${esc(state.filePath || '查看主计划')}">${paper}<span><b>Project 主计划</b>
       <small>${ico('FileText', 16)}<span>${esc(state.fileName || '选择本机 .mpp 文件')}</span></small></span></button>
      ${threads()}<button class="side to" data-act="scope-info" title="查看项目与执行">${crystal()}<span><b>禅道项目</b><small>${ico('Layers', 16)}<span>${esc(state.project.name)}</span></small></span></button>
    </div>
    ${planError ? `<div class="callout caution">${ico('CircleAlert')}<span>${esc(planError)}</span>${btn('inspect', '重新读取', 'RotateCw', 'text small')}</div>` : ''}
    ${state.available ? `<div class="plan-overview">${planTools()}<div id="timeline">${drawPlan()}</div></div>` : newWorkspace()}
  </div>`;
}

function planTools(title = '计划概览') {
  return `<div class="plan-head"><h2>${title}</h2><div class="rowtools">
  <div class="segments"><button data-act="view" data-view="gantt" aria-pressed="${view === 'gantt'}">甘特图</button><button data-act="view" data-view="list" aria-pressed="${view === 'list'}">列表</button></div>
  <div class="input mini">${ico('Search', 16)}<input id="task-search" type="search" value="${esc(tableQuery)}" placeholder="搜索任务" aria-label="搜索计划任务"></div>
  ${screen === 'setup' && state.executions.length > 1 ? ib('ranges', '阶段对应', 'Settings2') : ''}
  </div></div>`;
}
function planRows() {
  return screen === 'result' ? result?.rows || [] : cachedRows;
}
function timeGrid(rows) {
  const days = rows.flatMap((r) => [dayNumber(r.start), dayNumber(r.finish)]).filter(Number.isFinite);
  if (!days.length) return { title: '未排期', min: 1, span: 1, labels: [], stripes: [], unit: '—' };
  const base = Math.min(...days),
    last = Math.max(...days);
  const resolution = last - base < 38 ? 'days' : last - base < 110 ? 'weeks' : 'months';
  const date = (n) => new Date(n * 86400000);
  const fmt = (n) => date(n).getUTCMonth() + 1 + '/' + date(n).getUTCDate();
  const min = base - ((date(base).getUTCDay() + 6) % 7);
  const span = Math.max(7, Math.ceil((last - min + 1) / 7) * 7);
  const label = date(min).getUTCFullYear() + ' 年 ' + (date(min).getUTCMonth() + 1) + ' 月';
  const end = date(min + span - 1).getUTCMonth() + 1 + ' 月';
  const title =
    label +
    (date(min).getUTCFullYear() !== date(min + span - 1).getUTCFullYear()
      ? ' – ' + date(min + span - 1).getUTCFullYear() + ' 年 ' + end
      : date(min).getUTCMonth() !== date(min + span - 1).getUTCMonth()
        ? ' – ' + end
        : '');
  const count = resolution === 'months' ? 6 : span / 7;
  const labels = Array.from({ length: count }, (_, i) => {
    const first = min + Math.floor((i * span) / count),
      end = min + Math.floor(((i + 1) * span) / count) - 1;
    return resolution === 'days' ? fmt(first) + ' – ' + fmt(end) : fmt(first);
  });
  const stripes =
    resolution === 'days' ? Array.from({ length: span }, (_, i) => date(i + min).getUTCDate()) : [];
  return { min, span, labels, stripes, title, unit: 100 / (stripes.length || count) + '%' };
}
function dependencyPaths(records, range) {
  const at = new Map(records.map(({ row }, i) => [row.uid, { i, row }]));
  const h = 44;
  const edges = [];
  for (const [uid, { row: r, i }] of at) {
    for (const p of r.predecessors || []) {
      if (!at.has(p) || p === uid) continue;
      const { row: parent, i: j } = at.get(p);
      const a = dayNumber(parent.finish),
        b = dayNumber(r.start);
      if (!Number.isFinite(a + b) || b <= a || j >= i) continue;
      const from = ((a - range.min + 1) / range.span) * 1000,
        to = ((b - range.min + (r.milestone ? 0.5 : 0)) / range.span) * 1000;
      const y = h * j + 22,
        ey = h * i + 14;
      const bend = Math.min(7, Math.max(0, (to - from) / 2));
      edges.push(
        `<path d="M${from - 3} ${y} H${to - bend} Q${to} ${y} ${to} ${y + bend} V${ey - 2}"/><path d="M${to - 7} ${ey - 5} l7 4 l7 -4"/>`
      );
    }
  }
  return edges.length
    ? `<svg class="deps" viewBox="0 0 1000 ${records.length * h}" preserveAspectRatio="none" fill="none" stroke="#7588a5" stroke-width="1.1">${edges.join('')}</svg>`
    : '';
}
function drawPlan() {
  const rows = planRows();
  if (!rows.length)
    return empty(
      'FileSpreadsheet',
      planError ? '暂时无法预览' : '计划里还没有任务',
      '在 Project 编制任务，保存并退出后重新检查。'
    );
  const term = tableQuery.trim().toLowerCase();
  const items = [];
  let hideBelow = Infinity,
    rootIndex = -1;
  for (const [index, row] of rows.entries()) {
    if (row.level === 1) rootIndex++;
    if (row.level <= hideBelow) hideBelow = Infinity;
    if (!term && row.level > hideBelow) continue;
    if (
      term &&
      ![row.name, row.id, row.type, row.owner, ownerName(row.owner), row.status]
        .join(' ')
        .toLowerCase()
        .includes(term)
    )
      continue;
    items.push({ row, index, rootIndex });
    if (folded.has(row.uid)) hideBelow = row.level;
  }
  if (!items.length) return empty('Search', '没有匹配的任务', '可搜索名称、禅道编号或计划负责人。');
  const pageLimit = 100,
    pages = Math.ceil(items.length / pageLimit);
  tablePage = Math.max(1, Math.min(tablePage, pages));
  const records = items.slice((tablePage - 1) * pageLimit, tablePage * pageLimit);
  const grid = timeGrid(rows),
    gantt = view === 'gantt';
  const labels = (t) => t.map((x) => `<span>${x}</span>`).join('');
  const last = gantt
    ? `<div class="axis"><b>${esc(grid.title)}</b><div>${labels(grid.labels)}</div>${grid.stripes.length ? `<div>${labels(grid.stripes)}</div>` : ''}</div>`
    : '<span>业务类型</span><span>禅道编号</span><span>执行状态</span><span>执行进度</span>';
  return `<div class="table-viewport"><div class="planner ${view}" style="--tick:${grid.unit || '100%'}" role="table" aria-label="主计划">
  <div class="planrow tablehead" role="row"><span>任务名称</span><span>负责人</span><span>计划周期</span><span>估算</span>${last}</div>
  <div class="lines">
  ${records
    .map(({ row: r, index, rootIndex }) => {
      const a = dayNumber(r.start),
        b = dayNumber(r.finish),
        left = ((a - grid.min) / grid.span) * 100,
        w = ((b + 1 - a) / grid.span) * 100,
        valid = Number.isFinite(left + w) && w > 0;
      const shape = valid
        ? `<i class="taskbar ${r.milestone ? 'diamond' : ''}" style="left:${r.milestone ? left + w * 0.5 : left}%;width:${w}%" title="${esc(r.start)} 至 ${esc(r.finish)}"></i>`
        : '';
      const name = `<span class="tree" style="--level:${Math.min(r.level - 1, 6)}">
      <span class="seq">${index + 1}</span>
      ${r.summary ? `<button data-act="fold" data-uid="${r.uid}" aria-label="${folded.has(r.uid) ? '展开' : '折叠'}${esc(r.name)}" aria-expanded="${!folded.has(r.uid)}">${ico(folded.has(r.uid) ? 'ChevronRight' : 'ChevronDown', 16)}</button>` : `<span class="indent"></span>`}
      ${ico(r.summary ? 'FolderClosed' : r.milestone ? 'Milestone' : 'SquareCheck', r.summary ? 17 : 15)}
      <b title="${esc(r.name)}">${esc(r.name)}</b></span>`;
      const list = `<span>${esc(r.summary ? (r.id ? '父任务' : '阶段汇总') : r.milestone ? '里程碑' : r.type)}</span><span>${r.id ? '#' + esc(r.id) : '—'}</span>
      <span class="state-text ${r.status === '进行中' ? 'running' : ['已完成', '已关闭'].includes(r.status) ? 'finished' : ['已暂停', '已取消'].includes(r.status) ? 'held' : ''}">${esc(r.status || (local(r) ? '仅本地' : '待发布'))}</span><span>${r.id ? `<progress aria-label="执行进度" max="100" value="${+r.progress}"></progress>${+r.progress}%` : '—'}</span>`;
      return `<div role="row" tabindex="0" class="planrow ${r.summary ? 'parent' : ''} ${rootIndex % 2 ? 'aqua' : 'sea'}" data-act="row" data-index="${index}">
      ${name}<span>${avatar(ownerName(r.owner))}</span><span class="duration" title="${esc(r.start)} 至 ${esc(r.finish)}">${r.start === r.finish ? esc(showDate(r.start)) : dateRange(r.start, r.finish)}</span>
      <span>${r.estimate ? esc(r.estimate) + ' h' : '—'}</span>
      ${gantt ? `<span class="lane">${shape}</span>` : list}</div>`;
    })
    .join('')}${gantt ? dependencyPaths(records, grid) : ''}</div></div></div>
  ${pages > 1 ? `<div class="paging">${ib('prev-task', '上一页', 'ChevronLeft')} ${tablePage} / ${pages} ${ib('next-task', '下一页', 'ChevronRight')}</div>` : ''}`;
}

function grouped() {
  const map = new Map();
  for (const [i, it] of preview.items.entries()) {
    const cat = category(it);
    const key = it.code || cat + '-' + (it.id ? 'id.' + it.id : it.uid || 'i.' + i);
    if (!map.has(key)) map.set(key, { items: [], i, cat });
    map.get(key).items.push(it);
  }
  const sort = ['decision', 'other', 'out', 'in', 'keep'];
  return [...map.values()].sort((a, b) => sort.indexOf(a.cat) - sort.indexOf(b.cat));
}
function tabs() {
  const list = grouped();
  return [
    ['all', '全部变更'],
    ['decision', '待确认'],
    ['out', '写入禅道'],
    ['in', '更新计划'],
    ['other', '提示'],
    ['keep', '其余任务'],
  ]
    .map(([key, title]) => {
      const count = list.filter((t) => (key === 'all' ? t.cat !== 'keep' : t.cat === key)).length;
      if (!count && key !== 'all') return '';
      return `<button type="button" data-act="filter" data-tab="${key}" aria-pressed="${filter === key}">${key === 'decision' && preview.counts.conflict === count ? '仅看冲突' : title} <span>${count}</span></button>`;
    })
    .join('');
}
function shortVal(field, x) {
  if (['start', 'finish'].includes(field)) return calendarText(x);
  return value(field, x);
}
function compareVal(item, v) {
  if (
    ['start', 'finish'].includes(item.field) &&
    new Set([item.project, item.zentao, item.base].filter(Boolean).map((t) => String(t).slice(0, 4))).size > 1
  )
    return esc(v);
  return shortVal(item.field, v);
}
function comparison(group, rowMap) {
  const { items, i, cat } = group,
    t = items.find((a) => a.field === 'progress') || items[0];
  const main = items[0],
    row = rowMap.get(t.uid);
  let content = esc(titles[t.field] || t.field || ''),
    a = compareVal(t, t.project),
    b = compareVal(t, t.zentao),
    arrow = t.kind === 'conflict' ? 'ArrowLeftRight' : cat === 'out' ? 'ArrowRight' : 'ArrowLeft';
  const copyLabel = cat === 'decision' ? (t.kind === 'conflict' ? '处理冲突' : '核对风险') : '';
  if (t.kind === 'create') {
    content = '新增任务';
    a = esc(ownerName(row?.owner)) + ' · ' + esc(row?.estimate) + ' h';
    b = esc(state.executions.find((e) => e.id === String(t.execution))?.name || '待发布');
  }
  if (t.kind === 'split') {
    content = '新增子任务';
    a = '父任务 #' + esc(t.parentId);
    b = esc(t.name);
  }
  const action = cat === 'decision' ? 'decide' : 'detail';
  const displayFields =
    cat !== 'other' &&
    cat !== 'keep' &&
    ['create', 'push', 'split', 'pull', 'conflict'].includes(t.kind) &&
    (t.field || ['create', 'split'].includes(t.kind));
  const name = t.kind === 'push' && t.field === 'name' ? t.zentao : main.name;
  const multiple = items.length > 1 ? `<small>等 ${items.length} 处</small>` : '';
  const isUpdate = displayFields && ['pull', 'push'].includes(t.kind);
  if (isUpdate) {
    const adopted = t.kind === 'push' ? a : b;
    const revised = (v) => `<span class="old">${v}</span>`,
      kept = (v) => `<span class="new">${v}</span>`;
    if (t.kind === 'push') {
      a = kept(adopted);
      b = revised(b);
    } else {
      b = kept(adopted);
      a = revised(a);
    }
  }
  return `<button class="diffrow ${cat}" data-act="${action}" data-index="${i}" title="${esc(main.reason)}">
   <span class="diffname">${ico('ChevronRight', 15)}${ico(cat === 'decision' ? 'GitFork' : styleOf(t)[1], 18)}<b title="${esc(name)}">${esc(name)}</b>${main.id ? `<small>#${esc(main.id)}</small>` : ''}</span>
   ${displayFields ? `<span class="label">${content}${multiple}</span><span class="lhs">${a}</span><span class="dir">${ico(arrow, 19)}</span><span class="rhs">${b}</span>` : `<span class="desc">${esc(t.reason)}</span>`}
   <span class="act">${copyLabel ? `<span class="pill amber">${copyLabel}</span>` : labelFor(t)}</span></button>`;
}
function filteredList() {
  const term = search.trim().toLowerCase();
  const list = grouped().filter(({ items, cat }) => {
    if (filter === 'all' ? cat === 'keep' : cat !== filter) return false;
    return (
      !term ||
      items.some((item) =>
        [item.name, item.id, item.reason, item.field, item.project, item.zentao, titles[item.field]]
          .join(' ')
          .toLowerCase()
          .includes(term)
      )
    );
  });
  const max = Math.max(1, Math.ceil(list.length / pageSize));
  page = Math.min(max, Math.max(page, 1));
  if (!list.length) {
    const clean = !term && filter === 'all' && !preview.canApply && !preview.blocked;
    return empty(
      clean ? 'CheckCheck' : 'ListFilter',
      clean
        ? '已是最新状态'
        : !term && preview.canApply && filter === 'all'
          ? '仅更新核对记录'
          : '未找到对应任务',
      clean
        ? '没有需要发布或回传的改动。'
        : !term && preview.canApply && filter === 'all'
          ? '两端已一致，确认后更新上次记录。'
          : '请更换筛选条件或搜索内容。'
    );
  }
  const rowMap = new Map(preview.rows.map((r) => [r.uid, r]));
  return `<div class="difftable"><div class="diffrow diffhead"><span>任务名称</span><span>同步内容</span><span>Project</span><span></span><span>禅道</span><span>处理方式</span></div>
  ${list
    .slice((page - 1) * pageSize, page * pageSize)
    .map((g) => comparison(g, rowMap))
    .join('')}</div>
  ${max > 1 ? `<div class="paging">${ib('prev', '上一页', 'ChevronLeft')} ${page} / ${max} ${ib('next', '下一页', 'ChevronRight')}</div>` : ''}`;
}
function review() {
  const c = preview.counts,
    n = unassignedDecisions().length;
  const targets = new Set(Object.values(preview.mapping)).size;
  const localOnly =
    !c.create &&
    !c.push &&
    !c.issue &&
    !c.warning &&
    !c.recover &&
    !preview.pending &&
    !preview.first &&
    !state.handoff;
  const main = n
    ? btn(
        'decide-first',
        (c.conflict === n ? '处理冲突' : '核对风险') + ' (' + n + ') ' + ico('ArrowRight'),
        '',
        'primary large'
      )
    : preview.canApply
      ? localOnly
        ? btn('commit', '确认更新主计划', 'Check', 'primary large')
        : btn('confirm', preview.first ? '核对发布范围' : '核对同步范围', 'ArrowRight', 'primary large')
      : btn('check', '重新检查', 'RefreshCw', 'outline large');
  const stats = [
    ['blue', 'ArrowUp', '写入禅道', c.create + c.push, 'out'],
    ['mint', 'ArrowDown', '更新 Project', c.pull + c.split + c.recover, 'in'],
    ['gold', 'GitFork', '需要确认', n, 'decision'],
  ];
  const note =
    preview.blocked && !n
      ? '请先修正计划中的异常，再重新核对。'
      : c.issue
        ? `${c.issue} 项暂不处理，保留原始记录。`
        : preview.pending
          ? '正在核实上次中断的提交，未确认的任务不会自动重发。'
          : !preview.canApply && !n
            ? '本次只进行了检查，未写入主计划或禅道。'
            : c.push + c.pull
              ? '粗体为本次采用的值。确认后自动备份主计划，逐项核实结果。'
              : '确认后自动备份主计划，逐项核实写入结果。';
  return `<div class="section review">
    <div class="heading"><div><h1 tabindex="-1">同步核对</h1><p class="file-meta">${esc(state.fileName)} · ${targets} 个执行 ${state.executions.length > 1 ? ib('ranges', '调整阶段对应', 'Settings2') : ''}</p></div>
     <div class="rowtools">${btn('setup', '返回工作台', '', 'outline')}${main}</div></div>
    <div class="stats">${stats.map(([color, mark, text, n, cat]) => `<button class="metric ${color}" data-act="filter" data-tab="${cat}" ${n ? '' : 'disabled'}>${crystal(color, mark)}<span><b>${text}</b><strong>${n}</strong></span></button>`).join('')}</div>
    <div class="plan-head"><div id="tabs" class="segments">${tabs()}</div><div class="input mini">${ico('Search', 16)}<input id="search" placeholder="搜索任务" type="search" value="${esc(search)}" aria-label="搜索核对任务"></div></div>
    <div id="entries">${filteredList()}</div>
    <div class="callout ${c.issue ? 'caution' : ''}">${ico(c.issue ? 'Info' : 'ShieldCheck', 20)}<span>${note}</span>${fixes.length ? btn('revert-choices', '重新选择', 'Undo2', 'text small') : ''}${!state.demo ? btn('open', '打开主计划', 'ArrowUpRight', 'text small') : ''}</div></div>`;
}

function detail(i) {
  const t = preview.items[i],
    group = grouped().find((g) => g.i === i);
  if (group?.items.length < 2) return showDetail(i);
  panel(
    '变更详情',
    `${labelFor(t)}<h3>${esc(t.name)}${t.id ? '　#' + esc(t.id) : ''}</h3><p>共 ${group.items.length} 处变化</p>
 <div class="details-list">${group.items
   .map(
     (item) => `<section><b>${esc(titles[item.field] || '处理说明')}</b><p>${esc(item.reason)}</p>
 ${'project' in item ? `<div class="compare"><div>Project<b>${value(item.field, item.project)}</b></div><div>禅道<b>${value(item.field, item.zentao)}</b></div></div>` : ''}</section>`
   )
   .join('')}</div>`,
    siteTask(t.id) + btn('close', '完成', '', 'primary')
  );
}
function openDecision(i) {
  const item = preview.items[i];
  if (!item?.code) return;
  activeIndex = i;
  proposal = choices[item.code] || '';
  const all = preview.items.filter((t) => category(t) === 'decision'),
    pos = all.indexOf(item) + 1;
  const conflict = item.kind === 'conflict';
  const card = (
    side,
    label,
    value,
    apply
  ) => `<button class="choose ${side}" data-act="pick" data-choice="${side}" aria-pressed="${proposal === side}">
  <span class="option-head">${side === 'project' ? paper : crystal()}<b>${label}</b><i></i></span><strong>${compareVal(item, value)}</strong><span>${esc(apply)}</span></button>`;
  const notice = item.code.startsWith('tx.')
    ? '请先在原系统核实信息，再决定是否继续。'
    : '本次决定只适用于当前记录。';
  const specific = item.code.startsWith('tx.retry.')
    ? '确认未生效，允许重试'
    : item.code.startsWith('tx.link.')
      ? '只补回此编号'
      : '已核实，继续';
  panel(
    `<span class="badge-fork">${ico('GitFork', 22)}</span>${conflict ? '处理冲突' : '核对风险'} <small>${pos} / ${all.length}</small>`,
    `<h3>${esc(item.name)} <small>${item.id ? '#' + esc(item.id) : ''}</small></h3><p>${esc(item.reason)}</p>
 ${
   conflict
     ? `<div class="previous">${ico('History', 16)} 上次同步　${value(item.field, item.base)}</div>
 <div class="compare-cards">${card('project', 'Project', item.project, '更新至禅道')}${card('zentao', '禅道', item.zentao, item.field === 'owner' ? '保留当前处理人' : '更新至 Project')}</div>`
     : `<div class="callout caution">${ico('CircleAlert')}<span>${notice}</span></div>`
 }`,
    `${item.code.startsWith('tx.') ? siteTask(item.id) || '' : btn('skip', '本次跳过', '', 'text left')}${btn('close', '取消', '', 'outline')}${btn('adopt', conflict ? '采用所选值' : specific, 'Check', 'primary', conflict && !proposal ? 'disabled' : '')}`,
    'decision-box'
  );
}
async function decide(which) {
  const item = preview.items[activeIndex];
  if (!which) return;
  if (which === 'skip') {
    for (const it of preview.items)
      if (it.id === item.id && it.code && !it.code.startsWith('tx.')) choices[it.code] = 'skip';
  } else choices[item.code] = which;
  fixes.push(item.code);
  const unassigned = unassignedDecisions();
  if (unassigned.length) {
    openDecision(preview.items.indexOf(unassigned[0]));
    return;
  }
  const oldY = window.scrollY;
  await check(true);
  window.scrollTo({ top: oldY, behavior: 'instant' });
  if (unassignedDecisions().length) return;
  notify('选择已应用到预览，尚未写入。');
}
function outcome() {
  const problems = result.issues || [],
    n = result.rows.filter((r) => r.id).length;
  const status = problems.length ? '已同步，仍有事项需跟进' : '同步完成';
  const numbers = [
    [result.created, '新建任务'],
    [result.updated, '更新禅道'],
    [result.pulled, '回传计划'],
    [result.added, '接收子任务'],
  ];
  if (result.recovered) numbers.push([result.recovered, '恢复绑定']);
  const follow =
    state.demo &&
    state.phase < 3 &&
    ((state.phase === 1 && !result.rows.some((r) => r.parentUid === 2)) ||
      (state.phase === 2 && !result.rows.some((r) => r.uid === 25 && r.id)));
  return `<div class="section receipt">
 <div class="heading"><div><h1 tabindex="-1">${status}</h1><p>${esc(timeOf(result.lastSync || state.lastSync))} · 已绑定 ${n} 项${state.demo ? ' · 模拟数据' : ' · 已保存到原位置'}</p></div>
  <div class="rowtools">${btn('report', '保存报告', 'FileDown', 'outline')}${state.demo && !follow ? btn('advance', phaseLabel[state.phase], 'CirclePlay', 'primary large') : btn('home', '返回工作台', 'ArrowRight', 'primary large')}</div>
 </div>
 <div class="stats receipt-band"><div class="medal">${crystal('mint', 'Check')}<strong>已核对</strong></div>
 ${numbers.map(([v, t]) => `<div><b>${t}</b><strong>${v}</strong></div>`).join('')}</div>
 ${problems.length ? `<div class="follow">${problems.map((t) => `<div class="callout caution">${ico('CircleAlert')}<span><b>${esc(t.name)}</b>　${esc(t.reason)}</span>${siteTask(t.id || result.rows.find((r) => r.uid === t.uid)?.id)}</div>`).join('')}</div>` : ''}
 ${planTools('同步后的主计划')}<div id="timeline">${drawPlan()}</div>
 <div class="actionline">${btn('check', '再次检查', 'RefreshCw', 'outline')}
 ${state.demo ? btn('home', '返回工作台', 'House', 'text') : btn('open', '打开主计划', 'ArrowUpRight', 'text')}</div>
 ${result.backup ? `<details class="backup"><summary>本次备份位置</summary><p>${esc(result.backup)}</p></details>` : ''}
 </div>`;
}
async function workspace(read = true) {
  hide();
  if (!state.project) return jump('projects');
  if (read) {
    planError = '';
    cachedRows = [];
    folded.clear();
    tableQuery = '';
    tablePage = 1;
    if (state.available && (state.demo || state.desktop)) {
      try {
        const data = await busy('正在读取主计划', () => api('inspect', {}));
        cachedRows = data.rows;
      } catch (e) {
        if (e.login || e.expired) throw e;
        planError = e.message;
      }
    }
  }
  jump('setup');
}
function refreshList(top = false) {
  $('#tabs').innerHTML = tabs();
  $('#entries').innerHTML = filteredList();
  if (top) $('#tabs').scrollIntoView({ block: 'nearest' });
}
function refreshChart() {
  const target = $('#timeline');
  if (!target) return;
  const offset = target.querySelector('.table-viewport')?.scrollLeft;
  target.innerHTML = drawPlan();
  if (offset && target.querySelector('.table-viewport'))
    target.querySelector('.table-viewport').scrollLeft = offset;
}
function templates() {
  panel(
    '计划模板',
    `<div class="guide-file">${paper}<div><b>标准项目计划</b><p>另存为本项目的主文件后填写。同步标识会由助手维护。</p></div>${link('template', '下载', 'Download')}</div>
    <div class="guide-file">${crystal()}<div><b>示例项目计划</b><p>查看星港服务平台的阶段、任务和里程碑。示例账号需换成实际成员。</p></div>${link('example', '下载', 'Download')}</div>`,
    btn('help', '填写说明', 'BookOpen', 'text left') + btn('close', '完成', '', 'primary')
  );
}

Object.assign(actions, {
  sidebar() {
    if (matchMedia('(max-width:880px)').matches) {
      document.querySelector('.shell').classList.toggle('side-open');
      return;
    }
    collapsed = !collapsed;
    document.querySelector('.shell').classList.toggle('mini-rail', collapsed);
  },
  home: () => workspace(screen !== 'review' || !cachedRows.length),
  'nav-review'() {
    if (!state.project || !state.available) {
      notify(state.project ? '请先选择主计划。' : '请先选择禅道项目。');
      return;
    }
    if (screen === 'ranges') return actions['check-range']();
    if (screen === 'review') return;
    if (preview && !preview.rangeOnly && screen !== 'result') return jump('review');
    return check();
  },
  async receipt() {
    if (!state.active || !state.project)
      return panel(
        '同步结果',
        empty('FileClock', '还没有同步记录', '先在工作台完成一次发布，核实后的任务清单会保存在这里。'),
        btn('home', '回到工作台', 'House', 'primary')
      );
    const data = await busy('核实同步结果', () => api('receipt', {}));
    if (!data.receipt) return notify('暂无可查看的同步记录。');
    result = data.receipt;
    tableQuery = '';
    tablePage = 1;
    view = 'list';
    folded.clear();
    jump('result');
  },
  templates,
  transfer() {
    if (state.demo || !state.project)
      return panel(
        '交接与恢复',
        '<p>正式项目完成同步后，可在这里导出交接记录，或将主计划恢复为最近一次核实过的版本。演示不会读取你的工作文件。</p>',
        btn('close', '知道了', '', 'primary')
      );
    panel(
      '交接与恢复',
      `<div class="options">
    <h3>${esc(state.project.name)}</h3><p>交接需要最后一次同步的 MPP 和交接记录。请通过获准的方式交给接任人，随后停止使用旧副本。</p>
    ${state.active ? btn('export', '导出交接记录', 'FileOutput', 'outline option') : ''}
    ${btn('import', '导入交接记录', 'FileUp', 'outline option')}
    ${state.restoreId ? btn('restore', '恢复主计划', 'History', 'outline option') : ''}
    ${state.handoff ? btn('forget-import', '取消导入', 'X', 'text option') : ''}</div>`,
      '',
      'compact'
    );
  },
  async ranges() {
    if (!preview && !cachedRows.length) return notify('请先选择有效的主计划。');
    rangeFrom = screen;
    rangeSaved = { ...mapping };
    suggested = 0;
    if (!preview) preview = { rows: cachedRows, rangeOnly: true };
    jump('ranges');
  },
  'scope-info'() {
    const p = state.project;
    panel(
      '项目与执行',
      `<h3>${esc(p.name)} · #${esc(p.id)}</h3><p>${esc(state.server || '模拟禅道')}</p>${executionList()}`,
      (!state.demo ? btn('projects', '切换项目', 'ArrowLeftRight', 'outline') : '') +
        (state.executions.length > 1 && state.available && cachedRows.length
          ? btn('ranges', '阶段对应', 'Layers', 'primary')
          : btn('close', '完成', '', 'primary'))
    );
  },
  'file-info'() {
    panel(
      'Project 主计划',
      `<h3>${esc(state.fileName)}</h3><p>此计划为演示数据，包含 ${cachedRows.length} 行。点击「检查发布范围」后可以预览本次下发任务。</p>`,
      btn('close', '完成', '', 'primary')
    );
  },
  setup() {
    if (screen === 'ranges') {
      mapping = { ...rangeSaved };
      if (preview?.rangeOnly) preview = null;
      if (rangeFrom === 'review' && preview) return jump('review');
    }
    return jump('setup');
  },
  inspect: () => workspace(),
  fold(b) {
    const uid = +b.dataset.uid;
    if (folded.has(uid)) folded.delete(uid);
    else folded.add(uid);
    tableQuery = '';
    $('#task-search').value = '';
    refreshChart();
    $(`[data-act="fold"][data-uid="${uid}"]`)?.focus({ preventScroll: true });
  },
  view(b) {
    view = b.dataset.view;
    document
      .querySelectorAll('[data-act="view"]')
      .forEach((v) => v.setAttribute('aria-pressed', String(v === b)));
    refreshChart();
  },
  filter(b) {
    filter = b.dataset.tab;
    page = 1;
    refreshList();
    $(`#tabs [data-tab="${filter}"]`)?.focus({ preventScroll: true });
  },
  prev() {
    page--;
    refreshList(true);
  },
  next() {
    page++;
    refreshList(true);
  },
  'prev-task'() {
    tablePage--;
    refreshChart();
    $('#timeline').scrollIntoView({ block: 'start' });
  },
  'next-task'() {
    tablePage++;
    refreshChart();
    $('#timeline').scrollIntoView({ block: 'start' });
  },
  detail: (b) => detail(+b.dataset.index),
  decide: (b) => openDecision(+b.dataset.index),
  'decide-first': () => openDecision(preview.items.indexOf(unassignedDecisions()[0])),
  pick(b) {
    proposal = b.dataset.choice;
    dialog.querySelectorAll('.choose').forEach((el) => el.setAttribute('aria-pressed', String(el === b)));
    dialog.querySelector('[data-act="adopt"]').disabled = false;
  },
  skip: () => decide('skip'),
  adopt: () => decide(preview.items[activeIndex].kind === 'conflict' ? proposal : 'accept'),
  'revert-choices': () => check(),
  'back-to-plan': hide,
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelector('.shell')?.classList.remove('side-open');
  if (['Enter', ' '].includes(e.key) && e.target.matches('.planrow[data-act]')) {
    e.preventDefault();
    if (!e.repeat) e.target.click();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'f' && !dialog.open && !working.open) {
    const search = $('input[type=search]');
    if (search) {
      e.preventDefault();
      search.focus();
      search.select();
    }
  }
});

boot().catch((error) => {
  if (!error.expired) {
    state = { session: error.session, rememberLogin: true };
    jump('login');
  }
  trouble(error);
});
