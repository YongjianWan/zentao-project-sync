/** HTML 预演和网页助手都用引擎的同一份决定。每个变化都能查到方向和真实目标。 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { labels } from './planner.js';
import { paths } from './config.js';
import { exclusive } from './storage.js';
import { esc, statusLabel, brand, shell, icon } from './pages.js';

const label = {
  ...labels,
  type: '任务类型',
  currentConsumed: '本次消耗(h)',
  executionID: '迭代',
  uid: 'Project 唯一标识',
};
const direction = { both: '双向同步', pull: '只更新 Project', push: '只写入禅道' };
const val = (k, v) => (v == null ? '未提供' : v === '' ? '未设置' : esc(k === 'status' ? statusLabel(v) : v));
const title = (t) =>
  '<span class="tid">' + (String(t.id).startsWith('UID ') ? '' : '#') + esc(t.id) + '</span> ' + esc(t.name);
const nameOf = (k) => esc(label[k] || k);
function actionText(action) {
  const pill = { start: '开始', finish: '完成', activate: '重新激活' }[action.kind];
  const body = { ...action.body };
  if (action.kind === 'finish') body.left = 0;
  return (
    '<span class="pill">' +
    pill +
    '</span> ' +
    Object.entries(body)
      .map(([k, v]) => nameOf(k) + ' ' + val(k, v))
      .join('　')
  );
}
function block(type, title, content, n) {
  return (
    '<section class="changes ' +
    type +
    '"><h3>' +
    title +
    ' <span class="count">' +
    n +
    '</span></h3>' +
    content +
    '</section>'
  );
}
function changeTable(records) {
  return (
    '<div class="grid-table"><div class="grid-title"><span>任务</span><span>字段</span><span>当前值</span><span>目标值</span></div>' +
    records
      .map(
        (r) =>
          '<div class="diff"><div class="task-name">' +
          r.title +
          '</div><div class="values">' +
          (r.action ? '<div class="action">' + r.action + '</div>' : '') +
          Object.entries(r.fields)
            .map(
              ([k, v]) =>
                '<div class="value-row"><span>' +
                nameOf(k) +
                '</span>' +
                '<span class="old">' +
                val(k, r.before[k]) +
                '</span><span class="new">' +
                icon('arrow') +
                val(k, v) +
                '</span></div>'
            )
            .join('') +
          '</div></div>'
      )
      .join('') +
    '</div>'
  );
}

function conflictRows(issues, p, interactive) {
  return issues
    .map((i) => {
      const key = esc(i.id + '.' + i.field);
      const control = (source, value, display) => {
        const text = '<span><small>' + display + '</small><b>' + val(i.field, value) + '</b></span>';
        if (!interactive) return '<div>' + text + '</div>';
        return (
          '<label><input type="radio" name="' +
          key +
          '" value="' +
          source +
          '" ' +
          (p.options.direction !== 'both' && p.options.direction !== (source === 'project' ? 'push' : 'pull')
            ? 'disabled'
            : '') +
          '>' +
          text +
          '</label>'
        );
      };
      return (
        '<fieldset class="conflict"><legend>' +
        title(i) +
        ' · ' +
        nameOf(i.field) +
        '</legend>' +
        '<div class="conflict-values"><div class="was"><small>上次同步</small><b>' +
        val(i.field, i.base) +
        '</b></div>' +
        control('project', i.file, interactive ? '用 Project 值写入禅道' : 'Project 的值') +
        control('zentao', i.zentao, interactive ? '用禅道值更新副本' : '禅道的值') +
        (interactive ? '<label><input type="radio" name="' + key + '" value="" checked>暂不处理</label>' : '') +
        '</div></fieldset>'
      );
    })
    .join('');
}
function localOptions(p, interactive) {
  if (!p.localRows?.length) return '';
  const types = { devel: '开发', test: '测试', design: '设计', study: '研究', affair: '事务', misc: '其他' };
  const selected = new Set(p.plan.creates.map((c) => c.uid));
  const links = new Map(p.plan.links.map((c) => [c.uid, c.id]));
  const choices = p.localRows
    .map((t) => {
      const unresolved = p.plan.issues.some((i) => i.id === 'UID ' + t.uid);
      let action = '仅留在 Project';
      if (selected.has(t.uid)) action = '将在禅道新建';
      else if (links.has(t.uid)) action = '将关联 #' + esc(links.get(t.uid));
      else if (t.summary) action = '汇总行只留在 Project';
      const ui =
        !interactive || t.summary || (unresolved && !t.matches.length)
          ? '<span>' + (unresolved && !t.matches.length ? '等待核实创建结果' : action) + '</span>'
          : '<select data-local="' +
            t.uid +
            '" aria-label="处理 ' +
            esc(t.name) +
            '"><option value="">仅留在 Project</option>' +
            (p.options.direction !== 'pull' && !t.matches.length
              ? '<option value="new" ' + (selected.has(t.uid) ? 'selected' : '') + '>在禅道新建</option>'
              : '') +
            t.matches
              .filter(() => p.options.direction !== 'push')
              .map(
                (m) =>
                  '<option value="' +
                  esc(m.id) +
                  '" ' +
                  (links.get(t.uid) === m.id ? 'selected' : '') +
                  '>关联 #' +
                  esc(m.id) +
                  ' · ' +
                  esc(m.assignedTo || '未指派') +
                  ' · ' +
                  esc(m.deadline || '无截止日期') +
                  '</option>'
              )
              .join('') +
            '</select>';
      return (
        '<div class="choice"><span>' + esc(t.name) + ' <small>UID ' + t.uid + '</small></span>' + ui + '</div>'
      );
    })
    .join('');
  return (
    '<section class="changes neutral" id="local-rows"><h3>Project 新增行 <span class="count">' +
    p.localRows.length +
    '</span></h3>' +
    '<p>默认只保留在文件。若已在禅道创建，请在下方选择同名任务进行关联，副本将采用禅道里的值。</p>' +
    choices +
    (interactive
      ? '<label class="choice" id="task-type" ' +
        (selected.size ? '' : 'hidden') +
        '>新建任务类型<select id="create-type"><option value="">请选择类型</option>' +
        Object.entries(types)
          .map(
            ([k, v]) =>
              '<option value="' + k + '" ' + (p.options.type === k ? 'selected' : '') + '>' + v + '</option>'
          )
          .join('') +
        '</select></label>'
      : '') +
    '</section>'
  );
}
function detailNotes(p) {
  const groups = new Map();
  for (const n of p.plan.notes) {
    if (String(n.id).startsWith('UID ') && p.localRows?.length) continue;
    if (!groups.has(n.reason)) groups.set(n.reason, []);
    groups.get(n.reason).push(n.id);
  }
  const agreed = p.plan.changes.filter((c) => c.agreed.length);
  if (!groups.size && !agreed.length) return '';
  return (
    '<details class="supplement"><summary>查看其他说明和已一致的字段</summary><ul>' +
    [...groups].map(([reason, ids]) => '<li>' + esc(reason) + ' · ' + esc(ids.join('、')) + '</li>').join('') +
    agreed
      .map((c) => '<li>' + title(c) + ' · 只更新本机比对记录（' + c.agreed.map(nameOf).join('、') + '）</li>')
      .join('') +
    '</ul></details>'
  );
}

export function reportView(p, interactive = false) {
  const d = p.plan;
  const push = [],
    pull = [];
  for (const c of d.changes) {
    if (c.action || Object.keys(c.push).length)
      push.push({
        title: title(c),
        before: c.before,
        fields: c.push,
        action: c.action ? actionText(c.action) : '',
      });
    if (Object.keys(c.pull).length) pull.push({ title: title(c), before: c.file, fields: c.pull });
  }
  for (const t of d.creates)
    push.push({ title: '<span class="tid">新建</span> ' + esc(t.body.name), fields: t.body, before: {} });
  for (const t of d.additions)
    pull.push({
      title: title(t),
      action: '新增任务',
      fields: {
        estStarted: t.estStarted,
        deadline: t.deadline,
        assignedTo: t.assignedTo === 'closed' ? '' : t.assignedTo,
        estimate: t.estimate,
      },
      before: {},
    });
  for (const t of d.links) {
    const r = pull.find((x) => x.title === title(t));
    if (r) r.action = '关联 Project 行 UID ' + t.uid;
    else pull.push({ title: title(t), fields: {}, before: {}, action: '关联 Project 行 UID ' + t.uid });
  }
  const conflicts = d.issues.filter((i) => i.conflict);
  const blocked = d.issues.filter((i) => !i.conflict);
  const counts = { push: push.length, pull: pull.length, conflicts: conflicts.length, blocked: blocked.length };
  const summary =
    '<div class="metrics"><div><b>' +
    push.length +
    '</b><span>写入禅道的任务</span></div><div><b>' +
    pull.length +
    '</b><span>更新副本的任务</span></div><div><b>' +
    conflicts.length +
    '</b><span>冲突字段</span></div><div><b>' +
    blocked.length +
    '</b><span>未处理项</span></div></div>';
  const warning = conflicts.length
    ? block(
        'amber',
        '两边改成了不同的值',
        '<p>' +
          (interactive
            ? '请为每个字段选择来源，或暂不处理。选择后重新核对，本页不会立即写入。'
            : '请按字段选择保留哪一边，再重新核对。') +
          '</p>' +
          conflictRows(conflicts, p, interactive),
        conflicts.length + ' 项'
      )
    : '';
  const skip = blocked.length
    ? block(
        'neutral',
        '本次不处理',
        blocked
          .map(
            (i) =>
              '<div class="skip"><strong>' +
              title(i) +
              (labels[i.field] ? ' · ' + nameOf(i.field) : '') +
              '</strong>' +
              (Object.hasOwn(i, 'file')
                ? '<small>Project ' + val(i.field, i.file) + '　禅道 ' + val(i.field, i.zentao) + '</small>'
                : '') +
              '<span>' +
              esc(i.reason) +
              '</span></div>'
          )
          .join(''),
        blocked.length + ' 项'
      )
    : '';
  const both = !push.length && !pull.length && !d.issues.length;
  return {
    counts,
    html:
      '<p class="file-context">' +
      esc(direction[p.options.direction]) +
      ' · 已关联 ' +
      (p.taskCount || 0) +
      ' 个任务</p>' +
      summary +
      (both
        ? '<div class="notice good">' +
          (p.effective
            ? '两边已改成相同的值。保存新副本后，下次将以本次结果为准。'
            : '所选范围内没有需要同步的改动。') +
          '</div>'
        : '') +
      warning +
      skip +
      localOptions(p, interactive) +
      (push.length ? block('green', '将写入禅道', changeTable(push), push.length + ' 个任务') : '') +
      (pull.length ? block('blue', '将更新 Project 副本', changeTable(pull), pull.length + ' 个任务') : '') +
      detailNotes(p),
  };
}

export function buildReportHtml(p, { name, projectName } = {}) {
  const view = reportView(p);
  return shell({
    title: '排期变更预览',
    body:
      '<header>' +
      brand() +
      '<span class="tag">只读报告</span></header><main class="report-page">' +
      '<h1>排期变更预览</h1><p>' +
      esc(projectName || '项目 #' + p.execution.project) +
      ' / ' +
      esc(p.execution.name) +
      ' · ' +
      esc(name || path.basename(p.file)) +
      ' · ' +
      esc(new Date(p.createdAt || Date.now()).toLocaleString('zh-CN')) +
      '</p>' +
      '<p class="notice">这是预览时的记录，不能从本页提交。预览没有修改禅道或原文件。</p>' +
      view.html +
      '<footer>后续操作请回到排期助手。若文件或禅道有新变化，请重新核对。此报告含项目信息，请保存在本机。</footer></main>',
  });
}
export function writeReport(p, details) {
  const file = path.join(paths().out, '预演报告-' + randomUUID().slice(0, 12) + '.html');
  exclusive(file, buildReportHtml(p, details));
  return file;
}
