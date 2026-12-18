/** 演示会话与真实站点、Project 文件和凭据完全隔离。复用同一套规则、事务和界面。 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { atomic, serialize } from './storage.js';

const blank = {
  id: '',
  key: '',
  stamp: '',
  owner: '',
  type: '',
  name: '',
  start: '',
  finish: '',
  estimate: 0,
  summary: false,
  milestone: false,
  status: '',
  assignee: '',
  consumed: 0,
  left: 0,
  progress: 0,
  realStarted: '',
  finishedDate: '',
  notes: '',
  actual: 0,
  percent: 0,
};
const date = (d) => '2027-01-' + String(d).padStart(2, '0');
function row(uid, parentUid, name, type, owner, from, to, estimate, notes = '') {
  return {
    ...blank,
    uid,
    parentUid,
    level: parentUid ? 2 : 1,
    name,
    type,
    owner,
    start: date(from),
    finish: date(to),
    estimate,
    notes,
    summary: !parentUid,
    milestone: type === '里程碑',
  };
}
function sample() {
  return [
    row(1, 0, '一期 · 服务入口', '', '', 4, 15, 0),
    row(2, 1, '统一登录与身份认证', '开发', 'lin', 4, 7, 16, '交付登录页、认证接口及联调记录'),
    row(3, 1, '首页与导航设计', '设计', 'xu', 5, 8, 8),
    row(4, 1, '工单查询接口', '开发', 'chen', 6, 11, 12),
    row(5, 1, '服务目录管理', '开发', 'lin', 8, 12, 14),
    row(6, 1, '用户权限回归测试', '测试', 'xu', 12, 14, 8),
    row(7, 1, '一期验收', '里程碑', '', 15, 15, 0),
    row(8, 0, '二期 · 数据看板', '', '', 18, 29, 0),
    row(9, 8, '运营指标口径梳理', '研究', 'chen', 18, 19, 8),
    row(10, 8, '数据概览与趋势图', '设计', 'xu', 19, 21, 10),
    row(11, 8, '服务评价数据接入', '开发', 'lin', 20, 25, 20),
    row(12, 8, '数据一致性验证', '测试', 'chen', 25, 27, 12),
    row(13, 8, '项目复盘会', '管理', '', 28, 28, 0),
    row(14, 8, '二期交付', '里程碑', '', 29, 29, 0),
  ].map((r) => ({
    ...r,
    predecessors: { 5: [2], 6: [4], 7: [6], 10: [9], 11: [9], 12: [11], 13: [12], 14: [13] }[r.uid] || [],
  }));
}

export function showcase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexu-demo-'));
  const file = path.join(dir, '星港服务平台 · 总计划.mpp');
  const save = (rows) => atomic(file, serialize({ rows }));
  save(sample());
  const project = { id: '7', name: '星港服务平台', status: 'doing', begin: date(4), end: date(29) };
  const executions = [
    { id: '21', project: '7', name: '一期 · 服务入口', begin: date(4), end: date(15), status: 'doing' },
    { id: '22', project: '7', name: '二期 · 数据看板', begin: date(18), end: date(29), status: 'wait' },
  ];
  const users = [
    { account: 'lin', realname: '林远' },
    { account: 'chen', realname: '陈意' },
    { account: 'xu', realname: '许嘉' },
  ];
  const tasks = [];
  let sequence = 100,
    phase = 0;
  const copy = (x) => structuredClone(x);
  const byId = (id) => tasks.find((t) => t.id === String(id));
  function create(b, parent = '0') {
    const id = String(++sequence);
    tasks.push({
      id,
      parent,
      execution: String(b.executionID),
      name: b.name,
      type: b.type,
      status: 'wait',
      pri: '3',
      isParent: '0',
      estimate: String(b.estimate),
      left: String(b.estimate),
      consumed: '0',
      progress: '0',
      assignedTo: b.assignedTo || '',
      finishedBy: '',
      estStarted: b.estStarted || '',
      deadline: b.deadline || '',
      realStarted: '',
      finishedDate: '',
      lastEditedDate: '',
    });
    return { id };
  }
  const api = {
    async listTasks(e) {
      return copy(tasks.filter((t) => t.execution === String(e)));
    },
    async getTask(id) {
      const found = byId(id);
      if (!found) throw new Error('演示任务不存在');
      return copy(found);
    },
    async createTask(body) {
      return create(body);
    },
    async putTask(id, body) {
      const t = byId(id);
      if (!t) throw new Error('未找到演示任务');
      Object.assign(t, body);
      return { ok: true, http: 200, body: { status: 'success' } };
    },
  };
  const office = {
    async readPlan(p) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    },
    async writePlan(source, target, { updates = [], additions = [] }) {
      const { rows } = await office.readPlan(source);
      for (const { uid, fields } of updates) {
        const t = rows.find((r) => r.uid === uid);
        if (!t) throw new Error('模拟计划缺少目标行');
        Object.assign(t, fields);
      }
      for (const item of additions) {
        const index = rows.findIndex((t) => String(t.id) === String(item.parentId));
        if (index === -1) throw new Error('演示计划缺少父行');
        const parent = rows[index];
        parent.summary = true;
        let next = index + 1;
        while (rows[next]?.level > parent.level) next++;
        const { parentId, ...data } = item;
        rows.splice(next, 0, {
          ...blank,
          ...data,
          uid: Math.max(...rows.map((t) => t.uid)) + 1,
          parentUid: parent.uid,
          level: parent.level + 1,
        });
      }
      fs.writeFileSync(target, serialize({ rows }), { flag: 'wx' });
      return office.readPlan(target);
    },
  };
  return {
    dir,
    file,
    project,
    executions,
    users,
    api,
    office,
    site: 'demo://hexu',
    owner: '演示用户',
    get phase() {
      return phase;
    },
    async advance() {
      const { rows } = await office.readPlan(file);
      const get = (uid) => rows.find((r) => r.uid === uid);
      const task = (uid) => byId(get(uid).id);
      if (!task(2)) throw new Error('请先完成首次发布。');
      if (phase === 0) {
        const parent = task(2);
        Object.assign(parent, { parent: '-1', isParent: '1' });
        for (const [name, assignedTo, estimate, from, to] of [
          ['登录页面', 'xu', 4, 4, 4],
          ['认证接口', 'lin', 8, 5, 6],
          ['登录联调', 'chen', 4, 7, 7],
        ])
          create(
            {
              name,
              assignedTo,
              estimate,
              estStarted: date(from),
              deadline: date(to),
              executionID: 21,
              type: 'devel',
            },
            parent.id
          );
        // 练习中用三条明细展示工时分母，父项 8 小时不再与明细相加。
        Object.assign(parent, {
          status: 'doing',
          consumed: '8',
          left: '8',
          progress: '50',
          realStarted: date(4) + ' 08:00:00',
        });
        Object.assign(byId('110'), {
          status: 'done',
          assignedTo: 'lin',
          finishedBy: 'xu',
          consumed: '4',
          left: '0',
          progress: '100',
          realStarted: date(4) + ' 08:00:00',
          finishedDate: date(4) + ' 12:00:00',
        });
        Object.assign(byId('111'), {
          status: 'doing',
          consumed: '4',
          left: '4',
          progress: '50',
          realStarted: date(5) + ' 08:00:00',
        });
        Object.assign(task(3), {
          status: 'doing',
          consumed: '3',
          left: '5',
          progress: '38',
          realStarted: date(5) + ' 09:00:00',
        });
        get(4).finish = date(12);
        task(4).deadline = date(13);
        get(5).name = '服务目录与分组管理';
      } else if (phase === 1) {
        if (!rows.some((r) => r.parentUid === 2) || get(4).finish !== task(4).deadline)
          throw new Error('请先处理上一轮冲突并同步。');
        rows.splice(
          rows.findIndex((t) => t.uid === 14),
          0,
          row(25, 8, '修复统计接口超时', '开发', 'lin', 28, 28, 2, '紧急处置后补录')
        );
        Object.assign(get(25), { actual: 2, percent: 100 });
        Object.assign(task(3), {
          status: 'closed',
          consumed: '8',
          left: '0',
          progress: '100',
          finishedDate: date(8) + ' 16:00:00',
          assignedTo: 'closed',
          finishedBy: 'xu',
          closedBy: 'lin',
          closedReason: 'done',
        });
      } else if (phase === 2) {
        if (!task(25)) throw new Error('请先同步补录任务。');
        Object.assign(task(25), {
          status: 'done',
          consumed: '2',
          left: '0',
          progress: '100',
          realStarted: date(28) + ' 10:00:00',
          finishedDate: date(28) + ' 12:00:00',
          assignedTo: 'chen',
          finishedBy: 'lin',
        });
      } else if (phase === 3) {
        if (get(25)?.status !== '已完成') throw new Error('请先同步紧急任务的工时。');
        // 首次发布后经理没有同步。陈意将工作改派给许嘉，许嘉完成，林远关闭。
        Object.assign(task(9), {
          status: 'closed',
          assignedTo: 'closed',
          finishedBy: 'xu',
          closedBy: 'lin',
          closedReason: 'done',
          consumed: '8',
          left: '0',
          progress: '100',
          realStarted: date(18) + ' 08:00:00',
          finishedDate: date(18) + ' 17:00:00',
        });
        task(5).assignedTo = 'chen';
        get(6).owner = 'lin';
        task(6).assignedTo = 'chen';
      } else throw new Error('已到最后一轮，可重新开始演示。');
      save(rows);
      phase++;
    },
  };
}
