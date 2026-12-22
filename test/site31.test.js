// 仅使用模拟会话与 HTTP 响应，不访问真实站点、账户、Project 或本机凭据文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as site from '../scripts/site-provision.js';
import { createTask, resetAuthCache, useSession } from '../scripts/zentao-rest.js';

const auth = { server: 'https://local.invalid/sub', account: 'pm', token: 'synthetic-only' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const ok = (body) => json({ status: 'success', ...body });
const user = (account, extra = {}) => ({
  type: 'inside',
  account,
  realname: '同名同事',
  deleted: 0,
  ...extra,
});
const page = (pageID, recTotal, recPerPage) => ({
  pageID,
  recTotal,
  recPerPage,
  pageTotal: Math.ceil(recTotal / recPerPage),
});
function mock(t, handler) {
  const config = process.env.ZENTAO_SYNC_AUTH;
  process.env.ZENTAO_SYNC_AUTH = 'file';
  useSession(auth);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    const entry = {
      path: u.pathname.slice('/sub/api.php/v2'.length),
      params: u.searchParams,
      method: options.method,
      body: options.body ? JSON.parse(options.body) : undefined,
    };
    calls.push(entry);
    assert.ok(url.startsWith(auth.server + '/api.php/v2/'));
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal);
    return handler(entry, calls);
  });
  t.after(() => {
    resetAuthCache();
    if (config === undefined) delete process.env.ZENTAO_SYNC_AUTH;
    else process.env.ZENTAO_SYNC_AUTH = config;
  });
  return { calls, writes: () => calls.filter((c) => c.method !== 'GET') };
}

test('内部目录按页读取，重名保留；排除离职、删除、禁用、外部人员并剔除联系方式', async (t) => {
  const rows = [
    user('a', { dept: 2, role: 'qa', email: 'private', mobile: 'private' }),
    user('b'),
    user('c', { type: 'outside' }),
    user('d', { deleted: '1' }),
    user('e', { status: 'resigned' }),
    user('f', { disabled: true }),
    user('g', { locked: '2027-01-01' }),
    user('h', { leaveDate: '2026-01-03' }),
  ];
  const { calls } = mock(t, ({ path, params }) => {
    assert.equal(path, '/users');
    assert.equal(params.get('browseType'), 'inside');
    const n = Number(params.get('pageID'));
    return ok({ users: rows.slice((n - 1) * 3, n * 3), pager: page(n, rows.length, 3) });
  });
  assert.deepEqual(await site.listInternalUsers(), [
    { account: 'a', realname: '同名同事', dept: '2', role: 'qa' },
    { account: 'b', realname: '同名同事' },
  ]);
  assert.equal(calls.length, 3);
});
test('人员分页重复、条数变化、页号错误、切换账号时停止', async (t) => {
  let mode;
  mock(t, ({ params }) => {
    const n = Number(params.get('pageID'));
    if (mode === 'switch') useSession({ ...auth, account: 'other' });
    return ok({
      users: [user(n === 1 || mode === 'duplicate' ? 'a' : 'b')],
      pager: page(mode === 'page' ? 1 : n, mode === 'total' && n === 2 ? 3 : 2, 1),
    });
  });
  for (mode of ['duplicate', 'total', 'page', 'switch']) {
    await assert.rejects(site.listInternalUsers(), /重复|分页|页码|身份/);
  }
});
test('项目集按顶层分页，滤掉下级项目。产品剔除影子产品、删除项并核对项目集', async (t) => {
  const { calls } = mock(t, ({ path, params }) => {
    if (path === '/products')
      return ok({
        products: [
          { id: 9, name: '正常', program: 2 },
          { id: 10, name: '影子', shadow: '1', program: 2 },
          { id: 11, name: '已删', deleted: 1, program: 2 },
          { id: 12, name: '另一个', program: 3 },
        ],
      });
    const n = Number(params.get('pageID'));
    return ok({
      pager: page(n, 2, 1),
      programs:
        n === 1
          ? [
              { id: 2, type: 'program', name: 'A' },
              { id: 5, parent: 2, type: 'project', name: '项目' },
              { id: 6, parent: 2, type: 'program', name: 'A1' },
            ]
          : [{ id: 3, type: 'program', name: 'B' }],
    });
  });
  assert.deepEqual(await site.listPrograms(), [
    { id: '2', name: 'A' },
    { id: '6', name: 'A1' },
    { id: '3', name: 'B' },
  ]);
  assert.deepEqual(await site.listProducts(2), [{ id: '9', name: '正常' }]);
  assert.equal((await site.listProducts()).length, 2);
  await assert.rejects(site.listProducts('../'), /正整数/);
  assert.equal(calls.length, 4);
});

