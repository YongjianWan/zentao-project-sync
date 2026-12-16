/**
 * 本地网页页面的 HTML（登录页、选项目迭代页、结果页）。
 *
 * 页面都是服务器现拼的完整 HTML：样式内联、脚本内联，不引任何外部资源，
 * 断网也能打开。脚本里不用 innerHTML 拼用户数据（项目名、账号一律走 textContent），
 * 避免禅道里的名称把页面拼坏。
 */

const STYLE = `
:root{
  --blue:#1e5eff;--blue-d:#1748cc;--ink:#101828;--muted:#667085;--line:#e4e7ec;
  --bg:#f4f6fb;--green:#067647;--green-bg:#ecfdf3;--green-bd:#abefc6;
  --red:#b42318;--red-bg:#fef3f2;--red-bd:#fecdca;
  --orange:#b54708;--orange-bg:#fffaeb;--orange-bd:#fedf89;
  --gray:#475467;--gray-bg:#f9fafb;--gray-bd:#e4e7ec;
}
*{box-sizing:border-box}
html,body{height:100%}
body{
  margin:0;padding:24px;display:flex;align-items:center;justify-content:center;
  font-family:"Microsoft YaHei","PingFang SC","Segoe UI",system-ui,sans-serif;
  color:var(--ink);font-size:14px;line-height:1.5;
  background:radial-gradient(1200px 600px at 50% -10%,#e8eefc 0%,rgba(232,238,252,0) 60%),var(--bg);
}
.card{
  width:100%;max-width:480px;background:#fff;border:1px solid var(--line);border-radius:16px;
  box-shadow:0 1px 2px rgba(16,24,40,.04),0 16px 40px rgba(16,24,40,.08);
  padding:36px 36px 28px;
}
.card.wide{max-width:720px}
.brand{display:flex;align-items:center;gap:10px}
.mark{
  width:40px;height:40px;border-radius:10px;background:linear-gradient(135deg,#2f6bff,#1e4fff);
  color:#fff;font-weight:700;font-size:18px;display:flex;align-items:center;justify-content:center;
  box-shadow:0 4px 12px rgba(30,94,255,.28);
}
.brand-name{font-size:14px;color:var(--muted);font-weight:600;letter-spacing:.2px}
h1{font-size:23px;font-weight:650;letter-spacing:-.2px;margin:26px 0 6px}
.sub{color:var(--muted);font-size:14px;line-height:1.7;margin:0 0 22px}
.field{margin-bottom:16px}
label{display:block;font-size:13px;font-weight:600;color:#344054;margin-bottom:6px}
input{
  width:100%;height:42px;padding:0 12px;font-size:14px;color:var(--ink);
  border:1px solid var(--line);border-radius:10px;background:#fff;outline:none;
  transition:border-color .15s,box-shadow .15s;
}
input:focus{border-color:var(--blue);box-shadow:0 0 0 3px rgba(30,94,255,.14)}
input:disabled{background:var(--gray-bg);color:var(--muted)}
.hint{font-size:12px;color:var(--muted);margin-top:6px}
button.primary{
  width:100%;height:44px;margin-top:20px;border:0;border-radius:10px;background:var(--blue);
  color:#fff;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit;
  transition:background .15s,opacity .15s;
}
button.primary:hover:not(:disabled){background:var(--blue-d)}
button.primary:disabled{background:#98b1ff;cursor:not-allowed}
button.primary .dots{opacity:.85}
.msg{border-radius:10px;padding:11px 14px;font-size:13px;line-height:1.6;margin-bottom:16px;display:flex;gap:8px}
.msg::before{font-weight:700}
.msg.error{background:var(--red-bg);border:1px solid var(--red-bd);color:var(--red)}
.msg.error::before{content:"!"}
.msg.ok{background:var(--green-bg);border:1px solid var(--green-bd);color:var(--green)}
.msg.ok::before{content:"✓"}
.msg.warn{background:var(--orange-bg);border:1px solid var(--orange-bd);color:var(--orange)}
.msg.warn::before{content:"i"}
.msg[hidden]{display:none}
.foot{margin-top:22px;padding-top:16px;border-top:1px solid var(--line);font-size:12px;color:var(--muted);line-height:1.7}
.foot b{color:var(--gray);font-weight:600}
.step{display:flex;align-items:center;gap:10px;margin:4px 0 10px}
.step .no{width:24px;height:24px;border-radius:999px;background:#eff4ff;color:var(--blue);font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center}
.step h2{font-size:15px;font-weight:650;margin:0}
.step .who{color:var(--muted);font-size:12px;margin-left:auto}
.list{border:1px solid var(--line);border-radius:12px;overflow:hidden;max-height:320px;overflow-y:auto;background:#fff}
.list[aria-disabled="true"]{background:var(--gray-bg)}
.list.empty{display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:13px;min-height:64px}
.row{
  display:flex;align-items:center;gap:12px;padding:12px 14px;border-bottom:1px solid var(--line);
  cursor:pointer;transition:background .12s;
}
.row:last-child{border-bottom:0}
.row:hover{background:#f8fafc}
.row.selected{background:#eff4ff}
.row .radio{width:16px;height:16px;border-radius:999px;border:2px solid #cbd5e1;flex:0 0 auto}
.row.selected .radio{border-color:var(--blue);background:var(--blue);box-shadow:inset 0 0 0 3px #fff}
.row .main{min-width:0;flex:1}
.row .name{font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row .meta{font-size:12px;color:var(--muted);margin-top:2px;font-variant-numeric:tabular-nums}
.badge{display:inline-block;font-size:12px;line-height:18px;padding:1px 8px;border-radius:999px;background:var(--gray-bg);color:var(--gray);border:1px solid var(--gray-bd);flex:0 0 auto}
.badge.doing{background:#eff4ff;color:#1d4ed8;border-color:#c7d7fe}
.badge.wait{background:var(--orange-bg);color:var(--orange);border-color:var(--orange-bd)}
.badge.suspended{background:var(--orange-bg);color:var(--orange);border-color:var(--orange-bd)}
.badge.closed{background:var(--gray-bg);color:var(--gray);border-color:var(--gray-bd)}
.badge.cancel{background:var(--gray-bg);color:var(--gray);border-color:var(--gray-bd)}
.hr{height:22px}
.muted{color:var(--muted)}
.mono{font-variant-numeric:tabular-nums}
`;

