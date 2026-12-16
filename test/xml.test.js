import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMSPDI, readMSPDI, scheduleMinutes, minutesToHours } from '../scripts/mspdi.js';
import { parseProjectXML } from '../scripts/xml-tree.js';

const execution = { name: '验证', begin: '2026-12-01', end: '2026-12-31' };
const sample = {
  id: '105', name: '开发 <&> 🧪', estStarted: '2026-12-07', deadline: '2026-12-09',
  estimate: 8, consumed: 2, left: 6, progress: 25, assignedTo: 'dev1',
};
const build = (...tasks) => buildMSPDI({ tasks, execution, syncId: 'demo-1' });
const single = (extra) => build({ ...sample, ...extra }).xml;
const first = (xml) => readMSPDI(xml).tasks[0];

test('显式 Text1、Text2、Text3 与空迭代标识均能往返', () => {
  const xml = single();
  assert.match(xml, /188743734<\/FieldID>\s*<FieldName>Text2/);
  assert.match(xml, /188743737<\/FieldID>\s*<FieldName>Text3/);
  const { tasks: [t], syncId, validation } = readMSPDI(xml);
  assert.equal(syncId, 'demo-1');
  assert.ok(validation.ok);
  assert.deepEqual([t.zentaoID, t.originalName, t.name, t.syncId], ['105', sample.name, sample.name, syncId]);
  const empty = readMSPDI(build().xml);
  assert.equal(empty.syncId, syncId);
  assert.deepEqual(empty.tasks, []);
});

test('三天八小时的手动排程与分配工时匹配，工期跨周剔除周末', () => {
  const xml = single();
  assert.match(xml, /<ProjectExternallyEdited>0<\/ProjectExternallyEdited>/);
  assert.match(xml, /<Manual>1<\/Manual>/);
  assert.match(xml, /<ManualDuration>PT24H0M0S<\/ManualDuration>/);
  const { tasks: [t], project: { assignments: [a] } } = readMSPDI(xml);
  assert.deepEqual([t.start, t.finish, t.assignedTo], [sample.estStarted, sample.deadline, 'dev1']);
  assert.deepEqual([t.durationMin, t.workMin, t.actualWorkMin, t.remainingWorkMin, t.percentComplete], [1440, 480, 120, 360, 25]);
  assert.equal(a.units, 1 / 3);
  assert.equal(scheduleMinutes('2026-12-04', '2026-12-08', 0), 1440);
  assert.equal(scheduleMinutes('2026-12-04', '2026-12-17', 0), 4800);
});

test('未排期、单边日期和已关闭的任务不回填实际开始、资源或日期占位', () => {
  for (const [start, finish] of [['', ''], ['', sample.deadline], [sample.estStarted, '']]) {
    const xml = single({ estStarted: start, deadline: finish, realStarted: '2026-12-15', assignedTo: 'closed' });
    const t = first(xml);
    assert.deepEqual([t.start, t.finish, t.assignedTo], [start, finish, '']);
    assert.doesNotMatch(xml, /2026-12-15|closed/);
    assert.match(xml, /<ResourceUID>-65535<\/ResourceUID>/);
  }
  // Project 在另存未排期文件时会同时写入内部计算日期和待定文本。
  const xml = single({ estStarted: '', deadline: '' });
  assert.match(xml, /<Start>2026-12-01T08:00:00<\/Start>/);
  assert.match(xml, /<Finish>2026-12-01T17:00:00<\/Finish>/);
  assert.deepEqual([first(xml).start, first(xml).finish], ['', '']);
});

test('缺失值保留 null，显式零保留 0，非法值中止', () => {
  const xml = single({ estimate: 0, consumed: 0, left: 0, progress: 0 });
  const fields = { Work: 'workMin', RemainingWork: 'remainingWorkMin', ActualWork: 'actualWorkMin', PercentComplete: 'percentComplete' };
  for (const [tag, field] of Object.entries(fields)) {
    const expr = new RegExp('<' + tag + '>.*?</' + tag + '>');
    assert.equal(first(xml)[field], 0);
    assert.equal(first(xml.replace(expr, ''))[field], null);
    assert.throws(() => first(xml.replace(expr, '<' + tag + '>-1</' + tag + '>')), /UID/);
  }
  assert.equal(first(xml.replace(/<Assignments>[\s\S]*?<\/Assignments>/, '')).assignedTo, null);
  assert.throws(() => first(xml.replace('<PercentComplete>0', '<PercentComplete>101')), /PercentComplete/);
});

