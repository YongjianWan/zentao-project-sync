import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadConfig, assertAllowed, paths, positiveID } from './config.js';
import {
  getExecution,
  listTasks,
  userAccounts,
  snapshot,
  getTask,
  putTask,
  startTask,
  activateTask,
  finishTask,
  createTask,
} from './zentao-rest.js';
import { buildMSPDI } from './mspdi.js';
import { mergeMSPDI } from './merge.js';
import { compare, local, remote, equal, fields } from './planner.js';
import {
  read,
  decode,
  inspect,
  identity,
  serialize,
  sha,
  parse,
  absolute,
  loadState,
  saveState,
  exclusive,
  event,
  journal,
  receipt,
  validId,
  withLock,
} from './storage.js';

const VERSION = 3;
const count = (obj) => Object.keys(obj).length;
const guard = (condition, message) => {
  if (!condition) throw new Error(message);
};
const hasPush = (c) => Boolean(c.action || count(c.push));
const writes = (plan) => plan.creates.length + plan.changes.filter(hasPush).length;
const changed = (plan) => plan.changes.length + plan.creates.length + plan.additions.length + plan.links.length;
const stamp = () =>
  new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14) +
  '-' +
  randomUUID().slice(0, 8);
const pendingPath = (state, uid) =>
  path.join(paths().data, 'pending', state.lineage + '-' + positiveID(uid, 'UID') + '.json');
const out = (name) => path.join(paths().out, name);
function outputName(execution, phase) {
  const clean = Array.from(
    String(execution.name || '')
      .replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
  )
    .slice(0, 36)
    .join('');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const date =
    now.getFullYear() +
    '-' +
    pad(now.getMonth() + 1) +
    '-' +
    pad(now.getDate()) +
    '_' +
    pad(now.getHours()) +
    pad(now.getMinutes());
  return [phase, clean || '迭代' + execution.id, date, randomUUID().slice(0, 6)].join('_') + '.xml';
}
const day = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
export function config() {
  const cfg = loadConfig();
  guard(cfg, '请先打开排期助手（setup），选择项目和迭代。');
  guard(!cfg.syncIdentity || cfg.syncIdentity === identity(), '登录账号或站点已切换，请重新选择项目和迭代。');
  return cfg;
}
async function allowed(id, project) {
  const cfg = config();
  if (project) assertAllowed(cfg, project, '同步');
  const e = await getExecution(positiveID(id, '迭代 ID'));
  const pid = assertAllowed(cfg, e.project, '同步');
  guard(String(e.id) === String(id) && (!project || pid === project), '迭代归属发生变化，请核对项目和迭代。');
  return { id: String(id), project: pid, name: e.name, begin: e.begin, end: e.end, status: e.status };
}
function row(t, ft) {
  guard(ft && ft.zentaoID === t.id, '文件缺少禅道任务 #' + t.id);
  return { ...t, uid: ft.uid, local: local(ft) };
}
function index(parsed) {
  return new Map(parsed.tasks.filter((t) => t.zentaoID).map((t) => [t.zentaoID, t]));
}
function destination(file, ext) {
  guard(path.extname(file).toLowerCase() === '.' + ext, '输出须为 .' + ext + ' 文件。');
  guard(!fs.existsSync(file), '输出文件已存在，请换一个文件名。工具不会覆盖原文件。');
  return file;
}
export async function exportProject(id, target, { check = () => {} } = {}) {
  return withLock(async () => {
    const execution = await allowed(id || config().defaultExecution);
    const file = destination(target ? absolute(target) : out(outputName(execution, '排期')), 'xml');
    const tasks = (await listTasks(execution.id)).map(snapshot);
    const syncId = randomUUID();
    const { xml, warnings } = buildMSPDI({
      tasks,
      execution,
      users: [],
      syncId,
      projectID: execution.project,
    });
    const parsed = inspect(xml),
      byId = index(parsed);
    guard(parsed.syncId === syncId && byId.size === tasks.length, '导出任务数或批次不符，未更换基线。');
    const state = {
      version: VERSION,
      identity: identity(),
      execution: execution.id,
      project: execution.project,
      syncId,
      lineage: syncId,
      file,
      createdAt: new Date().toISOString(),
      tasks: {},
    };
    for (const t of tasks) state.tasks[t.id] = row(t, byId.get(t.id));
    check();
    saveState(state, xml);
    return { execution, file, total: tasks.length, warnings };
  });
}