test('创建权限预检只读，区分角色明确拒绝和没有指定对象', async t=>{
  const {writes,calls}=mock(t, ({path})=>{
    if(path==='/executions/create')return json({status:'fail',message:'Execution does not exist.'});
    if(path==='/tasks/create')return json({status:'error',message:'Not allowed'},403);
    return ok({});
  });
  assert.deepEqual(await site.checkCreatePermissions(['project','execution','task']),['创建任务']);
  assert.equal(writes().length,0);
  assert.equal(calls.length,3);
});
test('预检会话过期不能误作对象未创建', async t=>{
  const {writes}=mock(t,()=>json({status:'error'},401));
  await assert.rejects(site.checkCreatePermissions(['project']),(e)=>e.http===401);
  assert.equal(writes().length,0);
});
const project = { name: '新项目', model: 'scrum', begin: '2026-12-19', end: '2026-12-20', PM: 'pm' };
const stored = { ...project, id: 50, parent: 0, acl: 'private', status: 'wait', multiple: 1, hasProduct: 0 };
test('不传工作日时不擅自设置。无产品时显式传空列表，关联项目集与产品时逐项核实', async (t) => {
  let row;
  const { writes } = mock(t, ({ method, path, body, params }) => {
    if (method === 'POST') {
      row = { ...stored, ...body, multiple: 1 };
      return ok({ project: { id: 50 } });
    }
    if (path === '/projects') return ok({ projects: [] });
    if (path === '/projects/50/team') return team('project', [member('pm')]);
    if (path === '/programs') return ok({ programs: [{ id: 1, type: 'program', name: '主项目集' }] });
    if (path === '/products') return ok({ products: [{ id: 5, program: 1, name: '产品' }] });
    if (path === '/projects/50/manageProducts') {
      assert.equal(params.get('projectID'), '50');
      return ok({ project: row, linkedProducts: { 5: { id: 5 } } });
    }
    return ok({ project: row });
  });
  assert.deepEqual(await site.createProject(project), { id: '50' });
  assert.deepEqual(writes()[0].body, {
    ...project,
    desc: '由合序根据 Project 主计划创建项目「新项目」。计划日期为 2026-12-19 至 2026-12-20。',
    acl: 'private',
    multiple: 'on',
    products: [],
    hasProduct: '0',
  });
  await site.createProject({ ...project, products: ['5'], parent: '1', days: 0 });
  assert.deepEqual(writes()[1].body, {
    ...project,
    desc: '由合序根据 Project 主计划创建项目「新项目」。计划日期为 2026-12-19 至 2026-12-20。',
    acl: 'private',
    multiple: 'on',
    products: [5],
    hasProduct: '1',
    parent: 1,
    days: 0,
  });
});
test('创建前阻断非法日期、冒用项目经理、权限字段、重复名称或登录变化', async (t) => {
  let change = false;
  const { writes } = mock(t, () => {
    if (change) useSession({ ...auth, account: 'someone' });
    return ok({ projects: change ? [] : [stored] });
  });
  for (const row of [
    { begin: '2026-02-29' },
    { PM: 'other' },
    { acl: 'open' },
    { days: 3 },
    { products: [0] },
    {},
  ]) {
    await assert.rejects(site.createProject({ ...project, ...row }), (e) => !!e.rejected && !e.uncertain);
  }
  change = true;
  await assert.rejects(site.createProject(project), /身份/);
  assert.equal(writes().length, 0);
});
test('创建响应区分明确拒绝和结果未知，断线、缺 ID、冲突 ID 不重发，不泄露响应原文', async (t) => {
  let answer;
  const { writes } = mock(t, ({ method }) => (method === 'POST' ? answer() : ok({ projects: [] })));
  const modes = [
    [false, () => json({ message: auth.token }, 403)],
    [false, () => json({ error: { products: auth.token } })],
    [
      true,
      () => {
        throw new Error(auth.token);
      },
    ],
    [true, () => json({ message: auth.token }, 503)],
    [true, () => ok({ id: 5, data: { id: 7 } })],
    [true, () => ok({})],
    [true, () => json({ status: 'fail', project: { id: 50 }, message: auth.token })],
    [true, () => new Response('<html>' + auth.token)],
  ];
  for (const [unknown, reply] of modes) {
    answer = reply;
    await assert.rejects(
      site.createProject(project),
      (e) => e.uncertain === unknown && !!e.rejected !== unknown && !e.message.includes(auth.token)
    );
  }
  assert.equal(writes().length, modes.length);
});
test('项目已收到编号但日期、经理、产品或权限核实失败时披露编号并保留未决', async (t) => {
  let response;
  const { writes } = mock(t, ({ path, method }) =>
    method === 'POST' ? ok({ id: 50 }) : path === '/projects' ? ok({ projects: [] }) : response
  );
  for (response of [
    ok({ project: { ...stored, end: '2026-12-22' } }),
    ok({ project: { ...stored, PM: 'someone' } }),
    ok({ project: { ...stored, hasProduct: 1 } }),
    json({ error: auth.token }, 403),
  ]) {
    await assert.rejects(site.createProject(project), (e) => !!e.uncertain && !e.rejected && e.id === '50');
  }
  assert.equal(writes().length, 4);
});
test('失败与对象编号同时返回时只提示待核实的唯一编号，明确缺少产品的错误不透传原文', async (t) => {
  let fail = { status: 'fail', project: { id: '33' }, message: auth.token };
  const { writes } = mock(t, ({ method }) => (method === 'POST' ? json(fail) : ok({ projects: [] })));
  await assert.rejects(
    site.createProject(project),
    (e) => e.uncertain && e.id === '33' && e.message.includes('#33')
  );
  fail = { ...fail, id: '34' };
  await assert.rejects(site.createProject(project), (e) => e.uncertain && !e.id);
  fail = { status: 'fail', message: '必须选择产品。' + auth.token };
  await assert.rejects(
    site.createProject(project),
    (e) => e.rejected && /产品/.test(e.message) && !e.message.includes(auth.token)
  );
  assert.equal(writes().length, 3);
});

