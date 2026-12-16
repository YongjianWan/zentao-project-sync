/**
 * 直接在本机网页执行。使用原生控件，不依赖外部样式、脚本、CDN 或宿主的对话历史。
 * 本函数由服务端作为 app.js 发送，不能引用模块级的自由变量。
 */
export function client(statusNames) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const on = (id, event, fn) => $(id).addEventListener(event, fn);
  const tap = (id, fn) => on(id, 'click', fn);
  const put = (id, value) => {
    $(id).textContent = value;
  };
  const show = (id, visible = true) => {
    $(id).hidden = !visible;
  };
  const make = (tag, text, kind) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (kind) e.className = kind;
    return e;
  };
  const pages = ['login', 'select', 'file', 'review', 'result', 'closed'];
  const steps = Array.from($('steps').children);
  let current = '',
    deadline,
    working = false,
    setup = false,
    logged = false,
    account = '',
    site = '',
    timeout;
  let projects = [],
    executions = [],
    project = null,
    execution = null,
    sequence = 0,
    lastID;
  let scope = null,
    latest = null,
    desktop = false,
    sourceFile = null,
    useActive = false,
    review = null,
    retry;
  let decisions = {},
    dirty = false,
    applying = false,
    repair,
    historyError,
    legacy,
    resume = null;
  function tell(text) {
    put('message', text || '');
    show('message', !!text);
  }
  function clearError() {
    show('error', false);
    retry = null;
    show('retry', false);
  }
  function error(message, again) {
    put('error-message', message);
    retry = again;
    show('error');
    show('retry', !!again);
    $('error').focus();
  }
  function display(id) {
    current = id;
    const i = pages.indexOf(id);
    $('app').dataset.page = id;
    for (const page of pages) show(page, page === id);
    steps.forEach((item, index) => {
      item.className = index < i ? 'past' : index === i ? 'current' : '';
      if (i === index) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
      item.querySelector('b').textContent = index < i ? '✓' : String(index + 1);
    });
    show('steps', id !== 'closed');
    show('scope', Boolean(scope) && ['file', 'review', 'result'].includes(id));
    if (scope) put('selection', scope.project.name + ' / ' + scope.execution.name);
    show('switch', logged && id !== 'closed' && id !== 'login');
    show('exit', id !== 'closed');
    show('foot', id !== 'closed');
    put('who', logged && id !== 'closed' && id !== 'login' ? account + ' · ' + site : '');
    $('who').title = $('who').textContent;
    clearError();
    tell('');
    window.scrollTo(0, 0);
    const title = $(id).querySelector('h1');
    document.title = title.textContent + ' · 禅道与 Project';
    if (!working) title.focus({ preventScroll: true });
  }
  function end(message) {
    clearInterval(timeout);
    if ($('confirm').open) $('confirm').close();
    resetFile();
    logged = false;
    scope = null;
    $('password').value = '';
    $('account').value = '';
    $('server').value = '';
    for (const id of [
      'verified',
      'preview-data',
      'projects',
      'executions',
      'selection',
      'selected',
      'path',
      'scope-name',
      'new-name',
      'latest',
      'review-name',
    ])
      $(id).replaceChildren();
    put('closed-hint', message);
    display('closed');
  }
  function tick() {
    if (!deadline || current === 'closed') return;
    const left = Math.ceil((deadline - Date.now()) / 1000);
    if (left <= 0) {
      if (!working)
        end(
          '页面已超时。请重新双击排期助手或让助手再次打开。' +
            (applying ? '请先核对实际结果，勿重复提交。' : '')
        );
      return;
    }
    const time = Math.floor(left / 60) + ' 分 ' + String(left % 60).padStart(2, '0') + ' 秒';
    put(
      'countdown',
      setup || current === 'login' || left < 180 ? '本页剩余 ' + time : '长时间不操作将自动关闭'
    );
  }
  async function api(route, body, file, headers = {}) {
    const params = { cache: 'no-store', redirect: 'error', headers: { ...headers } };
    if (file) {
      params.method = 'POST';
      params.headers['Content-Type'] = 'application/octet-stream';
      // 提交时重新读用户选择的本机文件。文件被另存或移动时浏览器会拒绝旧句柄。
      try {
        params.body = await file.arrayBuffer();
      } catch {
        throw new Error('所选文件可能已变动或移走。请重新选择 XML 并核对改动。');
      }
    } else if (body !== undefined) {
      params.method = 'POST';
      if (body !== null) {
        params.body = JSON.stringify(body);
        params.headers['Content-Type'] = 'application/json';
      }
    }
    let data;
    try {
      const response = await fetch(route, params);
      data = await response.json();
    } catch {
      throw new Error(
        '连接已中断。请重新打开排期助手。' +
          (applying ? '提交可能已生效，请先查看禅道和最新文件，不要重复提交。' : '')
      );
    }
    if (data.deadline) deadline = data.deadline;
    if (!data.ok)
      throw Object.assign(new Error(data.error || '操作失败，请重新核对。'), {
        login: data.login,
        prefill: data.prefill,
      });
    return data;
  }
  async function work(text, fn, again) {
    if (working || current === 'closed') return;
    working = true;
    clearError();
    tell('');
    put('busy', text);
    show('busy');
    for (const id of [...pages, 'scope']) $(id).inert = true;
    $('exit').disabled = true;
    $('switch').disabled = true;
    try {
      await fn();
    } catch (e) {
      if (e.login) {
        resume =
          scope && sourceFile
            ? {
                account,
                site,
                execution: scope.execution.id,
                file: sourceFile,
                direction: $('direction').value,
              }
            : null;
        loginView(e.prefill);
        again = null;
      }
      error(e.message, again);
    } finally {
      for (const id of [...pages, 'scope']) $(id).inert = false;
      $('exit').disabled = false;
      $('switch').disabled = false;
      show('busy', false);
      working = false;
      applying = false;
      tick();
    }
  }
  function confirmChoice(title, desc, agree, action) {
    if (working || $('confirm').open) return;
    put('confirm-title', title);
    put('confirm-desc', desc);
    put('agree', agree);
    const outgoing = action === submit ? $('preview-data').querySelector('.changes.green') : null;
    $('confirm-data').replaceChildren(...(outgoing ? [outgoing.cloneNode(true)] : []));
    $('confirm').classList.toggle('writing', !!outgoing);
    $('confirm-data').scrollTop = 0;
    $('agree').onclick = () => {
      $('confirm').close();
      action();
    };
    $('confirm').showModal();
    $('cancel').focus();
  }
  tap('cancel', () => $('confirm').close());
  tap('retry', () => retry?.());
  const returnHint = '可以关闭此页面。下次双击排期助手，或让助手帮你打开。';
  function exitPage() {
    work('正在关闭本机服务…', async () => {
      await api('exit', {});
      end(returnHint);
    });
  }
  tap('exit', () =>
    current === 'review' && review?.canApply
      ? confirmChoice(
          '退出本次核对？',
          '尚未提交的改动不会写入禅道。下次可以重新选择原文件。',
          '退出',
          exitPage
        )
      : exitPage()
  );
  tap('done', exitPage);
  function rootUrl(raw) {
    let s = raw.trim();
    if (!s) return '';
    if (!/^[a-z][\w+.-]*:\/\//i.test(s)) s = 'https://' + s;
    let url;
    try {
      url = new URL(s);
    } catch {
      return '';
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.host) return '';
    const parts = url.pathname.split('/');
    const stop = parts.findIndex((x) => /^(?:index|api)\.php$|\.(?:html?|php)$/i.test(x));
    const pathname = (stop >= 0 ? parts.slice(0, stop) : parts).join('/').replace(/\/+$/, '');
    return url.origin + pathname;
  }
  function siteHint() {
    const raw = $('server').value,
      root = rootUrl(raw);
    show('insecure', root.startsWith('http:'));
    put('server-tip', root ? '将连接 ' + root : '可粘贴禅道首页链接，保留站点的子目录。');
  }
  function loginView(prefill = {}) {
    logged = false;
    scope = null;
    resetFile();
    sequence++;
    $('verified').replaceChildren();
    $('projects').replaceChildren();
    $('executions').replaceChildren();
    $('server').value = prefill?.server || '';
    $('account').value = prefill?.account || '';
    $('password').value = '';
    siteHint();
    display('login');
  }
  tap('switch', () => loginView({ server: site, account }));
  on('server', 'input', siteHint);
  on('login-form', 'submit', (event) => {
    event.preventDefault();
    const server = rootUrl($('server').value),
      name = $('account').value.trim();
    if (!server) {
      error('请填写正确的禅道地址，例如 https://example.com/zentao。');
      $('server').focus();
      return;
    }
    if (!name) {
      error('请填写禅道账号。');
      $('account').focus();
      return;
    }
    if (!$('password').value) {
      error('请填写禅道密码。');
      $('password').focus();
      return;
    }
    work('正在登录禅道并读取项目…', async () => {
      const password = $('password').value;
      $('password').value = '';
      const r = await api('login', { server, account: name, password });
      account = r.prefill.account;
      site = r.prefill.server;
      logged = true;
      display('select');
      empty('projects', '正在读取项目…');
      empty('executions', '请先选择项目。');
      projects = [];
      executions = [];
      project = execution = null;
      selectedText();
      try {
        const info = await api('projects');
        update(info);
        if (scope && !setup) {
          fileView();
          if (
            resume &&
            latest &&
            resume.site === site &&
            resume.account === account &&
            resume.execution === scope.execution.id
          ) {
            chooseFile(resume.file);
            $('direction').value = resume.direction;
            modeHelp();
          }
          tell('已恢复登录。请重新核对排期，之前的确认不会自动执行。');
        } else loadChoices(info);
        resume = null;
      } catch (e) {
        if (e.login) throw e;
        empty('projects', '项目列表暂时无法读取。');
        error(e.message, refreshProjects);
      }
    });
  });

  function empty(id, text) {
    $(id).replaceChildren(make('div', text, 'empty'));
    put('count-' + id, '');
  }
  function dates(v) {
    return v.begin || v.end ? (v.begin || '未定') + ' 至 ' + (v.end || '未定') : '未设置起止日期';
  }
  function options(id, rows, selected, choose) {
    const keyword = $('search-' + id)
      .value.trim()
      .toLocaleLowerCase();
    const choices = rows.filter((r) => (r.name + ' ' + r.id).toLocaleLowerCase().includes(keyword));
    const root = $(id);
    if (!choices.length) {
      empty(
        id,
        keyword
          ? '没有匹配的结果，试试其他关键词。'
          : id === 'projects'
            ? '当前账号没有可见项目，请确认账号和项目权限。'
            : '这里没有可见迭代，请选择其他项目。'
      );
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const data of choices) {
      const row = make('button', null, 'row');
      row.dataset.id = data.id;
      row.setAttribute('aria-pressed', String(selected?.id === data.id));
      const name = make('span', data.name || '未命名');
      name.append(
        make(
          'small',
          '#' + data.id + ' · ' + dates(data) + (id === 'executions' && data.id === lastID ? ' · 上次选择' : '')
        )
      );
      row.append(name);
      const status = Object.hasOwn(statusNames, data.status) ? data.status : '';
      if (data.status) row.append(make('span', status ? statusNames[status] : data.status, 'tag ' + status));
      row.addEventListener('click', () => choose(data));
      fragment.append(row);
    }
    put('count-' + id, choices.length + ' 个');
    root.replaceChildren(fragment);
    if (!keyword) root.scrollTop = 0;
  }
  function highlight(id, item) {
    for (const row of $(id).querySelectorAll('button[data-id]'))
      row.setAttribute('aria-pressed', String(Number(row.dataset.id) === item.id));
  }
  function selectedText() {
    const ready = Boolean(project && execution);
    $('save').disabled = !ready;
    put(
      'selected',
      !project
        ? '请选择项目'
        : !execution
          ? '已选「' + project.name + '」，请继续选择迭代'
          : project.name + ' / ' + execution.name
    );
  }
  function chooseExec(e) {
    execution = e;
    highlight('executions', e);
    selectedText();
    clearError();
  }
  function renderExecs() {
    options('executions', executions, execution, chooseExec);
  }
  function renderProjects() {
    options('projects', projects, project, chooseProject);
  }
  async function chooseProject(p, preselect = false) {
    const request = ++sequence;
    project = p;
    execution = null;
    executions = [];
    clearError();
    highlight('projects', p);
    selectedText();
    $('search-executions').value = '';
    $('search-executions').disabled = true;
    empty('executions', '正在读取迭代…');
    try {
      const data = await api('executions?project=' + encodeURIComponent(p.id));
      if (request !== sequence || current !== 'select') return;
      executions = data.executions;
      if (preselect) execution = executions.find((e) => e.id === lastID) || null;
      $('search-executions').disabled = !executions.length;
      renderExecs();
      selectedText();
      if (execution) reveal('executions');
    } catch (e) {
      if (request !== sequence || current !== 'select') return;
      if (e.login) {
        loginView(e.prefill);
        error(e.message);
        return;
      }
      empty('executions', '未能读取迭代。可切换项目或重试。');
      error(e.message, () => chooseProject(p));
    }
  }
  function reveal(id) {
    const root = $(id),
      row = root.querySelector('[aria-pressed=true]');
    if (row) root.scrollTop += row.getBoundingClientRect().top - root.getBoundingClientRect().top - 5;
  }
  function loadChoices(data) {
    projects = data.projects;
    execution = null;
    project = null;
    executions = [];
    sequence++;
    lastID = scope?.execution.id || data.defaultExecution;
    const old = projects.find((p) => p.id === (scope?.project.id || data.defaultProject));
    display('select');
    show('back-home', !!scope && !setup);
    repair = data.repair;
    if (repair) tell('上次保存的项目设置无法读取。你可以重新选择，确认后程序会先备份原设置。');
    put('save', repair ? '备份并重新设置' : setup ? '保存选择' : '保存并继续');
    $('search-projects').value = '';
    $('search-executions').value = '';
    $('search-executions').disabled = true;
    renderProjects();
    selectedText();
    empty('executions', '先选择一个项目。');
    if (old) {
      chooseProject(old, true);
      reveal('projects');
    }
  }
  function refreshProjects() {
    work('正在读取可见项目…', async () => loadChoices(await api('projects')), refreshProjects);
  }
  on('search-projects', 'input', () => {
    if (
      project &&
      !(project.name + ' ' + project.id).toLowerCase().includes($('search-projects').value.trim().toLowerCase())
    ) {
      sequence++;
      project = execution = null;
      executions = [];
      selectedText();
      empty('executions', '先选择一个项目。');
      $('search-executions').disabled = true;
    }
    renderProjects();
  });
  on('search-executions', 'input', () => {
    if (
      execution &&
      !(execution.name + ' ' + execution.id)
        .toLowerCase()
        .includes($('search-executions').value.trim().toLowerCase())
    ) {
      execution = null;
      selectedText();
    }
    renderExecs();
  });
  tap('choose', refreshProjects);
  tap('back-home', () => {
    sequence++;
    fileView();
  });
  tap('save', () => {
    if (!project || !execution) return;
    const choice = { projectID: project.id, executionID: execution.id, repair };
    const save = () =>
      work('正在核对项目归属并保存选择…', async () => {
        const r = await api('save', choice);
        if (r.closed) {
          end('项目和迭代已保存。请回到助手继续操作。');
          return;
        }
        update(r);
        fileView();
      });
    if (repair)
      confirmChoice(
        '备份并重新设置？',
        '原设置将保存在本机数据目录的 backups 文件夹。新设置只包含这次选中的项目和迭代，不会修改禅道和排期文件。',
        '备份并继续',
        save
      );
    else save();
  });
  function update(info) {
    scope = info.scope;
    latest = info.latest;
    desktop = info.desktop;
    historyError = info.historyError;
    legacy = info.legacy;
  }
  function download(id, route, key) {
    $(id).href = route + '?scope=' + encodeURIComponent(scope.key) + '&key=' + encodeURIComponent(key);
  }
  function resetFile() {
    sourceFile = null;
    useActive = false;
    review = null;
    dirty = false;
    decisions = {};
    $('xml').value = '';
    $('direction').value = 'both';
    $('preview-data').replaceChildren();
    $('confirm-data').replaceChildren();
    $('last-path').open = false;
    put('drop-name', '或把文件拖到这里');
    $('drop').classList.remove('active');
    $('use-last').setAttribute('aria-pressed', 'false');
    $('preview').disabled = true;
  }
  function modeHelp() {
    const descriptions = {
      both: '把双方各自的改动合在一起。同一字段改成不同值时，由你选择。',
      pull: '只把禅道的变化合入新文件，不改禅道。你的独立改动继续留在副本里。',
      push: '只提交文件里的变化。成功后仍会生成新的排期文件，其他禅道更新留待下次。',
    };
    put('mode-desc', descriptions[$('direction').value]);
  }
  on('direction', 'change', modeHelp);
  function fileView({ fresh = false, retain = false } = {}) {
    if (!retain) resetFile();
    put('file-title', latest ? '继续这份排期' : '从禅道导出排期');
    display('file');
    show('first', !latest);
    show('returning', !!latest);
    put('scope-name', scope.execution.name);
    put('scope-dates', dates(scope.execution));
    put('export', desktop ? '导出并打开 Project' : '导出排期文件');
    $('export').disabled = Boolean(historyError);
    if (historyError) {
      error(historyError);
      return;
    }
    if (!latest) {
      if (legacy) tell('检测到 1.x 版排期。请保留旧文件，导出当前迭代后把未完成的编辑迁入新版文件。');
      return;
    }
    put(
      'file-intro',
      fresh
        ? '请在 Project 中编辑，另存为 XML，再回到这里。'
        : '有新编辑就选择另存的 XML。只想看禅道的变化，可直接使用上次文件。'
    );
    put('latest', latest.name);
    put('path', latest.file);
    put('file-detail', latest.total + ' 个关联任务 · ' + new Date(latest.at).toLocaleString('zh-CN'));
    show('get-file', latest.available);
    show('use-last', latest.available);
    show('open-latest', desktop && latest.available);
    download('get-file', 'download', latest.key);
    if (!latest.available) tell('上次的文件已移走。请从下面选择保留相同任务标识的 XML。');
    modeHelp();
  }
  function performExport() {
    work('正在读取禅道任务、生成并检查排期文件…', async () => {
      const r = await api('export', { scope: scope.key, replace: latest?.key || null, open: desktop });
      update(r);
      fileView({ fresh: true });
      tell(
        [
          r.opened
            ? '已请求 Project 打开文件。若未打开，可下载 XML 后从 Project 打开。'
            : desktop
              ? '排期已保存，但未能启动 Project。请从 Project 里打开这份 XML。'
              : '',
          ...(r.warnings || []),
        ].join(' ')
      );
    });
  }
  tap('export', performExport);
  tap('restart', () =>
    confirmChoice(
      '重新从禅道导出？',
      '旧文件会保留，但不能再用于写回。还没有同步的 Project 编辑不会带入新文件。\n如果只是想获取最新进度，请取消并核对上面的文件。',
      '重新导出',
      performExport
    )
  );
  function openCurrent() {
    work('正在请求 Project 打开文件…', async () => {
      await api('open', { scope: scope.key, latest: latest.key });
      tell('已请求 Project 打开最新文件。若未打开，请下载 XML 并从 Project 里打开。');
    });
  }
  tap('open-new', openCurrent);
  tap('open-latest', openCurrent);
  tap('copy-path', async () => {
    try {
      await navigator.clipboard.writeText(latest.file);
      tell('已复制文件路径。');
    } catch {
      error('请选中上方路径手动复制。');
    }
  });

  function chooseFile(file) {
    clearError();
    tell('');
    sourceFile = null;
    useActive = false;
    decisions = {};
    $('preview').disabled = true;
    $('use-last').setAttribute('aria-pressed', 'false');
    $('drop').classList.remove('active');
    put('drop-name', '或把文件拖到这里');
    if (!file || !/\.xml$/i.test(file.name)) {
      error('请选择一个 XML 文件。若是 .mpp，请在 Project 中选择“文件 → 另存为 → XML”。');
      return;
    }
    if (!file.size || file.size > 128 * 1024 * 1024) {
      error('文件为空或超过 128 MiB，请重新另存。');
      return;
    }
    sourceFile = file;
    $('preview').disabled = false;
    $('drop').classList.add('active');
    put('drop-name', file.name + ' · ' + Math.max(1, Math.round(file.size / 1024)) + ' KB');
  }
  tap('browse', () => {
    $('xml').value = '';
    $('xml').click();
  });
  on('xml', 'change', () => chooseFile($('xml').files[0]));
  for (const name of ['dragover', 'dragleave', 'drop']) {
    on('drop', name, (e) => {
      e.preventDefault();
      $('drop').classList.toggle('over', name === 'dragover');
      if (name === 'drop' && !working) {
        if (e.dataTransfer.files.length !== 1) {
          chooseFile(null);
          return;
        }
        chooseFile(e.dataTransfer.files[0]);
      }
    });
  }
  for (const name of ['dragover', 'drop']) window.addEventListener(name, (e) => e.preventDefault());
  tap('use-last', () => {
    clearError();
    tell('');
    sourceFile = null;
    useActive = true;
    decisions = {};
    $('xml').value = '';
    $('drop').classList.remove('active');
    $('use-last').setAttribute('aria-pressed', 'true');
    put('drop-name', '或把文件拖到这里');
    $('preview').disabled = false;
  });
  function preview(options) {
    if (!sourceFile && !useActive) {
      error('请先选择本次要核对的文件。');
      return;
    }
    work('正在比对上次同步、Project 文件和禅道现值…', async () => {
      let upload;
      if (sourceFile) {
        const saved = await api('input?name=' + encodeURIComponent(sourceFile.name), null, sourceFile, {
          'X-Scope': scope.key,
        });
        upload = saved.key;
      }
      const res = await api('plan', {
        scope: scope.key,
        latest: latest.key,
        upload,
        options: { ...options, direction: $('direction').value },
      });
      review = res;
      dirty = false;
      decisions = { ...res.options };
      display('review');
      put('review-name', res.name + ' · 目前只做了比对，尚未修改禅道。');
      // 此处仅注入本工具服务端模板，来自文件或禅道的字段均由模板转义。
      $('preview-data').innerHTML = res.html;
      show('get-report', res.canDownload);
      if (res.canDownload) download('get-report', 'report', res.key);
      put(
        'submit-plan',
        res.writeCount
          ? '查看写入清单（' + res.writeCount + '）'
          : res.counts.pull
            ? '生成更新副本'
            : '保存一致结果'
      );
      reviewActions();
    });
  }
  tap('preview', () => preview({}));
  tap('replace-file', () => {
    review = null;
    decisions = {};
    fileView({ retain: true });
  });
  function reviewActions() {
    show('submit-plan', !dirty && review.canApply);
    show('recheck', dirty);
    put(
      'review-hint',
      dirty
        ? '选择已变动，请先重新核对。'
        : review.issueCount
          ? review.issueCount + ' 项暂不处理，其他改动可继续。'
          : review.writeCount
            ? '下一步会再次确认，不会立即写入。'
            : '不会写入禅道。'
    );
  }
  on('preview-data', 'change', () => {
    dirty = true;
    clearError();
    if ($('task-type'))
      show(
        'task-type',
        Array.from(document.querySelectorAll('select[data-local]')).some((e) => e.value === 'new')
      );
    reviewActions();
  });
  tap('recheck', () => {
    const resolve = new Map(
      (decisions.resolve || '')
        .split(',')
        .filter(Boolean)
        .map((x) => x.split('='))
    );
    const create = [],
      link = [];
    for (const input of $('preview-data').querySelectorAll('input[type="radio"]:checked')) {
      if (input.value) resolve.set(input.name, input.value);
      else resolve.delete(input.name);
    }
    for (const select of $('preview-data').querySelectorAll('select[data-local]')) {
      if (select.value === 'new') create.push(select.dataset.local);
      else if (select.value) link.push(select.dataset.local + ':' + select.value);
    }
    if (link.length && create.length) {
      error('请先关联已有任务，再用新副本新建其他任务，避免重复。');
      return;
    }
    if (create.length && !$('create-type')?.value) {
      error('请选择这些新任务在禅道里的类型。');
      $('create-type')?.focus();
      return;
    }
    const opts = {
      resolve: [...resolve].map(([k, v]) => k + '=' + v).join(','),
      link: link.join(','),
      create: create.join(','),
    };
    if (create.length) opts.type = $('create-type').value;
    preview(opts);
  });

  function resultView(r) {
    update(r);
    const result = r.result,
      ok = result.verified;
    put('outcome', !result.success ? '同步已中止' : ok ? '同步完成，核对一致' : '已生成新文件，仍需核对');
    display('result');
    put(
      'result-summary',
      result.success
        ? '禅道更新 ' +
            result.written +
            ' 个、新建 ' +
            result.created +
            ' 个。Project 更新 ' +
            result.pulled +
            ' 个、新增 ' +
            result.imported +
            ' 个。'
        : '已发出的请求可能生效，不能整批重试。先看下方反馈，再核对禅道和原文件。'
    );
    show('result-file', result.success && latest?.available);
    if (result.success && latest) {
      put('new-name', latest.name);
      show('open-new', desktop);
      download('new-download', 'download', latest.key);
    }
    const wrap = $('verified');
    wrap.replaceChildren();
    const note = (s, kind = 'warn') => wrap.append(make('div', s, 'notice ' + kind));
    for (const f of result.failures) note(f.message, 'bad');
    for (const link of result.links)
      note(
        'Project 行 ' +
          link.uid +
          ' 对应禅道任务 #' +
          link.id +
          (result.success ? '。' : '，请核实该任务后再关联。'),
        result.success ? 'good' : 'warn'
      );
    if (result.verifyError) note('副本已保存，复核未完成。' + result.verifyError);
    if (result.remaining) note('双向核对仍有差异，请返回文件页查看新副本。');
    if (result.issues.length) {
      const remaining = make('ul');
      for (const i of result.issues)
        remaining.append(make('li', '#' + i.id + ' ' + (i.name || '') + '　' + i.reason));
      wrap.append(make('h3', '未处理 ' + result.issues.length + ' 项'), remaining);
    }
    if (result.results.length) {
      const details = make('details'),
        list = make('ul');
      const fmt = (v) =>
        Object.hasOwn(statusNames, v) ? statusNames[v] : v === '' ? '未设置' : String(v ?? '未返回');
      for (const t of result.results)
        list.append(
          make(
            'li',
            '#' +
              t.id +
              ' ' +
              t.label +
              '　目标 ' +
              fmt(t.target) +
              '　读回 ' +
              fmt(t.read) +
              (t.ok ? '　✓ 一致' : '　✕ 不一致')
          )
        );
      details.append(make('summary', '查看禅道逐项读回结果（' + result.results.length + ' 项）'), list);
      details.open = !result.success;
      wrap.append(details);
    }
    if (!ok) wrap.append(make('small', '本机运行记录　' + result.journal));
    if (result.success) resetFile();
    review = null;
  }
  function submit() {
    const plan = review;
    if (!plan?.canApply || dirty) return;
    work('正在复核现场、执行本次清单并读回，请勿关闭页面…', async () => {
      applying = true;
      try {
        const r = await api('apply', null, sourceFile, {
          'X-Scope': scope.key,
          'X-Preview': plan.key,
          'X-Decision': plan.writeCount ? 'write' : 'local',
        });
        resultView(r);
      } catch (e) {
        review = null;
        fileView({ retain: true });
        if (e.message.includes('发生变化') || e.message.includes('重新选择')) resetFile();
        throw e;
      }
    });
  }
  tap('submit-plan', () => {
    if (!review?.canApply || dirty) return;
    if (!review.writeCount) {
      submit();
      return;
    }
    const target = scope.project.name + ' / ' + scope.execution.name;
    confirmChoice(
      '确认写入禅道？',
      site +
        '　' +
        account +
        '\n' +
        target +
        '\n将向禅道写入 ' +
        review.writeCount +
        ' 个任务，原 XML 保留。' +
        (review.issueCount ? '另有 ' + review.issueCount + ' 项不会处理。' : '') +
        '\n写入后不会自动撤销。',
      '确认写入 ' + review.writeCount + ' 个任务',
      submit
    );
  });
  tap('continue', () => fileView());
  function launch() {
    work(
      '正在读取登录状态和项目…',
      async () => {
        const data = await api('state');
        setup = data.setupOnly;
        logged = data.loggedIn;
        account = data.prefill.account;
        site = data.prefill.server;
        if (!logged) {
          loginView(data.prefill);
          return;
        }
        update(data);
        if (data.loadError) {
          loadChoices(data);
          empty('projects', '未能读取项目。你可以重试或切换账号。');
          error(data.loadError, refreshProjects);
        } else if (scope && !setup) fileView();
        else loadChoices(data);
      },
      launch
    );
  }
  timeout = setInterval(tick, 1000);
  launch();
}
