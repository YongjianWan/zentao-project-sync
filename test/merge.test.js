import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeMSPDI } from '../scripts/merge.js';
import { buildMSPDI, readMSPDI, SYNC_ID_FIELD } from '../scripts/mspdi.js';

const execution = { id: 7, project: 2, name: '合并验证', begin: '2026-12-01', end: '2026-12-31' };
function task(id, extra) {
  return { id, name: '任务' + id, estimate: 8, consumed: 2, left: 6, progress: 25,
    assignedTo: 'dev1', estStarted: '2026-12-07', deadline: '2026-12-09', ...extra };
}
function exportXml(tasks = [task(11)]) {
  return buildMSPDI({ execution, tasks, syncId: 'before' }).xml;
}
function merge(input, params) {
  return mergeMSPDI(input, { syncId: 'after', execution, ...params });
}
function check(xml) {
  const result = readMSPDI(xml);
  assert.deepEqual(result.validation.errors, []);
  assert.equal(result.syncId, 'after');
  for (const row of result.tasks.filter(t => t.zentaoID)) assert.equal(row.syncId, 'after');
  return result;
}
const custom = '<Notes><![CDATA[保留 & <不要转义> ]]></Notes><!--原注释--><x:Name xmlns:x="urn:user">  用户扩展  </x:Name>' +
  '<ExtendedAttribute><FieldID>188743740</FieldID><Value> a &amp; b </Value></ExtendedAttribute>';
const dependency = '<PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type><LinkLag>300</LinkLag></PredecessorLink>';
const local = '<Task><UID>8</UID><ID>3</ID><Name>本地备注行</Name><OutlineLevel>1</OutlineLevel>' +
  '<Duration>PT3H0M0S</Duration><Work>PT3H0M0S</Work><ActualWork>PT0H0M0S</ActualWork>' +
  '<RemainingWork>PT3H0M0S</RemainingWork><PercentComplete>0</PercentComplete></Task>';

test('无变化时仅轮换批次，注释、CDATA、用户扩展和原编码内容均保留', () => {
  const xml = '\uFEFF' + exportXml().replace('</Task>', custom + '</Task>');
  const merged = merge(xml);
  assert.equal(merged, xml.replaceAll('before', 'after'));
  check(merged);
});

test('增量合并保留本地改名、工时、前置依赖、备注和未关联任务', () => {
  const source = exportXml([task(11), task(12)]).replace('<Name>任务12</Name>', '<Name>Project 改名</Name>')
    .replace('</Tasks>', local + '</Tasks>').replace('<Name>Project 改名</Name>', '<Name>Project 改名</Name>' + custom + dependency)
    .replace('zentao-sync:before', '自己的主题');
  const xml = merge(source, { updates: [{ id: 12, fields: { deadline: '2026-12-11' } }] });
  const { tasks } = check(xml);
  assert.deepEqual(tasks.map(t => [t.uid, t.zentaoID, t.finish, t.name]), [
    [1, '11', '2026-12-09', '任务11'], [2, '12', '2026-12-11', 'Project 改名'], [8, null, '', '本地备注行'],
  ]);
  for (const snippet of [local, custom, dependency, '<Subject>自己的主题</Subject>']) assert.ok(xml.includes(snippet));
  assert.equal(tasks[1].workMin, 480);
  assert.equal(tasks[1].originalName, '任务12');
});

test('同步名称和特殊字符、日期、工时、进度与资源，并保持分配元数据', () => {
  const marker = '<Notes>原指派备注</Notes><Baseline><Number>2</Number><Work>PT3H0M0S</Work></Baseline>';
  const source = exportXml().replace('</Assignment>', marker + '</Assignment>');
  const fields = { name: '合并 <&> 🦆', estStarted: '2026-12-11', deadline: '2026-12-14',
    estimate: 12.5, consumed: 5, left: 7.5, assignedTo: 'newUser', progress: 40 };
  const xml = merge(source, { updates: [{ id: '11', fields }], users: [{ account: 'newUser', realname: '姓名 & 职位' }] });
  const { tasks: [row], project } = check(xml);
  assert.equal(row.name, fields.name);
  assert.equal(row.originalName, fields.name);
  assert.deepEqual([row.start, row.finish, row.assignedTo], [fields.estStarted, fields.deadline, fields.assignedTo]);
  assert.deepEqual([row.workMin, row.actualWorkMin, row.remainingWorkMin, row.percentComplete], [750, 300, 450, 40]);
  const [a] = project.assignments;
  assert.deepEqual([a.uid, a.taskUid, a.resourceUid, a.work, a.actualWork, a.remainingWork, a.percentWorkComplete], [1, 1, 2, 750, 300, 450, 40]);
  assert.equal(project.resources[1].group, '姓名 & 职位');
  assert.ok(xml.includes(marker));
});

