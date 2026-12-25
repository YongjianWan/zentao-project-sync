/** 数据全在本机的隔离试验。MPP 是测试用 JSON，禁止用此脚本表示真实 Project 或禅道联调。 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { siteKey, resourceDisplay } from '../scripts/plan-fields.js';
import { projectFolder, previewNew, commitNew } from '../scripts/project-start.js';
import * as tx from '../scripts/transaction.js';
const begin = '2027-08-18',
  end = '2027-08-20';
export function sampleRow(uid, props = {}) {
  return {
    uid,
    parentUid: 0,
    level: 1,
    name: '任务 ' + uid,
    owner: 'chen',
    type: '开发',
    start: begin,
    finish: end,
    estimate: 8,
    summary: false,
    milestone: false,
    id: '',
    key: '',
    stamp: '',
    status: '',
    assignee: '',
    realStarted: '',
    finishedDate: '',
    consumed: 0,
    left: 0,
    progress: 0,
    notes: '',
    vendor: '',
    vendorHours: 0,
    vendorProgress: null,
    planStart: '',
    planFinish: '',
    schema31: true,
    manual: false,
    resourceAccount: '',
    actual: 0,
    percent: 0,
    durationHours: 24,
    ...props,
  };
}
export const teamUsers = ['pm', 'chen', 'xu', 'lin', 'other'].map((account, i) => ({
  account,
  realname: ['项目经理', '张三', '李四', '王五', '张三'][i],
}));
export function fixture(t, init = [sampleRow(1)], options = {}) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'hexu31-'));
  if (t)
    t.after(() => {
      const actual = fs.realpathSync(root);
      assert.equal(path.dirname(actual), base);
      assert.match(path.basename(actual), /^hexu31-[a-z0-9]+$/i);
      fs.rmSync(actual, { recursive: true, maxRetries: 3 });
    });
  const file = path.join(root, '联合交付.mpp');
  const sig = options.sig ? Buffer.from('d0cf11e0a1b11ae1', 'hex') : Buffer.alloc(0);
  const data = {
    root,
    file,
    site: 'https://demo.invalid',
    owner: 'pm',
    tasks: [],
    projects: [],
    executions: [],
    projectTeam: {},
    executionTeam: {},
    writes: [],
    users: structuredClone(teamUsers),
  };
  const read = (f) => JSON.parse(fs.readFileSync(f).subarray(sig.length).toString('utf8'));
  const save = (f, v) => fs.writeFileSync(f, Buffer.concat([sig, Buffer.from(JSON.stringify(v))]));
  const makeDirectory = (d) =>
    d.users.map((u, i) => ({
      ...u,
      uid: i + 1,
      managed: true,
      name: resourceDisplay(u),
      siteKey: d.siteKey,
      maxUnits: 1,
    }));
  data.rows = () => read(file).rows;
  data.save = (rows) => save(file, { ...read(file), rows });
  data.modify = (fn) => {
    const rows = data.rows();
    fn(rows);
    data.save(rows);
  };
  data.office = {
    async readPlan(f) {
      return read(f);
    },
    async prepareTemplate(src, target, d) {
      const r = { schema31: true, rows: [], resources: makeDirectory(d) };
      save(target, r);
      return r;
    },
    async previewPlan(f, edits) {
      return render(f, edits);
    },
    async writePlan(f, target, edits) {
      const result = render(f, edits);
      save(target, result);
      return result;
    },
  };
  function render(f, { updates = [], additions = [], directory }) {
    const v = read(f);
    if (directory) {
      // Project 更新目录时保留原有 UID，目录排序不能改变历史分配的人员。
      const byAccount = new Map(v.resources.map((r) => [r.account, r]));
      let nextUid = Math.max(0, ...v.resources.map((r) => r.uid));
      for (const resource of makeDirectory(directory)) {
        const existing = byAccount.get(resource.account);
        if (existing) Object.assign(existing, { realname: resource.realname, name: resource.name });
        else v.resources.push({ ...resource, uid: ++nextUid });
      }
    }
    let lastAssignment = Math.max(
      0,
      ...v.rows.flatMap((r) => r.nativeResources?.map((a) => a.assignmentUid || 0) || [])
    );
    for (const { uid, fields } of updates) {
      const r = v.rows.find((r) => r.uid === uid);
      const { native, releaseSummary, ...assign } = fields;
      Object.assign(r, assign);
      if ('owner' in assign && 'ownerText' in r) r.ownerText = assign.owner;
      if (native && !native.splitConfirmed) {
        r.actual = native.consumed;
        r.remaining = native.left;
        r.work = r.actual + r.remaining;
        r.actualStart = native.realStarted;
        r.actualFinish = native.finishedDate;
        if (r.actualStart) r.start = r.actualStart.slice(0, 10);
        if (r.actualFinish) r.finish = r.actualFinish.slice(0, 10);
        r.percent = native.finishedDate ? 100 : Math.floor((100 * r.actual) / (r.work || 1));
        r.workPercent = r.percent;
      }
      if (native?.allocations) {
        assert.ok(directory && !assign.resourceAccount && !r.vendor, '分配必须同时核实内部人员目录');
        const old = r.nativeResources || [];
        r.nativeResources = native.allocations.map(({ account, actual, remaining }) => {
          assert.ok(directory.users.some((user) => user.account === account));
          const resource = v.resources.find((u) => u.account === account && u.managed);
          assert.ok(resource, '测试目录中没有已核实的报工人');
          const prev = old.find((a) => a.uid === resource.uid);
          return {
            baselineWork: 0, baselineStart: '', baselineFinish: '', units: 1,
            ...prev,
            uid: resource.uid,
            assignmentUid: prev?.assignmentUid || ++lastAssignment,
            actual, remaining, work: actual + remaining,
          };
        });
        r.nativeAssignments = r.nativeResources.length;
        const multiple = r.nativeAssignments > 1;
        r.resourceAccount = multiple ? '' : native.allocations[0].account;
        r.allocationSafe = multiple;
        r.nativeRisk = multiple ? '请先核对多资源，不能自动覆盖。' : '';
      } else if (r.resourceAccount && Array.isArray(r.nativeResources)) {
        r.nativeAssignments = 1;
        const prev = r.nativeResources[0];
        r.nativeResources = [{
          ...prev,
          uid: v.resources.find((u) => u.account === r.resourceAccount)?.uid,
          assignmentUid: prev?.assignmentUid || ++lastAssignment,
          actual: r.actual, remaining: r.remaining, work: r.work,
        }];
      }
      if (releaseSummary) r.nativeResources = [];
      if (r.nativeStart !== undefined) {
        if (!r.nativeStart?.startsWith(r.start)) r.nativeStart = r.start + ' 08:00:00';
        if (!r.nativeFinish?.startsWith(r.finish)) r.nativeFinish = r.finish + ' 17:00:00';
      }
    }
    for (const added of additions) {
      const index = v.rows.findIndex((r) => r.id === added.parentId),
        parent = v.rows[index];
      assert.ok(parent);
      parent.summary = true;
      let pos = index + 1;
      while (v.rows[pos]?.level > parent.level) pos++;
      const { parentId, native, ...child } = added;
      v.rows.splice(
        pos,
        0,
        sampleRow(Math.max(...v.rows.map((r) => r.uid)) + 1, {
          ...child,
          uid: Math.max(...v.rows.map((r) => r.uid)) + 1,
          parentUid: parent.uid,
          level: parent.level + 1,
        })
      );
    }
    if (data.compute) data.compute(v, updates);
    return v;
  }
  save(file, {
    schema31: true,
    rows: init,
    resources: makeDirectory({ users: data.users, siteKey: siteKey(data.site) }),
  });
  const record = (fn, body) => {
    data.writes.push({ fn, body: structuredClone(body) });
    data.fail?.(fn, body);
  };
  let next = 100;
  data.siteApi = {
    async listInternalUsers() {
      return structuredClone(data.users);
    },
    async verifyProvision(kind, id, request, options = {}) {
      const row = (kind === 'project' ? data.projects : data.executions).find(
        (i) => String(i.id) === String(id)
      );
      assert.ok(row);
      for (const key of ['begin', 'end', 'name', 'PM', 'project', 'model', 'products'])
        assert.deepEqual(row[key], request[key]);
      if (kind === 'execution') {
        for (const a of request.teamMembers) assert.ok(row.teamMembers.includes(a));
      }
      return { id };
    },
    async createProject(body) {
      record('project', body);
      const id = String(data.projects.length + 31);
      data.projects.push({ ...body, id, status: 'wait' });
      data.projectTeam[id] = [body.PM];
      data.interrupt?.('project');
      return { id };
    },
    async createExecution(body) {
      record('execution', body);
      const id = String(data.executions.length + 200);
      data.executions.push({ ...body, id, status: 'wait' });
      data.executionTeam[id] = [body.PM];
      data.interrupt?.('execution');
      return { id };
    },
    async listProjectMembers(id) {
      return [...data.projectTeam[id]];
    },
    async listExecutionMembers(id) {
      return [...data.executionTeam[id]];
    },
    async ensureProjectMembers(id, accounts) {
      record('projectMembers', { id, accounts });
      data.projectTeam[id].push(...accounts);
    },
    async ensureExecutionMembers(id, accounts) {
      record('executionMembers', { id, accounts });
      data.executionTeam[id].push(...accounts);
    },
  };
  const find = (id) => data.tasks.find((t) => t.id === String(id));
  function recompute(id) {
    if (!id) return;
    const p = find(id),
      children = data.tasks.filter((t) => String(t.parent) === id);
    p.isParent = '1';
    for (const k of ['estimate', 'left', 'consumed'])
      p[k] = String(children.reduce((a, t) => a + Number(t[k]), 0));
    p.deadline = [p.deadline, ...children.map((c) => c.deadline)].sort().at(-1);
  }
  data.api = {
    async listTasks(id) {
      return structuredClone(data.tasks.filter((t) => t.execution === String(id)));
    },
    async getTask(id) {
      return structuredClone(find(id));
    },
    async childrenOf(id) {
      return data.tasks
        .filter((t) => t.parent === id)
        .map(({ id, execution, parent }) => ({ id, execution, parent }));
    },
    async createTask(body) {
      record('task', body);
      const id = String(++next);
      const v = {
        ...body,
        id,
        parent: String(body.parent || '0'),
        isParent: '0',
        execution: String(body.executionID),
        estimate: String(body.estimate),
        left: String(body.estimate),
        realStarted: '',
        finishedDate: '',
        consumed: '0',
        progress: '0',
        pri: '3',
        status: 'wait',
      };
      data.tasks.push(v);
      recompute(body.parent);
      data.interrupt?.('task');
      return { id };
    },
    async putTask(id, body) {
      record('update', { id, ...body });
      Object.assign(find(id), body);
      if (body.estimate && find(id).status === 'wait') find(id).left = String(body.estimate);
      return { ok: true };
    },
  };
  data.listProjects = async () => structuredClone(data.projects);
  data.listExecutions = async (id) =>
    structuredClone(data.executions.filter((e) => String(e.project) === String(id)));
  data.ensure = () => {};
  data.preview = (options = {}) => previewNew(data, options);
  data.release = (p) => commitNew(data, p, p.draft.token);
  data.publish = async (options = {}) => {
    const p = await data.preview(options);
    assert.ok(p.draft.canApply, JSON.stringify(p.draft.issues));
    return data.release(p);
  };
  data.context = (choices = {}) => ({
    site: data.site,
    owner: data.owner,
    file,
    projectId: '31',
    dir: projectFolder(root, data.site, '31'),
    api: data.api,
    office: data.office,
    users: data.users,
    executions: data.executions,
    choices,
    protocol: 31,
    team: data.siteApi,
    today: '2027-08-21',
  });
  data.check = (choices = {}) => tx.prepare(data.context(choices));
  data.commit = (p, choices = {}) => tx.commit(data.context(choices), p.token);
  return data;
}
