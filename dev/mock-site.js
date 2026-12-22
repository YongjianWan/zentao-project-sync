/** 本机模拟站点。只接受合成数据，所有请求均驻留在内存，调用方负责关闭。 */
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

export function managerProfile(account, denied = []) {
  const rights = {};
  for (const module of ['project', 'execution', 'task'])
    rights[module] = denied.includes(module) ? { browse: true } : { create: true };
  return { profile: { account, admin: false }, rights: { admin: false, rights } };
}

export async function mockSite() {
  const token = randomUUID(),
    password = randomUUID();
  const exec = {
    id: 21,
    project: 7,
    name: '十二月交付',
    begin: '2026-12-01',
    end: '2026-12-31',
    status: 'doing',
  };
  const projects = [
    { id: 7, name: '订单中心改造', status: 'doing', begin: '2026-09-01', end: '长期' },
    { id: 8, name: '数据服务', status: 'doing', begin: '2026-01-01', end: '2026-12-31' },
    { id: 9, name: '归档项目', status: 'closed', begin: '2025-03-01', end: '2025-07-01' },
    { id: 10, name: '企业经营分析平台 · 财务指标与报表口径验证（集团试运行）', status: 'wait' },
  ];
  const a = {
    id: 101,
    name: '核对导入清单',
    execution: 21,
    assignedTo: 'dev1',
    estStarted: '2026-12-07',
    deadline: '2026-12-09',
    estimate: 8,
    left: 8,
    consumed: 0,
    status: 'wait',
    pri: 3,
    realStarted: '',
  };
  const rows = [
    a,
    { ...a, id: 102, name: '补充发票校验规则', assignedTo: 'dev2' },
    { ...a, id: 103, name: '客服培训', assignedTo: '' },
  ];
  const site = { password, token, exec, projects, rows, writes: [], requests: [], access: true };
  const server = http.createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    const body = JSON.parse(Buffer.concat(data).toString() || '{}');
    const u = new URL(req.url, 'http://127.0.0.1');
    const send = (v, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(v));
    };
    const route = u.pathname.replace('/zentao/api.php/v2', '');
    site.requests.push(route);
    if (route === '/zentao/api.php/v1/tokens') {
      if (site.loginDelay) await site.loginDelay;
      if (!['demo', 'second'].includes(body.account) || body.password !== password)
        return send({ error: 'Rejected (sensitive) ' + body.password }, 400);
      site.user = body.account;
      site.access = true;
      return send({ token });
    }
    if (req.headers.token !== token || !site.access) return send({ error: 'Expired' }, 401);
    if (route === '/zentao/api.php/v1/user') {
      if (u.searchParams.get('fields') !== 'rights') return send({ profile: { account: site.user || 'demo' } });
      site.permissionChecks = (site.permissionChecks || 0) + 1;
      if (req.method !== 'GET') return send({}, 405);
      return send(site.permissionData ?? managerProfile(site.user || 'demo', site.denied), site.permissionStatus);
    }
    if (req.method === 'GET') {
      if (route === '/projects') return site.deny ? send({}, 403) : send({ projects: site.projects });
      if (route === '/executions') {
        const p = u.searchParams.get('project');
        if (p === '7' && site.slowRequest) await site.slowRequest;
        if (site.execError) return send({}, 503);
        const all = [
          exec,
          { ...exec, id: 22, name: '十一月验收', begin: '2026-11-01', end: '2026-11-30', status: 'closed' },
          { ...exec, id: 31, project: 8, name: '数据校验' },
        ];
        return send({ executions: all });
      }
      if (route === '/executions/21') return send({ execution: exec });
      if (route === '/executions/31')
        return send({ execution: { ...exec, id: 31, project: 8, name: '数据校验' } });
      if (route === '/executions/21/tasks') return send({ tasks: site.rows });
      if (route === '/executions/31/tasks') return send({ tasks: [] });
      if (route === '/users') return send({ users: [{ account: 'dev1' }, { account: 'dev2' }] });
      if (route.startsWith('/tasks/'))
        return send({ task: site.rows.find((t) => t.id === Number(route.split('/')[2])) });
      return send({}, 404);
    }
    site.writes.push({ route, body });
    if (site.reject) return send({ status: 'fail', error: { assignedTo: 'sensitive' } });
    if (route === '/tasks') {
      const id = site.rows.length + 200;
      site.rows.push({ ...a, ...body, id, left: body.estimate });
      if (site.disconnect) return req.socket.destroy();
      return send({ status: 'success', id });
    }
    const [, , id, action] = route.split('/');
    const task = site.rows.find((t) => t.id === Number(id));
    if (!task) return send({}, 404);
    Object.assign(task, body);
    if (action === 'finish') Object.assign(task, { status: 'done', left: 0 });
    if (action === 'activate' || action === 'start') task.status = 'doing';
    if (site.afterWrite) site.afterWrite(task);
    return send({ status: 'success' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  site.server = 'http://127.0.0.1:' + server.address().port + '/zentao';
  site.close = () => {
    server.close();
    server.closeAllConnections?.();
  };
  return site;
}