test('撤销指派保留分配行，重新指派复用资源与原分配，空日期不回填默认值', () => {
  const xml = merge(exportXml(), { updates: [{ id: 11, fields: { assignedTo: '', estStarted: '', deadline: '' } }] });
  const { tasks: [row], project } = check(xml);
  assert.deepEqual([row.start, row.finish, row.assignedTo], ['', '', '']);
  assert.equal(project.assignments[0].resourceUid, -65535);
  const linked = check(merge(xml, { updates: [{ id: 11, fields: { assignedTo: 'dev1' } }] }));
  assert.equal(linked.project.assignments.length, 1);
  assert.equal(linked.project.resources.length, 1);
  assert.equal(linked.tasks[0].assignedTo, 'dev1');
});

test('Project 另存后的手动排期刷新旧分时工时，保留基线与其他时间序列', () => {
  const actual = '<ActualStart>2026-12-07T08:00:00</ActualStart>';
  const cache = type => '<TimephasedData><Type>' + type + '</Type><Value>PT2H0M0S</Value></TimephasedData>';
  const source = exportXml().replace('</Task>', actual + cache(11) + cache(12) + '</Task>')
    .replace('</Assignment>', actual + cache(1) + cache(2) + cache(4) + '</Assignment>');
  const fields = { estStarted: '2026-12-09', deadline: '2026-12-14', estimate: 10, consumed: 4, left: 6, progress: 40 };
  const xml = merge(source, { updates: [{ id: 11, fields }] });
  const { tasks: [row], project } = check(xml);
  assert.equal(row.durationMin, 4 * 8 * 60);
  assert.equal(project.assignments[0].units, 10 / 32);
  assert.ok(xml.includes('<ManualDuration>PT32H0M0S</ManualDuration>'));
  assert.ok(xml.includes('<ActualDuration>PT12H48M0S</ActualDuration>'));
  for (const type of [1, 2, 11]) assert.ok(!xml.includes(cache(type)));
  for (const type of [4, 12]) assert.ok(xml.includes(cache(type)));
  const custom = source.replace('</Assignment>', '<WorkContour>8</WorkContour></Assignment>');
  assert.throws(() => merge(custom, { updates: [{ id: 11, fields }] }), /非均匀/);
  assert.ok(merge(custom, { updates: [{ id: 11, fields: { name: '只改名' } }] }).includes(cache(2)));
});

test('逐端清空再恢复日期时，Project 的内部计算日期不冒充真实排期', () => {
  let xml = exportXml();
  for (const [fields, expected] of [
    [{ estStarted: '' }, ['', '2026-12-09']],
    [{ deadline: '2026-12-03' }, ['', '2026-12-03']],
    [{ deadline: '' }, ['', '']],
    [{ estStarted: '2026-12-08' }, ['2026-12-08', '']],
    [{ deadline: '2026-12-10' }, ['2026-12-08', '2026-12-10']],
  ]) {
    xml = merge(xml, { updates: [{ id: 11, fields }] });
    const { tasks: [t], project } = check(xml);
    assert.deepEqual([t.start, t.finish], expected);
    assert.ok(project.tasks[0].start && project.tasks[0].finish);
    assert.equal(t.workMin, 480);
  }
});