function member(name, kind = 'project', props = {}) {
  return {
    account: name,
    root: kind === 'project' ? 50 : 51,
    type: kind,
    role: '部门职责',
    days: 1,
    hours: '6.5',
    limited: 'yes',
    ...props,
  };
}
function team(kind, rows, options = {}) {
  return ok({
    projectID: 50,
    ...(kind === 'execution' ? { executionID: 51 } : {}),
    recTotal: rows.length,
    teamMembers: rows,
    canBeChanged: true,
    ...options,
  });
}
test('执行只加入项目内选定的内部成员，不接受超期、错项目或读回团队不符', async (t) => {
  let readback = ['pm', 'xu'];
  const { writes } = mock(t, ({ path, method }) => {
    if (method === 'POST') return ok({ id: '51' });
    if (path === '/projects/50') return ok({ project: stored });
    if (path === '/projects/50/team') return team('project', [member('pm'), member('xu')]);
    if (path === '/users') return ok({ users: [user('pm'), user('xu'), user('chen')] });
    if (path === '/executions') return ok({ executions: [] });
    if (path === '/executions/51/team')
      return team(
        'execution',
        readback.map((a) => member(a, 'execution'))
      );
    return ok({ execution: { ...stored, id: 51, name: '执行一', project: 50, parent: 50 } });
  });
  const args = {
    project: '50',
    name: '执行一',
    begin: project.begin,
    end: project.end,
    PM: 'pm',
    teamMembers: ['xu'],
  };
  await assert.rejects(site.createExecution({ ...args, end: '2026-12-21' }), /日期/);
  await assert.rejects(site.createExecution({ ...args, teamMembers: ['chen'] }), /所属项目/);
  assert.equal(writes().length, 0);
  assert.deepEqual(await site.createExecution(args), { id: '51' });
  assert.deepEqual(writes()[0].body, {
    ...args,
    desc: '由合序根据 Project 主计划创建执行「执行一」。计划日期为 2026-12-19 至 2026-12-20。',
    project: 50,
    teamMembers: ['pm', 'xu'],
    lifetime: 'short',
    acl: 'private',
    products: [],
  });
  readback = ['pm', 'chen'];
  await assert.rejects(site.createExecution(args), (e) => e.id === '51' && e.uncertain);
});