/**
 * 页面里内嵌的 `<script type="application/json">` 数据块必须先转义 `<`：
 * 值一旦含 `</script>`，浏览器会在 HTML 解析阶段提前结束数据块，后面的内容当成脚执行。
 * 数据来自配置文件和禅道，不是可信任的常量。
 */
function bootJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function shell({ title, body, script = '', wide = false, cardId = 'card' }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="card${wide ? ' wide' : ''}" id="${cardId}">
${body}
</div>
${script ? `<script>${script}</script>` : ''}
</body>
</html>`;
}

function brand() {
  return `<div class="brand"><div class="mark">禅</div><div class="brand-name">禅道排期同步</div></div>`;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 登录页。prefill 里是上次的地址和账号；deadline 是超时时刻（毫秒时间戳），
 * 页面上倒计时归零就自己提示已超时。
 */
export function loginPage({ prefill = {}, deadline = 0, ttlMinutes = 5 } = {}) {
  const body = `
${brand()}
<h1>登录禅道</h1>
<p class="sub">账号密码只发给禅道，用来换取登录凭证，不会保存密码。</p>
<div class="msg error" id="error" role="alert" hidden></div>
<div class="msg warn" id="timeout" role="alert" hidden>本次登录已超时，页面不再接收提交。请回到 AI 助手重新运行登录。</div>
<form id="login-form" autocomplete="on" novalidate>
  <div class="field">
    <label for="server">禅道地址</label>
    <input id="server" name="server" type="text" spellcheck="false" autocapitalize="off"
      value="${esc(prefill.server || '')}" placeholder="http://禅道服务器/zentao">
    <div class="hint">不带 http:// 会自动补上，末尾的斜杠会去掉。</div>
  </div>
  <div class="field">
    <label for="account">账号</label>
    <input id="account" name="account" type="text" spellcheck="false" autocapitalize="off"
      value="${esc(prefill.account || '')}" placeholder="禅道登录账号">
  </div>
  <div class="field">
    <label for="password">密码</label>
    <input id="password" name="password" type="password" autocomplete="current-password" placeholder="禅道登录密码">
  </div>
  <button class="primary" id="submit" type="submit">登录</button>
</form>
<div class="msg ok" id="success" hidden></div>
<div class="foot">
  <b>密码只在内存里用一次</b>，不落盘、不打印、不进日志；登录凭证只保存在你自己的电脑上。<br>
  <span id="countdown"></span>
</div>
<script type="application/json" id="boot">${bootJson({ deadline, ttlMinutes })}</script>`;

  const script = `
(function () {
  var boot = JSON.parse(document.getElementById('boot').textContent);
  var form = document.getElementById('login-form');
  var btn = document.getElementById('submit');
  var errBox = document.getElementById('error');
  var okBox = document.getElementById('success');
  var timeoutBox = document.getElementById('timeout');
  var cd = document.getElementById('countdown');
  var expired = false;

  function showError(msg) { errBox.textContent = msg; errBox.hidden = false; }
  function hideError() { errBox.hidden = true; }

  function tick() {
    if (boot.deadline <= 0) { cd.textContent = ''; return; }
    var left = Math.max(0, Math.floor((boot.deadline - Date.now()) / 1000));
    var m = Math.floor(left / 60), s = left % 60;
    // 模板里不要写 \d 这类转义：外层是模板字符串，\d 会被吃掉变成 d。
    var ttl = typeof boot.ttlMinutes === 'number' ? boot.ttlMinutes + ' 分钟' : String(boot.ttlMinutes);
    cd.textContent = '本页 ' + ttl + '内有效，剩余 ' + m + ' 分 ' + (s < 10 ? '0' + s : s) + ' 秒。';
    if (left <= 0 && !expired) {
      expired = true;
      timeoutBox.hidden = false;
      form.querySelectorAll('input,button').forEach(function (el) { el.disabled = true; });
      btn.textContent = '登录';
      cd.textContent = '本页已超时。';
    }
  }
  tick();
  setInterval(tick, 1000);

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (expired) { showError('本次登录已超时，请回到 AI 助手重新运行登录。'); return; }
    hideError();
    var server = document.getElementById('server').value.trim();
    var account = document.getElementById('account').value.trim();
    var password = document.getElementById('password').value;
    if (!server) { showError('请填写禅道地址。'); return; }
    if (!account) { showError('请填写账号。'); return; }
    if (!password) { showError('请填写密码。'); return; }
    form.querySelectorAll('input').forEach(function (el) { el.disabled = true; });
    btn.disabled = true;
    btn.textContent = '正在登录…';
    fetch('login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server: server, account: account, password: password })
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: '页面服务没有返回结果（可能已关闭），请回到 AI 助手重试。' }; });
    }).then(function (j) {
      if (j.ok) {
        if (j.next === 'reload') { window.location.reload(); return; }
        form.hidden = true;
        okBox.hidden = false;
        okBox.textContent = '登录成功：' + j.account + '，可以关闭这个页面，回到 AI 助手继续。';
        cd.textContent = '';
        return;
      }
      form.querySelectorAll('input').forEach(function (el) { el.disabled = false; });
      btn.disabled = false;
      btn.textContent = '登录';
      showError(j.error || '登录失败，请按页面上的提示修改后重试。');
      document.getElementById('password').focus();
      document.getElementById('password').select();
    }).catch(function () {
      form.querySelectorAll('input').forEach(function (el) { el.disabled = false; });
      btn.disabled = false;
      btn.textContent = '登录';
      showError('页面服务没有返回结果（可能已关闭），请回到 AI 助手重试。');
    });
  });
})();`;
  return shell({ title: '登录禅道', body, script });
}

const STATUS_LABEL = {
  wait: '待开始',
  doing: '进行中',
  suspended: '已挂起',
  closed: '已关闭',
  cancel: '已取消',
};

export function statusLabel(s) {
  return STATUS_LABEL[String(s || '')] || String(s || '');
}

/** 选项目、选迭代页。项目列表和迭代列表都由页面脚本现拉。 */
export function selectPage({ account = '', server = '', defaultExecution = '', cardId = 'card' } = {}) {
  const body = `
