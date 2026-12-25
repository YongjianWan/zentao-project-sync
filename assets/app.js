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
  finishedBy: '实际完成人',
  native: '原生工时与进度',
  impact: '排程影响',
  schedule: '后续排期',
  assignee: '当前处理人',
  status: '执行状态',
  consumed: '已耗工时',
  left: '剩余工时',
  progress: '执行进度',
  realStarted: '实际开始',
  finishedDate: '实际完成',
  estimate: '估算工时',
  members: '补充成员',
  vendor: '承接单位',
  vendorHours: '外部估算',
  vendorProgress: '交付进度',
  split: '拆分',
};
const kinds = {
  record: ['仅记核对结果', 'Check', 'teal'],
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
const phaseLabel = ['模拟团队更新', '模拟紧急补录', '模拟工时补报', '模拟人员变更', '重新演示'];
let projectSummary;
// The server owns identity, binding and permissions. A plan can exist before a ZenTao project does.
let projectDraft = null,
  draftFields = {},
  planFeedback = null,
  draftChanged = false,
  draftFailure = null,
  currentStaff = null,
  currentDelays = [],
  draftFilter = 'all';
const projectFirst = () => state.capabilities?.projectFirst === true && !state.demo;
const selectedPlan = () => (projectFirst() ? state.selectedPlan : null);
const unboundPlan = () => !!selectedPlan() && selectedPlan().kind !== 'bound';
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
// 导航只保存本次登录的筛选和位置。站点、项目和文件归属始终由本机服务核实。
const newNavigation = () => ({
  search: '', onlyLinked: false, folded: new Set(), quickSearch: '', quickTop: 0,
  origin: null, switchTo: null,
});
let navigation = newNavigation();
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
  if (e.expired || ((e.login || e.status === 401) && !$('#signin'))) {
    hide();
    resetView();
    state = { session: e.session, rememberLogin: state.rememberLogin };
    screen = e.expired ? 'stopped' : 'login';
    render();
  }
  const msg = e.message || '连接中断，请重新检查。';
  if ($('#login-error') && !e.expired && !e.partial) {
    $('#login-error').textContent = msg;
    return;
  }
  panel(
    e.partial ? '已暂停，保留本次记录' : '需要处理',
    `<div class="callout caution">${ico('CircleAlert')}<div>${esc(msg)}</div></div>
    ${partialEvidence(e.partial)}
    ${e.expired ? '<p>请重新打开合序后继续。若刚才正在提交，先核对上次结果。</p>' : ''}`,
    btn('close', '知道了') +
      (state.restoreId && !state.demo ? btn('restore', '恢复主计划', 'History', 'outline') : '') +
      (!e.expired && screen !== 'login' ? btn('reload', '重新连接', 'RefreshCw', 'primary') : '')
  );
}
function resetView(keepNavigation = false) {
  if (!keepNavigation) navigation = newNavigation();
  preview = result = null;
  resetPlanState();
  projectSummary = undefined;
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
function resetPlanState() {
  projectDraft = planFeedback = draftFailure = currentStaff = null;
  currentDelays = [];
  draftFields = {};
  draftFilter = 'all';
  draftChanged = false;
}
function accept(data) {
  if (data.projects) projects = data.projects;
  if (data.project?.localPlan)
    projects = projects.map(p => p.id === data.project.id ? data.project : p);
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
  if (!data.ok)
    throw Object.assign(new Error(data.error || '请求未完成。'), data, { status: response.status });
  return data;
}
async function busy(title, fn, { commit = false, picker = false, external = false } = {}) {
  if (waiting) return;
  waiting = true;
  const ownedPicker = picker && state.capabilities?.desktopShell;
  let active = true, inFlight = false;
  function showProgress() {
    if (!active || working.open) return;
    if (external && state.capabilities?.desktopShell) {
      if (document.hasFocus()) notify(title);
      return;
    }
    working.innerHTML = `<div class="loading"><div class="orbit"><img src="mark.svg" width="48" alt=""></div><h2 id="wait-title">${esc(title)}</h2><div id="ticker" aria-live="polite">${commit ? '请保留本页，助手会逐项核对结果。' : '请稍候'}</div><progress aria-label="处理进度"></progress></div>`;
    working.showModal();
  }
  async function refreshProgress() {
    if (inFlight || !active) return;
    inFlight = true;
    try {
      const { progress: p } = await api('progress');
      if (active && p) {
        showProgress();
        if (!working.open) return;
        $('#ticker').textContent = p.message || title;
        if (p.total > 0) {
          $('#working progress').max = p.total;
          $('#working progress').value = p.done || 0;
        } else $('#working progress').removeAttribute('value');
      }
    } catch {
    } finally {
      inFlight = false;
    }
  }
  // 系统选择框本身就是可取消的模态窗口。用户选好以后再展示实际处理进度。
  const wait = ownedPicker ? null : setTimeout(showProgress, 250);
  const poll = setInterval(refreshProgress, ownedPicker ? 350 : 900);
  try {
    return await fn();
  } finally {
    active = false;
    clearTimeout(wait);
    clearInterval(poll);
    if (working.open) working.close();
    waiting = false;
  }
}
working.addEventListener('cancel', (event) => event.preventDefault());
function jump(to, { focus = true } = {}) {
  hide();
  clearTimeout(noticeTimer);
  $('#toasts').textContent = '';
  screen = to;
  render();
  window.scrollTo(0, 0);
  if (focus && (!state.capabilities?.desktopShell || document.hasFocus()))
    app.querySelector('h1')?.focus({ preventScroll: true });
}
async function boot() {
  const data = await busy('正在连接', () => api('state'));
  resetView();
  accept(data);
  await land();
}

async function land() {
  if (!state.loggedIn) return jump('login');
  if (unboundPlan()) return routePlan();
  if (state.project) return workspace();
  jump('projects');
}

function login() {
  return `<div class="login"><section class="cover"><div>${brand}</div>
    <div class="cover-text"><h1 tabindex="-1">一份计划，双向同步。</h1><p>在 Project 编排计划，在禅道跟进执行。</p></div>
    <div class="cover-foot"><span>Microsoft Project</span><span class="threads"></span>${ico('ArrowLeftRight', 17)}<span class="threads"></span><span>禅道</span></div>
  </section>
  <div class="access">
    <div class="login-menu">${btn('help', '帮助', 'CircleHelp', 'text')}${btn('exit', '退出', 'Power', 'text')}</div>
    <div class="access-body"><div class="small-brand">${brand}</div>
    <h2>连接禅道</h2><p>请使用有权创建项目、迭代和任务的项目经理账号</p>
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
    <footer>${link('template', '下载标准模板', 'Download')}<span>合序 3.1.7</span></footer>
  </div></div>`;
}

const isCurrent = p => String(state.project?.id) === String(p.id);
const hasPlan = p => !!p.localPlan?.fileName;
const planLabels = {
  unlinked: '未关联主计划', transfer: '需交接', unknown: '记录待核实',
  missing: '找不到文件', pending: '同步待核实',
};
const projectMatches = (p, query) =>
  [p.name, '#' + p.id, p.localPlan?.fileName || ''].some(value =>
    String(value).toLowerCase().includes(query.trim().toLowerCase()));
function linkedFirst(list) {
  return [...list].sort((a,b) => Number(hasPlan(b)) - Number(hasPlan(a)) ||
    String(b.localPlan?.lastSync || '').localeCompare(String(a.localPlan?.lastSync || '')));
}
function projectList() {
  const matches = linkedFirst(projects.filter(p => projectMatches(p, projectSearch)));
  if (!matches.length)
    return empty(
      'FolderOpen',
      projects.length ? '没有匹配的项目' : '没有可访问的项目',
      projects.length ? '换个名称或编号试试。' : '请确认禅道账号权限，再刷新列表。'
    );
  return (projectFirst() && !projectSearch.trim() ? matches.slice(0, 5) : matches)
    .map(
      (p) => `<button class="project-row" data-act="choose-project" data-id="${esc(p.id)}">
    <span class="file-icon sm">${ico('FolderKanban', 22)}</span><span class="grow"><strong>${esc(p.name || '未命名')}</strong>
    <small>#${esc(p.id)}${hasPlan(p) ? '　' + esc(p.localPlan.fileName) +
      (planLabels[p.localPlan.state] ? ' · ' + planLabels[p.localPlan.state] : '') :
      p.begin ? '　' + esc(p.begin) + ' – ' + esc(p.end || '未定') : ''}</small></span>
    <span class="pill ${p.status === 'doing' ? 'teal' : 'muted'}">${esc(statusNames[p.status] || p.status || '未标记')}</span>${ico('ChevronRight')}</button>`
    )
    .join('');
}
function empty(icon, title, msg) {
  return `<div class="empty"><span>${ico(icon, 28)}</span><b>${title}</b><p>${msg}</p></div>`;
}
// A file is chosen in the native picker only. Its name never substitutes for the binding evidence.
const validCount = (n) => Number.isSafeInteger(n) && n >= 0;
const shownCount = (n) => (validCount(n) ? String(n) : '—');
const spanDates = (begin, end) =>
  begin && end ? (begin === end ? esc(begin) : esc(begin) + ' 至 ' + esc(end)) : '日期待核对';
const staffName = (person) => {
  if (!person) return '待核实';
  if (typeof person === 'string') return person;
  return [person.realname, person.account].filter(Boolean).join(' · ') || '待核实';
};
function statusNote(text, caution = false) {
  return text
    ? `<div class="callout${caution ? ' caution' : ''}" role="${caution ? 'alert' : 'status'}">${ico(caution ? 'CircleAlert' : 'Info')}<span>${esc(text)}</span></div>`
    : '';
}
function planHome() {
  const plan = unboundPlan() ? selectedPlan() : null;
  const ready = plan && plan.available && state.desktop;
  const directory = plan?.directoryCount ?? planFeedback?.directoryCount;
  const opened = planFeedback?.opened;
  const canEdit = ready && plan.canOpen !== false;
  const current = plan?.fileName || state.fileName;
  const message = plan?.needsInspection
    ? '已恢复上次选择的主计划'
    : plan?.kind === 'blocked'
      ? '计划归属待核实'
      : plan?.kind === 'empty'
        ? '等待在 Project 中编排'
        : '待核对发布';
  const desc = plan?.needsInspection
    ? '可打开原计划继续编排。若已保存并退出 Project，点击「重新核对计划」读取最新内容。'
    : plan?.kind === 'blocked'
      ? '核实文件归属后再继续。不会把已有绑定的任务当作新任务发布。'
      : plan?.kind === 'empty'
        ? '请在 Project 中填写工作、分配人员并安排日期。保存并退出 Project 后，回到这里检查。'
        : '文件已选定。核对发布范围前不会在禅道创建项目。';
  const missing = plan && !plan.available;
  const list = projects.length
    ? `<section class="card project-history" aria-label="已有项目">
    <div class="card-head"><div><h2>已有项目</h2><p>优先显示本机已关联的主计划。</p></div>
      <div class="history-tools"><div class="input mini">${ico('Search', 16)}<input id="project-search" type="search" placeholder="项目、编号或文件名" aria-label="搜索已有项目" value="${esc(projectSearch)}"></div>${ib('refresh-list', '刷新项目', 'RotateCw')}
      ${btn('all-projects', '全部项目 (' + projects.length + ')' + ico('ChevronRight', 15), '', 'text small')}</div>
    </div><div id="project-list">${projectList()}</div></section>`
    : `<div class="no-history" id="project-list">${ico('FolderKanban', 18)}<span>暂时没有可访问的项目。可以先编制主计划。</span>${btn('refresh-list', '刷新项目', 'RotateCw', 'text small')}</div>`;
  const buttons = !state.desktop
    ? btn('demo', '体验离线演示', 'CirclePlay', 'primary large')
    : !plan
      ? btn('new-plan', '生成主计划', 'FilePlus2', 'primary large')
      : missing
        ? btn('discover', '重新选择主计划', 'FolderOpen', 'primary large')
        : btn(
            'plan-read',
            plan.needsInspection
              ? '重新核对计划'
              : plan.kind === 'blocked'
              ? '重新识别'
              : plan.kind === 'empty'
                ? '已保存，检查发布'
                : '核对发布范围',
            'ScanSearch',
            'primary large'
          );
  return `<div class="section plan-start ${projects.length && !plan ? 'has-directory' : ''}">
    <div class="heading"><div><h1 tabindex="-1">主计划工作台</h1><p>在 Project 编制计划，核对后发布到禅道。</p></div>
      ${state.project && !plan ? btn('home', '返回当前项目', 'ArrowLeft', 'outline') : ''}</div>
    <section class="plan-hero">
      <div class="plan-icon" aria-hidden="true">${paper}</div>
      <div class="plan-intro">
        <p class="plan-kicker">${plan ? esc(message) : 'Microsoft Project'}</p>
        <h2>${plan ? esc(current || '主计划') : '从 Project 开始'}</h2>
        <p>${plan ? desc : '用标准模板创建一份本机文件，自动准备你有权查看的内部在职人员资源。无需先建禅道项目。'}</p>
        ${plan && validCount(directory) ? `<div class="plan-resources">${ico('UsersRound', 17)}资源表已准备 ${directory} 人，发布时只加入项目所需成员。</div>` : ''}
        ${plan && opened === true ? '<p class="plan-opened">' + (planFeedback?.created ? '主计划已生成并保存。' : '') + '已打开 Project，请先在桌面端编排。</p>' : ''}
        <div class="plan-actions">${buttons}
          ${canEdit ? btn('plan-open', '打开计划', 'ArrowUpRight', 'outline') : ''}
          ${state.desktop && !missing ? btn('discover', plan ? '更换主计划' : '打开已有主计划', 'FolderOpen', 'text') : ''}
          ${plan && state.desktop ? btn('new-plan', '生成另一份主计划', 'FilePlus', 'text') : ''}
        </div>
      </div>
    </section>
    ${!state.desktop ? statusNote('未检测到桌面版 Microsoft Project。请在已安装 Project 的 Windows 电脑上编排主计划。', true) : ''}
    ${missing ? statusNote('找不到上次选择的文件，请重新选择已保存的原主计划。', true) : ''}
    ${statusNote(planFeedback?.message || plan?.issue || (opened === false ? '主计划已生成，未能自动打开。请点「打开计划」继续编排。' : ''), true)}
    ${list}
  </div>`;
}
function forgetDraftToken() {
  if (projectDraft) {
    projectDraft.canApply = false;
    projectDraft.token = null;
  }
}
function planProblem(e) {
  if (e.login || e.expired || e.status === 401) return trouble(e);
  if (e.selectedPlan && e.session) {
    const visible = projects;
    resetView();
    accept({ projects: visible, ...e });
  }
  planFeedback = { directoryCount: planFeedback?.directoryCount, message: e.message || '主计划读取失败。请检查文件后重试。' };
  jump('projects');
}
async function startPlan(create = false) {
  if (!projectFirst() || !state.desktop) return;
  try {
    const title = state.capabilities?.desktopShell
      ? (create ? '正在生成主计划' : '正在读取主计划')
      : (create ? '请在系统窗口选择保存位置' : '请在系统窗口选择主计划');
    const data = await busy(title, () =>
      create ? api('plan/create', { confirm: true }) : api('file', { discover: true }), { picker: true }
    );
    if (!data || data.cancelled) return;
    const visible = projects;
    resetView();
    accept({ projects: visible, ...data });
    if (create) {
      planFeedback = { created: true, opened: data.opened, directoryCount: data.directoryCount, message: data.issue };
      // Project has just opened the new file. Reading it immediately would fail on the file lock.
      jump('projects', { focus: !data.opened || !state.capabilities?.desktopShell });
      if (data.opened && state.capabilities?.desktopShell)
        notify('主计划已生成并保存，已打开 Project。');
      return;
    }
    await routePlan();
  } catch (e) {
    planProblem(e);
  }
}
async function routePlan() {
  const plan = selectedPlan();
  if (plan?.kind === 'bound' || (!plan && state.project)) {
    if (state.project && (!plan?.projectId || String(state.project.id) === String(plan.projectId)))
      return workspace();
    return planProblem(new Error('文件已有绑定，但当前项目无法核实。请核对账号和访问权限。'));
  }
  if (plan?.kind === 'new' && !plan.needsInspection && plan.available && state.desktop) return previewProject();
  jump('projects');
}
async function inspectPlan() {
  if (!unboundPlan() || !selectedPlan().available || !state.desktop) return;
  forgetDraftToken();
  try {
    const data = await busy('正在识别主计划', () => api('inspect', {}));
    if (!data || data.cancelled) return;
    if (data.session) accept(data);
    planFeedback = { directoryCount: data.directoryCount ?? planFeedback?.directoryCount };
    cachedRows = data.rows || [];
    projectSummary = data.projectSummary;
    if (selectedPlan()?.kind === 'empty')
      planFeedback.message = '还没有可编排的任务。请在 Project 中添加工作，保存并退出后重新检查。';
    await routePlan();
  } catch (e) {
    planProblem(e);
  }
}
async function openUnbound() {
  if (!unboundPlan() || selectedPlan().canOpen === false || !selectedPlan().available || !state.desktop)
    return;
  try {
    await busy('正在打开主计划', () => api('open', {}), { external: true });
    forgetDraftToken();
    projectDraft = draftFailure = null;
    planFeedback = { ...planFeedback, opened: true, message: '' };
    jump('projects', { focus: !state.capabilities?.desktopShell });
  } catch (e) {
    planProblem(e);
  }
}
async function refreshProjects() {
  const data = await busy('正在刷新项目', () => api('state'));
  if (!data) return;
  // Refresh the list, without losing an unsaved plan or silently selecting another project.
  if (data.session !== state.session || !data.loggedIn) {
    resetView();
    accept(data);
    return land();
  }
  projects = data.projects || [];
  state = { ...state, ...data, projects };
  render();
}

function planIssues(errors) {
  const list = (errors || []).filter(Boolean);
  if (!list.length) return '';
  return `<div class="plan-issues" role="alert">${ico('CircleAlert', 18)}<div>
    <strong>发布前需要处理 ${list.length} 项</strong><ul>${list.map((text) => `<li>${esc(text)}</li>`).join('')}</ul>
    </div></div>`;
}
function partialEvidence(partial) {
  if (!partial) return '';
  const facts = [
    partial.projectId && '项目 #' + partial.projectId,
    partial.executionIds?.length && '执行 ' + partial.executionIds.map((id) => '#' + id).join('、'),
    validCount(partial.members) && '团队 ' + partial.members + ' 人',
    validCount(partial.created) && '新建 ' + partial.created + ' 项',
    validCount(partial.updated) && '更新 ' + partial.updated + ' 项',
  ].filter(Boolean);
  return `<section class="partial-progress"><h3>${esc(partial.step || '发布中断')}</h3>
    <p>${facts.length ? '已核实　' + esc(facts.join(' · ')) : '暂未获得可核实的编号。'}</p>
    <p>${validCount(partial.pending) ? '仍待处理 ' + partial.pending + ' 项。' : partial.pending ? '仍有步骤待核实。' : ''}请保留原主计划，核实已生效的内容后再继续。不要重复创建。</p></section>`;
}
function memberList(members, manager) {
  if (!members.length) return '<p class="muted-copy">尚未确认项目成员。</p>';
  return `<ul class="team-list">${members
    .map((member) => {
      const account = typeof member === 'string' ? member : member.account;
      const name = typeof member === 'string' ? member : member.realname || account;
      const managerRow = account && manager === account;
      return `<li>${avatar(name)}${name !== account ? `<small>${esc(account)}</small>` : ''}${managerRow ? '<span class="pill teal">经理</span>' : ''}</li>`;
    })
    .join('')}</ul>`;
}
function resourceSummary({ members = [], added = [], directoryCount, byExecution } = {}, manager) {
  const subset = Array.isArray(byExecution);
  return `<div class="team-summary"><div>${ico('UsersRound', 18)}<b>${subset ? '本次指派涉及' : '项目团队'} ${members.length} 人</b>
    ${validCount(directoryCount) ? `<span>可选资源 ${directoryCount} 人</span>` : ''}
    ${added.length ? `<span class="pill teal">本次加入 ${added.length} 人</span>` : ''}</div>
    <p>${subset ? '按本次指派补充项目或执行成员，保留其他既有成员。' : '只加入经理和计划用到的内部人员，外部单位不创建账号。'}</p>
    ${memberList(members, manager)}
    ${added.length ? `<p>本次补充　${added.map((m) => esc(staffName(members.find((x) => x.account === m) || m))).join('、')}</p>` : ''}
    ${(byExecution || []).map((g) => `<p>${esc(state.executions?.find((x) => String(x.id) === String(g.execution))?.name || '执行 #' + g.execution)}　${g.accounts.map(esc).join('、')}</p>`).join('')}
  </div>`;
}
function draftTasks() {
  const items = projectDraft.items || [];
  const rows = projectDraft.rows || [];
  const indexed = new Map(rows.map((row) => [String(row.uid), row]));
  const sequence = new Map(rows.map((row, i) => [String(row.uid), i]));
  const records = items
    .map((it, i) => {
      const raw = indexed.get(String(it.uid));
      const row = raw && it.vendor && !raw.vendor ? { ...raw, vendor: it.vendor } : raw;
      return { it, i, row };
    })
    .sort(
      (a, b) =>
        (sequence.get(String(a.it.uid)) ?? rows.length) - (sequence.get(String(b.it.uid)) ?? rows.length)
    );
  const query = tableQuery.trim().toLowerCase();
  const matches = records.filter(({ it, row }) => {
    if (draftFilter === 'external' && !row?.vendor) return false;
    if (draftFilter === 'create' && it.kind !== 'create') return false;
    if (draftFilter === 'local' && it.kind !== 'local') return false;
    return (
      !query ||
      [
        it.name,
        it.reason,
        row?.name,
        row?.owner,
        ownerName(rowIdentity(row)),
        row?.vendor,
        row?.resourceName,
        it.parentId,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query)
    );
  });
  if (!matches.length)
    return empty(
      'Search',
      query ? '没有匹配的任务' : '暂无对应明细',
      query ? '更换关键词或清空搜索框。' : '核对筛选条件或在主计划中补充任务。'
    );
  const pages = Math.ceil(matches.length / pageSize);
  tablePage = Math.min(Math.max(1, tablePage), pages);
  return `<div class="draft-tasks" role="table" aria-label="发布范围"><div class="draft-row draft-head" role="row">
    <span>计划任务</span><span>负责人 / 跟进人</span><span>计划周期</span><span>内部估算</span><span>处理方式</span>
  </div>${matches
    .slice((tablePage - 1) * pageSize, tablePage * pageSize)
    .map(({ it, row, i }) => {
      const parent = row?.parentUid && indexed.get(String(row.parentUid));
      const child = it.parentId || it.parentUid || parent?.level > 1;
      return `<button type="button" class="draft-row" data-act="draft-detail" data-index="${i}" role="row">
      <span class="draft-name">${ico(row?.milestone ? 'Milestone' : it.kind === 'local' ? 'FolderClosed' : child ? 'GitBranch' : 'SquareCheck', 16)}
      <span><b>${esc(it.name || row?.name)}</b>
      ${row?.vendor ? `<small>外部交付 · ${esc(row.vendor)}</small>` : ''}
      ${parent ? `<small>${child ? '父任务 · ' : ''}${esc(parent.name)}</small>` : ''}
      ${['issue', 'warning', 'conflict'].includes(it.kind) ? `<small class="draft-note">${esc(it.reason)}</small>` : ''}</span></span>
      <span>${esc(rowIdentity(row) ? staffName(projectDraft.members?.find((m) => m.account === rowIdentity(row)) || rowIdentity(row)) : '—')}</span>
      <span>${row?.start && row.finish ? (row.start === row.finish ? esc(showDate(row.start)) : dateRange(row.start, row.finish)) : '—'}</span>
      <span>${row?.estimate > 0 ? esc(qty(row.estimate)) + ' h' : '—'}</span>
      <span>${labelFor(it)}</span></button>`;
    })
    .join('')}</div>
  ${pages > 1 ? `<div class="paging">${ib('draft-prev', '上一页', 'ChevronLeft')} ${tablePage} / ${pages} ${ib('draft-next', '下一页', 'ChevronRight')}</div>` : ''}`;
}
function canProvision() {
  return (
    projectFirst() &&
    selectedPlan()?.kind === 'new' &&
    !!projectDraft?.canApply &&
    !!projectDraft.token &&
    !draftChanged &&
    !draftFailure &&
    !projectDraft.recovery &&
    !projectDraft.issues?.length
  );
}
function draftView() {
  const d = projectDraft,
    p = d?.project || {},
    counts = d?.counts || {},
    plan = selectedPlan();
  const { members = [], executions = [], products = [] } = d || {};
  const name = draftFields.name ?? p.name ?? '';
  const pm = typeof p.PM === 'object' ? p.PM?.account : p.PM;
  const roots = (d?.rows || []).filter((r) => r.level === 1 && !r.milestone && r.type !== '管理');
  const hasStages = roots.length > 1 && roots.some((r) => r.summary);
  const needsPreview = draftChanged || !canProvision();
  const resume = d?.resume;
  const label = needsPreview ? '重新核对' : resume ? '确认继续发布' : '确认创建并发布';
  const noChanges = draftFailure?.partial || resume || d?.recovery;
  const tabs = [
    ['all', '全部'],
    ['create', '新建任务'],
    ['external', '外部交付'],
    ['local', '仅本地'],
  ];
  const countLine = (heading, value, unit = '') =>
    `<div><span>${heading}</span><b>${shownCount(value)}${unit}</b></div>`;
  return `<div class="section draft-view">
   <div class="heading draft-heading"><div><h1 tabindex="-1">${resume ? '继续发布项目' : '从主计划创建项目'}</h1>
    <p>${esc(plan?.fileName || state.fileName)} · ${esc(state.account)} · ${esc(state.server)}</p></div>
    <div class="rowtools">${btn('plan-back', '返回工作台', 'ArrowLeft', 'outline')}
    ${plan?.canOpen ? btn('plan-open', '打开计划', 'ArrowUpRight', 'outline') : ''}</div>
   </div>
   ${draftFailure ? statusNote(draftFailure.message, true) + partialEvidence(draftFailure.partial) : ''}
   ${resume ? statusNote(resume, true) : ''}
   ${
     d?.recovery
       ? `<section class="draft-recovery" role="alert">
     <div><strong>请先核实上次操作</strong><p>${esc(d.recovery.reason)}</p>
     <small>核实后只会重新预览。继续发布仍需再次确认。</small></div>
     ${btn('draft-recover', esc(d.recovery.label), 'ScanSearch', 'outline', !d.recovery.code ? 'disabled' : '')}
   </section>`
       : ''
   }
   ${planIssues(d?.issues?.filter((msg) => msg !== d?.recovery?.reason))}
   <div class="draft-box card">
    <div class="draft-body">
     <div class="draft-options">
      <label for="draft-name">项目名称<span class="input">${ico('FolderKanban')}<input id="draft-name" value="${esc(name)}" data-field="name" placeholder="填写禅道项目名称" ${noChanges ? 'readonly' : ''}></span></label>
      <div><span>项目周期</span><b>${spanDates(p.begin, p.end)}</b><small>${p.model === 'scrum' ? '私有项目 · Scrum' : '取自主计划的有效日期'}</small></div>
      <div><span>项目经理</span><b>${esc(staffName(members.find((m) => m.account === pm) || p.PM))}</b><small>当前登录人</small></div>
      ${
        products.length
          ? `<label for="draft-product">关联产品<select class="exec-select" id="draft-product" data-field="productId" ${d?.recovery || (noChanges && d.productId) ? 'disabled' : ''}>
        <option value="">请选择产品</option>${products.map((t) => `<option value="${esc(t.id)}" ${String(t.id) === String(draftFields.productId) ? 'selected' : ''}>${esc(t.name)} · #${esc(t.id)}</option>`).join('')}</select></label>`
          : ''
      }
     </div>
    </div>
    <div class="draft-counts">
      ${countLine('项目团队', members.length, ' 人')}${countLine('执行', executions.length, ' 个')}
      ${countLine('新建任务', counts.create, ' 项')}${countLine('含子任务', counts.children, ' 项')}
      ${countLine('含外部交付', counts.external, ' 项')}${countLine('仅留在本地', counts.local, ' 行')}
    </div>
    <div class="draft-scope">
      <section class="execution-preview">
       <div class="scope-title"><h2>${ico('Layers', 18)}执行安排</h2>
        ${hasStages || d?.byStage ? `<label class="draft-stage" for="draft-stage"><input type="checkbox" id="draft-stage" data-field="byStage" ${draftFields.byStage ? 'checked' : ''} ${noChanges ? 'disabled' : ''}>按阶段建执行</label>` : ''}</div>
       <ul class="run-list">${executions
         .map(
           (e) => `<li><div><b>${esc(e.name)}</b><small>${spanDates(e.begin, e.end)}</small></div>
        <span>${shownCount(e.taskCount)} 项</span></li>`
         )
         .join('')}</ul>
      </section>
      ${resourceSummary({ members, directoryCount: d?.directoryCount }, pm)}
    </div>
   </div>
   <div class="draft-approval">
    <div><strong id="draft-state">${draftChanged ? '发布信息已调整，请重新核对' : d?.recovery ? '上次操作的结果待核实' : draftFailure ? '本轮预览已失效，需重新核对' : d?.issues?.length ? '先处理上方提示' : resume ? '保留已核实的进度' : '确认后将创建项目、执行和团队，发布任务并回填编号'}</strong>
    <p>${noChanges ? '从已核实的位置继续，未确认的结果需先核查。' : '当前为预览，尚未写入禅道或修改主计划。'}</p></div>
    ${btn('draft-submit', label, needsPreview ? 'RefreshCw' : 'CloudUpload', 'primary large', 'id="draft-submit"')}
   </div>
   <section class="draft-breakdown">
    <div class="plan-head"><h2>任务明细</h2><div class="rowtools"><div class="segments">${tabs.map(([k, title]) => `<button type="button" data-act="draft-filter" data-select="${k}" aria-pressed="${k === draftFilter}">${title}</button>`).join('')}</div>
      <div class="input mini">${ico('Search', 16)}<input type="search" id="draft-search" placeholder="搜索任务或单位" aria-label="搜索任务或单位" value="${esc(tableQuery)}"></div></div></div>
    <div id="draft-lines">${draftTasks()}</div>
   </section>
  </div>`;
}

function refreshDraftRows(reset = false) {
  if (reset) tablePage = 1;
  const holder = $('#draft-lines');
  if (holder) holder.innerHTML = draftTasks();
}
function draftInputsChanged() {
  draftChanged = true;
  forgetDraftToken();
  const action = $('#draft-submit');
  if (action) action.innerHTML = ico('RefreshCw') + '重新核对';
  if ($('#draft-state')) $('#draft-state').textContent = '发布信息已调整，请重新核对';
}
async function previewProject(recovery) {
  const plan = selectedPlan();
  if (!plan || plan.kind !== 'new' || !plan.available || !state.desktop) return;
  const params = {};
  if (recovery && recovery === projectDraft?.recovery?.code) params.recovery = recovery;
  if (draftFields.name != null) {
    params.name = draftFields.name.trim();
    if (!params.name) {
      $('#draft-name')?.focus();
      notify('请先填写项目名称。', true);
      return;
    }
  }
  if (draftFields.byStage != null) params.byStage = !!draftFields.byStage;
  if (draftFields.productId) params.productId = draftFields.productId;
  const previous = projectDraft;
  const focused = document.activeElement?.id;
  const oldY = window.scrollY;
  forgetDraftToken();
  const controls = $('.draft-options');
  if (controls) controls.inert = true;
  try {
    const data = await busy('正在核对项目、人员和任务', () => api('project/preview', params));
    if (!data || data.cancelled) return;
    if (data.session) accept(data);
    if (selectedPlan()?.kind !== 'new') {
      projectDraft = null;
      return routePlan();
    }
    const d = data.draft;
    if (!d) throw Error('未收到项目核对结果，请重新检查主计划。');
    if (!previous) {
      tableQuery = '';
      tablePage = 1;
      draftFilter = 'all';
    }
    projectDraft = d;
    draftFields = {
      name: d.project?.name ?? params.name ?? '',
      byStage: !!d.byStage,
      productId: params.productId || d.productId || '',
    };
    draftChanged = false;
    planFeedback = draftFailure = null;
    if (previous && screen === 'draft') {
      render();
      window.scrollTo({ top: oldY, behavior: 'instant' });
      if (focused === 'draft-stage' || focused === 'draft-product')
        document.getElementById(focused)?.focus({ preventScroll: true });
      if (d.issues?.length) $('.plan-issues')?.scrollIntoView({ block: 'nearest' });
    } else jump('draft');
  } catch (e) {
    if (e.login || e.expired || e.status === 401 || !previous) return planProblem(e);
    draftFailure = { message: e.message, partial: e.partial || draftFailure?.partial };
    render();
    $('.draft-view [role=alert]')?.scrollIntoView({ block: 'nearest' });
  } finally {
    if (controls) controls.inert = false;
  }
}
function showReceipt(data) {
  accept(data);
  result = data.result;
  preview = projectDraft = draftFailure = planFeedback = null;
  draftFields = {};
  draftChanged = false;
  choices = {};
  cachedRows = result.rows || [];
  projectSummary = result.projectSummary;
  currentStaff = result.staffing || null;
  currentDelays = result.delays || [];
  tablePage = 1;
  tableQuery = '';
  view = 'list';
  folded.clear();
  jump('result');
}
async function submitProject() {
  if (!canProvision()) return previewProject();
  const token = projectDraft.token;
  forgetDraftToken();
  try {
    const data = await busy('正在创建并核实项目', () => api('project/commit', { token, confirm: true }), {
      commit: true,
    });
    if (!data || data.cancelled) return;
    showReceipt(data);
  } catch (e) {
    if (e.login || e.expired || e.status === 401) return trouble(e);
    if (e.session) state.session = e.session;
    draftFailure = { message: e.message, partial: e.partial };
    render();
    $('.draft-view [role=alert]')?.scrollIntoView({ block: 'nearest' });
  }
}
function draftDetail(i) {
  const item = projectDraft?.items?.[i];
  if (!item) return;
  const index = projectDraft.rows.findIndex((r) => String(r.uid) === String(item.uid));
  if (index >= 0) return selectedRow(index, item);
  panel(
    '发布明细',
    `${labelFor(item)}<h3>${esc(item.name)}</h3><p>${esc(item.reason)}</p>`,
    btn('close', '完成', '', 'primary')
  );
}
Object.assign(actions, {
  'new-plan': () => startPlan(true),
  discover: () => startPlan(false),
  'plan-read': inspectPlan,
  'plan-open': openUnbound,
  'refresh-list': refreshProjects,
  'plan-back': () => jump('projects'),
  'draft-submit': submitProject,
  'draft-recover': () => projectDraft?.recovery?.code && previewProject(projectDraft.recovery.code),
  'draft-detail': (b) => draftDetail(Number(b.dataset.index)),
  'draft-filter'(b) {
    draftFilter = b.dataset.select;
    document
      .querySelectorAll('[data-act="draft-filter"]')
      .forEach((el) => el.setAttribute('aria-pressed', String(el === b)));
    refreshDraftRows(true);
  },
  'draft-next'() {
    tablePage++;
    refreshDraftRows();
  },
  'draft-prev'() {
    tablePage--;
    refreshDraftRows();
  },
});

const projectStates = ['doing', 'wait', 'suspended', 'pause', 'done', 'closed', 'cancel', 'other'];
function projectGroups() {
  const groups = new Map();
  for (const p of linkedFirst(projects)) {
    if ((navigation.onlyLinked && !hasPlan(p)) || !projectMatches(p, navigation.search)) continue;
    const key = projectStates.includes(p.status) ? p.status : 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  return projectStates.filter(key => groups.has(key)).map(key => [key, groups.get(key)]);
}
function directoryRow(p) {
  const local = p.localPlan || { state: 'unlinked' };
  const current = isCurrent(p);
  const when = local.lastSync && Number.isFinite(Date.parse(local.lastSync)) ? timeOf(local.lastSync) : '';
  const hint = planLabels[local.state];
  const dates = p.begin || p.end ? esc(p.begin || '未定') + ' 至 ' + esc(p.end || '未定') : '—';
  return `<button type="button" class="directory-row project-cols${current ? ' selected' : ''}" data-act="choose-project"
    data-id="${esc(p.id)}" title="进入 ${esc(p.name)} · #${esc(p.id)}">
    <span class="dir-main"><span class="dir-icon">${ico('FolderKanban', 19)}</span>
      <span class="dir-name"><b>${esc(p.name || '未命名项目')}</b><small>#${esc(p.id)}${current ? '<em>当前项目</em>' : ''}</small></span></span>
    <span class="dir-plan${hint && local.state !== 'unlinked' ? ' attention' : ''}" title="${esc(local.fileName || hint)}">
      ${hasPlan(p) ? ico('FileSpreadsheet', 17) : ''}
      <span>${hasPlan(p) ? esc(local.fileName) : esc(hint)}${hasPlan(p) && hint ? '<small>' + esc(hint) + '</small>' : ''}</span>
    </span>
    <span class="dir-dates">${dates}</span><span class="dir-time">${esc(when || '—')}</span>${ico('ChevronRight', 17)}
  </button>`;
}
function directoryRows(groups) {
  if (!groups.length) {
    if (!projects.length) return empty('FolderOpen', '暂时没有可访问的项目', '可从工作台生成主计划，或刷新列表。');
    if (!navigation.search && navigation.onlyLinked)
      return empty('FileSpreadsheet', '本机暂无已关联的主计划', '点「全部项目」选择已有项目，或回工作台编制新计划。');
    return empty('Search', '没有匹配的项目', '试试其他名称、编号或 MPP 文件名。');
  }
  return groups.map(([key, items]) => {
    const folded = navigation.folded.has(key);
    return `<section class="directory-group" data-status="${key}">
      <button type="button" class="group-title" data-act="toggle-group" data-key="${key}"
        aria-expanded="${!folded}" aria-controls="project-group-${key}">
        ${ico(folded ? 'ChevronRight' : 'ChevronDown', 16)}<i></i>${statusNames[key] || '其他状态'}<span>${items.length}</span>
      </button><div id="project-group-${key}"${folded ? ' hidden' : ''}>${items.map(directoryRow).join('')}</div>
    </section>`;
  }).join('');
}
function directoryView() {
  const groups = projectGroups(), linked = projects.filter(hasPlan).length;
  return `<div class="section directory">
    <div class="heading"><div><h1 tabindex="-1">项目列表</h1>
      <p>选择项目，查看对应的主计划。切换项目不会发布任务。</p></div>
      <div class="rowtools">${btn('refresh-list', '刷新', 'RefreshCw', 'outline')}
      ${state.desktop ? btn('nav-start', '新建或打开计划', 'FilePlus2', 'primary') : ''}</div>
    </div>
    <div class="card project-directory">
      <div class="directory-tools">
        <div class="dir-filters" role="group" aria-label="按主计划关联情况筛选">
          <button type="button" data-act="dir-filter" data-filter="all" aria-pressed="${!navigation.onlyLinked}">全部项目 <span>${projects.length}</span></button>
          <button type="button" data-act="dir-filter" data-filter="linked" aria-pressed="${navigation.onlyLinked}">已关联 <span>${linked}</span></button>
        </div>
        <div class="input mini">${ico('Search', 17)}<input type="search" id="directory-search" placeholder="搜索项目、编号或 MPP 文件名" aria-label="搜索项目、编号或 MPP 文件名" value="${esc(navigation.search)}"></div>
        <button type="button" class="dir-expand" data-act="toggle-all"${groups.length ? '' : ' disabled'}>${groupCommand(groups)}</button>
      </div>
      <div class="directory-labels project-cols"><span>项目名称</span><span>本机主计划</span><span class="dir-dates">项目周期</span><span class="dir-time">上次同步</span></div>
      <div id="directory-rows">${directoryRows(groups)}</div>
    </div></div>`;
}
function groupCommand(groups) {
  const someOpen = groups.some(([key]) => !navigation.folded.has(key));
  return ico(someOpen ? 'ChevronsUpDown' : 'UnfoldVertical', 16) + (someOpen ? '全部收起' : '全部展开');
}
function updateGroups() {
  const groups = projectGroups();
  $('#directory-rows').innerHTML = directoryRows(groups);
  const all = $('.dir-expand');
  all.innerHTML = groupCommand(groups);
  all.disabled = !groups.length;
}
function quickRows() {
  const subset = linkedFirst(projects.filter(p => projectMatches(p, navigation.quickSearch)));
  if (!subset.length) return '<p class="quick-none">未找到项目</p>';
  return subset.map(p => {
    const tip = p.localPlan?.fileName || planLabels[p.localPlan?.state] || '未关联主计划';
    return `<button type="button" data-act="quick-project" data-id="${esc(p.id)}" class="quick-project${isCurrent(p) ? ' selected' : ''}"
      title="${esc(p.name)} · #${esc(p.id)}&#10;${esc(tip)}"${isCurrent(p) ? ' aria-current="true"' : ''}>
      ${ico(hasPlan(p) ? 'FileSpreadsheet' : 'Folder', 16, hasPlan(p) ? 'has-plan' : '')}
      <span>${esc(p.name || '未命名项目')}</span><small>#${esc(p.id)}</small>
    </button>`;
  }).join('');
}
function quickProjects() {
  if (!projectFirst() || !projects.length) return '';
  return `<section class="quick-projects" aria-label="快速切换项目">
    <div class="quick-heading">快速切换</div>
    <label class="quick-search">${ico('Search', 15)}<input type="search" id="quick-search" aria-label="快速查找项目" placeholder="查项目或 MPP" value="${esc(navigation.quickSearch)}"></label>
    <div id="quick-rows">${quickRows()}</div>
  </section>`;
}
function listProjects() {
  if (projectFirst()) return planHome();
  return `<div class="section narrow"><div class="heading"><div><h1 tabindex="-1">选择禅道项目</h1><p>使用该项目的执行接收主计划中的任务。</p></div>${btn('reload', '刷新', 'RotateCw', 'outline')}</div>
    <div class="card"><div class="finder"><div class="input">${ico('Search')}<input id="project-search" type="search" placeholder="搜索项目名称或编号" aria-label="搜索项目名称或编号" value="${esc(projectSearch)}"></div></div>
    <div id="project-list">${projectList()}</div></div></div>`;
}
const workRows = () =>
  screen === 'draft'
    ? projectDraft?.rows || []
    : screen === 'result'
      ? result.rows
      : screen === 'setup'
        ? cachedRows
        : preview?.rows || cachedRows;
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
    : empty('Layers', '未找到可用执行（迭代）', '请在禅道项目的「迭代」页核实。没有「添加执行」权限时，请联系管理员。');
}

function category(item) {
  return item.code && ['conflict', 'warning'].includes(item.kind)
    ? 'decision'
    : ['issue', 'warning', 'record'].includes(item.kind)
      ? 'other'
      : ['local', 'same'].includes(item.kind)
        ? 'keep'
        : ['create', 'push'].includes(item.kind)
          ? 'out'
          : 'in';
}
const styleOf = (item) =>
  item.kind === 'conflict' && item.field === 'owner' && item.projectAction === 'keep'
    ? ['核对人员', 'CircleAlert', 'amber']
    : item.kind === 'warning' && item.code
      ? ['待确认', 'CircleAlert', 'amber']
      : kinds[item.kind] || ['待核实', 'Info', 'muted'];
function labelFor(item) {
  const [name, icon, cls] = styleOf(item);
  return `<span class="pill ${cls}">${ico(icon, 14)}${name}</span>`;
}
const value = (field, x) =>
  `${esc(readable(x, '—'))}${x == null || x === '' ? '' : field === 'progress' ? '%' : ['consumed', 'estimate', 'left'].includes(field) ? ' h' : ''}`;
const qty = (n) => (Number.isFinite(n) ? String(Number(n.toFixed(2))) : '—');
const amount = (r) => `${qty(r.actual)} / ${qty(r.remaining)} 小时`;
const pct = (n) => (Number.isFinite(n) ? qty(n) + '%' : '—');
const personLabel = (value) =>
  !value ? '未提供' : ownerName(value) === value ? value : ownerName(value) + ' · ' + value;

// 工时来自服务端核实的日志，计划负责人、当前处理人和完成人都不能替代报工人。
function effortName(people, account) {
  const person = people?.find((p) => p.account === account);
  return person?.realname ? staffName(person) : personLabel(account);
}
function effortEntry(review, row, showTask = false, owner) {
  const people = review.people || [];
  const stateLabel =
    review.state === 'ready' ? '已核实' : review.state === 'protected' ? '保留原生工时' : '待核对';
  const title = row?.vendor ? '内部跟进工时' : '个人工时';
  const heading = showTask ? `#${esc(review.id)}　${esc(review.name)}` : title;
  const reason = review.reason || (people.length
    ? '已报工按禅道日志归属，剩余按本次安排显示。'
    : '未取得完整的个人报工明细，请核实禅道日志。');
  return `<section class="effort-entry">
    <div class="effort-head"><strong>${heading}</strong>
      <span class="pill ${review.state === 'ready' ? 'teal' : 'amber'}">${stateLabel}</span>
      ${owner ? `<span>计划负责人　${esc(effortName(people, owner))}</span>` : ''}
    </div>
    ${people.length ? `<table aria-label="${title}，单位为小时">
      <thead><tr><th scope="col">${row?.vendor ? '内部跟进人' : '参与人'}</th>
        <th scope="col">已报工 (h)</th><th scope="col">剩余 (h)</th></tr></thead>
      <tbody>${people.map((p) => `<tr><th scope="row">${esc(p.realname ? staffName(p) : personLabel(p.account))}</th>
        <td>${qty(p.actual)}</td><td>${qty(p.remaining)}</td></tr>`).join('')}</tbody>
    </table>` : ''}
    <p>${esc(reason)}</p>
  </section>`;
}
function effortFor(item) {
  return preview.effortReviews?.find((e) =>
    item.id && e.id ? item.id === e.id : item.uid != null && item.uid === e.uid
  );
}
function effortDetail(item) {
  const review = effortFor(item);
  return review ? effortEntry(review, preview.rows.find((r) => r.uid === review.uid)) : '';
}
function effortSummary() {
  const list = preview.effortReviews;
  if (!list?.length) return '';
  const rows = new Map(preview.rows.map((r) => [r.uid, r]));
  const adopted = new Map(preview.items
    .filter((i) => i.kind === 'pull' && i.field === 'owner')
    .map((i) => [i.uid, i.zentao]));
  const protectedCount = list.filter((e) => e.state === 'protected').length;
  return `<details class="effort-list" ${list.length === 1 ? 'open' : ''}>
    <summary>${ico('ClockArrowUp')}<strong>工时归属 ${list.length} 项</strong>
      ${protectedCount ? `<span>${protectedCount} 项保留原生工时</span>` : ''}
    </summary>
    <div class="effort-rows">${list.map((e) => {
      const row = rows.get(e.uid);
      return effortEntry(e, row, true, adopted.get(e.uid) || rowIdentity(row));
    }).join('')}</div>
  </details>`;
}
function progressInfo(r) {
  if (!Number.isFinite(r?.workPercent)) return '';
  return `<section class="progress-info">
    <strong>Project 原生进度</strong>
    <div class="progress-metrics">
    ${[
      ['工时完成率', pct(r.workPercent)],
      ['工期完成率', pct(r.percent)],
      ['已耗 / 剩余', amount(r)],
    ]
      .map(([label, n]) => `<div><small>${label}</small><b>${esc(n)}</b></div>`)
      .join('')}</div>
    <p>${r.summary ? '由 Project 汇总下级任务。' : ''}工时按投入计算，工期按已完成的持续时间计算。</p>
    <dl>${Object.entries({
      原生实际开始: r.actualStart,
      原生实际完成: r.actualFinish,
      基线日期: r.hasBaseline
        ? [r.baselineStart?.slice(0, 10), r.baselineFinish?.slice(0, 10)].filter(Boolean).join(' 至 ')
        : '未保存',
      基准工时: r.hasBaseline ? qty(r.baselineWork) + ' 小时' : '',
      计划方式: r.manual === true ? '手动计划' : r.manual === false ? '自动计划' : '',
    })
      .filter(([, v]) => v)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
      .join('')}</dl>
  </section>`;
}
function summaryStrip(data) {
  if (!Number.isFinite(data?.workPercent)) return '';
  return `<div class="summary-strip">
    <strong>项目汇总</strong><span>工时完成率 <b>${pct(data.workPercent)}</b></span>
    <span>工期完成率 <b>${pct(data.percent)}</b></span><span>已耗 / 剩余 <b>${esc(amount(data))}</b></span>
    ${btn('project-summary', '查看依据', 'ChevronRight', 'text small')}</div>`;
}
function showSummary() {
  const data = screen === 'result' ? result?.projectSummary : projectSummary;
  if (!data) return;
  panel(
    '项目汇总',
    `<h3>${esc(state.project.name)}</h3>
    <p>数据来自上次读取的 Microsoft Project 项目摘要，包含计划中所有参与排程的任务。</p>
    ${progressInfo(data)}
    <dl><dt>当前开始</dt><dd>${esc(data.nativeStart || '未定')}</dd>
    <dt>当前完成</dt><dd>${esc(data.nativeFinish || '未定')}</dd></dl>
    ${!data.hasBaseline ? '<p>尚未保存基线。计划批准后，在 Project 选择「项目」→「设置基线」→「设置基线…」，核对范围后确定。若要比较工时，先核实原生工时列。</p>' : ''}`,
    btn('close', '完成', '', 'primary')
  );
}

const delayNames = { actual: '实际晚', forecast: '预计晚', overdue: '已逾期' };
const delayText = (item) =>
  delayNames[item?.kind] && Number.isInteger(item.days) && item.days > 0
    ? delayNames[item.kind] + ' ' + item.days + ' 天'
    : '日期待核实';
function delaySource(item) {
  const source = { baseline: '批准基线', plan: '禅道截止', current: 'Project 当前完成日' }[item?.reference];
  if (source) return source;
  return item?.kind === 'overdue' ? 'Project 当前完成日' : item?.baseline ? '批准基线' : '对照日期待核实';
}
function delayComparison(item) {
  if (!item) return '';
  const comparison =
    (item.reference === 'current' ? '对照 ' : '对照') + delaySource(item) + '，' + delayText(item);
  if (item.reference === 'plan' || !Number.isInteger(item.planDays) || !item.planFinish) return comparison;
  if (item.baseline && item.baseline === item.planFinish && item.planDays === item.days)
    return '对照基线与禅道截止，' + delayText(item);
  const days = item.planDays;
  const plan = days > 0 ? '晚 ' + days + ' 天' : days < 0 ? '早 ' + Math.abs(days) + ' 天' : '同日';
  return comparison + '。对照禅道截止，' + plan;
}
// 每次核对用新的数组。索引仅引用本次结果，不跨项目或登录复用任务。
const riskLists = new WeakMap();
function riskFor(row) {
  let byTask = riskLists.get(currentDelays);
  if (!byTask) {
    byTask = new Map();
    for (const d of currentDelays) {
      if (d.uid != null) byTask.set('u' + d.uid, d);
      if (d.id) byTask.set('t' + d.id, d);
    }
    riskLists.set(currentDelays, byTask);
  }
  return byTask.get('u' + row.uid) || (row.id ? byTask.get('t' + row.id) : undefined);
}
const rowIdentity = (row) => row?.owner || row?.resourceAccount || '';
const vendorHours = (row) => (row.vendorHours > 0 ? qty(row.vendorHours) + ' 小时' : '未提供');
const deliveryProgress = (row) => (Number.isFinite(row.vendorProgress) ? pct(row.vendorProgress) : '未反馈');
function resourceLabel(row) {
  const label = row?.resourceName || '',
    account = row?.resourceAccount || '';
  if (!label || !account) return label || account;
  if (label === account || label.endsWith(' (' + account + ')') || label.endsWith('（' + account + '）'))
    return label;
  return label + ' · ' + account;
}
function rowFacts(row) {
  if (!row) return '';
  const risk = riskFor(row);
  const fields = [];
  const approved = risk?.baseline || row.baselineFinish?.slice(0, 10);
  if (row.pendingBinding) fields.push(['编号状态', '待补回 #' + row.id + '，确认同步后才会写入主计划']);
  const stamp = (val) => val?.slice(0, 10) || '—';
  const hasDates = !!(
    risk ||
    row.baselineFinish ||
    row.id ||
    row.hasBaseline === false ||
    row.planStart ||
    row.planFinish
  );
  if (row.vendor)
    fields.push(
      ['承接单位', row.vendor],
      ['交付进度', deliveryProgress(row)],
      ['外部估算', vendorHours(row)],
      [
        '内部跟进人',
        row.resourceAccount === rowIdentity(row) && row.resourceName
          ? resourceLabel(row)
          : personLabel(rowIdentity(row)),
      ],
      ['跟进估算', row.estimate > 0 ? qty(row.estimate) + ' 小时（整个交付期）' : '未填写']
    );
  if (
    (!row.vendor && (row.resourceAccount || row.resourceName)) ||
    (row.vendor && row.resourceAccount && row.resourceAccount !== rowIdentity(row))
  )
    fields.push(['Project 资源', resourceLabel(row)]);
  let compare = '';
  if (hasDates) {
    const tag = (a, b) => '<span>' + esc(a) + '</span><b>' + esc(b) + '</b>';
    compare =
      '<section class="task-compare"><div class="task-compare-dates">' +
      tag('禅道预计开始', stamp(row.planStart)) +
      tag('禅道截止', stamp(risk?.planFinish || row.planFinish)) +
      tag('实际开始', stamp(row.realStarted || row.actualStart)) +
      tag('实际完成', stamp(row.finishedDate || risk?.actualFinish || row.actualFinish)) +
      '</div><div class="task-compare-basis">' +
      tag('批准基线完成', approved || '未设置基线') +
      '</div>' +
      (risk ? '<p class="task-delayed">' + esc(delayComparison(risk)) + '（自然日）</p>' : '') +
      '</section>';
  }
  return (
    compare +
    (fields.length
      ? '<section class="plan-facts"><strong>' +
        (row.vendor ? '外部交付与内部跟进' : '资源分配') +
        '</strong>' +
        '<dl>' +
        fields.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') +
        '</dl>' +
        (row.vendor ? '<p>跟进工时只计内部投入，交付进度按供应商反馈或交付确认记录。</p>' : '') +
        '</section>'
      : '')
  );
}
function riskSummary(delays, summary) {
  const rows = Array.isArray(delays) ? delays : [];
  const warning =
    summary?.hasBaseline === false
      ? '项目尚未保存批准基线。可按已核实的禅道计划对照，排期获批后请在 Project 保存基线。'
      : '';
  if (!rows.length) return warning ? statusNote(warning) : '';
  return `<details class="risk-list"><summary>${ico('ClockArrowUp')}<strong>延期提醒 ${rows.length} 项</strong>
    <span>${['overdue', 'forecast', 'actual']
      .map((k) => {
        const count = rows.filter((r) => r.kind === k).length;
        return count
          ? { overdue: '逾期', forecast: '预计延期', actual: '实际延期' }[k] + ' ' + count + ' 项'
          : '';
      })
      .filter(Boolean)
      .join(' · ')}</span></summary>
    <p>${warning}按当地自然日显示。单条任务的延期不代表整个项目延期。</p>
    <div class="risk-rows">${rows
      .map(
        (r) => `<div><strong>${esc(r.name)}${r.id ? ' · #' + esc(r.id) : ''}</strong>
    <span>批准基线<small>${esc(r.baseline || '未设置')}</small></span>
    <span>禅道截止<small>${esc(r.planFinish || '未提供')}</small></span>
    <span>当前完成<small>${esc(r.finish || '未提供')}</small></span>
    <span>实际完成<small>${esc(r.actualFinish || '未提供')}</small></span>
    <b>${esc(delayComparison(r))}</b></div>`
      )
      .join('')}</div>
    </details>`;
}
function staffStrip(staff) {
  if (!staff?.members?.length && !staff?.added?.length && !validCount(staff?.directoryCount)) return '';
  return `<details class="staff-strip"><summary>${ico('UsersRound')}<b>人员与资源</b>
   ${validCount(staff.directoryCount) ? `<span>资源表 ${staff.directoryCount} 人</span>` : ''}
   ${staff.members ? `<span>${Array.isArray(staff.byExecution) ? '本次指派涉及' : '项目团队'} ${staff.members.length} 人</span>` : ''}
   ${staff.added?.length ? `<span class="pill teal">本次补充 ${staff.added.length} 人</span>` : ''}</summary>
   ${resourceSummary(staff)}</details>`;
}
const hasSchedule = () => !!preview?.schedule?.changes?.length;
const schedulePending = () =>
  hasSchedule() &&
  (!['project', 'skip'].includes(preview.schedule.choice) ||
    (preview.schedule.choice === 'project' && !preview.schedule.canPublish));
const publishesSchedule = () => hasSchedule() && preview.schedule.choice === 'project';
const addsStaff = () => !!preview?.staffing?.added?.length;
function schedulePanel() {
  if (!hasSchedule()) return '';
  const { changes, code, choice, canPublish } = preview.schedule;
  const selected =
    choice === 'project'
      ? '已选择发布可写明细的新排期'
      : choice === 'skip'
        ? '已选择先接收执行事实，后续排期暂缓发布'
        : '请核实后续任务的时间变化';
  const range = (r) => spanDates(r?.start, r?.finish);
  const before = preview.impact?.before?.nativeFinish || preview.projectSummary?.nativeFinish;
  const after = preview.impact?.after?.nativeFinish;
  const live = state.demo ? '演示数据' : '当前预览';
  return `<section class="schedule-box" id="schedule-block" tabindex="-1">
    <div class="scope-title"><h2>${ico('CalendarRange')}后续排期 · ${changes.length} 项</h2>
     <span>${live}，尚未提交</span></div>
    ${before && after ? `<p>项目完成时间　${before === after ? `<b>${esc(before.slice(0, 10))}</b>，交付日期不变` : `${esc(before)} → <b>${esc(after)}</b>`}</p>` : ''}
    <div class="schedule-rows">${changes
      .map(
        (c) => `<div>
     <span><strong>${esc(c.name)}${c.id ? ' · #' + esc(c.id) : ''}</strong><small>${esc(c.reason || '副本重算')}</small></span>
     <span><small>调整前</small>${range(c.before)}</span>
     <span><small>调整后</small>${range(c.after)}</span></div>`
      )
      .join('')}</div>
    <div class="schedule-options">
     <strong>${selected}</strong>
     <p>仅接收时，这组重算日期保留到下次发布。手工修改和其他写入仍以核对列表为准。</p>
     ${!canPublish ? '<p class="schedule-blocked">目前不能发布这组日期，请核对任务状态、执行范围和冲突。</p>' : ''}
     <div class="plan-actions">
      ${btn('schedule-choice', '仅接收执行事实', 'ArrowDownLeft', 'outline', 'data-scope="skip" aria-pressed="' + (choice === 'skip') + '" ' + (!code ? 'disabled' : ''))}
      ${btn('schedule-choice', '批准发布后续排期', 'CalendarCheck2', 'outline', 'data-scope="project" aria-pressed="' + (choice === 'project') + '" ' + (!code || !canPublish ? 'disabled' : ''))}
      ${!state.demo ? btn('open', '回 Project 调整', 'ArrowUpRight', 'text') : ''}
     </div>
    </div></section>`;
}
Object.assign(actions, {
  'show-schedule'() {
    const panel = $('#schedule-block');
    panel?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: 'center' });
  },
  async 'schedule-choice'(button) {
    const item = preview?.schedule,
      scope = button.dataset.scope;
    if (
      !item?.code ||
      !['skip', 'project'].includes(scope) ||
      (scope === 'project' && !item.canPublish) ||
      scope === item.choice
    )
      return;
    choices[item.code] = scope;
    if (!fixes.includes(item.code)) fixes.push(item.code);
    await check(true);
    if (hasSchedule()) actions['show-schedule']();
    if (preview?.schedule?.choice !== scope)
      return notify('排期范围或任务状态已变化，请重新核对。本次没有写入。', true);
    notify('排期选择已重新核对，尚未写入。');
  },
});