test('按原项目编号只读复核，允许经理之外已有其他项目成员，拒绝同名不同编号、经理或归属', async (t) => {
  let change = {},
    members = ['pm', 'xu'],
    links = [5],
    linkProject = 50;
  const { calls, writes } = mock(t, ({ path }) => {
    if (path === '/projects/50')
      return ok({ project: { ...stored, days: 2, hasProduct: 1, parent: 8, ...change } });
    if (path === '/projects/50/team')
      return team(
        'project',
        members.map((a) => member(a))
      );
    if (path === '/projects/50/manageProducts')
      return ok({ project: { id: linkProject }, linkedProducts: links.map((id) => ({ id })) });
    assert.fail('不应通过名称查询或创建项目');
  });
  const input = { ...project, days: 2, parent: '8', products: [5] };
  const verify = () => site.verifyProvision('project', 50, input);
  assert.deepEqual(await verify(), { id: '50' });
  for (change of [
    { id: 53 },
    { PM: 'other' },
    { acl: 'open' },
    { name: '其他项目' },
    { begin: '2026-12-18' },
    { end: '2026-12-21' },
    { days: 1 },
    { model: 'waterfall' },
    { deleted: 1 },
    { status: 'closed' },
    { parent: 9 },
    { multiple: 0 },
    { hasProduct: 0 },
  ]) {
    await assert.rejects(verify(), (e) => e.id === '50' && !e.rejected && !e.uncertain);
  }
  change = {};
  links = [6];
  await assert.rejects(verify(), /关联产品/);
  links = [5];
  linkProject = 51;
  await assert.rejects(verify(), /项目编号/);
  linkProject = 50;
  members = ['xu'];
  await assert.rejects(verify(), /项目经理/);
  assert.ok(calls.every((call) => call.path.startsWith('/projects/50')));
  assert.equal(writes().length, 0);
});
test('执行复核默认名单完全相同，明确允许增员时仍须保留全部原成员、项目和产品', async (t) => {
  const args = {
    project: '50',
    name: '执行一',
    begin: project.begin,
    end: project.end,
    PM: 'pm',
    products: [5],
    teamMembers: ['xu'],
  };
  let change = {},
    members = ['xu', 'pm'],
    teamProject = 50,
    products = [{ id: 5 }];
  const { calls, writes } = mock(t, ({ path }) => {
    if (path === '/executions/51')
      return ok({
        execution: {
          ...args,
          project: 50,
          parent: 50,
          id: 51,
          acl: 'private',
          status: 'doing',
          ...change,
        },
      });
    if (path === '/executions/51/team')
      return team(
        'execution',
        members.map((a) => member(a, 'execution')),
        { projectID: teamProject, products }
      );
    assert.fail('不应通过名称查询或创建执行');
  });
  const verify = (options) => site.verifyProvision('execution', '51', args, options);
  assert.deepEqual(await verify(), { id: '51' });
  members.push('chen');
  await assert.rejects(verify(), /成员/);
  const more = { allowMoreMembers: true };
  assert.deepEqual(await verify(more), { id: '51' });
  for (members of [['pm', 'chen'], ['xu', 'chen'], []]) await assert.rejects(verify(more), /成员/);
  members = ['pm', 'xu'];
  for (change of [
    { id: 57 },
    { PM: 'other' },
    { project: 52 },
    { parent: 52 },
    { acl: 'open' },
    { hasProduct: 0 },
  ])
    await assert.rejects(verify(more), (e) => e.id === '51');
  change = {};
  teamProject = 52;
  await assert.rejects(verify(more), /所属项目/);
  teamProject = 50;
  for (products of [[], [{ id: 6 }], [{ id: 5 }, { id: 7 }], undefined])
    await assert.rejects(verify(more), /产品/);
  products = [{ id: 9 }];
  await assert.rejects(site.verifyProvision('execution', 51, { ...args, products: [] }), /产品/);
  assert.ok(calls.every((call) => call.path.startsWith('/executions/51')));
  assert.equal(writes().length, 0);
});
test('恢复核对复用原参数校验，拒绝越权和无效选项，读回失权或身份改变不得补发', async (t) => {
  let changed = false;
  const { calls, writes } = mock(t, () => {
    if (!changed) return json({ error: auth.token }, 403);
    useSession({ ...auth, account: 'other' });
    return ok({ project: stored });
  });
  await assert.rejects(site.verifyProvision('task', 50, project), /项目或执行/);
  await assert.rejects(site.verifyProvision('project', '../', project), /正整数/);
  await assert.rejects(site.verifyProvision('project', 50, { ...project, PM: 'other' }), /项目经理/);
  await assert.rejects(site.verifyProvision('project', 50, { ...project, acl: 'open' }), /创建字段/);
  await assert.rejects(site.verifyProvision('project', 50, project, { allowMoreMembers: 'yes' }), /选项/);
  assert.equal(calls.length, 0);
  await assert.rejects(
    site.verifyProvision('project', 50, project),
    (e) => e.http === 403 && e.id === '50' && !e.message.includes(auth.token)
  );
  changed = true;
  await assert.rejects(site.verifyProvision('project', 50, project), /身份/);
  assert.equal(calls.length, 2);
  assert.equal(writes().length, 0);
});