${brand()}
<h1>选择要同步的项目和迭代</h1>
<p class="sub">账号 <b>${esc(account)}</b> 已登录 ${esc(server)}。这里列出的项目就是你在禅道里能看到的项目，工具不会替你做选择。</p>
<div class="msg error" id="error" role="alert" hidden></div>
<div class="step"><span class="no">1</span><h2>选择项目</h2><span class="who" id="count-projects"></span></div>
<div class="list empty" id="projects" aria-disabled="true">正在读取项目列表…</div>
<div class="hr"></div>
<div class="step"><span class="no">2</span><h2>选择迭代</h2><span class="who" id="exec-for"></span></div>
<div class="list empty" id="executions" aria-disabled="true">先在上面选一个项目。</div>
<div class="hr"></div>
<button class="primary" id="save" disabled>保存</button>
<div class="msg ok" id="saved" hidden></div>
<div class="foot">
  保存后写入 <b>~/.zentao-sync/config.json</b>：<code>allowedProjects</code> 加上这个项目，<code>defaultExecution</code> 设为这个迭代。
  已有的其他项目不删。之后 <code>export</code> 不带 <code>--exec</code> 就用这个迭代。
</div>
<script type="application/json" id="boot">${bootJson({ defaultExecution })}</script>`;

  const script = `
