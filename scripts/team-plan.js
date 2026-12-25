/** 仅核对本次新增/改派所需人员。读取目录与加入团队是两件不同的事。 */
import { check, validId } from './transaction-store.js';
const unique = (a) => [...new Set(a)].sort();
export async function previewTeam(ctx, plan) {
  const site = ctx.team;
  if (!site || typeof site.listProjectMembers !== 'function') return;
  const needed = new Map(),
    directory = new Map(ctx.users.map((u) => [u.account, u.realname || u.account]));
  const add = (eid, account) => {
    if (!account) return;
    check(validId(eid) && directory.has(account), '任务指派缺少有效的执行或成员。');
    if (!needed.has(String(eid))) needed.set(String(eid), []);
    needed.get(String(eid)).push(account);
  };
  for (const action of plan.creates) add(action.body.executionID, action.body.assignedTo);
  const assignments = new Map();
  for (const i of plan.items)
    if (i.kind === 'push' && i.field === 'owner') assignments.set(i.id, i.execution);
  for (const action of plan.pushes)
    if (action.body.assignedTo)
      add(assignments.get(action.id), action.body.assignedTo);
  if (!needed.size) return;
  const ids = unique([...needed.values()].flat());
  const members = ids.map((account) => ({ account, realname: directory.get(account) }));
  const before = await site.listProjectMembers(ctx.projectId);
  check(Array.isArray(before), '未取得项目成员，无法验证新指派。');
  const present = new Set(before);
  const addProject = ids.filter((u) => !present.has(u));
  const byExecution = [];
  for (const [execution, users] of needed) {
    const existing = await site.listExecutionMembers(execution);
    check(Array.isArray(existing), '未取得执行成员，无法验证新指派。');
    const listed = new Set(existing);
    const missing = unique(users).filter((u) => !listed.has(u));
    if (missing.length) byExecution.push({ execution, accounts: missing });
  }
  const added = unique([...addProject, ...byExecution.flatMap((e) => e.accounts)]);
  plan.staffing = { members, directoryCount: directory.size, added, addProject, byExecution };
  if (added.length)
    plan.items.unshift({
      kind: 'record',
      field: 'members',
      name: '补充项目和执行成员',
      reason:
        '按本次任务指派补充 ' +
        added.length +
        ' 人，包括' +
        added
          .slice(0, 5)
          .map((a) => directory.get(a) + ' (' + a + ')')
          .join('、') +
        (added.length > 5 ? ' 等。' : '。') +
        '既有成员不移除。',
    });
}
export async function applyTeam(ctx, staffing) {
  const site = ctx.team;
  const verify = (rows, expected) => {
    const actual = new Set(Array.isArray(rows) ? rows : []);
    check(
      Array.isArray(rows) && expected.every((a) => actual.has(a)),
      '加入成员后未能核实完整名单，已停止下发，请核对项目和执行权限。'
    );
  };
  if (staffing.addProject.length) {
    await ctx.check?.('remote');
    await site.ensureProjectMembers(ctx.projectId, staffing.addProject);
    verify(await site.listProjectMembers(ctx.projectId), staffing.addProject);
  }
  for (const { execution, accounts } of staffing.byExecution) {
    await ctx.check?.('remote');
    await site.ensureExecutionMembers(execution, accounts);
    verify(await site.listExecutionMembers(execution), accounts);
  }
}