function showDetail(i) {
  const t = preview.items[i];
  const effort = effortFor(t);
  const original = preview.rows.find((r) => (t.uid && t.uid === r.uid) || (t.id && t.id === r.id));
  const r = original && t.vendor && !original.vendor ? { ...original, vendor: t.vendor } : original;
  const stage = state.executions.find((e) => String(e.id) === String(t.execution));
  const details = {
    禅道编号: t.id ? '#' + t.id : '',
    执行: stage?.name,
    业务类型: r?.type,
    [effort ? '原计划负责人' : '计划负责人']: rowIdentity(r) && effortName(effort?.people, rowIdentity(r)),
    当前开始: r?.start,
    当前完成: r?.finish,
    估算工时: r?.estimate ? r.estimate + ' 小时' : '',
    当前处理人: r?.assignee,
    实际完成人: r?.finishedBy,
    父任务: t.parentId
      ? '#' + t.parentId
      : t.parentUid
        ? preview.rows.find((row) => row.uid === t.parentUid)?.name
        : '',
  };
  const id = t.id || t.parentId;
  panel(
    '变更详情',
    `${labelFor(t)}<h3>${esc(t.name)}</h3>${t.kind === 'create' || t.reason === effort?.reason ? '' : '<p>' + esc(t.reason) + '</p>'}
    ${'project' in t ? `<div class="compare"><div>Project<b>${value(t.field, t.project)}</b></div><div>禅道<b>${value(t.field, t.zentao)}</b></div></div>` : ''}
    ${effort ? effortEntry(effort, r) : ''}
    <dl>${Object.entries(details)
      .filter(([, v]) => v)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
      .join('')}</dl>
    ${rowFacts(r)}${r?.notes ? `<div class="annotation"><b>Project 备注</b><p>${esc(r.notes)}</p></div>` : ''}`,
    siteTask(id) + btn('close', '完成', '', 'primary')
  );
}
function siteTask(id) {
  return state.server && !state.demo && /^[1-9]\d*$/.test(id)
    ? `<a class="btn outline" href="${esc(state.server)}/task-view-${id}.html" target="_blank" rel="noopener noreferrer">${ico('ArrowUpRight')}禅道任务 #${id}</a>`
    : '';
}