test('子任务插入到已有子树末尾，前置依赖 UID 不变、行号顺延', () => {
  const source = exportXml([task(11), task(12, { parent: 11 }), task(13)])
    .replace('<Name>任务13</Name>', '<Name>任务13</Name>' + dependency);
  const xml = merge(source, { additions: [
    task(22, { parent: 21, assignedTo: 'dev3' }), task(21, { parent: 11, assignedTo: '' }),
    task(23, { parent: 12 }), task(24, { assignedTo: 'dev3' }),
  ] });
  const { tasks, project } = check(xml);
  assert.deepEqual(tasks.map(t => t.zentaoID), ['11', '12', '23', '21', '22', '13', '24']);
  assert.deepEqual(tasks.map(t => t.outlineLevel), [1, 2, 3, 2, 3, 1, 1]);
  assert.deepEqual(tasks.map(t => t.parentUid), [null, 1, 2, 1, tasks[3].uid, null, null]);
  assert.deepEqual(tasks.map(t => t.assignedTo), ['dev1', 'dev1', 'dev1', '', 'dev3', 'dev1', 'dev3']);
  assert.equal(tasks[5].uid, 3);
  assert.equal(tasks[1].summary, true);
  assert.deepEqual(project.tasks.map(t => t.id), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(project.resources.length, 2);
  assert.ok(xml.includes(dependency));
});

test('本地任务写入禅道后按 UID 回填 ID，避免在下一次合并重复创建', () => {
  const source = exportXml().replace('</Tasks>', local + '</Tasks>');
  const links = [{ uid: 8, id: 88, name: '禅道新建项' }];
  const xml = merge(source, { links });
  const { tasks } = check(xml);
  assert.deepEqual(tasks.map(t => t.zentaoID), ['11', '88']);
  assert.equal(tasks[1].name, '本地备注行');
  assert.equal(tasks[1].originalName, '禅道新建项');
  assert.throws(() => merge(xml, { links }), /已有禅道关联/);
  assert.throws(() => merge(source, { links: [{ uid: 8, id: 11 }] }), /重复/);
});

test('可补齐空的分配表，在带前缀的 XML 内写入同命名空间的资源与任务', () => {
  const source = exportXml([task(11, { assignedTo: '' })])
    .replace(/<Resources>[\s\S]*?<\/Resources>/, '<Resources/>')
    .replace(/<Assignments>[\s\S]*?<\/Assignments>/, '')
    .replace(/<(\/?)([A-Za-z])/g, '<$1p:$2').replace('xmlns=', 'xmlns:p=').replace('UTF-8', 'UTF-16');
  const xml = merge(source, { updates: [{ id: 11, fields: { assignedTo: 'dev1' } }], additions: [task(12)] });
  assert.match(xml, /encoding="UTF-8"/);
  assert.match(xml, /<p:Resources><p:Resource>/);
  assert.match(xml, /<p:Assignments><p:Assignment>/);
  assert.deepEqual(check(xml).tasks.map(t => t.assignedTo), ['dev1', 'dev1']);
});

test('缺失同步标记时能写入自定义列，错误类型不会落入兜底字段', () => {
  const xml = buildMSPDI({ execution, tasks: [task(11)] }).xml;
  const result = merge(xml);
  assert.ok(result.includes('<FieldID>' + SYNC_ID_FIELD + '</FieldID>'));
  check(result);
  for (const fields of [{ estStarted: '2026-02-30' }, { deadline: '2026-12-03' }, { estimate: -2 },
    { progress: 200 }, { name: '  ' }, { unexpected: 1 }]) {
    assert.throws(() => merge(xml, { updates: [{ id: 11, fields }] }));
  }
});

test('危险或不完整输入明确中止，不从同名资源、多项分配或失去父行的任务中猜测', () => {
  const xml = exportXml();
  const updates = [{ id: 11, fields: { assignedTo: 'dev1' } }];
  const duplicate = xml.replace('</Resources>', '<Resource><UID>4</UID><Name>Dev1</Name></Resource></Resources>');
  assert.throws(() => merge(duplicate, { updates }), /重名/);
  const multi = xml.replace('</Assignments>', '<Assignment><UID>4</UID><TaskUID>1</TaskUID><ResourceUID>2</ResourceUID></Assignment></Assignments>');
  assert.throws(() => merge(multi, { updates }), /多项资源/);
  assert.throws(() => merge(xml, { additions: [task(12, { parent: 99 })] }), /找不到父任务/);
  assert.throws(() => merge(xml, { additions: [task(11)] }), /重复/);
  assert.throws(() => merge(xml, { updates: [{ id: 22, fields: {} }] }), /缺失/);
  assert.throws(() => merge(xml, { updates: updates.concat(updates) }), /重复/);
});

test('空迭代接收首批任务，未排期的零工时与无分配可再次读取', () => {
  const xml = merge(exportXml([]), { additions: [
    task(11, { estimate: 0, consumed: 0, left: 0, progress: 0, estStarted: '', deadline: '', assignedTo: '' }),
  ] });
  const [first] = check(xml).tasks;
  assert.deepEqual([first.start, first.finish, first.assignedTo, first.workMin, first.remainingWorkMin], ['', '', '', 0, 0]);
});

test('多页规模的交错父子项能保持全量、层级及引用唯一', () => {
  const count = 1001;
  const source = exportXml(Array.from({ length: count }, (_, i) => task(i + 1)));
  const xml = merge(source, {
    updates: Array.from({ length: count }, (_, i) => ({ id: i + 1, fields: { name: '合并' + i } })),
    additions: Array.from({ length: count }, (_, i) => task(count + i + 1, { parent: i + 1 })),
  });
  const { tasks } = check(xml);
  assert.equal(tasks.length, 2 * count);
  assert.equal(new Set(tasks.map(t => t.uid)).size, 2 * count);
  for (let i = 0; i < count; i++) {
    assert.equal(tasks[2 * i].name, '合并' + i);
    assert.equal(tasks[2 * i + 1].parentUid, tasks[2 * i].uid);
  }
});
test('不带排程类型和工期的简写任务首次绑定后保留日期，不覆盖已有自动排程和依赖',()=>{
  const dates='<Start>2026-12-02T08:00:00</Start><Finish>2026-12-02T17:00:00</Finish>';
  const run=extra=>{
    const source=exportXml().replace('</Tasks>',local.replace('<Duration>PT3H0M0S</Duration>',extra+dates)+'</Tasks>');
    const xml=merge(source,{links:[{uid:8,id:88,name:'本地备注行'}]});
    check(xml);
    return xml.match(/<Task><UID>8<\/UID>[\s\S]*?<\/Task>/)[0];
  };
  assert.match(run(''),/<ManualStart>2026-12-02T08:00:00<\/ManualStart>/);
  assert.match(run(''),/<ManualDuration>PT8H0M0S<\/ManualDuration>/);
  assert.doesNotMatch(run('<Manual>0</Manual>'),/<ManualStart>/);
  assert.doesNotMatch(run(dependency),/<ManualStart>/);
});
