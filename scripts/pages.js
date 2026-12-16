/** 本机独立任务页。静态结构、图标、样式均随 exe 分发，业务数据由本机接口提供。 */
import { styles, reportStyles } from './styles.js';

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
export const states = {
  wait: '待开始',
  doing: '进行中',
  suspended: '已挂起',
  closed: '已关闭',
  cancel: '已取消',
  done: '已完成',
};
export function statusLabel(s) {
  return Object.hasOwn(states, s) ? states[s] : String(s || '');
}
const shapes = {
  sync: 'M3 7h17m-5-5 5 5-5 5M21 17H4m5-5-5 5 5 5',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  check: 'm4 12 5 5 11-11',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  open: 'M10 5H4v15h15v-6M14 3h7v7m0-7L10 14',
  close: 'M5 5l14 14M5 19 19 5',
  calendar: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h1m3 0h1m3 0h1m-9 3h1m3 0h1',
};
export function icon(key) {
  return (
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    shapes[key] +
    '"/></svg>'
  );
}
export function brand() {
  return (
    '<div class="brand"><span class="mark">' +
    icon('sync') +
    '</span><span>禅道 <span class="times">×</span> Project</span><span class="product">排期同步</span></div>'
  );
}
export function shell({ title, body, script = false }) {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">' +
    '<link rel="icon" href="data:,"><title>' +
    esc(title) +
    '</title><style>' +
    styles +
    reportStyles +
    '</style></head><body>' +
    body +
    (script ? '<script src="app.js" defer></script>' : '') +
    '</body></html>'
  );
}

