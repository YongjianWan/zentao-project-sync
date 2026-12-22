/** 本机隔离站点。随机密码和令牌仅在内存中比较，不写入报告。 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { once } from 'node:events';
import { managerProfile } from './mock-site.js';
export async function localZen() {
  const tasks = [],
    calls = [],
    password = randomUUID(),
    tokens = new Map();
  const site = { tasks, calls, password, deny: false, offline: false, fault: null };
  const executions = [
    { id: 21, name: '一期 · 统一登录', project: 7, begin: '2027-01-04', end: '2027-01-15', status: 'doing' },
    { id: 22, name: '二期 · 服务工单', project: 7, begin: '2027-01-18', end: '2027-01-29', status: 'wait' },
  ];
  const projects = [
    { id: 7, name: '星港服务平台', status: 'doing', begin: '2027-01-04', end: '2027-01-29' },
    {
      id: 8,
      name: '零售终端与服务中心 · 跨部门服务流程改造和运营数据统一展示平台二期（联合验收）',
      status: 'doing',
    },
    { id: 9, name: '已归档项目', status: 'closed' },
  ];
  const defaults = {
    pri: 3,
    consumed: 0,
    finishedDate: '',
    realStarted: '',
    parent: 0,
    status: 'wait',
    lastEditedDate: '',
    isParent: 0,
  };
  let seq = 800;
  const create = (body) => {
    const id = ++seq;
    tasks.push({ ...defaults, ...body, id, left: body.estimate, execution: Number(body.executionID) });
    return id;
  };
  site.team = () => {
    const parent = tasks.find((t) => t.name === '开发登录与认证接口');
    if (!parent || parent.isParent) throw new Error('测试父任务状态不符。');
    parent.isParent = 1;
    parent.parent = -1;
    create({
      type: 'devel',
      name: '处理登录请求',
      assignedTo: 'chen',
      executionID: 21,
      estStarted: '2027-01-06',
      deadline: '2027-01-07',
      estimate: 10,
      parent: parent.id,
    });
    create({
      type: 'test',
      name: '验证身份令牌',
      assignedTo: 'lin',
      executionID: 21,
      estStarted: '2027-01-08',
      deadline: '2027-01-08',
      estimate: 6,
      parent: parent.id,
    });
    Object.assign(tasks[0], { status: 'doing', consumed: 3, left: 5, realStarted: '2027-01-04 09:00:00' });
    Object.assign(tasks[4], {
      status: 'closed',
      consumed: 8,
      left: 0,
      realStarted: '2027-01-18 09:00:00',
      finishedDate: '2027-01-19 16:30:00',
      assignedTo: 'closed',
      finishedBy: 'lin',
      closedBy: 'chen',
      closedReason: 'done',
    });
    tasks[2].name = '完善登录页的错误提示';
  };
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const url = new URL(req.url, 'http://127.0.0.1'),
      api = url.pathname.replace('/zentao/api.php/v2', '');
    const send = (json, s = 200) => {
      res.writeHead(s, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json));
    };
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    if (api === '/zentao/api.php/v1/tokens') {
      if (!['lin', 'manager'].includes(body.account) || body.password !== password)
        return send({ error: '拒绝' }, 400);
      const token = randomUUID();
      tokens.set(token, body.account);
      return send({ token });
    }
    if (!tokens.has(req.headers.token) || site.offline) return send({}, 401);
    if (api === '/zentao/api.php/v1/user') {
      const account = tokens.get(req.headers.token);
      return send(url.searchParams.get('fields') === 'rights'
        ? managerProfile(account, site.denied)
        : { profile: { account } });
    }
    if (site.deny) return send({}, 403);
    calls.push({ method: req.method, api });
    if (site.fault === 'delay') await new Promise((r) => setTimeout(r, 350));
    if (api === '/projects') return send({ projects: site.empty ? [] : projects });
    if (api === '/executions') return send({ executions });
    const team = /^\/(projects|executions)\/(\d+)\/team$/.exec(api);
    if (team) {
      const kind = team[1].slice(0, -1),
        root = team[2];
      return send({
        [kind + 'ID']: root,
        recTotal: 3,
        canBeChanged: true,
        teamMembers: ['lin', 'chen', 'xu'].map((account) => ({ type: kind, root, account })),
      });
    }
    if (api === '/users')
      return send({
        users: [
          { account: 'lin', realname: '林远', type: 'inside', deleted: '0' },
          { account: 'chen', realname: '陈意', type: 'inside', deleted: '0' },
          { account: 'xu', realname: '许嘉', type: 'inside', deleted: '0' },
        ],
      });
    const list = /^\/executions\/(\d+)\/tasks$/.exec(api);
    if (list && req.method === 'GET')
      return send({
        tasks: tasks.filter(
          (t) =>
            t.execution === Number(list[1]) &&
            (t.status !== 'closed' || url.searchParams.get('status') === 'all')
        ),
      });
    if (api === '/tasks' && req.method === 'POST') {
      const id = create(body);
      if (site.fault === 'disconnect') {
        site.fault = null;
        return req.socket.destroy();
      }
      return send({ status: 'success', id }, 201);
    }
    const id = Number(/^\/tasks\/(\d+)$/.exec(api)?.[1]);
    const item = tasks.find((t) => t.id === id);
    if (!item) return send({}, 404);
    if (req.method === 'PUT') {
      Object.assign(item, body);
      return send({ status: 'success' });
    }
    if (req.method === 'GET') return send({ task: item });
    return send({}, 405);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  site.server = 'http://127.0.0.1:' + server.address().port + '/zentao';
  site.close = () => {
    server.close();
    server.closeAllConnections();
  };
  return site;
}
