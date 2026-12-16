/**
 * 预演报告：把 plan 的三方比对结果拼成一份独立 HTML（单文件、样式内联、不引外部资源）。
 *
 * 三块：将写回禅道（绿）、冲突需要你决定（橙）、同步不了（灰）。顶部一句总结，
 * 底部写明这一页只是预演、禅道还没改、确认要写回请回到 AI 助手回复「同意写回」。
 * 数字和日期用等宽数字对齐。所有数据都过 esc，禅道里的名称不会把页面拼坏。
 */
import { esc } from './pages.js';

const LABEL_STATUS = {
  wait: '待开始', doing: '进行中', suspended: '已挂起', closed: '已关闭', cancel: '已取消', done: '已完成',
};

function statusLabel(s) {
  return LABEL_STATUS[String(s ?? '')] || String(s ?? '');
}

function actionText(e) {
  if (e.kind === 'finish') {
    return `置为已完成：已消耗写 <b>${esc(e.plannedConsumed)}</b> h（本次消耗 ${esc(e.plannedCurrentConsumed)} h），预计剩余写 <b>0</b> h`;
  }
  if (e.kind === 'start') {
    return `置为进行中：已消耗写 <b>${esc(e.plannedConsumed)}</b> h，预计剩余写 <b>${esc(e.plannedLeft)}</b> h`;
  }
  if (e.kind === 'reactivate') {
    return `重新激活为进行中：预计剩余写 <b>${esc(e.plannedLeft)}</b> h`;
  }
  return esc(e.kind);
}

function fieldRow(e) {
  const fmt = (v) => (String(v ?? '') === '' ? '（空）' : esc(v));
  return `<tr>
    <td>${esc(e.label)}</td>
    <td class="num old">${fmt(e.from)}</td>
    <td class="arrow">→</td>
    <td class="num new">${fmt(e.to)}</td>
  </tr>`;
}

function taskGroupBlock(entries) {
  const byTask = new Map();
  for (const e of entries) {
    const id = String(e.id);
    if (!byTask.has(id)) byTask.set(id, { id, name: e.name, fields: [], actions: [] });
    const g = byTask.get(id);
    if (e.kind === 'field') g.fields.push(e);
    else { g.actions.push(e); g.name = e.name || g.name; }
  }
  const blocks = [];
  for (const g of byTask.values()) {
    const rows = [];
    for (const a of g.actions) {
      rows.push(`<tr class="action"><td colspan="4"><span class="act">状态动作</span>${actionText(a)}</td></tr>`);
    }
    for (const f of g.fields) rows.push(fieldRow(f));
    // 只有动作没有字段时不出表头：一行「状态动作」，表头会只剩一个字段列
    const head = g.fields.length
      ? `<thead><tr><th>字段</th><th class="num">原值</th><th></th><th class="num">新值</th></tr></thead>`
      : '';
    blocks.push(`<div class="task">
      <div class="task-head"><span class="tid">#${esc(g.id)}</span><span class="tname">${esc(g.name)}</span></div>
      <table class="tbl${g.fields.length ? '' : ' action-only'}">${head}
      <tbody>${rows.join('')}</tbody></table>
    </div>`);
  }
  return blocks.join('');
}

function conflictRows(conflicts) {
  return conflicts.map((c) => `<tr>
    <td><span class="tid">#${esc(c.id)}</span> ${esc(c.name || '')}</td>
    <td class="field">${esc(c.label)}</td>
    <td class="num">${String(c.base ?? '') === '' ? '（空）' : esc(c.base)}</td>
    <td class="num">${String(c.file ?? '') === '' ? '（空）' : esc(c.file)}</td>
    <td class="num">${String(c.zentao ?? '') === '' ? '（空）' : esc(c.zentao)}</td>
    <td class="howto">在 Project 里把「${esc(c.label)}」改回禅道的值 <b>${String(c.zentao ?? '') === '' ? '（空）' : esc(c.zentao)}</b>，
      或在禅道页面把它改成 Project 的值 <b>${String(c.file ?? '') === '' ? '（空）' : esc(c.file)}</b>，然后重新预演。</td>
  </tr>`).join('');
}