function teamMock(t, kind, mode, picker = {}) {
  let rows = [member('pm', kind)];
  let formReads = 0;
  return mock(t, ({ path, params, method, body }) => {
    if (path === '/users') return ok({ users: [user('pm'), user('xu'), user('off', { deleted: 1 }), ...(picker.account ? [user(picker.account)] : [])] });
    if (kind === 'execution' && path === '/projects/50/team')
      return team('project', mode === 'missing-old' ? [member('xu')] : [member('pm'), member(picker.account || 'xu')]);
    const id = kind === 'project' ? 50 : 51;
    if (method === 'POST') {
      if (mode === 'denied') return json({ error: auth.token }, 403);
      if (mode === 'connection') throw new Error(auth.token);
      if (mode === 'failure') return json({ status: 'fail' });
      rows = body.account.map((name, i) =>
        member(name, kind, Object.fromEntries(Object.keys(body).map((key) => [key, body[key][i]])))
      );
      if (mode === 'lost-member') rows.shift();
      if (mode === 'lost-limited') rows[0].limited = 'no';
      if (mode === 'partial-failure') return json({ status: 'fail' });
      return ok({});
    }
    assert.equal(params.get(kind + 'ID'), String(id));
    if (path.endsWith('/team')) {
      return team(kind, rows, {
        ...(mode === 'not-allowed' ? { canBeChanged: false } : {}),
        ...(mode === 'short' ? { recTotal: 3 } : {}),
        ...(mode === 'wrong' ? { [kind + 'ID']: '999' } : {}),
        ...(mode === 'changed' && formReads === 1
          ? { recTotal: 2, teamMembers: [...rows, member('new', kind)] }
          : {}),
      });
    }
    formReads++;
    const formRows = structuredClone(rows);
    if (mode === 'permission-change' && formReads > 1) formRows[0].limited = 'no';
    if (mode === 'hours-change' && formReads > 1) formRows[0].hours = '7.0';
    if (mode === 'login-change' && formReads > 1) useSession({ ...auth, account: 'new' });
    const empty = { account: '', days: 2, hours: '7.0', limited: 'no', role: '' };
    const target =
      kind === 'project'
        ? { id, multiple: mode === 'coupled' ? 0 : 1 }
        : {
            id,
            project: 50,
            parent: mode === 'nested' ? 49 : 50,
            PM: 'pm',
            PO: mode === 'principal' ? 'po' : '',
          };
    return ok({
      [kind]: target,
      currentMembers: kind === 'project' ? formRows : undefined,
      teamMembers: mode === 'no-defaults' ? formRows : [...formRows, empty],
      roles: { xu: '测试' },
      userItems: (picker.values || ['xu']).map(value => ({ value, disabled: mode === 'disabled' })),
    });
  });
}
test('团队选择框的数字账号只匹配唯一的十进制原文，提交保留文本身份', async t => {
  for (const kind of ['project', 'execution']) await t.test(kind, async t => {
    const {writes} = teamMock(t,kind,'',{account:'7193',values:[7193]});
    const result = kind === 'project' ? await site.ensureProjectMembers(50,['7193']) : await site.ensureExecutionMembers(51,['7193']);
    assert.deepEqual(result.added,['7193']);
    assert.deepEqual(writes()[0].body.account,['pm','7193']);
  });
  for (const [label,account,values,mode] of [
    ['前导零','07193',[7193]],['歧义','7193',[7193,'7193']],['禁用','7193',[7193],'disabled'],
    ['非安全整数','9007199254740992',[9007199254740992]],['非整数','1.2',[1.2]],
  ]) await t.test(label,async t=>{
    const {writes}=teamMock(t,'project',mode,{account,values});
    await assert.rejects(site.ensureProjectMembers(50,[account]),/不可选/);
    assert.equal(writes().length,0);
  });
});
for (const kind of ['project', 'execution']) {
  test(kind + ' 增补团队全量保存，保留原有受限设置、工时和角色；已存在人员零写入', async (t) => {
    const { writes } = teamMock(t, kind);
    const apply = (names) =>
      kind === 'project' ? site.ensureProjectMembers(50, names) : site.ensureExecutionMembers(51, names);
    assert.deepEqual(await apply(['xu', 'pm', 'xu']), {
      before: ['pm'],
      added: ['xu'],
      existing: ['pm'],
      after: ['pm', 'xu'],
    });
    assert.deepEqual(writes()[0].body, {
      account: ['pm', 'xu'],
      role: ['部门职责', '测试'],
      days: [1, 2],
      hours: ['6.5', '7.0'],
      limited: ['yes', 'no'],
    });
    await apply(['xu']);
    assert.equal(writes().length, 1);
  });
}
test('团队成员读取异常、越权、登录变化或并发修改成员属性时不提交', async (t) => {
  for (const mode of [
    'not-allowed',
    'short',
    'wrong',
    'changed',
    'permission-change',
    'hours-change',
    'no-defaults',
    'disabled',
    'login-change',
    'offboard',
    'coupled',
  ]) {
    await t.test(mode, async (t) => {
      const { writes } = teamMock(t, 'project', mode);
      await assert.rejects(
        site.ensureProjectMembers(50, [mode === 'offboard' ? 'off' : 'xu']),
        (e) => e.rejected && !e.uncertain
      );
      assert.equal(writes().length, 0);
    });
  }
});
test('执行团队不自动扩大到上级执行或项目，也不自动把未确认负责人加回', async (t) => {
  for (const mode of ['nested', 'principal', 'missing-old']) {
    await t.test(mode, async (t) => {
      const { writes } = teamMock(t, 'execution', mode);
      await assert.rejects(site.ensureExecutionMembers(51, ['xu']), (e) => e.rejected && !e.uncertain);
      assert.equal(writes().length, 0);
    });
  }
});
test('成员已提交但响应中断、旧成员缺失或受限设置改变时保留未决，明示 403 拒绝', async (t) => {
  for (const mode of ['lost-member', 'lost-limited', 'connection', 'denied', 'failure', 'partial-failure']) {
    await t.test(mode, async (t) => {
      const { writes } = teamMock(t, 'execution', mode);
      await assert.rejects(
        site.ensureExecutionMembers(51, ['xu']),
        (e) =>
          (['denied', 'failure'].includes(mode)
            ? e.rejected && !e.uncertain && e.http === (mode === 'denied' ? 403 : 400)
            : !!e.uncertain) && !e.message.includes(auth.token)
      );
      assert.equal(writes().length, 1);
    });
  }
});