function selectedRow(i, entry) {
  const original = workRows()[i];
  if (!original) return;
  const r = entry?.vendor && !original.vendor ? { ...original, vendor: entry.vendor } : original;
  const parent = workRows().find((row) => row.uid === r.parentUid);
  const fields = {
    禅道任务: r.id && (r.pendingBinding ? '待补回 #' : '#') + r.id,
    业务类型: r.summary
      ? r.id || entry?.kind === 'create'
        ? '父任务'
        : '汇总任务'
      : r.milestone
        ? '里程碑'
        : r.type,
    [parent?.id || entry?.parentUid ? '父任务' : '所属阶段']: parent
      ? parent.name + (parent.id ? ' · #' + parent.id : '')
      : '',
    计划负责人: !r.vendor && rowIdentity(r) && personLabel(rowIdentity(r)),
    当前开始: r.start,
    当前完成: r.finish,
    估算小时: (!r.vendor && r.estimate) || '',
    执行状态: r.status,
    当前处理人: r.assignee,
    [r.vendor ? '跟进已耗 / 剩余' : '已耗 / 剩余']: r.id ? `${qty(r.consumed)} / ${qty(r.left)} 小时` : '',
    [r.vendor ? '跟进进度' : '执行进度']: r.id ? pct(r.progress) : '',
    实际开始: r.realStarted,
    实际完成: r.finishedDate,
    实际完成人: r.finishedBy
      ? personLabel(r.finishedBy)
      : r.ownerEvidence === 'uncertain'
        ? '证据不足，请核对完成记录'
        : '',
    完成依据: r.finishedBy ? (r.ownerEvidence === 'history' ? '禅道完成动作' : '禅道完成人字段') : '',
    关闭人: r.closedBy,
    关闭原因: r.closedReason
      ? { done: '完成', cancel: '取消', canceled: '取消', cancelled: '取消' }[r.closedReason] ||
        r.closedReason
      : '',
    上次完成人: r.priorFinishedBy ? personLabel(r.priorFinishedBy) + '　' + (r.priorFinishedDate || '') : '',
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
    `<h3>${esc(r.name)}</h3>${rowFacts(r)}<dl>${Object.entries(fields)
      .filter(([, v]) => v)
      .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`)
      .join(
        ''
      )}</dl>${r.finishedBy ? '<p class="person-note">完成人是提交完成记录的人员。多人参与时，请在禅道工时日志中核对每人的投入。</p>' : ''}
    ${r.status === '已关闭' && !r.finishedDate ? '<p class="person-note">关闭未必代表完成。请同时核对剩余工时和实际完成时间。</p>' : ''}
    ${progressInfo(r)}${r.notes ? `<div class="annotation"><b>Project 备注</b><p>${esc(r.notes)}</p></div>` : ''}`,
    siteTask(r.id) + btn('close', '完成', '', 'primary'),
    'task-facts-modal'
  );
}

function showHelp() {
  const guide = state.demo
    ? [
        ['发布计划', '本次演示从两期项目主计划开始。检查范围后确认发布，观察任务编号回填。'],
        ['模拟团队更新', '选择模拟更新，看看禅道拆分的登录任务和团队填报的工时如何回到 Project。'],
        ['处理冲突', '两端调整了同一截止日期。选择保留哪一端，重新核对并同步。'],
        ['补录紧急工作', '在结果页继续模拟补录与实际工时回传，随时可以重新开始演示。'],
        ['核对人员', '继续模拟人员变更。分别核实禅道改派、两端同时改人和完成后关闭的记录。'],
      ]
    : [
        [
          '从主计划开始',
          projectFirst()
            ? '在工作台点「生成主计划」，选好保存位置。合序准备人员并打开 Project。为每项工作填写业务类型、排期和估算。找人时，在 Project 的「视图 → 资源工作表」按 Ctrl+F 搜姓名或账号，复制含账号的完整资源名称，回甘特图粘贴到「内部执行或跟进人」。也可打开按标准模板编好的 .mpp。'
            : '在 Microsoft Project 打开模板，另存为本项目的 .mpp。填任务名称、业务类型、计划负责人、计划起止与估算小时。负责人填禅道账号或可唯一识别的姓名。',
        ],
        [
          '组织计划',
          '通过缩进组织阶段。普通汇总、里程碑和管理事项留在本地。带业务属性的父任务和子任务按原层级核对。同步前保存并退出 Project。',
        ],
        [
          '发布与检查',
          '首次发布先核对项目、执行、成员和任务。默认建一个执行，也可按顶层阶段建立多个执行。确认后才创建并回填编号。后续同步可跳过有冲突的任务，不要复制或清空编号。',
        ],
        [
          '外部交付和内部跟进',
          '在计划里填写承接单位、内部跟进人和整个交付期的跟进估算。外协三天、内部跟进两小时，禅道只分配两小时。个人报工只表示跟进投入，交付进度按供应商反馈另行记录。',
        ],
        [
          '执行与变更',
          '新增和补录从主计划发起。拆分可在 Project 或禅道的原父项下逐项安排，检查时核实父子关系。工时、状态和实际日期在禅道填报。迟开工或晚完工时按实际填报，未批准改期就保留原预计日期。',
        ],
        [
          '原生进度与排程',
          '计划批准后，在 Project 的「项目」选项卡设置基线。延期按自然日对照基线和禅道截止日。工时完成率按投入计算，工期完成率按持续时间计算。副本重算后可批准下发后续排期、先接收事实暂缓发布日期，或回 Project 调整再检查。',
        ],
        [
          '负责人变动',
          '禅道改派后，选择是否更新计划负责人。两端都改人时核对写入方向。完成后转给验收人，按完成记录核实工作人。选择保留不会改派，跳过下次再处理。',
        ],
        [
          '恢复与交接',
          '中断后先重新检查。交接时导出记录，与最近一次成功同步的原文件一起交给接任人。接任人选择该 MPP 并导入记录，然后重新核对。原负责人应停止写入。',
        ],
      ];
  panel(
    '使用帮助',
    `<div class="guide">${guide.map(([h, p], i) => `<div><span>${i + 1}</span><section><b>${h}</b><p>${p}</p></section></div>`).join('')}</div>
   <details class="licenses"><summary>合序 3.1.7　·　开源许可</summary><div>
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
    ${online ? option('projects', 'FolderKanban', projectFirst() ? '主计划工作台' : '切换项目') : ''}
    ${projectFirst() && screen !== 'projects' ? option('discover', 'FolderOpen', '打开其他主计划') : ''}
    ${projectFirst() && screen !== 'projects' ? option('new-plan', 'FilePlus2', '生成主计划') : ''}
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
  if (!preview.canApply || !preview.token || schedulePending()) return;
  const stamp = state.demo
    ? '本次仅处理模拟数据。'
    : c.push + c.create || publishesSchedule() || addsStaff()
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
    ${addsStaff() ? `<dt>补充成员</dt><dd>${preview.staffing.added.map((x) => esc(staffName(preview.staffing.members?.find((y) => y.account === x) || x))).join('、')}</dd>` : ''}
   ${hasSchedule() ? `<dt>后续排期</dt><dd>${publishesSchedule() ? '发布可写任务的重算日期' : '这组日期暂缓发布，其他手工变更仍会按本次范围写入'}</dd>` : ''}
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
  const prior = preview;
  if (prior) {
    prior.token = null;
    prior.canApply = false;
  }
  let data;
  try {
    data = await busy('正在核对两端数据', () => api('preview', { mapping, choices }));
  } catch (error) {
    if (prior && screen === 'review') render();
    throw error;
  }
  accept(data);
  preview = data.preview;
  result = null;
  cachedRows = preview.rows;
  projectSummary = preview.projectSummary;
  currentStaff = preview.staffing || null;
  currentDelays = preview.delays || [];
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
  const summary = result.projectSummary;
  const delays = new Map((result.delays || []).map((d) => [String(d.uid), d]));
  const dates = result.rows
    .filter((r) => r.planStart || r.planFinish || delays.has(String(r.uid)))
    .map((r) => {
      const delayed = delays.get(String(r.uid));
      const values = [
        r.name,
        r.baselineFinish || delayed?.baseline || '未设置',
        r.planStart,
        r.planFinish || delayed?.planFinish,
        r.realStarted || r.actualStart,
        r.finishedDate || delayed?.actualFinish || r.actualFinish,
        delayComparison(delayed),
      ];
      return '<tr>' + values.map((v) => '<td>' + esc(v || '—') + '</td>').join('') + '</tr>';
    })
    .join('');
  const vendors = result.rows
    .filter((r) => r.vendor)
    .map((r) => {
      const values = [
        (r.summary ? '汇总 · ' : '') + r.name,
        r.vendor,
        vendorHours(r),
        deliveryProgress(r),
        rowIdentity(r),
        r.estimate > 0 ? qty(r.estimate) + ' 小时' : '未提供',
        r.id ? qty(r.consumed) + ' / ' + qty(r.left) : '—',
      ];
      return '<tr>' + values.map((v) => '<td>' + esc(v || '—') + '</td>').join('') + '</tr>';
    })
    .join('');
  const native = result.rows
    .filter((r) => Number.isFinite(r.workPercent))
    .map(
      (r) =>
        `<tr class="${r.summary ? 'summary' : ''}"><td>${esc(r.name)}</td><td>${esc(amount(r))}</td><td>${pct(r.workPercent)}</td><td>${pct(r.percent)}</td><td>${esc(r.actualStart || '—')}</td><td>${esc(r.actualFinish || '—')}</td><td>${esc(r.baselineFinish?.slice(0, 10) || '未设置')}</td></tr>`
    )
    .join('');
  const data = result.rows
    .map(
      (r) =>
        `<tr class="${r.summary ? 'summary' : ''}"><td style="padding-left:${Math.min(r.level || 1, 6) * 14}px">${esc(r.name)}</td><td>${r.id ? '#' + esc(r.id) : '—'}</td><td>${esc(r.owner || '—')}</td><td>${esc(r.assignee || '—')}</td><td>${esc(r.finishedBy || (r.ownerEvidence === 'uncertain' ? '待核实' : '—'))}</td><td>${esc(r.start)}</td><td>${esc(r.finish)}</td><td>${esc(r.status || (local(r) ? '仅本地' : '未发布'))}</td><td>${r.id ? esc(r.consumed) + ' / ' + esc(r.left) : '—'}</td></tr>`
    )
    .join('');
  const html = `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>合序 · 同步报告</title>
  <style>body{font:14px/1.65 Manrope,"Noto Sans SC","Microsoft YaHei",sans-serif;color:#11203b;background:#f4f8ff;margin:3vw}small{color:#1659ce;font-size:14px;font-weight:600}table{width:100%;border-collapse:collapse}h1{margin:8px 0 0;font-size:30px}h2{font-size:17px;margin-top:30px}th{background:#e7f0ff}th,td{text-align:left;padding:11px;border-bottom:1px solid #e4e9f2;overflow-wrap:anywhere}tr.summary td{font-weight:650;background:#effaf9}p{color:#526580}article{padding:36px;max-width:1160px;min-width:740px;margin:auto;background:linear-gradient(135deg,#e2f9fa,#e6efff 110%) top/100% 180px no-repeat white;box-shadow:0 10px 34px #1b4c8912;border-radius:22px}li{color:#935620}@media print{body{margin:0}article{min-width:0;padding:10px;box-shadow:none;font-size:11px}th,td{padding:6px}tr{break-inside:avoid}}</style>
  <article><small>合序　/　${state.demo ? '模拟数据 · ' : ''}同步报告</small><h1>${esc(state.project.name)}</h1><p>${esc(state.fileName)}　·　${esc(new Date(state.lastSync || Date.now()).toLocaleString('zh-CN'))}</p>
  <h2>本轮处理</h2><p>新建 ${result.created} 项，更新禅道 ${result.updated} 项，更新主计划 ${result.pulled} 项，接收子任务 ${result.added} 项，恢复绑定 ${result.recovered} 项。</p>
  ${result.issues?.length ? `<h2>仍需跟进</h2><ul>${result.issues.map((t) => `<li>${esc(t.name)}　${esc(t.reason)}</li>`).join('')}</ul>` : ''}
  ${summary ? `<h2>项目原生汇总</h2><p>工时完成率 <b>${pct(summary.workPercent)}</b>　工期完成率 <b>${pct(summary.percent)}</b>　已耗 / 剩余 <b>${esc(amount(summary))}</b></p><p>当前完成 ${esc(summary.nativeFinish || '未定')}　基准完成 ${esc(summary.baselineFinish || '未设置')}</p>` : ''}
  ${result.decisions?.length ? `<h2>人员与排程核对</h2><ul>${result.decisions.map((t) => `<li>${t.id ? '#' + esc(t.id) + ' ' : ''}${esc(t.name)}　${esc(t.reason)}</li>`).join('')}</ul>` : ''}
  <h2>主计划明细</h2><table><thead><tr><th>任务名称</th><th>禅道 ID</th><th>计划负责人</th><th>当前处理人</th><th>实际完成人</th><th>当前开始</th><th>当前完成</th><th>执行状态</th><th>禅道已耗 / 剩余（小时）</th></tr></thead><tbody>${data}</tbody></table>
  <p>实际完成人来自完成记录。涉及多人时，个人投入以禅道工时日志为准。</p>
  ${dates ? `<h2>禅道计划与实际日期</h2><p>按当地自然日对比。Project 当前日期见主计划明细。未设批准基线时，以可核实的禅道计划为对照。</p><table><thead><tr><th>任务名称</th><th>批准基线完成</th><th>禅道预计开始</th><th>禅道截止</th><th>实际开始</th><th>实际完成</th><th>延期情况</th></tr></thead><tbody>${dates}</tbody></table>` : ''}
  ${vendors ? `<h2>外部交付与内部跟进</h2><p>外部估算表示交付规模。父项预算与下级明细不重复相加。内部投入以跟进工时为准。</p><table><thead><tr><th>任务名称</th><th>承接单位</th><th>外部估算</th><th>交付进度</th><th>跟进人</th><th>跟进估算</th><th>跟进已耗 / 剩余（小时）</th></tr></thead><tbody>${vendors}</tbody></table>` : ''}
  ${native ? `<h2>Project 原生执行明细</h2><table><thead><tr><th>任务名称</th><th>已耗 / 剩余</th><th>工时完成率</th><th>工期完成率</th><th>实际开始</th><th>实际完成</th><th>基准完成</th></tr></thead><tbody>${native}</tbody></table>` : ''}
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
  const data = await busy(state.capabilities?.desktopShell ? '正在读取文件' : '请在系统窗口选择文件', () => api(route, {}), { picker: true });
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
    return land();
  });
}

function leaveStageSelection() {
  if (screen !== 'ranges') return;
  mapping = { ...rangeSaved };
  if (preview?.rangeOnly) preview = null;
}
function openIndex(to, origin) {
  if (!projectFirst()) return;
  hide();
  leaveStageSelection();
  if (to === 'projects') projectSearch = origin?.search || '';
  jump(to, { focus: !origin });
  if (!origin) return;
  const row = [...document.querySelectorAll('.workspace [data-act="choose-project"]')]
    .find(b => b.dataset.id === origin.id);
  if (row && row.getClientRects().length) {
    const top = Math.min(Math.max(64, origin.top), innerHeight - Math.min(row.offsetHeight, innerHeight / 2) - 8);
    window.scrollBy({ top: row.getBoundingClientRect().top - top, behavior: 'instant' });
    row.focus({preventScroll:true});
  } else $('.workspace h1')?.focus({preventScroll:true});
}
function backFromPage() {
  if (screen === 'ranges' || screen === 'review') return actions.setup();
  if (screen === 'result') return actions.home();
  if (screen === 'draft') return actions['plan-back']();
  const mark = screen === 'setup' && navigation.origin?.id === String(state.project?.id) ? navigation.origin : null;
  return openIndex(mark?.screen || 'projects', mark);
}
async function switchProject(b, approved = false) {
  const target = projects.find(p => String(p.id) === b.dataset.id);
  if (!target) return notify('项目列表已变化，请刷新后重选。', true);
  if (!approved && !isCurrent(target) && (unboundPlan() || state.fileSelectionPending || state.handoff || draftChanged)) {
    navigation.switchTo = b;
    return panel('切换到其他项目？',
      `<p>即将进入「${esc(target.name)}」#${esc(target.id)}。当前尚未确认的选择不会带过去。已保存的主计划保留在本机，稍后可重新打开。</p>`,
      btn('close', '取消') + btn('confirm-switch', '切换项目', 'ArrowRight', 'primary'));
  }
  hide();
  const fromList = b.dataset.act === 'choose-project' && ['directory','projects'].includes(screen);
  const origin = fromList ? { screen, id: b.dataset.id, top: b.getBoundingClientRect().top, search: projectSearch } : null;
  if (isCurrent(target)) {
    if (origin) navigation.origin = origin;
    return actions['parent-project']();
  }
  const data = await busy('正在切换项目', () => api('select', { projectId: b.dataset.id }));
  const visible = data.projects || projects;
  resetView(true);
  navigation.origin = origin;
  navigation.switchTo = null;
  navigation.quickSearch = '';
  navigation.quickTop = 0;
  accept({ ...data, projects: visible });
  await land();
  const list = $('#quick-rows'), current = $('#quick-rows .selected');
  if (list && current && list.clientHeight) {
    const y = current.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (y < 0 || y + current.offsetHeight > list.clientHeight)
      list.scrollTop += y - list.clientHeight / 2;
  }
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
  'choose-project': b => switchProject(b),
  'quick-project': b => switchProject(b),
  'confirm-switch': () => navigation.switchTo && switchProject(navigation.switchTo, true),
  'nav-start': () => openIndex('projects'),
  'nav-back': backFromPage,
  'parent-project'() {
    leaveStageSelection();
    if (screen === 'review' || screen === 'ranges') return jump('setup');
    return actions.home();
  },
  directory: () => openIndex('directory'),
  'all-projects'() {
    navigation.search = projectSearch;
    navigation.onlyLinked = false;
    navigation.folded.clear();
    openIndex('directory');
  },
  'dir-filter'(b) {
    navigation.onlyLinked = b.dataset.filter === 'linked';
    navigation.folded.clear();
    document.querySelectorAll('[data-act="dir-filter"]').forEach(el => el.setAttribute('aria-pressed', String(el === b)));
    updateGroups();
  },
  'toggle-group'(b) {
    const key = b.dataset.key;
    const closing = !navigation.folded.has(key);
    if (closing) navigation.folded.add(key);
    else navigation.folded.delete(key);
    b.setAttribute('aria-expanded', String(!closing));
    b.querySelector('svg').outerHTML = ico(closing ? 'ChevronRight' : 'ChevronDown', 16);
    document.getElementById('project-group-' + key).hidden = closing;
    $('.dir-expand').innerHTML = groupCommand(projectGroups());
  },
  'toggle-all'() {
    const groups = projectGroups();
    const close = groups.some(([key]) => !navigation.folded.has(key));
    navigation.folded = new Set(close ? groups.map(([key]) => key) : []);
    updateGroups();
  },
  file: () => choose('file'),
  import: () => choose('import'),
  'forget-import': async () => {
    accept(await api('forget-import', {}));
    jump('setup');
  },
  async open() {
    hide();
    await busy('正在打开主计划', () => api('open', {}), { external: true });
    if (preview) {
      preview = null;
      choices = {};
      fixes = [];
      if (screen === 'review') jump('setup');
    }
    notify(state.capabilities?.desktopShell ? '已打开主计划，编辑后请保存并退出 Project。' : '已请求打开主计划，编辑后请保存并退出 Project。');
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
    if (!preview?.canApply || !preview.token || schedulePending()) return;
    hide();
    const token = preview.token;
    preview.canApply = false;
    try {
      const data = await busy('正在同步', () => api('commit', { confirm: true, token }), { commit: true });
      showReceipt(data);
    } catch (error) {
      if (screen === 'review') render();
      throw error;
    }
  },
  async advance() {
    if (state.phase >= 4) return actions.restart();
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
  'project-summary': showSummary,
  impact: () => showImpact(false),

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
      `<p>将先备份当前文件，再将 ${esc(state.fileName)} 恢复到${state.restoreKind === 'verified' ? '已经核实但未完成切换时' : state.pending ? '本轮写入前' : '上次同步成功时'}的内容。之后的本地修改不会保留在恢复后的文件中。此操作不撤销禅道记录。</p><p>若要保留刚才的编辑，请取消恢复，先重新检查改动。</p>`,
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
  if (input.id === 'directory-search') {
    navigation.search = input.value;
    navigation.folded.clear();
    updateGroups();
    return;
  }
  if (input.id === 'quick-search') {
    navigation.quickSearch = input.value;
    navigation.quickTop = 0;
    $('#quick-rows').innerHTML = quickRows();
    $('#quick-rows').scrollTop = 0;
    return;
  }
  if (input.id === 'draft-name') {
    draftFields.name = input.value;
    draftInputsChanged();
  }
  if (input.id === 'draft-search') {
    tableQuery = input.value;
    refreshDraftRows(true);
  }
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
  if (select.id === 'draft-product' || select.id === 'draft-stage') {
    if (select.id === 'draft-product') draftFields.productId = select.value;
    else draftFields.byStage = select.checked;
    draftInputsChanged();
    if (!waiting) previewProject().catch(trouble);
    return;
  }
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
    const info = await busy('正在验证账号和权限', () =>
      api('login', {
        server: data.get('server').trim(),
        account: data.get('account').trim(),
        password: data.get('password'),
        remember: data.get('remember') === 'on',
      })
    );
    resetView();
    accept(info);
    await land();
  } catch (error) {
    const password = form.elements.namedItem('password');
    password.value = '';
    if (password.type === 'text') form.querySelector('[data-act="reveal"]').click();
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
const memberLists = new WeakMap();
function ownerName(owner) {
  if (state.demo) return { lin: '林远', chen: '陈意', xu: '许嘉' }[owner] || owner;
  const members = screen === 'draft' ? projectDraft?.members : currentStaff?.members;
  if (!members?.length) return owner;
  let names = memberLists.get(members);
  if (!names) {
    names = new Map(members.map(m => [m.account, m.realname]));
    memberLists.set(members, names);
  }
  return names.get(owner) || owner;
}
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
  const live = projectFirst();
  const active = screen === 'draft' || (screen === 'ranges' && rangeFrom === 'review') ? 'review'
    : screen === 'setup' || screen === 'ranges' ? (live ? 'directory' : 'setup') : screen;
  const item = (id, title, icon, where) => {
    return `<button type="button" class="navitem ${active === where ? 'current' : ''}" data-act="${id}" title="${title}" aria-label="${title}" ${active === where ? 'aria-current="page"' : ''}>${ico(icon, 20)}<span>${title}</span></button>`;
  };
  return `<div class="veil" data-act="sidebar"></div><aside class="rail">
    ${brand}<nav aria-label="工作区">
    ${live ? item('nav-start', '工作台', 'House', 'projects') + item('directory', '项目列表', 'FolderKanban', 'directory')
      : item('home', '工作台', 'House', 'setup')}
    ${item('nav-review', '同步核对', 'CircleCheck', 'review')}${item('receipt', '同步结果', 'ClipboardCheck', 'result')}
    <hr>${item('templates', '计划模板', 'FileStack')}${item('transfer', '交接与恢复', 'History')}</nav>
    ${quickProjects()}
    <div class="bottom-rail">${item('help', '帮助中心', 'CircleHelp')}
    <button class="profile" data-act="more" title="账号与更多操作">${avatar(state.account)}${ico('ChevronDown', 15)}</button></div>
  </aside>`;
}
function pathBar() {
  const root = screen === 'projects';
  const project = state.project && !root && screen !== 'directory' && screen !== 'draft';
  const step = { ranges: '阶段对应', draft: '新项目核对', review: '同步核对', result: '同步结果' }[screen];
  const link = (act, label, cls = '') => `<button type="button" class="${cls}" data-act="${act}" title="${esc(label)}">${esc(label)}</button>`;
  const end = label => `<strong aria-current="page" title="${esc(label)}">${esc(label)}</strong>`;
  const crumbs = [root ? end('工作台') : link('nav-start', '工作台')];
  if (screen === 'directory') crumbs.push(end('项目列表'));
  if (project) {
    crumbs.push(link('directory', '项目列表', 'path-list'));
    crumbs.push(step ? link('parent-project', state.project.name, 'path-project') : end(state.project.name));
  }
  if (step) crumbs.push(end(step));
  const backTo = screen === 'ranges' && rangeFrom === 'review' ? '同步核对'
    : project && step ? '当前项目' : project && navigation.origin?.screen === 'directory' ? '项目列表' : '工作台';
  return `${root ? '' : btn('nav-back', '<span>返回</span>', 'ArrowLeft', 'path-back',
    `title="返回${backTo} (Alt+←)" aria-label="返回${backTo}"`)}
    <nav class="project-path" aria-label="当前位置">${crumbs.join(ico('ChevronRight', 15))}</nav>`;
}
function topbar() {
  const crumb = {
    setup: '工作台',
    ranges: '阶段对应',
    projects: projectFirst() ? '工作台' : '项目',
    draft: '新项目核对',
    result: '同步结果',
    review: '同步核对',
  }[screen];
  const path = projectFirst() ? pathBar() : `<span>${crumb}</span>${state.project && screen !== 'projects' ? `<span class="slash">/</span><strong title="${esc(state.project.name)}">${esc(state.project.name)}</strong>` : ''}`;
  return `<div class="appbar">${ib('sidebar', '切换侧栏', 'PanelLeft')}${path}
    <div class="tools">${state.demo ? `<span class="demo-ind">${ico('CirclePlay', 16)}离线演示</span>${btn(state.demoOnly ? 'restart' : 'leave', state.demoOnly ? '重新开始' : '退出演示', '', 'text small exitdemo')}` : `<span class="connected"><span class="dot green"></span>已连接</span>`}
    ${ib('more', '更多操作', 'Ellipsis')}</div></div>`;
}
function render() {
  const stopped = `<div class="splash"><img src="mark.svg" width="55" alt="合序"><h2>本次会话已结束</h2><p>可以关闭此页。下次双击合序继续。</p></div>`;
  if (screen === 'login' || screen === 'stopped') {
    app.innerHTML = screen === 'login' ? login() : stopped;
    return;
  }
  const content = {
    projects: listProjects,
    directory: directoryView,
    draft: draftView,
    setup,
    ranges: showStage,
    review,
    result: outcome,
  }[screen]();
  app.innerHTML = `<div class="shell ${collapsed ? 'mini-rail' : ''} ${projectFirst() ? 'multi-project' : ''}">${nav()}<div class="workspace">${topbar()}${content}</div></div>`;
  if ($('#quick-rows')) $('#quick-rows').scrollTop = navigation.quickTop;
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
    <h1 tabindex="-1">${state.demo ? esc(state.project.name) : `<button class="project-switch" data-act="${projectFirst() ? 'directory' : 'projects'}" title="切换项目">${esc(state.project.name)}${ico('ChevronDown', 22)}</button>`}</h1>
    <p>${projectFirst() ? '禅道 #' + esc(state.project.id) + '　·　' : ''}${esc(caption)}</p></div>
    <div class="rowtools">
     ${!state.demo && state.available ? btn('open', '打开计划', 'ArrowUpRight', 'outline') : ''}
     ${state.available ? btn('check', inspectLabel(), 'RefreshCw', 'primary large', ready ? '' : 'disabled') : btn('file', '选择主计划', 'FolderOpen', 'primary large')}
    </div></div>
    ${!state.demo && !state.desktop ? `<div class="callout caution">${ico('Monitor')}<div>未检测到桌面版 Microsoft Project。请使用已安装 Project 的 Windows 电脑，或先${btn('demo', '体验演示', '', 'text small')}。</div></div>` : ''}
    ${state.restoreBackup ? `<div class="callout restore-backup" role="status">${ico('History')}<div><b>已恢复主计划，恢复前的文件备份在</b><br>${esc(state.restoreBackup)}</div></div>` : ''}
    ${state.handoff ? `<div class="callout">${ico('Check')}已选择交接记录 ${btn('forget-import', '取消导入', '', 'text small')}</div>` : ''}
    ${!state.executions.length ? `<div class="callout caution">没有可访问的执行（迭代）。请在禅道项目的「迭代」页核实，没有「添加执行」权限时请联系管理员。${btn('reload', '刷新', 'RotateCw', 'text')}</div>` : ''}
    ${state.fileName && !state.available ? statusNote('未找到本机主计划「' + state.fileName + '」。如果已移动文件，请点击主计划卡片重新选择原文件。',true) : ''}
    <div class="bridge"><button class="side from" data-act="${state.demo ? 'file-info' : 'file'}" title="${esc(state.filePath || '查看主计划')}">${paper}<span><b>Project 主计划</b>
       <small>${ico('FileText', 16)}<span>${esc(state.fileName || '未选择本机文件')}</span></small>${state.demo ? '' : `<span class="side-link">${state.fileName ? '更换主计划' : '选择主计划'}${ico('ChevronRight', 14)}</span>`}</span></button>
      ${threads()}<button class="side to" data-act="scope-info" title="${esc(state.project.name)} · #${esc(state.project.id)}">${crystal()}<span><b>禅道项目</b><small>${ico('Layers', 16)}<span>${esc(state.project.name)}</span></small>${state.demo ? '' : `<span class="side-link">查看或切换项目${ico('ChevronRight', 14)}</span>`}</span></button>
    </div>
    ${planError ? `<div class="callout caution">${ico('CircleAlert')}<span>${esc(planError)}</span>${btn('inspect', '重新读取', 'RotateCw', 'text small')}</div>` : ''}
    ${['closed', 'suspended', 'cancel', 'pause'].includes(state.project.status) ? '<div class="callout caution">项目已结束或暂停。仅核实已有绑定并回传执行信息，不新建或修改禅道任务。</div>' : ''}
    ${state.available ? `<div class="plan-overview">${summaryStrip(projectSummary)}${riskSummary(currentDelays, projectSummary)}${staffStrip(currentStaff)}${planTools()}<div id="timeline">${drawPlan()}</div></div>` : newWorkspace()}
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
  const accountNames = new Map();
  const names = new Map();
  for (const r of rows) {
    const account = rowIdentity(r);
    if (!account) continue;
    const name = ownerName(account);
    const label =
      name !== account ? name : r.resourceAccount === account && r.resourceName ? r.resourceName : account;
    accountNames.set(account, label);
    if (!names.has(label)) names.set(label, new Set());
    names.get(label).add(account);
  }
  const rowOwner = (r) => {
    const account = rowIdentity(r),
      name = accountNames.get(account) || account;
    if (names.get(name)?.size > 1)
      return `<span class="ambiguous-person"><b>${esc(name)}</b><small>${esc(account)}</small></span>`;
    return avatar(name);
  };
  const items = [];
  let hideBelow = Infinity,
    rootIndex = -1;
  for (const [index, row] of rows.entries()) {
    if (row.level === 1) rootIndex++;
    if (row.level <= hideBelow) hideBelow = Infinity;
    if (!term && row.level > hideBelow) continue;
    if (
      term &&
      ![
        row.name,
        row.id,
        row.type,
        row.owner,
        ownerName(row.owner),
        row.status,
        row.assignee,
        row.vendor,
        row.resourceAccount,
        row.resourceName,
        row.finishedBy,
        ownerName(row.finishedBy),
        ownerName(row.assignee),
      ]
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
  <div class="planrow tablehead" role="row"><span>任务名称</span><span>负责人</span><span>当前排期</span><span>内部估算</span>${last}</div>
  <div class="lines">
  ${records
    .map(({ row: r, index, rootIndex }) => {
      const a = dayNumber(r.start),
        b = dayNumber(r.finish),
        left = ((a - grid.min) / grid.span) * 100,
        w = ((b + 1 - a) / grid.span) * 100,
        valid = Number.isFinite(left + w) && w > 0;
      const barPct = r.vendor
        ? (r.vendorProgress ?? 0)
        : Number.isFinite(r.percent) && !state.demo
          ? r.percent
          : r.id
            ? r.progress
            : 0;
      const shape = valid
        ? `<i class="taskbar ${r.milestone ? 'diamond' : ''}" style="left:${r.milestone ? left + w * 0.5 : left}%;width:${w}%" title="${esc(r.start)} 至 ${esc(r.finish)}${!r.milestone ? ' · ' + (r.vendor ? '交付进度 ' + deliveryProgress(r) : (state.demo ? '演示进度 ' : '工期完成率 ') + pct(barPct)) : ''}">${barPct > 0 && !r.milestone ? `<i class="actual-bar" style="width:${Math.min(100, barPct)}%"></i>` : ''}</i>`
        : '';
      const risk = riskFor(r);
      const name = `<span class="tree" style="--level:${Math.min(r.level - 1, 6)}">
      <span class="seq">${index + 1}</span>
      ${r.summary ? `<button data-act="fold" data-uid="${r.uid}" aria-label="${folded.has(r.uid) ? '展开' : '折叠'}${esc(r.name)}" aria-expanded="${!folded.has(r.uid)}">${ico(folded.has(r.uid) ? 'ChevronRight' : 'ChevronDown', 16)}</button>` : `<span class="indent"></span>`}
      ${ico(r.summary ? 'FolderClosed' : r.milestone ? 'Milestone' : 'SquareCheck', r.summary ? 17 : 15)}
      <span class="task-caption"><b title="${esc(r.name)}">${esc(r.name)}</b>
      ${
        risk || r.vendor || r.pendingBinding
          ? `<span class="row-badges">
      ${r.pendingBinding ? `<small class="risk-flag" title="确认同步后才会写入主计划">待补回 #${esc(r.id)}</small>` : ''}
      ${r.vendor ? `<small class="vendor-flag" title="${esc(r.vendor)} · 交付进度 ${esc(deliveryProgress(r))}">外协</small>` : ''}
      ${risk ? `<small class="risk-flag" title="${esc(delayComparison(risk))}（自然日）">${esc(delayText(risk))}</small>` : ''}</span>`
          : ''
      }</span></span>`;
      const list = `<span>${esc(r.summary ? (r.id ? '父任务' : '阶段汇总') : r.milestone ? '里程碑' : r.type)}</span><span>${r.id ? '#' + esc(r.id) : '—'}</span>
      <span class="state-text ${r.status === '进行中' ? 'running' : ['已完成', '已关闭'].includes(r.status) && r.finishedDate && !r.left ? 'finished' : ['已暂停', '已取消', '已关闭'].includes(r.status) ? 'held' : ''}">${esc(r.status || (local(r) ? '仅本地' : '待发布'))}</span><span>${r.vendor ? `<span class="delivery-value" title="内部跟进进度 ${pct(r.progress)}">交付 ${esc(deliveryProgress(r))}</span>` : r.id ? `<progress aria-label="禅道执行进度" max="100" value="${+r.progress}"></progress>${+r.progress}%` : r.summary && Number.isFinite(r.workPercent) ? `<span title="Project 工时完成率">${pct(r.workPercent)}</span>` : '—'}</span>`;
      return `<div role="row" tabindex="0" class="planrow ${r.summary ? 'parent' : ''} ${rootIndex % 2 ? 'aqua' : 'sea'}" data-act="row" data-index="${index}">
      ${name}<span title="${esc(personLabel(rowIdentity(r)))}">${rowOwner(r)}</span><span class="duration" title="${esc(r.start)} 至 ${esc(r.finish)}">${r.start === r.finish ? esc(showDate(r.start)) : dateRange(r.start, r.finish)}</span>
      <span title="${r.vendor ? '内部跟进工时' : '计划估算'}">${r.estimate ? esc(r.estimate) + ' h' : '—'}</span>
      ${gantt ? `<span class="lane">${shape}</span>` : list}</div>`;
    })
    .join('')}${gantt ? dependencyPaths(records, grid) : ''}</div></div></div>
  ${pages > 1 ? `<div class="paging">${ib('prev-task', '上一页', 'ChevronLeft')} ${tablePage} / ${pages} ${ib('next-task', '下一页', 'ChevronRight')}</div>` : ''}`;
}

const groupLists = new WeakMap();
function grouped() {
  const cached = groupLists.get(preview.items);
  if (cached) return cached;
  const map = new Map(),
    records = [];
  const idFor = (it, i) => (it.id ? 'id.' + it.id : it.uid || 'i.' + i);
  for (const [i, it] of preview.items.entries()) {
    const cat = category(it);
    if (it.kind === 'record') {
      records.push([i, it]);
      continue;
    }
    const key = it.code || cat + '-' + idFor(it, i);
    if (!map.has(key)) map.set(key, { items: [], i, cat });
    map.get(key).items.push(it);
  }
  for (const [i, it] of records) {
    const id = idFor(it, i),
      fallback = 'other-' + id;
    const group = map.get('in-' + id) || map.get('out-' + id) || map.get(fallback);
    if (group) group.items.push(it);
    else map.set(fallback, { items: [it], i, cat: 'other' });
  }
  const sort = ['decision', 'other', 'out', 'in', 'keep'];
  const groups = [...map.values()].sort((a, b) => sort.indexOf(a.cat) - sort.indexOf(b.cat));
  groupLists.set(preview.items, groups);
  return groups;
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
      return `<button type="button" data-act="filter" data-tab="${key}" aria-pressed="${filter === key}">${key === 'decision' && preview.counts.conflict === count && !preview.items.some((i) => i.code && i.projectAction === 'keep') ? '仅看冲突' : title} <span>${count}</span></button>`;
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
  const copyLabel =
    cat === 'decision'
      ? t.field === 'owner' && t.projectAction === 'keep'
        ? '核对人员'
        : t.field === 'impact'
          ? '查看影响'
          : t.kind === 'conflict'
            ? '处理冲突'
            : '核对风险'
      : '';
  if (t.kind === 'conflict' && t.field === 'owner') {
    content = t.source === 'finishedBy' ? '实际完成人' : t.source === 'unknown' ? '人员待核实' : '人员改派';
    a = esc(personLabel(t.project));
    b = esc(personLabel(t.zentao));
  }
  if (t.kind === 'create') {
    content = t.parentId || t.parentUid ? '新增子任务' : row?.vendor || t.vendor ? '外部跟进' : '新增任务';
    a =
      esc(rowIdentity(row) ? personLabel(rowIdentity(row)) : '未分配') +
      ' · ' +
      esc(qty(row?.estimate)) +
      ' h';
    b = esc(state.executions.find((e) => e.id === String(t.execution))?.name || '待发布');
  }
  if (t.kind === 'split') {
    content = '新增子任务';
    a = '父任务 #' + esc(t.parentId);
    b = esc(t.name);
  }
  if (row?.vendor && ['progress', 'consumed', 'left', 'estimate'].includes(t.field)) {
    content = { progress: '跟进进度', consumed: '跟进已耗', left: '跟进剩余', estimate: '跟进估算' }[t.field];
  }
  if (t.field === 'schedule' && t.kind === 'push') {
    const change = preview.schedule?.changes?.find(
      (c) => (c.id && c.id === t.id) || (c.uid != null && c.uid === t.uid)
    );
    if (change) {
      a = dateRange(change.after.start, change.after.finish);
      b = dateRange(change.before.start, change.before.finish);
    }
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
   <span class="diffname">${ico('ChevronRight', 15)}${ico(cat === 'decision' ? 'GitFork' : styleOf(t)[1], 18)}<b title="${esc(name)}">${esc(name)}</b>${main.id ? `<small>${row?.pendingBinding ? '待补回 ' : ''}#${esc(main.id)}</small>` : ''}</span>
   ${displayFields ? `<span class="label">${content}${multiple}</span><span class="lhs">${a}</span><span class="dir">${ico(arrow, 19)}</span><span class="rhs">${b}</span>` : `<span class="desc">${esc(t.reason)}</span>`}
   <span class="act">${copyLabel ? `<span class="pill amber">${copyLabel}</span>` : labelFor(t)}</span></button>`;
}
function filteredList() {
  const term = search.trim().toLowerCase();
  const rowMap = new Map(preview.rows.map((r) => [r.uid, r]));
  const list = grouped().filter(({ items, cat }) => {
    if (filter === 'all' ? cat === 'keep' : cat !== filter) return false;
    return (
      !term ||
      items.some((item) =>
        [
          item.name,
          item.id,
          item.reason,
          item.field,
          item.project,
          item.zentao,
          titles[item.field],
          item.vendor,
          rowMap.get(item.uid)?.vendor,
          rowMap.get(item.uid)?.owner,
          rowMap.get(item.uid)?.resourceName,
        ]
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
  const peopleOnly = n && unassignedDecisions().every((t) => t.field === 'owner');
  const targets = new Set(Object.values(preview.mapping)).size;
  const localOnly =
    !addsStaff() &&
    !publishesSchedule() &&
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
        (peopleOnly ? '核对人员' : c.conflict === n ? '处理冲突' : '核对风险') +
          ' (' +
          n +
          ') ' +
          ico('ArrowRight'),
        '',
        'primary large'
      )
    : schedulePending()
      ? btn('show-schedule', '核对后续排期', 'CalendarRange', 'primary large')
      : preview.canApply && preview.token
        ? localOnly
          ? btn('commit', hasSchedule() ? '确认接收执行事实' : '确认更新主计划', 'Check', 'primary large')
          : btn('confirm', preview.first ? '核对发布范围' : '核对同步范围', 'ArrowRight', 'primary large')
        : btn('check', '重新检查', 'RefreshCw', 'outline large');
  const stats = [
    ['blue', 'ArrowUp', '写入禅道', c.create + c.push, 'out'],
    ['mint', 'ArrowDown', '更新 Project', c.pull + c.split + c.recover, 'in'],
    ['gold', 'GitFork', '需要确认', n + Number(schedulePending()), 'decision'],
  ];
  const note =
    schedulePending() && !n
      ? '请在「后续排期」选择是否发布本组重算日期。其他手工修改另按核对列表处理。'
      : preview.blocked && !n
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
     <div class="rowtools">${btn('setup', projectFirst() ? '返回当前项目' : '返回工作台', '', 'outline')}${main}</div></div>
    <div class="stats">${stats.map(([color, mark, text, n, cat]) => `<button class="metric ${color}" data-act="filter" data-tab="${cat}" ${n ? '' : 'disabled'}>${crystal(color, mark)}<span><b>${text}</b><strong>${n}</strong></span></button>`).join('')}</div>
    ${schedulePanel()}
    ${preview.missingBaseline && projectSummary?.hasBaseline !== false ? statusNote(preview.missingBaseline + ' 行尚未设置基线。批准后可在 Project 中为这些任务设置基线，不要覆盖已有批准记录。') : ''}
    ${riskSummary(currentDelays, projectSummary)}
    ${staffStrip(currentStaff)}
    ${effortSummary()}
    <div class="plan-head"><div id="tabs" class="segments">${tabs()}</div><div class="input mini">${ico('Search', 16)}<input id="search" placeholder="搜索任务" type="search" value="${esc(search)}" aria-label="搜索核对任务"></div></div>
    ${preview.impact?.changes?.length ? `<div class="impact-strip">${ico('FileText', 18)}<span>Project 副本试算　<b>${preview.impact.changes.length}</b> 行变化${preview.impact.risks ? '，' + preview.impact.risks + ' 行涉及排程或资源' : ''}。原文件尚未修改。</span>${btn('impact', '查看影响', 'ChevronRight', 'text small')}</div>` : ''}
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
 ${effortDetail(t)}
 <div class="details-list">${group.items
   .map(
     (item) => `<section><b>${esc(titles[item.field] || '处理说明')}</b><p>${esc(item.reason)}</p>
 ${'project' in item ? `<div class="compare"><div>Project<b>${value(item.field, item.project)}</b></div><div>禅道<b>${value(item.field, item.zentao)}</b></div></div>` : ''}</section>`
   )
   .join(
     ''
   )}</div>${rowFacts(preview.rows.find((r) => (t.uid != null && r.uid === t.uid) || (t.id && r.id === t.id)))}`,
    siteTask(t.id) + btn('close', '完成', '', 'primary')
  );
}
function showImpact(decision) {
  const view = preview?.impact;
  if (!view) return;
  const timeline = (r) =>
    r
      ? [r.nativeStart || r.start || '未定', r.nativeFinish || r.finish || '未定']
          .map((s) => esc(String(s).replace(/:00$/, '')))
          .join(' 至 ')
      : '新接收的子任务';
  const item = (c) => {
    const schedule = c.reasons.length || !c.was;
    const info = (row) =>
      row
        ? `<b>${esc(amount(row))}</b>
      <small>工时完成率 ${pct(row.workPercent)} · 工期完成率 ${pct(row.percent)}</small>
      ${schedule ? `<small>${timeline(row)}</small><small>工期 ${qty(row.durationHours)} 小时　资源分配 ${row.nativeAssignments || 0} 项</small>` : ''}`
        : '<b>新增子任务</b>';
    return `<section class="impact-change">
      <div><b>${c.id ? '#' + esc(c.id) + '　' : ''}${esc(c.name)}</b><small>${esc(c.reasons.join('、') || (c.summary ? '汇总' : '原生工时'))}</small></div>
      <div class="impact-compare"><div><span>当前计划</span>${info(c.was)}</div>
      <div><span>试算后</span>${info(c.now)}</div></div></section>`;
  };
  const schedule = view.changes.filter((c) => c.reasons.length);
  const others = view.changes.filter((c) => !c.reasons.length);
  const footer = decision
    ? btn('close', '取消', '', 'outline') + btn('adopt', '确认排程影响', 'Check', 'primary')
    : btn('close', '返回核对', '', 'primary');
  panel(
    'Project 排程影响',
    `<p class="impact-lead">已在副本中保存、重开并计算。工时依次为已耗 / 剩余。${decision ? '确认后仍需执行同步。' : ''}</p>
  ${view.after ? `<div class="impact-total"><b>试算后项目汇总</b><span>${esc(amount(view.after))}</span><span>工时 ${pct(view.after.workPercent)}　工期 ${pct(view.after.percent)}</span></div>` : ''}
  ${schedule.length ? `<h3>日期、工期或资源变化（${schedule.length}）</h3>${schedule.map(item).join('')}` : ''}
  ${others.length ? `<details ${schedule.length ? '' : 'open'}><summary>其余变化（${others.length}）</summary>${others.map(item).join('')}</details>` : ''}
  <p>保留原有基线、前置关系和日历。若试算与预期不符，请返回主计划核对排程。</p>`,
    footer,
    'impact-box'
  );
}
function personDecision(item, pos, total, card) {
  const chooseSite = item.options.includes('zentao');
  const canAssign = item.projectAction === 'push';
  const people = effortFor(item)?.people;
  const name = (account) => effortName(people, account);
  const title = canAssign ? '处理人员冲突' : item.source === 'finishedBy' ? '核对实际完成人' : '核对负责人';
  const source = item.source === 'finishedBy' ? '禅道实际完成人' : '禅道当前处理人';
  const evidence = [
    ['任务状态', item.status],
    ['当前处理人', item.assignee ? name(item.assignee) : '无'],
    [
      '实际完成人',
      item.evidence === 'uncertain'
        ? '待核实'
        : item.finishedBy
          ? name(item.finishedBy)
          : ['已完成', '已关闭'].includes(item.status)
            ? '未提供'
            : '',
    ],
    ['实际完成', item.finishedDate],
    ['关闭人', item.closedBy && name(item.closedBy)],
  ];
  panel(
    `<span class="badge-fork">${ico('GitFork', 22)}</span>${title}<small>${pos} / ${total}</small>`,
    `<h3>${esc(item.name)} <small>#${esc(item.id)}</small></h3><p>${esc(item.reason)}</p>
    <div class="person-evidence">${evidence
      .filter(([, v]) => v)
      .map(([k, v]) => `<span>${k} <b>${esc(v)}</b></span>`)
      .join('')}</div>
    ${effortDetail(item)}
    ${canAssign ? `<div class="previous">${ico('History', 16)}上次计划负责人　${esc(name(item.base))}</div>` : ''}
    <div class="compare-cards ${chooseSite ? '' : 'one'}">
    ${card('project', 'Project 计划负责人', name(item.project), canAssign ? '按计划改派禅道' : '保留计划负责人')}
    ${chooseSite ? card('zentao', source, name(item.zentao), '更新计划负责人') : ''}</div>
    <p class="person-note">${canAssign ? '按计划改派会修改线上任务。采用禅道值仅更新 Project。' : chooseSite ? '两种选择都不会改变禅道指派。保留后，同一差异不会重复提醒。' : '请先核对禅道任务详情、历史及工时。信息不足时请选择本次跳过。'}</p>`,
    btn('skip', '本次跳过', '', 'text left') +
      siteTask(item.id) +
      btn('close', '取消', '', 'outline') +
      btn('adopt', '采用所选值', 'Check', 'primary', proposal ? '' : 'disabled'),
    'decision-box person-box'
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
  if (item.field === 'impact') return showImpact(true);
  if (item.field === 'owner' && conflict && item.options) return personDecision(item, pos, all.length, card);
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
 <div class="compare-cards">${card('project', 'Project', item.project, '更新至禅道')}${card('zentao', '禅道', item.zentao, '更新至 Project')}</div>`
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
  const created = result.provision;
  const status = problems.length ? '已同步，仍有事项需跟进' : created ? '项目已创建并发布' : '同步完成';
  const numbers = [
    [result.created, '新建任务'],
    [result.updated, '更新禅道'],
    [result.pulled, '回传计划'],
    [result.added, '接收子任务'],
  ];
  if (result.recovered) numbers.push([result.recovered, '恢复绑定']);
  const follow =
    state.demo &&
    state.phase < 4 &&
    ((state.phase === 1 && !result.rows.some((r) => r.parentUid === 2)) ||
      (state.phase === 2 && !result.rows.some((r) => r.uid === 25 && r.id)) ||
      (state.phase === 3 && !result.rows.some((r) => r.uid === 25 && r.status === '已完成')) ||
      result.issues?.some((i) => i.kind === 'issue'));
  return `<div class="section receipt">
 <div class="heading"><div><h1 tabindex="-1">${status}</h1><p>${esc(timeOf(result.lastSync || state.lastSync))} · 已绑定 ${n} 项${state.demo ? ' · 模拟数据' : ' · 已保存到原位置'}</p></div>
  <div class="rowtools">${btn('report', '保存报告', 'FileDown', 'outline')}${state.demo && !follow ? btn('advance', phaseLabel[state.phase], 'CirclePlay', 'primary large') : btn('home', projectFirst() ? '返回当前项目' : '返回工作台', 'ArrowRight', 'primary large')}</div>
 </div>
 <div class="stats receipt-band"><div class="medal">${crystal('mint', 'Check')}<strong>已核对</strong></div>
 ${numbers.map(([v, t]) => `<div><b>${t}</b><strong>${v}</strong></div>`).join('')}</div>
 ${problems.length ? `<div class="follow">${problems.map((t) => `<div class="callout caution">${ico('CircleAlert')}<span><b>${esc(t.name)}</b>　${esc(t.reason)}</span>${siteTask(t.id || result.rows.find((r) => r.uid === t.uid)?.id)}</div>`).join('')}</div>` : ''}
 ${created ? `<div class="provision-facts">${ico('CircleCheck')}<strong>${esc(created.projectName)} · #${esc(created.projectId)}</strong><span>${shownCount(created.executions)} 个执行</span><span>团队 ${shownCount(created.members)} 人</span><span>已关联原主计划</span></div>` : ''}
 ${validCount(result.pendingSchedule) && result.pendingSchedule > 0 ? statusNote('已接收执行事实。' + result.pendingSchedule + ' 项后续排期暂未发布，下次检查仍可核对。', true) : ''}
 ${summaryStrip(result.projectSummary)}
 ${riskSummary(result.delays, result.projectSummary)}
 ${staffStrip(result.staffing)}
 ${result.decisions?.length ? `<details class="review-log"><summary>核对记录（${result.decisions.length}）</summary>${result.decisions.map((t) => `<p><b>${t.id ? '#' + esc(t.id) + ' ' : ''}${esc(t.name)}</b>　${esc(t.reason)}</p>`).join('')}</details>` : ''}
 ${planTools('同步后的主计划')}<div id="timeline">${drawPlan()}</div>
 <div class="actionline">${btn('check', '再次检查', 'RefreshCw', 'outline')}
 ${state.demo ? btn('home', '返回工作台', 'House', 'text') : btn('open', '打开主计划', 'ArrowUpRight', 'text')}</div>
 ${result.backup ? `<details class="backup"><summary>本次备份位置</summary><p>${esc(result.backup)}</p></details>` : ''}
 </div>`;
}
async function workspace(read = true) {
  hide();
  if (unboundPlan()) return routePlan();
  if (!state.project) return jump('projects');
  if (read) {
    currentStaff = null;
    currentDelays = [];
    planError = '';
    cachedRows = [];
    projectSummary = undefined;
    folded.clear();
    tableQuery = '';
    tablePage = 1;
    if (state.available && (state.demo || state.desktop)) {
      try {
        const data = await busy('正在读取主计划', () => api('inspect', {}));
        cachedRows = data.rows;
        projectSummary = data.projectSummary;
        currentStaff = data.staffing || null;
        currentDelays = data.delays || [];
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
  home: () => (unboundPlan() ? jump('projects') : workspace(screen !== 'review' || !cachedRows.length)),
  'nav-review'() {
    if (unboundPlan()) {
      if (screen === 'draft') return;
      if (projectDraft) return jump('draft');
      if (selectedPlan().kind === 'new') return previewProject();
      if (selectedPlan().kind === 'empty' && selectedPlan().available) return inspectPlan();
      return notify(selectedPlan().issue || '请核实主计划文件后再检查。', true);
    }
    if (!state.project || !state.available) {
      notify(state.project || projectFirst() ? '请先在工作台选择主计划。' : '请先选择禅道项目。');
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
    currentStaff = result.staffing || null;
    currentDelays = result.delays || [];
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
      (!state.demo ? btn(projectFirst() ? 'directory' : 'projects', '切换项目', 'ArrowLeftRight', 'outline') : '') +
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
      leaveStageSelection();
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
    if (b.dataset.tab === 'decision' && schedulePending() && !unassignedDecisions().length)
      return actions['show-schedule']();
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
document.addEventListener('scroll', e => {
  if (e.target.id === 'quick-rows' && e.target.isConnected) navigation.quickTop = e.target.scrollTop;
}, true);
document.addEventListener('keydown', (e) => {
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft' && projectFirst()) {
    e.preventDefault();
    if (!e.repeat && !waiting && !dialog.open && !working.open) $('[data-act="nav-back"]')?.click();
    return;
  }
  if (e.key === 'Escape') document.querySelector('.shell')?.classList.remove('side-open');
  if (e.target.id === 'draft-name' && e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    if (draftChanged && !waiting) previewProject().catch(trouble);
    return;
  }
  if (['Enter', ' '].includes(e.key) && e.target.matches('.planrow[data-act]')) {
    e.preventDefault();
    if (!e.repeat) e.target.click();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'f' && !dialog.open && !working.open) {
    const search = $('.shell.side-open #quick-search') || $('.workspace input[type=search]');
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