function unsyncedRows(items) {
  return items.map((u) => `<tr><td><span class="tid">#${esc(u.id)}</span> ${esc(u.name || '')}</td>
    <td>${esc(u.item || '')}</td><td class="why">${esc(u.reason || u.detail || '')}</td></tr>`).join('');
}

/**
 * @param {object} p
 *   createdAt, project, executionID, executionName, filePath
 *   entries      写回清单里的可写条目
 *   skipped      写回清单里的跳过条目（含冲突）
 *   conflicts    [{id, name, label, base, file, zentao}]
 *   unsynced     [{id, name, item, reason|detail}]
 *   taskCount    文件里带禅道 ID 的任务数
 *   conflictCount
 * @returns {string} HTML
 */
export function buildReportHtml(p) {
  const entries = p.entries || [];
  const conflicts = p.conflicts || [];
  const unsynced = p.unsynced || [];
  const tasksWithChanges = new Set(entries.map((e) => String(e.id))).size;
  const summary = `共 ${p.taskCount} 个任务：<b>${tasksWithChanges}</b> 个任务要写回 <b>${entries.length}</b> 处改动，`
    + `<b>${conflicts.length}</b> 处冲突，<b>${unsynced.length}</b> 项同步不了。`;

  const writeBlock = entries.length
    ? taskGroupBlock(entries)
    : `<div class="none">没有要写回的改动。Project 文件与禅道现状一致，或改动都在下面的冲突/同步不了里。</div>`;
  const conflictBlock = conflicts.length
    ? `<table class="tbl wide"><thead><tr><th>任务</th><th>字段</th><th class="num">上次同步时的值</th><th class="num">Project 里的值</th><th class="num">禅道现在的值</th><th>怎么处理</th></tr></thead>
       <tbody>${conflictRows(conflicts)}</tbody></table>`
    : `<div class="none">没有冲突。</div>`;
  const unsyncedBlock = unsynced.length
    ? `<table class="tbl wide"><thead><tr><th>任务</th><th>条目</th><th>原因</th></tr></thead><tbody>${unsyncedRows(unsynced)}</tbody></table>`
    : `<div class="none">没有同步不了的条目。</div>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,">
<title>预演报告 · ${esc(p.createdAt)}</title>
<style>
:root{--ink:#101828;--muted:#667085;--line:#e4e7ec;--bg:#f6f7fb;
  --green:#067647;--green-bg:#ecfdf3;--green-bd:#abefc6;--green-h:#054f31;
  --orange:#b54708;--orange-bg:#fffaeb;--orange-bd:#fedf89;
  --gray:#475467;--gray-bg:#f9fafb;--gray-bd:#e4e7ec;--blue:#1e5eff;}
*{box-sizing:border-box}
body{margin:0;padding:32px 20px 56px;background:var(--bg);color:var(--ink);
  font-family:"Microsoft YaHei","PingFang SC","Segoe UI",system-ui,sans-serif;font-size:14px;line-height:1.6;
  font-variant-numeric:tabular-nums;}
.wrap{max-width:1080px;margin:0 auto}
.head{display:flex;align-items:flex-start;gap:16px;margin-bottom:14px}
.mark{width:44px;height:44px;border-radius:12px;background:linear-gradient(135deg,#2f6bff,#1e4fff);color:#fff;
  font-weight:700;font-size:19px;display:flex;align-items:center;justify-content:center;flex:0 0 auto;
  box-shadow:0 4px 14px rgba(30,94,255,.25)}
h1{font-size:22px;font-weight:650;letter-spacing:-.2px;margin:0}
.meta{color:var(--muted);font-size:13px;margin-top:2px}
.meta b{color:var(--gray);font-weight:600}
.summary{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px 20px;margin:18px 0 26px;
  box-shadow:0 1px 2px rgba(16,24,40,.04)}
.summary .big{font-size:16px;line-height:1.8}
.summary .big b{font-weight:700}
.summary .note{color:var(--muted);font-size:12.5px;margin-top:6px}
.section{border-radius:14px;border:1px solid;margin-bottom:22px;overflow:hidden}
.section.green{border-color:var(--green-bd);background:#fff}
.section.orange{border-color:var(--orange-bd);background:#fff}
.section.gray{border-color:var(--gray-bd);background:#fff}
.sec-head{display:flex;align-items:center;gap:10px;padding:13px 18px;border-bottom:1px solid}
.section.green .sec-head{background:var(--green-bg);border-color:var(--green-bd);color:var(--green-h)}
.section.orange .sec-head{background:var(--orange-bg);border-color:var(--orange-bd);color:var(--orange)}
.section.gray .sec-head{background:var(--gray-bg);border-color:var(--gray-bd);color:var(--gray)}
.sec-head h2{font-size:15px;font-weight:650;margin:0}
.sec-head .count{margin-left:auto;font-size:12.5px;font-weight:600;opacity:.85}
.sec-body{padding:6px 18px 18px}
.none{color:var(--muted);font-size:13px;padding:12px 0}
.task{padding:14px 0 6px;border-bottom:1px dashed var(--line)}
.task:last-child{border-bottom:0}
.task-head{display:flex;gap:10px;align-items:baseline;margin-bottom:8px}
.tid{font-family:Consolas,"Cascadia Mono",monospace;font-size:12px;color:var(--muted);background:var(--gray-bg);
  border:1px solid var(--gray-bd);border-radius:6px;padding:0 6px;white-space:nowrap}
.tname{font-weight:600;font-size:14px}
.tbl{width:100%;border-collapse:collapse}
.tbl th{font-size:12px;color:var(--muted);font-weight:600;text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
.tbl td{padding:6px 8px;border-bottom:1px solid #f2f4f7;vertical-align:top}
.tbl tr:last-child td{border-bottom:0}
.tbl .num{text-align:right;white-space:nowrap}
.tbl th.num{text-align:right}
.old{color:#475467}
.new{color:var(--green-h);font-weight:600}
.arrow{color:#98a2b3;width:24px;text-align:center}
tr.action td{background:var(--green-bg);border-radius:8px}
.act{display:inline-block;font-size:11.5px;font-weight:700;color:#fff;background:var(--green);border-radius:999px;
  padding:0 8px;line-height:19px;margin-right:8px}
.howto{color:var(--gray);font-size:12.5px;min-width:260px}
.tbl td.field{white-space:nowrap}
.why{color:var(--gray);font-size:12.5px}
.foot-note{margin-top:28px;padding:18px 20px;background:#fff;border:1px solid var(--line);border-radius:14px;
  color:var(--gray);font-size:13.5px;line-height:1.9}
.foot-note .warn{color:var(--orange);font-weight:650}
.foot-note .go{color:var(--ink);font-weight:600}
@media print{body{background:#fff;padding:0}.summary,.section,.foot-note{box-shadow:none}}
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div class="mark">禅</div>
    <div>
      <h1>预演报告：准备写回禅道的改动</h1>
      <div class="meta">预演时间 <b>${esc(p.createdAt)}</b> · 项目 <b>${esc(p.project)}</b> · 迭代 <b>${esc(p.executionID)} ${esc(p.executionName)}</b> · 改过的文件 <b>${esc(p.filePath)}</b></div>
    </div>
  </div>

  <div class="summary">
    <div class="big">${summary}</div>
    <div class="note">这一页只是预演，禅道还没有改。写回之前可以反复预演、反复改文件。</div>
  </div>

  <div class="section green">
    <div class="sec-head"><h2>将写回禅道</h2><span class="count">${tasksWithChanges} 个任务 · ${entries.length} 处改动</span></div>
    <div class="sec-body">${writeBlock}</div>
  </div>

  <div class="section orange">
    <div class="sec-head"><h2>冲突，需要你决定</h2><span class="count">${conflicts.length} 处</span></div>
    <div class="sec-body">${conflictBlock}</div>
  </div>

  <div class="section gray">
    <div class="sec-head"><h2>同步不了</h2><span class="count">${unsynced.length} 项</span></div>
    <div class="sec-body">${unsyncedBlock}</div>
  </div>

  <div class="foot-note">
    <span class="warn">这一页只是预演，禅道还没有改。</span><br>
    确认要写回，请回到 AI 助手回复「<span class="go">同意写回</span>」。<br>
    冲突要么在 Project 里改回禅道的值，要么在禅道页面改成 Project 的值，改了之后重新预演，冲突消失才会进写回。
  </div>
</div>
</body>
</html>`;
}