(function () {
  var boot = JSON.parse(document.getElementById('boot').textContent);
  var msg = document.getElementById('error');
  var projectList = document.getElementById('projects');
  var execList = document.getElementById('executions');
  var saveBtn = document.getElementById('save');
  var saved = document.getElementById('saved');
  var countEl = document.getElementById('count-projects');
  var execFor = document.getElementById('exec-for');
  var selected = { project: null, execution: null };
  var LABEL = { wait: '待开始', doing: '进行中', suspended: '已挂起', closed: '已关闭', cancel: '已取消' };

  function showError(text) { msg.textContent = text; msg.hidden = false; }
  function clearError() { msg.hidden = true; }
  function badge(status) {
    var b = document.createElement('span');
    b.className = 'badge ' + String(status || '');
    b.textContent = LABEL[String(status || '')] || String(status || '');
    return b;
  }
  function row(id, name, meta, status, onClick, isSelected) {
    var r = document.createElement('div');
    r.className = 'row' + (isSelected ? ' selected' : '');
    r.dataset.id = String(id);
    r.setAttribute('role', 'button');
    r.tabIndex = 0;
    var radio = document.createElement('span'); radio.className = 'radio';
    var main = document.createElement('div'); main.className = 'main';
    var n = document.createElement('div'); n.className = 'name'; n.textContent = name; n.title = name;
    var m = document.createElement('div'); m.className = 'meta'; m.textContent = meta;
    main.appendChild(n); main.appendChild(m);
    r.appendChild(radio); r.appendChild(main); r.appendChild(badge(status));
    r.addEventListener('click', onClick);
    r.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } });
    return r;
  }
  function setList(el, nodes, emptyText) {
    el.innerHTML = '';
    el.className = 'list' + (nodes.length ? '' : ' empty');
    el.setAttribute('aria-disabled', nodes.length ? 'false' : 'true');
    if (!nodes.length) { el.textContent = emptyText; return; }
    nodes.forEach(function (n) { el.appendChild(n); });
  }
  function dates(begin, end) {
    if (!begin && !end) return '';
    return (begin || '—') + ' ~ ' + (end || '—');
  }

  function selectProject(p, reloadExec) {
    selected.project = p;
    selected.execution = null;
    saveBtn.disabled = true;
    saved.hidden = true;
    clearError();
    Array.prototype.forEach.call(projectList.children, function (c) {
      c.classList.toggle('selected', String(c.dataset.id) === String(p.id));
    });
    execFor.textContent = '项目：' + p.name;
    execList.className = 'list empty';
    execList.textContent = '正在读取迭代列表…';
    var url = 'executions?project=' + encodeURIComponent(p.id) + (reloadExec ? '&select=' + encodeURIComponent(reloadExec) : '');
    fetch(url).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) { setList(execList, [], '读取迭代失败。'); showError(j.error || '读取迭代列表失败。'); return; }
      var nodes = j.executions.map(function (x) {
        var isSel = reloadExec && String(x.id) === String(reloadExec);
        if (isSel) selected.execution = x;
        return row(x.id, x.name, dates(x.begin, x.end) + (String(x.id) === String(boot.defaultExecution) ? ' · 上次选的迭代' : ''), x.status,
          function () {
            selected.execution = x;
            saved.hidden = true;
            ExecSelect(x.id);
            saveBtn.disabled = false;
          },
          isSel);
      });
      setList(execList, nodes, '这个项目下面没有迭代。可以在禅道里先建一个迭代再来。');
      if (nodes.length === 0) showError('这个项目下面没有迭代，换一个项目，或先在禅道里建迭代。');
      else if (selected.execution) saveBtn.disabled = false;
    }).catch(function () { setList(execList, [], '读取迭代失败。'); showError('读取迭代列表失败，请回到 AI 助手重试。'); });
  }

  function ExecSelect(id) {
    Array.prototype.forEach.call(execList.children, function (c) {
      c.classList.toggle('selected', String(c.dataset.id) === String(id));
    });
  }

  fetch('projects').then(function (r) { return r.json(); }).then(function (j) {
    if (!j.ok) { setList(projectList, [], '读取项目失败。'); showError(j.error || '读取项目列表失败。'); return; }
    if (!j.projects.length) { setList(projectList, [], '禅道里没有列出任何项目。'); showError('这是一个新账号或还没有项目权限：请确认账号在禅道里能看到项目。'); return; }
    countEl.textContent = '共 ' + j.projects.length + ' 个';
    var nodes = j.projects.map(function (p) {
      return row(p.id, p.name, '项目 ' + p.id + ' · ' + dates(p.begin, p.end), p.status, function () {
        execFor.textContent = '项目：' + p.name;
        selectProject(p);
      }, false);
    });
    setList(projectList, nodes, '');
    // 已有 defaultExecution 时，自动展开上次选过的项目（服务端已标出是哪个）
    if (boot.defaultExecution) {
      var target = j.projects.find(function (p) { return p.hasDefaultExec; });
      if (target) selectProject(target, boot.defaultExecution);
    }
  }).catch(function () { setList(projectList, [], '读取项目失败。'); showError('读取项目列表失败，请回到 AI 助手重试。'); });

  saveBtn.addEventListener('click', function () {
    if (!selected.project || !selected.execution) return;
    clearError();
    saveBtn.disabled = true;
    saveBtn.textContent = '正在保存…';
    fetch('save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectID: selected.project.id, executionID: selected.execution.id })
    }).then(function (r) { return r.json(); }).then(function (j) {
      saveBtn.textContent = '保存';
      if (!j.ok) {
        saveBtn.disabled = false;
        showError(j.error || '保存失败，请回到 AI 助手重试。');
        return;
      }
      saved.hidden = false;
      saved.textContent = '已保存：项目「' + selected.project.name + '」，迭代「' + selected.execution.name + '」。可以关闭这个页面，回到 AI 助手继续。';
      saveBtn.hidden = true;
      execList.setAttribute('aria-disabled', 'true');
    }).catch(function () {
      saveBtn.textContent = '保存';
      saveBtn.disabled = false;
      showError('页面服务没有返回结果（可能已关闭），请回到 AI 助手重试。');
    });
  });
})();`;
  return shell({ title: '选择项目和迭代', body, script, wide: true, cardId });
}

/** 保存成功页 / 任意结果页（纯文本，绿色成功框或红色失败框）。 */
export function resultPage({ title = '操作完成', kind = 'ok', text = '', foot = '' } = {}) {
  const body = `
${brand()}
<h1>${esc(title)}</h1>
<div class="msg ${kind}">${esc(text)}</div>
${foot ? `<div class="foot">${foot}</div>` : ''}`;
  return shell({ title, body });
}

export { esc };