const task = (id, attrs = {}) => ({
  id,
  name: '任务' + id,
  execution: 51,
  type: 'devel',
  status: 'wait',
  assignedTo: 'xu',
  estimate: '3',
  consumed: '0',
  left: '3',
  estStarted: project.begin,
  deadline: project.end,
  realStarted: '',
  pri: 2,
  parent: 0,
  isParent: 0,
  children: [],
  ...attrs,
});
const item = (name, props = {}) => ({
  name,
  executionID: 51,
  assignedTo: 'xu',
  type: 'devel',
  estimate: 3,
  estStarted: project.begin,
  deadline: project.end,
  ...props,
});
function childrenMock(t, mode) {
  const root = task(60);
  const children = new Map();
  let parentReads = 0;
  return mock(t, ({ path, method, body }) => {
    if (method === 'GET') {
      const id = Number(path.split('/').at(-1));
      if (id === root.id) {
        if (++parentReads === 4 && mode === 'moved-after-first') {
          root.children = [];
          root.isParent = 0;
        }
        return ok({ task: root });
      }
      return ok({ task: children.get(id) });
    }
    const id = children.size === 0 ? 88 : 71;
    if (mode === 'second-rejected' && id === 71) return json({ status: 'fail' }, 403);
    const child = task(id, { name: body.name, parent: mode === 'detached' ? 0 : body.parent });
    if (mode === 'other-name') child.name = '其他任务';
    if (mode === 'wrong-execution') child.execution = 52;
    if (mode === 'other-owner') child.assignedTo = 'someone';
    if (mode === 'switched') useSession({ ...auth, account: 'new' });
    children.set(id, child);
    if (mode !== 'missing-link') {
      root.isParent = 1;
      root.children.push(child);
    }
    if (mode === 'concurrent') root.children.push(task(78, { parent: root.id }));
    return ok({ id });
  });
}
test('按真实父编号逐条发送，响应顺序和 ID 大小无关，二次提交同名零写入', async (t) => {
  const { writes } = childrenMock(t);
  const tasks = [item('A'), item('B')];
  assert.deepEqual(await site.createChildTasks('60', tasks), [
    { id: '88', parent: '60', execution: '51' },
    { id: '71', parent: '60', execution: '51' },
  ]);
  await assert.rejects(site.createChildTasks('60', tasks), /同名/);
  assert.deepEqual(
    writes().map((x) => [x.path, x.body.parent]),
    [
      ['/tasks', 60],
      ['/tasks', 60],
    ]
  );
  assert.equal(tasks[0].parent, undefined);
});
test('全组先检查，同名、错误父号、跨执行、原有直接消耗、三级、状态和清单异常均阻断', async (t) => {
  let attrs;
  const { writes } = mock(t, () => ok({ task: task(60, attrs) }));
  for (const inputs of [
    [item('A'), item('a')],
    [item('A'), item('B', { parent: 3 })],
    [item('A'), item('B', { executionID: 52 })],
    [item('A'), item('B', { estimate: -1 })],
  ]) {
    await assert.rejects(site.createChildTasks(60, inputs), (e) => !!e.rejected);
  }
  for (attrs of [
    { consumed: 1 },
    { parent: 3 },
    { parent: undefined },
    { isParent: null },
    { status: 'closed' },
    { status: 'pause' },
    { mode: 'multi' },
    { isParent: 1 },
    { children: null },
    { isParent: 1, consumed: 3, children: [task(6, { parent: 60, consumed: 1 })] },
  ]) {
    await assert.rejects(createTask(item('A', { parent: 60 })), (e) => !!e.rejected && !e.uncertain);
  }
  assert.equal(writes().length, 0);
});
test('子任务读回未挂父、并发新增、名称、执行、指派或身份改变均保留已收编号且禁止补发', async (t) => {
  for (const mode of [
    'detached',
    'missing-link',
    'other-name',
    'wrong-execution',
    'other-owner',
    'switched',
    'concurrent',
  ]) {
    await t.test(mode, async (t) => {
      const { writes } = childrenMock(t, mode);
      await assert.rejects(
        site.createChildTasks(60, [item('A'), item('B')]),
        (e) => e.id === '88' && e.parent === '60' && e.uncertain && !e.rejected && e.created.length === 0
      );
      assert.equal(writes().length, 1);
    });
  }
});
test('第二个子项被拒绝时仅保留第一个已核验编号', async (t) => {
  const { writes } = childrenMock(t, 'second-rejected');
  await assert.rejects(site.createChildTasks(60, [item('A'), item('B'), item('C')]), (e) => {
    assert.deepEqual(e.created, [{ id: '88', parent: '60', execution: '51' }]);
    return e.http === 403 && e.rejected && !e.uncertain;
  });
  assert.equal(writes().length, 2);
});
test('同组已核对的第一条子任务被改挂时，在发出第二条前停止', async (t) => {
  const { writes } = childrenMock(t, 'moved-after-first');
  await assert.rejects(
    site.createChildTasks(60, [item('A'), item('B')]),
    (e) => e.rejected && e.created[0].id === '88' && /明细已变化/.test(e.message)
  );
  assert.equal(writes().length, 1);
});
test('新建普通任务时若登录变化，保留已收到的编号，不继续回读或重发', async (t) => {
  const { calls } = mock(t, () => {
    useSession({ ...auth, account: 'new' });
    return ok({ id: 47 });
  });
  await assert.rejects(createTask(item('甲')), (e) => !!e.uncertain && e.id === '47');
  assert.equal(calls.length, 1);
});
test('正式报工明细仅返回六个字段，不从累计数推算缺失日志', async (t) => {
  const log = {
    id: 3,
    account: 'xu',
    objectType: 'task',
    objectID: 60,
    date: '2026-12-19',
    consumed: '1.25',
    left: '1.75',
    work: '测试',
    other: 'ignored',
  };
  const data = { task: { id: 60, consumed: '1.25' }, efforts: { 3: log } };
  let response = ok(data);
  const { writes } = mock(t, ({ path, params }) => {
    assert.equal(path, '/tasks/60/recordWorkhour');
    assert.equal(params.get('taskID'), '60');
    return response;
  });
  assert.deepEqual(await site.listTaskEfforts('60'), [
    { id: '3', account: 'xu', date: '2026-12-19', consumed: 1.25, left: 1.75, work: '测试' },
  ]);
  for (const partial of [
    { task: { id: 63 } },
    { efforts: [] },
    { efforts: undefined },
    { pager: page(1, 2, 1) },
    { efforts: [log, log] },
    { efforts: [{ ...log, objectID: 61 }] },
    { efforts: [{ ...log, date: '2026-02-29' }] },
    { efforts: [{ ...log, left: null }] },
  ]) {
    response = ok({ ...data, ...partial });
    await assert.rejects(site.listTaskEfforts(60));
  }
  response = json({ error: auth.token }, 403);
  await assert.rejects(site.listTaskEfforts(60), (e) => e.http === 403 && !e.message.includes(auth.token));
  assert.equal(writes().length, 0);
});