function choose(id, title, num) {
  const singular = id === 'projects' ? '项目' : '迭代';
  return (
    '<section class="picker"><h2><span>' +
    num +
    '</span>' +
    title +
    '<small id="count-' +
    id +
    '"></small></h2>' +
    '<label class="search">' +
    icon('search') +
    '<input type="search" id="search-' +
    id +
    '" autocomplete="off" aria-label="搜索' +
    singular +
    '" placeholder="搜索' +
    singular +
    '名称或编号"></label>' +
    '<div class="list" id="' +
    id +
    '" role="group" aria-label="' +
    title +
    '"></div></section>'
  );
}
function actions(body) {
  return '<div class="actions">' + body + '</div>';
}
export function wizardPage() {
  const login =
    '<section class="paper login" id="login" hidden>' +
    '<h1 tabindex="-1">连接禅道</h1><p>用平时的禅道账号登录，接着选要排期的项目。</p>' +
    '<form id="login-form" novalidate autocomplete="off" method="post">' +
    '<label for="server">禅道地址</label><input id="server" autocomplete="off" inputmode="url" spellcheck="false" placeholder="例如 https://example.com/zentao" required>' +
    '<small id="server-tip">可粘贴禅道首页链接，保留站点的子目录。</small>' +
    '<div class="notice warn" id="insecure" hidden>此地址使用 HTTP，会明文传输账号和密码。请先核实站点和当前网络。</div>' +
    '<label for="account">账号</label><input id="account" autocomplete="off" spellcheck="false" placeholder="禅道登录账号" required>' +
    '<label for="password">密码</label><input id="password" type="password" autocomplete="off" placeholder="只在这次登录时使用" required>' +
    '<button class="primary wide" id="submit" type="submit">登录并选择项目 ' +
    icon('arrow') +
    '</button></form>' +
    '<div class="safety">' +
    icon('lock') +
    '<small>登录凭证仅保存在这台电脑上，工具不保存密码。</small></div></section>';
  const select =
    '<section id="select" class="paper" hidden><h1 tabindex="-1">选择项目和迭代</h1>' +
    '<p>选一个要排期的迭代。保存后会记住本次选择，不会修改禅道。</p>' +
    '<div class="pickers">' +
    choose('projects', '项目', 1) +
    choose('executions', '迭代', 2) +
    '</div>' +
    actions(
      '<div id="selected" class="flex-text" aria-live="polite">请选择项目</div><button id="back-home" hidden>返回</button><button id="save" class="primary" disabled>保存并继续 ' +
        icon('arrow') +
        '</button>'
    ) +
    '<small>保存将允许本工具同步所选项目，保留这个账号已选过的其他项目。</small></section>';
  const file =
    '<section id="file" class="paper" hidden><h1 tabindex="-1" id="file-title">准备排期文件</h1>' +
    '<div id="first"><p>第一次排期，先从禅道获取任务。工具会生成一份可以在 Microsoft Project 里编辑的 XML 文件。</p>' +
    '<div class="ready">' +
    icon('calendar') +
    '<div><strong id="scope-name"></strong><small id="scope-dates"></small></div>' +
    '<button id="export" class="primary">导出排期文件</button></div>' +
    '<div class="onboarding"><span>1　导出任务</span>' +
    icon('arrow') +
    '<span>2　在 Project 编辑</span>' +
    icon('arrow') +
    '<span>3　另存为 XML 后回来核对</span></div></div>' +
    '<div id="returning" hidden><p id="file-intro"></p>' +
    '<div class="ready" id="last-card">' +
    icon('file') +
    '<div><strong id="latest"></strong><small id="file-detail"></small></div>' +
    '<button id="open-latest" hidden>' +
    icon('open') +
    '用 Project 打开</button>' +
    '<a class="button" id="get-file" download>' +
    icon('download') +
    '下载 XML</a></div>' +
    '<details id="last-path"><summary>查看本机保存位置</summary><div class="path-row"><span id="path"></span><button class="link" id="copy-path">复制路径</button></div></details>' +
    '<details><summary>在 Project 里如何另存？</summary><p>选择「文件 → 另存为」，文件类型选 XML，换个名字保存。保留任务文本 1 至 3，这些列用来识别任务。请勿直接提交 .mpp 文件。</p></details>' +
    '<h2>核对哪一份文件？</h2>' +
    '<div class="drop" id="drop"><input id="xml" type="file" accept=".xml,text/xml,application/xml" hidden>' +
    '<button id="browse" class="link">' +
    icon('upload') +
    '选择改好的 XML</button><span id="drop-name">或把文件拖到这里</span></div>' +
    '<button id="use-last" class="option" aria-pressed="false">使用上次文件，查看禅道更新</button>' +
    '<label for="direction">同步方向</label><select id="direction"><option value="both">双向同步</option><option value="pull">只更新 Project 副本</option><option value="push">只把 Project 改动写入禅道</option></select>' +
    '<small id="mode-desc"></small>' +
    actions(
      '<button class="link subtle" id="restart">重新导出</button><span class="flex-text">下一步只比对，不写入。</span><button id="preview" class="primary" disabled>核对改动 ' +
        icon('arrow') +
        '</button>'
    ) +
    '</div></section>';
  const review =
    '<section id="review" class="paper" hidden><div class="title-row"><h1 tabindex="-1">核对本次改动</h1><a class="button" id="get-report" download>' +
    icon('download') +
    '保存报告</a></div>' +
    '<p id="review-name"></p><div id="preview-data"></div>' +
    '<div class="actions dock"><button id="replace-file">返回选文件</button><div id="review-hint" class="flex-text">尚未写入禅道</div>' +
    '<button id="recheck" class="primary" hidden>重新核对</button><button id="submit-plan" class="primary" hidden></button></div></section>';
  const result =
    '<section id="result" class="paper" hidden><h1 tabindex="-1" id="outcome"></h1><p id="result-summary"></p>' +
    '<div id="result-file" class="ready" hidden>' +
    icon('file') +
    '<div><strong id="new-name"></strong><small>下次请从这份新文件继续编辑，原文件已保留。</small></div>' +
    '<button id="open-new" hidden>用 Project 打开</button><a class="button primary" id="new-download" download>下载新 XML</a></div>' +
    '<div id="verified"></div>' +
    actions('<button id="continue">返回排期文件</button><button id="done">结束</button>') +
    '</section>';
  return shell({
    title: '禅道与 Project · 排期同步',
    script: true,
    body:
      '<header>' +
      brand() +
      '<div class="account"><span id="who"></span><button id="switch" class="link" hidden>切换账号</button><button id="exit" class="link">退出</button></div></header>' +
      '<main id="app"><nav aria-label="同步步骤" id="steps">' +
      ['登录', '选择迭代', '排期文件', '核对改动', '同步结果']
        .map((name, i) => '<span><b>' + (i + 1) + '</b>' + name + '</span>')
        .join('') +
      '</nav>' +
      '<div class="context" id="scope" hidden>' +
      icon('calendar') +
      '<strong id="selection"></strong><button class="link" id="choose">切换迭代</button></div>' +
      '<div role="alert" id="error" class="notice bad" hidden tabindex="-1"><span id="error-message"></span><button id="retry" hidden>重试</button></div>' +
      '<div role="status" id="message" class="notice" hidden></div>' +
      '<div id="busy" role="status" aria-live="polite">正在读取本机状态…</div>' +
      login +
      select +
      file +
      review +
      result +
      '<section id="closed" class="paper" hidden><h1 tabindex="-1">排期助手已关闭</h1><p id="closed-hint"></p></section>' +
      '<footer id="foot">仅在本机运行<span id="countdown"></span></footer></main>' +
      '<dialog id="confirm" aria-labelledby="confirm-title"><h2 id="confirm-title"></h2><p id="confirm-desc"></p><div id="confirm-data"></div><div class="actions"><button id="cancel" autofocus>取消</button><button class="primary" id="agree">确认</button></div></dialog>',
  });
}
