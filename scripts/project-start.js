/**
 * 第一次发布。读取公司目录和编制主计划不需要已有项目，也不发起站点写操作。
 * 有真实编号后，任务发布复用和日常同步相同的三方检查、回读和备份逻辑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomic, exclusive } from './storage.js';
import {
  check,
  copy,
  digest,
  fileVersion,
  hash,
  locked,
  readBytes,
  references,
  sameFile,
  scope,
  validId,
  ensureWritable,
} from './transaction-store.js';
import { evaluate } from './rules.js';
import { forecastNative } from './native-preview.js';
import { accountList, siteKey } from './plan-fields.js';
import { reconcileSchedule } from './schedule.js';
import * as tx from './transaction.js';

const validName = (n) =>
  typeof n === 'string' &&
  !!n.trim() &&
  n.length <= 255 &&
  !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(n);
const normalizedName = (v) => String(v).trim().normalize('NFKC').toLowerCase();
const sameName = (a, b) => normalizedName(a) === normalizedName(b);
const cleanID = (n) => {
  check(validId(n), '站点未返回可信编号，请先核实创建结果。');
  return String(n);
};
const active = (p) =>
  p && !['closed', 'cancel', 'suspended', 'cancelled', 'pause', 'canceled'].includes(p.status);
const day = (d) =>
  typeof d === 'string' &&
  /^[1-9]\d{3}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const publicRows = (rows) => rows.map(({ key, stamp, ...r }) => r);
const undup = (values) => Array.from(new Set(values)).sort();
const localKey = (file) =>
  process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
const statePath = (ctx) =>
  path.join(ctx.root, 'new-projects', siteKey(ctx.site), hash(localKey(ctx.file)) + '.json');
export const projectFolder = (root, site, id) => path.join(root, 'projects', hash([site, String(id)]));
function ownerKey(ctx) {
  return hash([siteKey(ctx.site), ctx.owner]);
}
function journal(ctx) {
  const f = statePath(ctx);
  if (!fs.existsSync(f)) return null;
  let o;
  try {
    o = JSON.parse(readBytes(f).bytes.toString('utf8'));
  } catch {
    check(false, '首次发布记录损坏。请保留原文件和记录，勿重复创建。');
  }
  check(
    o?.data?.run &&
      o.digest === hash(o.data) &&
      o.data.site === siteKey(ctx.site) &&
      sameFile(o.data.file, ctx.file),
    '首次发布记录与站点或主计划不匹配。'
  );
  check(
    o.data.owner === ownerKey(ctx) || o.data.complete,
    '该计划有其他账号未完成的首次发布。请由原账号核实。'
  );
  return o.data;
}
function storeJournal(ctx, data) {
  atomic(statePath(ctx), JSON.stringify({ data, digest: hash(data) }));
}
// 事务版本落盘后，首发进度的末次写入可能因断电、磁盘或文件占用而缺失。
// 仅以同一站点、项目、账号、原文件的已提交版本和回执判定完成，未决批次继续走原恢复路径。
function publication(ctx, record) {
  if (!record || record.complete || !record.ready || !validId(record.projectId)) return record;
  const s = scope({ ...ctx, projectId: record.projectId, dir: projectFolder(ctx.root, ctx.site, record.projectId) });
  const { head, pending } = references(s);
  if (pending || !head?.receipt || head.owner !== s.owner || !sameFile(head.file, ctx.file)) return record;
  return { ...record, complete: true, stamp: head.stamp };
}
export async function reconcilePublication(ctx) {
  const prev = journal(ctx);
  if (!prev || prev.complete || !prev.ready) return;
  await locked({ dir: path.dirname(statePath(ctx)), file: ctx.file }, async () => {
    const current = journal(ctx);
    if (!current || current.complete || current.run !== prev.run) return;
    const confirmed = publication(ctx, current);
    if (confirmed.complete) storeJournal(ctx, confirmed);
  });
}

// 不能以内容散列变化推定换了项目。正常编辑和首发回写都会改变文件内容。
// 同路径重新使用须同时证实旧事务已完成、新文件为本域的全新未绑定明细。
function canReusePath(ctx, rec, original, sha) {
  const { rows, resources, schema31 } = original;
  if (!schema31 || !resources?.some(r => r.managed && r.siteKey === rec.site) ||
      resources.some(r => r.managed && r.siteKey !== rec.site)) return false;
  if (rows.some(r => r.id || r.key || r.stamp || r.status || r.assignee || r.realStarted ||
      r.finishedDate || r.planStart || r.planFinish || r.consumed || r.left || r.progress)) return false;
  const names = new Set(rows.map(r => normalizedName(r.name)));
  const seen = new Set();
  for (let old = rec; old; old = old.previousRun ? archivedRecord(ctx, old.previousRun) : null) {
    if (!old.complete || old.owner !== ownerKey(ctx) || old.sha === sha ||
        !validId(old.projectId) || seen.has(old.run)) return false;
    seen.add(old.run);
    const s = scope({ ...ctx, projectId: old.projectId, dir: projectFolder(ctx.root, ctx.site, old.projectId) });
    const { head, pending } = references(s);
    if (!head || pending || head.owner !== s.owner || head.sha === sha) return false;
    if (Object.values(head.bindings).some(b => names.has(normalizedName(b.local.name)))) return false;
  }
  return true;
}
const archivedPath = (ctx, run) => path.join(path.dirname(statePath(ctx)), 'history', hash([localKey(ctx.file), run]) + '.json');
function archivedRecord(ctx, run) {
  const saved = JSON.parse(readBytes(archivedPath(ctx, run)).bytes.toString('utf8'));
  check(saved.digest === hash(saved.data) && saved.data?.run === run && saved.data.site === siteKey(ctx.site) &&
    sameFile(saved.data.file, ctx.file), '原首发记录未能完整核实，未启动新项目。');
  return saved.data;
}
// 保留旧记录和首发备份，仅确认提交后切换当前路径的活动首发记录。
function archivePublication(ctx, rec) {
  const archive = archivedPath(ctx, rec.run);
  if (!fs.existsSync(archive)) atomic(archive, JSON.stringify({ data: rec, digest: hash(rec) }));
  check(hash(archivedRecord(ctx, rec.run)) === hash(rec), '原首发记录未能完整保留，未启动新项目。');
}
function originalPlan(ctx, rec) {
  const folder = path.join(path.dirname(statePath(ctx)), 'originals', hash([rec.run, rec.file, rec.owner]));
  return path.join(folder, path.basename(ctx.file));
}
function preserveConfirmedPlan(ctx, rec) {
  const destination = originalPlan(ctx, rec);
  if (!fs.existsSync(destination)) {
    const input = readBytes(ctx.file);
    check(input.sha === rec.sha, '主计划已变化，不会继续创建。请重新核对。');
    exclusive(destination, input.bytes);
  }
  check(readBytes(destination).sha === rec.sha, '首发备份未通过核验，请检查本机文件。未提交新操作。');
}
export function provisionState(ctx, original) {
  const rec = publication(ctx, journal(ctx));
  if (!rec) return null;
  if (rec.complete && original && canReusePath(ctx, rec, original, readBytes(ctx.file).sha)) return null;
  return { complete: !!rec.complete, projectId: rec.projectId, ready: !!rec.ready, progress: describe(rec) };
}
function describe(rec) {
  if (!rec) return '';
  if (!rec.projectId) return '上次已开始发布，请先核实建项进度。';
  return (
    '已核实项目 #' +
    rec.projectId +
    '，已取得 ' +
    Object.keys(rec.executions).length +
    ' 个执行编号。将从未完成步骤继续。'
  );
}
export async function makePlan(ctx, template, target, progress = () => {}) {
  check(
    target &&
      path.isAbsolute(target) &&
      path.extname(target).toLowerCase() === '.mpp' &&
      !/^[\\/]{2}/.test(target) &&
      !/[\x00-\x1f<>|?*]/.test(target) &&
      !target.slice(2).includes(':') &&
      !fs.existsSync(target),
    '请为新主计划选择一个尚不存在的本机 MPP 文件。'
  );
  check(
    fs.existsSync(path.dirname(target)) && fs.statSync(path.dirname(target)).isDirectory(),
    '请选择存在的本机目录。'
  );
  const users = accountList(await ctx.siteApi.listInternalUsers());
  check(users.length, '未读取到内部人员。请核对禅道账号和公司成员目录权限。');
  ctx.ensure();
  progress({ message: '正在写入并核对 ' + users.length + ' 位人员的资源信息' });
  // 固定模板来自签入的程序资源，文件选择框不能改变模板来源。
  const expected = digest(template);
  const file = path.join(ctx.root, 'templates', 'standard-' + expected + '.mpp');
  const cached = fs.lstatSync(file, { throwIfNoEntry: false });
  if (cached) check(cached.isFile() && !cached.isSymbolicLink() && cached.nlink === 1,
    '标准模板缓存不是独立文件，不能自动修复。');
  if (!cached || cached.size !== template.length || readBytes(file).sha !== expected) {
    atomic(file, template);
    check(readBytes(file).sha === expected, '标准模板缓存校验失败，请重新生成主计划。');
  }
  const site = siteKey(ctx.site);
  const plan = await ctx.office.prepareTemplate(file, target, { users, siteKey: site }, progress);
  ctx.ensure();
  const directory = new Set(plan?.resources?.filter(r => r.managed && r.siteKey === site).map(r => r.account));
  check(
    plan?.schema31 && plan.rows?.length === 0 && users.every(u => directory.has(u.account)),
    '新文件的资源目录未能完整核实，请检查 Project 及人员目录。'
  );
  return { directoryCount: users.length };
}

function span(rows) {
  const starts = rows
    .map((r) => r.start)
    .filter(day)
    .sort();
  const finishes = rows
    .map((r) => r.finish)
    .filter(day)
    .sort();
  return { begin: starts[0] || '', end: finishes.at(-1) || '' };
}
function groupPlan(rows, name, byStage, issues) {
  const roots = new Map(),
    rById = new Map(),
    groups = new Map(),
    mapping = {};
  for (const row of rows) {
    rById.set(row.uid, row);
    const root = row.parentUid ? roots.get(row.parentUid) : row.uid;
    roots.set(row.uid, root);
    if (row.type === '管理' || row.milestone || row.summary) continue;
    const top = rById.get(root);
    const id = byStage && top?.summary ? root : 0;
    if (!groups.has(id))
      groups.set(id, { key: String(id), name: id ? top.name : name + ' · 项目执行', roots: new Set(), rows: [] });
    const group = groups.get(id);
    if (root) group.roots.add(root);
    group.rows.push(row);
  }
  const list = [], names = new Set();
  for (const group of groups.values()) {
    if (!validName(group.name)) issues.push('执行名称为空或过长，请检查顶层阶段和项目名称。');
    const normalized = normalizedName(group.name);
    if (names.has(normalized))
      issues.push('顶层阶段重名，请区分阶段名称后按阶段发布。');
    names.add(normalized);
    const id = String(list.length + 1);
    for (const uid of group.roots) mapping[uid] = id;
    list.push({
      id,
      key: group.key,
      roots: [...group.roots],
      name: group.name,
      status: 'wait',
      ...span(byStage && group.key !== '0' ? [rById.get(Number(group.key)), ...group.rows] : rows),
      taskCount: group.rows.length,
    });
  }
  if (!list.length) issues.push('没有可发布的执行任务。请在 Project 中填写任务并保存。');
  return { list, mapping };
}
const membersFor = (users, project, creates) => {
  const full = new Map(users.map((u) => [u.account, u.realname || u.account]));
  return undup([project.PM, ...creates.map((c) => c.body.assignedTo)]).map((account) => ({
    account,
    realname: full.get(account) || account,
  }));
};
function draftOptions(ctx, body, rec) {
  const fallback = path.basename(ctx.file, path.extname(ctx.file));
  check(body.name == null || typeof body.name === 'string', '项目名称格式不正确。', 400);
  check(body.byStage == null || typeof body.byStage === 'boolean', '请选择有效的执行划分方式。', 400);
  check(!body.productId || validId(body.productId), '所选关联产品无效。', 400);
  return {
    name: (body.name ?? rec?.options.name ?? fallback).trim(),
    byStage: body.byStage ?? rec?.options.byStage ?? false,
    productId: String(body.productId ?? rec?.options.productId ?? ''),
  };
}
async function chooseRecovery(ctx, rec, projects, executions, draft, answer) {
  if (!rec?.intent) return;
  const op = rec.intent;
  const all = op.type === 'project' ? projects : executions;
  const label = op.type === 'project' ? '项目' : '执行';
  const found = all.filter(
    (x) =>
      (!op.id || String(x.id) === op.id) &&
      sameName(x.name, op.request.name) &&
      !op.prior.includes(String(x.id))
  );
  if (op.id && !found.length) {
    draft.issues.push(
      '已收到' + label + ' #' + op.id + '，当前无法核实同一编号。请检查权限和归属，不会按其他同名对象继续。'
    );
    return;
  }
  const fits = found.filter((x) => x.begin === op.request.begin && x.end === op.request.end && active(x));
  if (found.length && (found.length !== 1 || fits.length !== 1)) {
    draft.issues.push(
      '上次' + label + '响应不明，发现同名但日期、状态或编号不能唯一确认。请核对已建内容，不会重建。'
    );
    return;
  }
  const candidate = fits[0];
  if (candidate) {
    try {
      await confirmObject(ctx, op.type, cleanID(candidate.id), op.request, false);
    } catch (e) {
      if (e.http === 401) throw e;
      draft.issues.push(
        '未能按原确认信息核实' +
          label +
          ' #' +
          candidate.id +
          ' 的负责人、所属范围或成员，请核对。不会重复创建或使用其他对象。'
      );
      return;
    }
  }
  const code = hash([rec.run, op, candidate || all.map((x) => String(x.id)).sort()]);
  const reason =
    '上次创建' +
    label +
    '的响应未能核实。' +
    (candidate
      ? '已发现新增的同名' +
        label +
        ' #' +
        candidate.id +
        '，起止日期相符。请先在禅道核实它就是这次操作创建的对象。'
      : '可见范围暂未找到新增' + label + '，可能是权限或网络问题。只有确认上次确实未生效，才可重新提交。');
  if (answer !== code) {
    draft.recovery = { code, reason, label: candidate ? '确认沿用 #' + candidate.id : '已核实未创建' };
    draft.issues.push(reason);
  } else {
    draft.resume = reason + ' 已选择' + (candidate ? '沿用 #' + candidate.id : '重新创建') + '。';
    return { code, id: candidate ? cleanID(candidate.id) : '', type: op.type, key: op.key };
  }
}

async function confirmObject(ctx, kind, id, request, allowMoreMembers) {
  check(typeof ctx.siteApi.verifyProvision === 'function', '当前站点适配器无法核对上次创建的实际范围。');
  const approved = await ctx.siteApi.verifyProvision(kind, id, request, { allowMoreMembers });
  check(String(approved?.id) === String(id), '原编号与已创建对象不符。');
}
export async function previewNew(ctx, body = {}, previous) {
  await ctx.ensure();
  const source = readBytes(ctx.file);
  if (previous)
    check(
      previous.sha === source.sha && previous.version === source.version,
      '原计划在核对后发生变化，请重新检查。'
    );
  const prior = publication(ctx, journal(ctx));
  const original =
    previous?.original ||
    (ctx.inspection?.file === ctx.file && ctx.inspection.version === source.version
      ? ctx.inspection.data
      : await ctx.office.readPlan(ctx.file));
  const replacing = prior?.complete && canReusePath(ctx, prior, original, source.sha) ? prior : null;
  const rec = replacing ? null : prior;
  check(!rec?.complete, '此文件已完成首次发布，请直接打开原项目继续核对。');
  const options = draftOptions(ctx, body, rec);
  const { name, byStage, productId } = options;
  const { rows, projectSummary, resources } = original;
  check(Array.isArray(rows) && rows.length, '主计划尚未编制，请先在 Project 中填写明细并保存退出。', 400);
  check(
    rows.every((r) => !r.key && !r.id && !r.stamp),
    '所选主计划已有绑定或部分编号，请使用原项目或交接记录，不能直接再次发布。'
  );
  const users = accountList(await ctx.siteApi.listInternalUsers());
  const projects = await ctx.listProjects();
  const issues = [];
  if (!validName(name)) issues.push('项目名称为空或超过 255 字，请检查文件名。');
  if (!users.some((u) => u.account === ctx.owner))
    issues.push('人员目录里未核实当前项目经理账号，请核对内部人员范围。');
  if (rec && (rec.projectId || rec.intent)) {
    if (rec.sha !== source.sha) {
      const backup = originalPlan(ctx, rec);
      let safe = false;
      try { safe = readBytes(backup).sha === rec.sha; } catch {}
      issues.push('上次发布尚未完成，文件内容已变化。请先保留当前编辑，核对已建项目和迭代。' +
        (safe ? '如需续发，请将核实后的首发备份恢复到原路径再检查。首发备份位于 ' + backup
              : '未找到可验证的首发备份，请找回上次确认时的原件，勿重复建项。'));
    }
    if (hash(rec.options) !== hash(options)) issues.push('上次发布尚未完成，请使用当时的项目名称和执行分组。');
  }
  const days = projectSummary?.workingDays;
  const project = {
    name,
    ...span(rows),
    PM: ctx.owner,
    model: 'scrum',
    ...(Number.isSafeInteger(days) && days >= 0 ? { days } : {}),
  };
  if (rec?.productRequired && !productId) issues.push('当前站点要求关联产品，请选择后重新核对。');
  if (!day(project.begin) || !day(project.end) || project.begin > project.end)
    issues.push('请补齐主计划的有效起止日期。');
  const grouping = groupPlan(rows, name, byStage, issues);
  const draft = {
    project,
    byStage,
    productId,
    issues,
    rows: publicRows(rows),
    directoryCount: users.length,
    executions: grouping.list.map(({ key, roots, status, id, ...e }) => e),
    resume: describe(rec),
    counts: { create: 0, local: 0, children: 0, external: 0 },
    items: [],
    members: [],
    canApply: false,
  };
  const execs = rec?.projectId ? await ctx.listExecutions(rec.projectId) : [];
  const recovery = await chooseRecovery(ctx, rec, projects, execs, draft, body.recovery);
  if (rec?.verified)
    for (const item of Object.values(rec.verified)) {
      try {
        await confirmObject(ctx, item.type, item.id, item.request, true);
      } catch (e) {
        if (e.http === 401) throw e;
        issues.push(
          '已创建的' +
            (item.type === 'project' ? '项目' : '执行') +
            ' #' +
            item.id +
            ' 的实际设置未通过复核，请检查负责人、归属、权限或团队。'
        );
      }
    }
  const allowedId = rec?.projectId || (recovery?.type === 'project' ? recovery.id : '');
  if (!issues.length && ctx.siteApi.checkCreatePermissions) {
    const required = [];
    if (!allowedId) required.push('project');
    if (grouping.list.some(g => !rec?.executions?.[g.key] &&
      !(recovery?.type === 'execution' && recovery.key === g.key && recovery.id))) required.push('execution');
    required.push('task');
    const denied = await ctx.siteApi.checkCreatePermissions(required);
    if (denied.length)
      issues.push('当前账号缺少「' + denied.join('」「') + '」权限。请联系禅道管理员，或由有权限的账号核对后发布。本次未写入。');
  }
  const existing = projects.find((p) => String(p.id) === allowedId);
  const duplicate = projects.find((p) => sameName(p.name, name) && String(p.id) !== allowedId);
  if (duplicate && !draft.recovery)
    issues.push('已有同名项目 #' + duplicate.id + '。请检查是否为同一个项目，不会自动覆盖或重复新建。');
  if (
    allowedId &&
    (!active(existing) ||
      !sameName(existing.name, name) ||
      existing.begin !== project.begin ||
      existing.end !== project.end)
  )
    issues.push('原项目 #' + allowedId + ' 的名称、周期、可见性或状态已改变，先核对原项目。');
  if (rec?.projectId)
    for (const g of grouping.list) {
      const expected =
        rec.executions[g.key] ||
        (recovery?.type === 'execution' && recovery.key === g.key ? recovery.id : '');
      const match = execs.find((e) => String(e.id) === expected);
      if (
        expected &&
        (!active(match) || !sameName(match.name, g.name) || match.begin !== g.begin || match.end !== g.end)
      )
        issues.push('已建执行 #' + expected + ' 有变动，请核对原执行。');
      if (execs.some((e) => String(e.id) !== expected && sameName(g.name, e.name)) && !draft.recovery)
        issues.push('同名执行「' + g.name + '」未能确认来源，已暂停创建。');
    }
  if (ctx.siteApi.listProducts && (productId || rec?.productRequired || ctx.offerProducts)) {
    try {
      const products = await ctx.siteApi.listProducts();
      draft.products = products.map((p) => ({ id: cleanID(p.id), name: p.name }));
      if (productId && !draft.products.some((p) => p.id === productId))
        issues.push('未能核实关联产品，请重选。');
    } catch (e) {
      if (e.http === 401 || productId || rec?.productRequired) throw e;
    }
  }
  const bare = { stamp: '', bindings: {} };
  const plan = evaluate({
    rows,
    base: bare,
    users,
    manager: ctx.owner,
    executions: grouping.list,
    mapping: grouping.mapping,
    protocol: 31,
    resources,
    site: ctx.site,
  });
  let projection;
  if (!plan.blocked && plan.creates.length && !plan.items.some((i) => i.kind === 'issue')) {
    try {
      const training = {
        site: ctx.site,
        owner: ctx.owner,
        protocol: 31,
        office: ctx.office,
        executions: grouping.list,
        choices: {},
        previewStore: ctx.previewStore,
      };
      projection = await forecastNative(
        training,
        source,
        ctx.file,
        rows,
        plan,
        { links: [] },
        projectSummary,
        previous?.projection
      );
      if (!plan.blocked) reconcileSchedule(training, rows, bare, [], plan, projection);
    } catch (e) {
      issues.push('副本试算未通过，尚未写入禅道。' + e.message);
    }
  }
  for (const item of plan.items) {
    if (item.kind === 'issue' || item.kind === 'conflict' || item.code)
      issues.push((item.name || '未命名任务') + ' · ' + item.reason);
  }
  if (plan.blocked && !issues.length) issues.push('请先核实计划中的待处理事项。');
  if (!plan.creates.length && !issues.length) issues.push('请先添加可发布的任务。');
  draft.items = plan.items;
  draft.impact = projection?.view;
  const effective = projection?.output?.rows || rows;
  draft.rows = publicRows(effective);
  draft.members = membersFor(users, project, plan.creates);
  const external = new Set(rows.filter(r => r.vendor).map(r => r.uid));
  for (const item of plan.items) if (item.vendor) external.add(item.uid);
  draft.counts = {
    create: plan.creates.length,
    children: plan.creates.filter((c) => c.parentUid).length,
    local: plan.items.filter((i) => i.kind === 'local').length,
    external: plan.creates.filter(c => !c.group && external.has(c.uid)).length,
  };
  const byExecution = new Map(grouping.list.map(g => [g.id, []]));
  for (const action of plan.creates) byExecution.get(String(action.body.executionID))?.push(action);
  for (let n = 0; n < draft.executions.length; n++) {
    const assigned = byExecution.get(grouping.list[n].id);
    draft.executions[n].taskCount = assigned.length;
    grouping.list[n].accounts = undup([ctx.owner, ...assigned.map((c) => c.body.assignedTo)]);
  }
  draft.issues = undup(issues);
  check(
    fileVersion(ctx.file) === source.version && readBytes(ctx.file).sha === source.sha,
    '核对期间主计划发生变化，请保存退出后重新检查。'
  );
  await ctx.ensure();
  const shape = tx.publicationShape(plan);
  const routing = plan.creates.map((c) => [c.uid, String(c.body.executionID)]);
  const proof = hash([
    ctx.file,
    ctx.site,
    ctx.owner,
    options,
    source.version,
    source.sha,
    users,
    project,
    grouping,
    shape,
    routing,
    projection?.state,
    rec,
    replacing,
    recovery,
    existing,
    execs,
    plan.items,
    draft.issues,
  ]);
  draft.canApply = !draft.issues.length && !!plan.creates.length;
  if (draft.canApply) draft.token = randomUUID();
  return {
    draft,
    proof,
    original,
    projection,
    shape,
    routing,
    options,
    grouping,
    rec,
    replacing,
    recovery,
    users,
    sha: source.sha,
    version: source.version,
    createdAt: Date.now(),
  };
}

function newRecord(ctx, review) {
  return {
    run: randomUUID(),
    previousRun: review.replacing?.run || review.rec?.previousRun || '',
    site: siteKey(ctx.site),
    owner: ownerKey(ctx),
    file: ctx.file,
    sha: review.sha,
    options: review.options,
    projectId: '',
    executions: {},
    intent: null,
    complete: false,
    ready: false,
  };
}
function assertMemberList(before, after, need) {
  check(
    Array.isArray(after) && [...before, ...need].every((a) => after.includes(a)),
    '团队名单没有完整读回。请检查权限和已有成员，暂不继续分配任务。'
  );
}
async function ensureMembers(ctx, id, members, execution = false) {
  const api = ctx.siteApi;
  const list = () => (execution ? api.listExecutionMembers(id) : api.listProjectMembers(id));
  const before = await list();
  check(Array.isArray(before), '无法核实原团队，未变更成员。');
  const missing = members.filter((a) => !before.includes(a));
  if (!missing.length) return;
  await ctx.ensure();
  if (execution) await api.ensureExecutionMembers(id, missing);
  else await api.ensureProjectMembers(id, missing);
  assertMemberList(before, await list(), members);
}
export async function commitNew(ctx, p, token, tick = () => {}) {
  check(
    p?.draft?.canApply && token && p.draft.token === token && Date.now() - p.createdAt < tx.PREVIEW_TTL_MS,
    '项目创建确认已失效，请重新检查主计划。'
  );
  const guard = async () => {
    await ctx.ensure();
    check(
      fileVersion(ctx.file) === p.version && readBytes(ctx.file).sha === p.sha,
      '原文件在发布过程中改变，已停止后续写入。'
    );
  };
  const lockScope = { dir: path.dirname(statePath(ctx)), file: ctx.file };
  return locked(lockScope, async () => {
    await guard();
    ensureWritable(ctx.file);
    await ctx.office.assertReady?.();
    tick({ message: '复核主计划、人员和建项范围' });
    const fresh = await previewNew(ctx, { ...p.options, recovery: p.recovery?.code }, p);
    check(fresh.draft.canApply && fresh.proof === p.proof, '文件、人员、权限或建项进度已变化，请重新核对。');
    const run = fresh.rec?.projectId || fresh.rec?.intent ? fresh.rec : newRecord(ctx, fresh);
    preserveConfirmedPlan(ctx, run);
    if (fresh.replacing) archivePublication(ctx, fresh.replacing);
    await guard();
    const { project, members } = fresh.draft,
      { list } = fresh.grouping;
    const names = members.map((m) => m.account),
      products = p.options.productId ? [Number(p.options.productId)] : [];
    const save = () => storeJournal(ctx, run);
    let step = '准备发布',
      verifiedMembers = 0;
    // 上次已发送、响应未知，只有显式核实才能补录编号或再次创建。
    if (fresh.recovery) {
      const r = fresh.recovery;
      if (r.id) {
        run.verified ??= {};
        run.verified[r.type + r.key] = { type: r.type, id: r.id, request: run.intent.request };
        if (r.type === 'project') run.projectId = r.id;
        else run.executions[r.key] = r.id;
      }
      run.intent = null;
      save();
    }
    const send = async (type, key, request, existing) => {
      check(!run.intent, '上次创建结果未决，请先核实。');
      await guard();
      run.intent = { type, key, request, prior: existing.map((r) => String(r.id)) };
      save();
      let id;
      try {
        const reply =
          type === 'project'
            ? await ctx.siteApi.createProject(request)
            : await ctx.siteApi.createExecution(request);
        id = cleanID(reply?.id);
        check(!run.intent.prior.includes(id), '服务器未返回全新编号，请检查已存在的同名对象。');
      } catch (e) {
        if (e.uncertain && validId(e.id)) {
          run.intent.id = String(e.id);
          save();
        }
        if (!e.uncertain && (e.rejected || [400, 401, 403, 404, 405, 422].includes(e.http))) {
          run.intent = null;
          if (type === 'project' && !run.projectId && /产品|product/i.test(e.message || ''))
            run.productRequired = true;
          save();
        }
        throw e;
      }
      run.verified ??= {};
      run.verified[type + key] = { type, id, request };
      if (type === 'project') run.projectId = id;
      else run.executions[key] = id;
      run.intent = null;
      save();
    };
    try {
      step = '建立禅道项目';
      tick({ message: step });
      if (!run.projectId) {
        const now = await ctx.listProjects();
        check(
          !now.some((p) => sameName(p.name, project.name)),
          '有同名项目刚刚建立，已停止，未新建第二个项目。'
        );
        await send('project', '', { ...project, products }, now);
      }
      const created = (await ctx.listProjects()).find((v) => String(v.id) === run.projectId);
      check(
        active(created) &&
          sameName(project.name, created.name) &&
          project.begin === created.begin &&
          project.end === created.end,
        '项目编号已保存，但站点未返回一致的项目和日期。请核对访问权限。'
      );
      step = '核实项目成员';
      tick({ message: step });
      await guard();
      await ensureMembers(ctx, run.projectId, names);
      verifiedMembers = names.length;
      const mapping = {};
      for (const group of list) {
        step = '建立执行「' + group.name + '」';
        tick({ message: step });
        if (!run.executions[group.key]) {
          const now = await ctx.listExecutions(run.projectId);
          check(!now.some((e) => sameName(e.name, group.name)), '同名执行已存在，请核实执行归属。');
          await send(
            'execution',
            group.key,
            {
              project: run.projectId,
              name: group.name,
              PM: project.PM,
              products,
              begin: group.begin,
              end: group.end,
              ...(project.days != null && group.begin === project.begin && group.end === project.end
                ? { days: project.days }
                : {}),
              teamMembers: group.accounts,
            },
            now
          );
        }
        const id = run.executions[group.key];
        const actual = (await ctx.listExecutions(run.projectId)).find((v) => String(v.id) === id);
        check(
          active(actual) &&
            sameName(actual.name, group.name) &&
            actual.begin === group.begin &&
            actual.end === group.end,
          '执行编号 #' + id + ' 未通过项目和日期核实，已记录进度，不会重建。'
        );
        step = '核实执行「' + group.name + '」成员';
        tick({ message: step });
        await guard();
        await ensureMembers(ctx, id, group.accounts, true);
        for (const uid of group.roots) mapping[uid] = id;
      }
      await guard();
      const executions = await ctx.listExecutions(run.projectId);
      const ensure = async (mode) => {
        await ctx.ensure();
        if (mode !== 'remote') return;
        const latest = (await ctx.listProjects()).find((v) => String(v.id) === run.projectId);
        check(
          active(latest) &&
            sameName(latest.name, project.name) &&
            latest.begin === project.begin &&
            latest.end === project.end,
          '当前项目已变化，重新核对后再发布。'
        );
        const now = await ctx.listExecutions(run.projectId);
        for (const g of list) {
          const target = now.find((e) => String(e.id) === run.executions[g.key]);
          check(
            active(target) &&
              target.begin === g.begin &&
              target.end === g.end &&
              sameName(target.name, g.name),
            '执行状态、名称或日期变化，请重新核对。'
          );
        }
      };
      const scope = {
        site: ctx.site,
        owner: ctx.owner,
        file: ctx.file,
        projectId: run.projectId,
        dir: projectFolder(ctx.root, ctx.site, run.projectId),
        executions,
        users: fresh.users,
        api: ctx.api,
        office: ctx.office,
        check: ensure,
        protocol: 31,
        mapping,
        choices: {},
        previewStore: ctx.previewStore,
        publishProof: true,
      };
      step = '检查正式任务范围';
      tick({ message: step });
      const approved = await tx.prepare(scope);
      const mappingByGroup = new Map(list.map((g) => [String(g.id), run.executions[g.key]]));
      const approvedRoutes = new Map(
        approved.items.filter((i) => i.kind === 'create').map((i) => [i.uid, i.execution])
      );
      if (
        !approved.canApply ||
        !approved.first ||
        approved.pending ||
        hash(approved.publication) !== hash(fresh.shape) ||
        !fresh.routing.every(([uid, eid]) => approvedRoutes.get(uid) === mappingByGroup.get(eid)) ||
        approved.counts.push ||
        approved.counts.split ||
        approved.counts.recover ||
        approved.counts.issue
      ) {
        tx.invalidate(scope);
        check(
          false,
          '建项后实际任务范围和首次核对不一致，已保留项目与团队，未继续下发。' +
            (approved.items.find((i) => i.kind === 'issue' || i.code)?.reason ||
              '请先核实项目和执行中已有的工作。')
        );
      }
      await guard();
      run.ready = true;
      save();
      step = '发布并逐项核实任务';
      const result = await tx.commit(scope, approved.token, tick);
      run.complete = true;
      run.stamp = result.stamp;
      try {
        save();
      } catch {
        result.issues.push({
          kind: 'warning', field: 'publication', name: project.name,
          reason: '项目、任务和主计划均已核实。首发完成标记暂未保存，下次打开时将核对已提交版本。无需再次发布。',
        });
      }
      return {
        project: created,
        executions,
        result: {
          ...result,
          staffing: { directoryCount: fresh.users.length, members, added: names },
          provision: {
            projectId: run.projectId,
            projectName: created.name,
            executions: list.length,
            members: verifiedMembers,
          },
        },
      };
    } catch (error) {
      const progress = {
        created: 0,
        updated: 0,
        ...error.partial,
        projectId: run.projectId,
        executionIds: Object.values(run.executions),
        members: verifiedMembers,
        step,
        pending: !!(run.projectId || run.intent),
      };
      const explanation =
        step +
        '未完成。' +
        (run.projectId ? '保留项目 #' + run.projectId + '，重新核对时继续。' : '') +
        (error.http === 403
          ? step.startsWith('建立执行') ? '当前账号没有「添加执行（迭代）」权限。请联系禅道管理员，勿重复建项目。'
          : step === '建立禅道项目' ? '当前账号没有「创建项目」权限。请联系禅道管理员。'
          : '当前账号缺少此步骤的权限。'
          : '') +
        (error.message || '请检查网络后重新核对。');
      throw Object.assign(new Error(explanation), { http: error.http || 409, partial: progress });
    }
  });
}