test('支持 Project 秒进位、秒小数与日期时区，无 UTC 日漂移', () => {
  const xml = single().replace('PT8H0M0S', 'PT7H59M60S').replace('PT2H0M0S', 'PT1H59M59.9S')
    .replace('<Start>2026-12-07T08:00:00', '<Start>2026-12-07T00:00:00.000+08:00');
  const row = first(xml);
  assert.equal(row.start, '2026-12-07');
  assert.equal(row.workMin, 480);
  assert.equal(minutesToHours(row.actualWorkMin), 2);
  assert.throws(() => first(xml.replace('<Start>2026-12-07', '<Start>2026-02-29')), /日期无效/);
});

test('孤儿有告警，parent=-1 和嵌套任务按父子顺序导出，循环和重复 ID 中止', () => {
  const { xml, warnings } = build({ ...sample, id: 3, parent: 1 }, { ...sample, id: 1, parent: -1 }, { ...sample, id: 2, parent: 99 });
  assert.equal(warnings.length, 1);
  assert.deepEqual(readMSPDI(xml).tasks.map(t => [t.zentaoID, t.parentUid, t.summary]),
    [['1', null, true], ['3', 1, false], ['2', null, false]]);
  assert.throws(() => build({ ...sample, id: 1, parent: 2 }, { ...sample, id: 2, parent: 1 }), /循环/);
  assert.throws(() => build(sample, sample), /重复/);
  assert.throws(() => build({ ...sample, name: '坏字符\u0000' }), /非法 XML/);
  assert.throws(() => build({ ...sample, deadline: '2026-12-01' }), /早于/);
  assert.throws(() => build({ ...sample, estimate: -2 }), /工时/);
});

test('重复 UID、重复 ID、混用批次及多值列都不能成为写入依据', () => {
  const xml = build(sample, { ...sample, id: 206 }).xml;
  assert.throws(() => readMSPDI(xml.replace('<UID>2</UID>', '<UID>1</UID>')), /UID 1 重复/);
  assert.throws(() => readMSPDI(xml.replace('<Value>206', '<Value>105')), /105 重复/);
  assert.throws(() => readMSPDI(xml.replace('<Value>demo-1', '<Value>demo-2')), /批次/);
  assert.throws(() => readMSPDI(xml.replace('<Work>', '<Work>PT3H</Work><Work>')), /Work 重复/);
  assert.throws(() => readMSPDI(xml.replace('<Value>105', '<Value>0')), /任务 ID 无效/);
});

test('已关联任务拒绝多资源或未知资源，新建任务标出多资源且不自动选人', () => {
  const extra = '<Assignment><UID>9</UID><TaskUID>1</TaskUID><ResourceUID>2</ResourceUID></Assignment>';
  const xml = single().replace('</Assignments>', extra + '</Assignments>');
  assert.throws(() => first(xml), /资源 2 缺失/);
  const two = xml.replace('</Resources>', '<Resource><UID>2</UID><Name>dev2</Name></Resource></Resources>');
  assert.throws(() => first(two), /多个资源/);
  const unlinked = (doc) => doc.replace(/<Task>[\s\S]*?<\/Task>/, row => row.replace(/<ExtendedAttribute>[\s\S]*?<\/ExtendedAttribute>/g, ''));
  assert.equal(first(unlinked(single())).assignedTo, 'dev1');
  const local = first(unlinked(two));
  assert.equal(local.multiAssigned, true);
  assert.equal(local.assignedTo, null);
});

test('Project 内置摘要、空白分隔行和未指派资源不影响有效任务', () => {
  const xml = single().replace('<Tasks>', '<Tasks><Task><UID>0</UID><ID>0</ID><Summary>1</Summary></Task>' +
    '<Task><UID>7</UID><ID>7</ID><IsNull>1</IsNull><OutlineLevel>1</OutlineLevel></Task>')
    .replace('</Assignments>', '<Assignment><UID>7</UID><TaskUID>1</TaskUID><ResourceUID>-65535</ResourceUID></Assignment></Assignments>');
  const { tasks, validation } = readMSPDI(xml);
  assert.equal(validation.ok, true);
  assert.equal(tasks[0].summary, true);
  assert.equal(tasks[1].isNull, true);
  assert.equal(tasks[2].assignedTo, 'dev1');
});