// 重新生成整份决策，避免执行被改过、已过期或来自其他账号的清单。
async function prepare(file, options, today) {
  const bytes = read(file, 'xml'),
    xml = decode(bytes),
    parsed = inspect(xml);
  const state = loadState(parsed.syncId);
  const execution = await allowed(state.execution, state.project);
  const current = (await listTasks(execution.id)).map(snapshot).sort((a, b) => Number(a.id) - Number(b.id));
  const needUsers =
    options.create ||
    parsed.tasks.some(
      (t) => t.zentaoID && t.assignedTo && t.assignedTo !== state.tasks[t.zentaoID]?.local.assignedTo
    );
  const users = needUsers && options.direction !== 'pull' ? await userAccounts() : [];
  const plan = compare({ tasks: parsed.tasks, state, current, execution, users, today, options });
  for (const { uid } of plan.creates)
    guard(
      !fs.existsSync(pendingPath(state, uid)),
      'UID ' + uid + ' 有未核实的创建记录。请先在禅道核实结果，已有同名任务时选择关联，切勿重复新建。'
    );
  const pendingDir = path.join(paths().data, 'pending');
  if (fs.existsSync(pendingDir)) {
    const bound = new Set([...parsed.tasks.filter((t) => t.zentaoID), ...plan.links].map((t) => Number(t.uid)));
    for (const name of fs.readdirSync(pendingDir)) {
      if (!name.startsWith(state.lineage + '-') || !name.endsWith('.json')) continue;
      const uid = Number(name.slice(state.lineage.length + 1, -5));
      if (!bound.has(uid))
        plan.issues.push({
          id: 'UID ' + uid,
          name: parsed.tasks.find((ft) => ft.uid === uid)?.name || '',
          field: 'task',
          reason: '创建结果未核实。请先核对禅道里的同名任务，确认是同一条后再关联，不要再次新建。',
        });
    }
  }
  const candidates = parsed.tasks.filter((t) => t.uid && !t.zentaoID && !t.isNull);
  const unbound = new Map();
  for (const t of current)
    if (!state.tasks[t.id]) {
      if (!unbound.has(t.name)) unbound.set(t.name, []);
      unbound.get(t.name).push(t);
    }
  const localRows = candidates.map((ft) => ({
    uid: ft.uid,
    name: ft.name,
    summary: ft.summary,
    values: local(ft),
    matches: (unbound.get(ft.name) || []).map(({ id, deadline, assignedTo }) => ({ id, deadline, assignedTo })),
  }));
  const proof = {
    execution,
    syncId: state.syncId,
    fileSha: sha(bytes),
    remoteSha: sha(JSON.stringify(current)),
    plan,
  };
  return { proof, state, xml, parsed, current, localRows };
}
function buildResult(ctx, syncId, links = [], extra = new Map()) {
  const { execution, plan } = ctx.proof;
  const updates = plan.changes
    .map((c) => ({ id: c.id, fields: { ...c.pull, ...extra.get(c.id) } }))
    .filter((u) => count(u.fields));
  const uidMap = new Map(ctx.parsed.tasks.map((ft) => [ft.uid, ft]));
  for (const link of links) {
    const fv = local(uidMap.get(link.uid)),
      values = remote(link.after),
      diff = {};
    for (const k of fields) if (!equal(k, fv[k], values[k])) diff[k] = values[k];
    if (count(diff)) updates.push({ id: link.id, fields: diff });
  }
  const xml = mergeMSPDI(ctx.xml, {
    execution,
    projectID: execution.project,
    syncId,
    additions: plan.additions,
    updates,
    links: [...plan.links, ...links],
  });
  const parsed = inspect(xml),
    byId = index(parsed);
  guard(
    parsed.syncId === syncId &&
      byId.size === index(ctx.parsed).size + plan.additions.length + plan.links.length + links.length,
    '合并后关联数量或批次不符，请保留原文件。'
  );
  for (const u of updates) {
    const v = local(byId.get(u.id));
    for (const [key, value] of Object.entries(u.fields)) {
      guard(equal(key, v[key], value), '合并结果 #' + u.id + ' 的 ' + key + ' 与目标不一致，请检查原文件。');
    }
  }
  for (const t of plan.additions) {
    const ft = byId.get(t.id);
    guard(ft && ft.name === t.name, '新增任务合并校验失败 #' + t.id);
  }
  return { xml, byId };
}
export async function preview(input, options, manifest, verify = false) {
  const file = absolute(input),
    today = day(),
    ctx = await prepare(file, options, today);
  const { proof } = ctx;
  const result = {
    ...proof,
    file,
    options,
    today,
    writeCount: writes(proof.plan),
    effective: changed(proof.plan),
    taskCount: ctx.parsed.tasks.filter((t) => t.zentaoID).length,
    localRows: ctx.localRows,
  };
  if (verify || !result.effective) return result;
  const id = randomUUID();
  const record = { version: VERSION, id, createdAt: new Date().toISOString(), ...result };
  const target = destination(manifest ? absolute(manifest) : out('plan-' + stamp() + '.json'), 'json');
  // 合并输入有问题时，必须在任何真实写入前失败。
  buildResult(ctx, randomUUID());
  const data = serialize(record),
    digest = sha(data);
  exclusive(target, data);
  exclusive(receipt(id), serialize({ digest }));
  return { ...record, manifest: target, confirm: digest.slice(0, 12) };
}
function verifiedRecord(file, confirm) {
  const bytes = read(absolute(file), 'json'),
    m = parse(bytes);
  guard(m?.version === VERSION, '不支持该清单版本，请用同一版工具重新预演。');
  const key = receipt(validId(m.id)),
    digest = sha(bytes);
  guard(
    fs.existsSync(key) && parse(read(key, 'json')).digest === digest,
    '清单已改动或不属于本机数据目录，拒绝执行。'
  );
  guard(!fs.existsSync(journal(m.id)), '清单已执行或曾中断。请查看运行记录并重新预演，不能重复提交。');
  if (m.writeCount)
    guard(confirm === digest.slice(0, 12), '涉及禅道写入，请核对预演并提供本次 --confirm 确认码。');
  return m;
}
function matches(detail, expected) {
  return (
    [
      'id',
      'execution',
      'status',
      'name',
      'parent',
      'assignedTo',
      'estStarted',
      'deadline',
      'estimate',
      'left',
      'consumed',
    ].every((k) => String(detail[k]) === String(expected[k])) &&
    (!expected.lastEditedDate || expected.lastEditedDate === detail.lastEditedDate) &&
    (!expected.pri || expected.pri === detail.pri) &&
    expected.realStarted === detail.realStarted &&
    expected.finishedDate === detail.finishedDate
  );
}
async function task(id, exec) {
  const t = snapshot(await getTask(id));
  guard(t.id === id && t.execution === exec, '任务 #' + id + ' 不在当前迭代内。');
  return t;
}
const transitions = { start: startTask, finish: finishTask, activate: activateTask };
const actionGoals = ({ kind, body }) => {
  const goals = { status: kind === 'finish' ? 'done' : 'doing', left: kind === 'finish' ? 0 : body.left };
  for (const k of ['consumed', 'assignedTo', 'realStarted', 'finishedDate']) if (k in body) goals[k] = body[k];
  return goals;
};
function verifyFields(id, actual, goals, results) {
  const values = remote(actual),
    failed = [];
  for (const [field, target] of Object.entries(goals)) {
    const ok = equal(field, values[field], target);
    results.push({ id, field, target, read: values[field], ok });
    if (!ok) failed.push(field);
  }
  guard(!failed.length, '禅道读回不一致 ' + failed.join('、') + '，请核对真实值再预演。');
}
async function applyItem(c, m, results, checkInput) {
  const { id } = c,
    exec = m.execution.id;
  let last = await task(id, exec);
  guard(matches(last, c.before), '预演后任务详情发生变化，已停止。');
  const protectedFields = { pri: last.pri };
  if (last.realStarted) protectedFields.realStarted = last.realStarted;
  const goals = { ...protectedFields, ...c.pull };
  for (const k of c.agreed) goals[k] = remote(c.before)[k];
  if (c.action || 'left' in c.push || 'consumed' in c.push) delete goals.progress;
  const send = async (kind, body, expected, fn) => {
    checkInput();
    event(m.id, { id, kind, phase: 'sending', keys: Object.keys(body) });
    const r = await fn(id, body);
    guard(r.ok, r.body?.error || '禅道拒绝了 ' + kind + '，请核对权限和字段。');
    Object.assign(goals, expected);
    try {
      last = await task(id, exec);
    } catch (e) {
      throw Object.assign(new Error('任务 #' + id + ' 已发送，读回失败。' + e.message), { uncertain: true });
    }
    verifyFields(id, last, goals, results);
    event(m.id, { id, kind, phase: 'verified', keys: Object.keys(goals) });
  };
  if (c.action) {
    const { kind, body } = c.action;
    await send(kind, body, actionGoals(c.action), transitions[kind]);
  }
  if (count(c.push)) {
    if (c.action) {
      // 上一个动作可能变更指派人等字段，不再用旧值覆盖新结果。
      for (const k of Object.keys(c.push))
        guard(equal(k, last[k], c.before[k]), '状态动作改变了 ' + k + '，暂停后续写入。');
      guard(matches(await task(id, exec), last), '动作后任务被其他人修改，暂停后续写入。');
    }
    const body = { ...c.push, pri: Number(last.pri) };
    if (last.realStarted) body.realStarted = last.realStarted;
    await send('update', body, c.push, putTask);
  }
  return last;
}
function nextBaseline(ctx, result, file, syncId, completed, created) {
  const {
    state,
    proof: { plan },
  } = ctx;
  const next = { ...state, syncId, file, createdAt: new Date().toISOString(), tasks: { ...state.tasks } };
  const byId = new Map(ctx.current.map((t) => [t.id, t]));
  for (const t of [...plan.additions, ...plan.links.map((l) => byId.get(l.id)), ...created]) {
    next.tasks[t.id] = row(t, result.byId.get(t.id));
  }
  for (const c of plan.changes) {
    const ft = result.byId.get(c.id);
    const z = completed.get(c.id) || c.before;
    const keys = new Set([...c.agreed, ...Object.keys(c.pull)]);
    if (completed.has(c.id)) {
      for (const k of Object.keys(c.push)) keys.add(k);
      if (c.action) for (const k of Object.keys(actionGoals(c.action))) keys.add(k);
      if (c.action || 'left' in c.push || 'consumed' in c.push) keys.add('progress');
    }
    const before = state.tasks[c.id];
    if (!before) continue; // 本轮显式关联的行已按读回结果建立基线
    const updated = { ...before, local: { ...before.local } };
    for (const k of keys) {
      updated[k] = c.agreed.includes(k) || k in c.pull ? c.before[k] : z[k];
      if (fields.includes(k)) updated.local[k] = local(ft)[k];
    }
    next.tasks[c.id] = updated;
  }
  return next;
}
export async function apply(file, confirm) {
  return withLock(async () => {
    const m = verifiedRecord(file, confirm);
    const ctx = await prepare(m.file, m.options, m.today);
    const { plan } = ctx.proof;
    guard(ctx.proof.fileSha === m.fileSha, '预演后文件发生变化，需重新预演。');
    guard(
      ctx.proof.remoteSha === m.remoteSha &&
        serialize(ctx.proof.execution) === serialize(m.execution) &&
        serialize(plan) === serialize(m.plan),
      '预演后禅道数据或判定发生变化，需重新预演。'
    );
    const syncId = randomUUID(),
      target = destination(out(outputName(m.execution, '已同步')), 'xml');
    const completed = new Map(),
      created = [],
      links = [],
      sent = [],
      extra = new Map(),
      results = [],
      failures = [];
    buildResult(ctx, syncId);
    const fingerprint = () => {
      const s = fs.statSync(m.file);
      return [s.size, s.ino, s.mtimeMs, s.ctimeMs].join('|');
    };
    const original = fingerprint();
    const checkInput = (full = false) => {
      guard(
        fingerprint() === original && (!full || sha(read(m.file, 'xml')) === m.fileSha),
        '预演后文件发生变化，已暂停。'
      );
      assertAllowed(config(), m.execution.project, '写入');
    };
    checkInput(true);
    exclusive(journal(m.id), serializeLine({ at: new Date().toISOString(), phase: 'started', id: m.id }));
    let attempted = 0;
    try {
      for (const c of plan.changes.filter(hasPush)) {
        attempted++;
        const after = await applyItem(c, m, results, checkInput);
        completed.set(c.id, after);
        if (c.action || 'consumed' in c.push || 'left' in c.push) {
          // 完成度由服务端根据实际工时计算。对动作带来的派生变化，再同步到结果副本。
          const values = remote(after),
            feedback = {};
          for (const k of ['progress', 'assignedTo', 'left', 'consumed']) {
            if (
              !equal(k, c.file[k], values[k]) &&
              !plan.issues.some((i) => i.id === c.id && i.field === k) &&
              (k === 'progress' || !equal(k, remote(c.before)[k], values[k]))
            )
              feedback[k] = values[k];
          }
          if (count(feedback)) extra.set(c.id, feedback);
        }
      }
      for (const { uid, body } of plan.creates) {
        attempted++;
        checkInput();
        const key = pendingPath(ctx.state, uid);
        guard(
          !fs.existsSync(key),
          'UID ' + uid + ' 已提交过创建请求，请先确认任务已存在并关联，不要再次新建。'
        );
        exclusive(key, serialize({ uid, plan: m.id }));
        event(m.id, { phase: 'creating', uid });
        let id;
        try {
          ({ id } = await createTask(body));
        } catch (e) {
          if (e.rejected || (!e.uncertain && e.http >= 400 && e.http < 500))
            fs.renameSync(key, key + '.rejected-' + m.id);
          throw e;
        }
        sent.push({ uid, id });
        event(m.id, { phase: 'created', uid, id });
        guard(
          !m.plan.additions.some((t) => t.id === id) &&
            !ctx.state.tasks[id] &&
            !created.some((t) => t.id === id),
          '禅道返回了已有 ID，请核对创建结果。'
        );
        let after;
        try {
          after = await task(id, m.execution.id);
        } catch (e) {
          throw Object.assign(new Error('已收到任务 #' + id + '，读回失败。' + e.message), {
            uncertain: true,
          });
        }
        const { executionID, type, ...goals } = body;
        verifyFields(id, after, goals, results);
        guard(
          after.status === 'wait' && Number(after.consumed) === 0 && equal('left', after.left, body.estimate),
          '新任务的状态或工时与预期不一致，请核对后再关联。'
        );
        links.push({ uid, id, name: after.name });
        created.push(after);
        event(m.id, { phase: 'verified', uid, id });
      }
      checkInput(true);
      const result = buildResult(
        ctx,
        syncId,
        links.map((link, i) => ({ ...link, after: created[i] })),
        extra
      );
      saveState(nextBaseline(ctx, result, target, syncId, completed, created), result.xml);
      event(m.id, { phase: 'committed', syncId });
      for (const { uid } of [...links, ...plan.links]) {
        const key = pendingPath(ctx.state, uid);
        if (fs.existsSync(key)) {
          try {
            fs.renameSync(key, key + '.verified-' + m.id);
          } catch {
            /* 新批次已含绑定，不再判为待关联。 */
          }
        }
      }
    } catch (e) {
      // 不重试状态动作或创建。上次原始基线可重新比对已成功写入的数据。
      failures.push({ message: e.message, uncertain: Boolean(e.uncertain) });
      event(m.id, { phase: 'interrupted', uncertain: Boolean(e.uncertain) });
      return {
        results,
        failures,
        links: sent,
        attempted,
        journal: journal(m.id),
        source: m.file,
        issues: plan.issues,
      };
    }
    return {
      file: target,
      results,
      failures,
      links,
      attempted,
      journal: journal(m.id),
      source: m.file,
      issues: plan.issues,
      imported: plan.additions.length,
      pulled: plan.changes.filter((c) => count(c.pull)).length,
      written: completed.size,
      created: created.length,
    };
  });
}
function serializeLine(value) {
  return JSON.stringify(value) + '\n';
}