test('XML 位置覆盖原文，支持 BOM、命名空间、CDATA、非 BMP 字符与扩展字段', () => {
  const raw = '\uFEFF<p:Project xmlns:p="http://schemas.microsoft.com/project"><p:Tasks/>'
    + '<p:Name a="1&gt;0"><![CDATA[A&B]]>&#x1f9ea;</p:Name><x:Name xmlns:x="urn:m">附加</x:Name></p:Project>';
  const { children: [tasks, name, extra] } = parseProjectXML(raw);
  assert.equal(raw.slice(tasks.start, tasks.end), '<p:Tasks/>');
  assert.equal(raw.slice(name.openEnd, name.closeStart), '<![CDATA[A&B]]>&#x1f9ea;');
  assert.equal(name.attrs.a, '1>0');
  assert.equal(name.name, 'Name');
  assert.equal(name.text, 'A&B🧪');
  assert.notEqual(extra.name, 'Name');
});

test('非 Project、截断、尾随垃圾、实体、异常字符、过深 XML 被拒绝', () => {
  for (const bad of ['<root/>', 'xxx<Project/>', '<Project/>xxx', '<Project/><Project/>', '<Project></Task>',
    '<Project>', '<Project a=bad/>', '<Project a="1" a="1"/>', '<Project>&#x1000000;</Project>',
    '<Project>bad&text</Project>', '<!DOCTYPE Project><Project/>', '<Project>&#0;</Project>',
    '<Project><q:Tasks/></Project>', '<Project>' + '<Task>'.repeat(130)]) {
    assert.throws(() => parseProjectXML(bad), /XML|Unicode/);
  }
});

test('计划日期缺失、手动待定、自由文本和实际时间各自独立', () => {
  const xml = single().replace('<Summary>', '<ActualStart>2026-12-08T13:25:01.500</ActualStart>' +
    '<ActualFinish>2026-12-09T14:00:00</ActualFinish><Summary>');
  const row = first(xml);
  assert.deepEqual([row.actualStart, row.actualFinish], ['2026-12-08 13:25:01', '2026-12-09 14:00:00']);
  assert.equal(first(xml.replace('01.500', '01.500+08:00')).actualStart, '');
  assert.equal(first(xml.replace(/<Start>.*?<\/Start>/, '')).start, null);
  assert.equal(first(xml.replace('<Start>', '<StartText>下周</StartText><Start>')).start, null);
  assert.equal(first(xml.replace('<Start>', '<StartText>待定</StartText><Start>')).start, '');
  assert.throws(() => first(xml.replace('2026-12-08T13', '2026-11-31T13')), /ActualStart/);
});

test('仅允许 Project 16 明确标为手动零工时里程碑的负工期缓存', () => {
  const xml = single({ estimate: 0, consumed: 0, left: 0, progress: 0 })
    .replace('<Duration>PT24H', '<Duration>PT-24H')
    .replace('<ManualDuration>PT24H', '<ManualDuration>PT0H');
  assert.throws(() => first(xml), /duration/);
  const native = xml.replace('<Milestone>0', '<Milestone>1');
  assert.equal(first(native).durationMin, 0);
  assert.throws(() => first(native.replace('<ActualWork>PT0H', '<ActualWork>PT-1H')), /工时/);
});

test('异常层级、资源表误拼写和无效命名空间不能被当成正常文件', () => {
  assert.throws(() => first(single().replace('<OutlineLevel>1', '<OutlineLevel>2')), /层级缺少父行/);
  assert.throws(() => first(single().replace('<Assignment>', '<Assigment>').replace('</Assignment>', '</Assigment>')), /行格式错误/);
  for (const bad of ['<Project a:b="1"/>', '<Project xmlns:p=""/>', '<Project xmlns:xml="x"/>',
    '<Project xmlns:a="urn:t" xmlns:b="urn:t" a:c="1" b:c="2"/>']) {
    assert.throws(() => parseProjectXML(bad), /命名空间/);
  }
});
