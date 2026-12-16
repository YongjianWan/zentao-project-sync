#!/usr/bin/env python3
"""独立检查禅道同步器的 MSPDI 导出及 Project 另存结果。

只读，使用标准库 ElementTree，不依赖生产代码。检查 XML、导出标识、任务树、
工时、日期、资源和分配引用。通过表示这些检查成立，不能代替 Project 真机验证。
"""
import re
import sys
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

NS = '{http://schemas.microsoft.com/project}'
ZENTAO_ID_FIELD = '188743731'
SYNC_ID_FIELD = '188743737'
DATE_RE = re.compile(r'\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?')
DURATION_RE = re.compile(r'P(?:\d+D|(?:\d+D)?T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)')
UID_RE = re.compile(r'(?:0|[1-9][0-9]*)')


class ProjectTree(ET.TreeBuilder):
    def doctype(self, name, pubid, system):
        raise ValueError('不允许 DTD 或外部实体')


def text(node, tag):
    return (node.findtext(NS + tag) or '').strip()


def date(value):
    if DATE_RE.fullmatch(value):
        try:
            return datetime.fromisoformat(value.replace('Z', '+00:00'))
        except ValueError:
            pass
    return None


def check_file(path):
    errors = []
    fail = errors.append
    try:
        if Path(path).stat().st_size > 128 * 1024 * 1024:
            raise ValueError('文件超过 128 MiB')
        parser = ET.XMLParser(target=ProjectTree())
        root = ET.parse(path, parser=parser).getroot()
    except (ET.ParseError, ValueError, LookupError) as e:
        print(f'[FAIL] XML 解析失败，{e}')
        return 1
    except OSError:
        print('[FAIL] 无法读取文件，请检查路径和读取权限')
        return 1
    if root.tag != NS + 'Project':
        print('[FAIL] 根元素或命名空间不属于 MS Project')
        return 1
    for field in ('Name', 'CalendarUID'):
        if not text(root, field):
            fail(f'Project/{field} 为空')
    for field in ('StartDate', 'FinishDate'):
        value = text(root, field)
        if value and not date(value):
            fail(f'Project/{field} 日期无效')
    if text(root, 'MinutesPerDay') != '480':
        fail('本同步器的导出日历应为 480 分钟/天')
    for group in ('Tasks', 'Resources', 'Assignments', 'ExtendedAttributes'):
        if len(root.findall(NS + group)) != 1:
            fail(f'Project 应有且仅有一个 {group} 节点')

    declared = {text(e, 'FieldID') for e in root.findall(f'{NS}ExtendedAttributes/{NS}ExtendedAttribute')}
    subject = text(root, 'Subject')
    marker = 'zentao-sync:'
    batch = subject[len(marker):] if subject.startswith(marker) else ''
    tasks = root.findall(f'{NS}Tasks/{NS}Task')
    resources = root.findall(f'{NS}Resources/{NS}Resource')
    assignments = root.findall(f'{NS}Assignments/{NS}Assignment')

    def check_uid(node, kind, known, key='UID'):
        uid = text(node, key)
        if not UID_RE.fullmatch(uid):
            fail(f'{kind} 的 {key} 缺失或无效')
        elif uid in known:
            fail(f'{kind} {key} {uid} 重复')
        known.add(uid)
        return uid

    def check_duration(node, label):
        for field in ('Duration', 'ManualDuration', 'Work', 'RemainingWork', 'ActualWork'):
            raw = text(node, field)
            if not raw or DURATION_RE.fullmatch(raw):
                continue
            # Project 16 的手动零工时里程碑有时另存为负的计算工期。
            if (field == 'Duration' and re.fullmatch(r'PT-\d+H0M0S', raw)
                    and text(node, 'Milestone') == '1' and text(node, 'Manual') == '1'
                    and all(text(node, f) == 'PT0H0M0S' for f in
                            ('ManualDuration', 'Work', 'ActualWork', 'RemainingWork'))):
                continue
            fail(f'{label} 的 {field} 无效')

    uids, ids, tagged, task_links = set(), set(), set(), set()
    previous = 0
    for task in tasks:
        uid = check_uid(task, 'Task', uids)
        check_uid(task, 'Task', ids, 'ID')
        if text(task, 'IsNull') in ('1', 'true'):
            continue
        label = f'Task UID {uid}'
        if uid != '0' and not text(task, 'Name'):
            fail(f'{label} 名称为空')
        try:
            level = int(text(task, 'OutlineLevel'))
            if not ((level == 0 and uid == '0') or (uid != '0' and 1 <= level <= min(128, previous + 1))):
                fail(f'{label} 大纲层级无效，或缺少父任务')
            previous = level
        except ValueError:
            fail(f'{label} OutlineLevel 不是整数')

        start, finish = text(task, 'Start'), text(task, 'Finish')
        for field in ('Start', 'Finish', 'ActualStart', 'ActualFinish'):
            value = text(task, field)
            if value and not date(value):
                fail(f'{label} 的 {field} 日期无效')
        if start and finish and start[:10] > finish[:10]:
            fail(f'{label} 完成早于开始')
        check_duration(task, label)
        for field in ('PercentComplete', 'PercentWorkComplete'):
            raw = text(task, field)
            if raw and not re.fullmatch(r'(?:[0-9]|[1-9][0-9]|100)', raw):
                fail(f'{label} 的 {field} 无效')
        attrs = {}
        for ea in task.findall(NS + 'ExtendedAttribute'):
            fid = text(ea, 'FieldID')
            if fid not in declared:
                fail(f'{label} 使用了未声明的自定义字段')
            if fid in (ZENTAO_ID_FIELD, SYNC_ID_FIELD) and fid in attrs:
                fail(f'{label} 的同步字段重复')
            attrs[fid] = text(ea, 'Value')
        z_id, sync_id = attrs.get(ZENTAO_ID_FIELD), attrs.get(SYNC_ID_FIELD)
        if not z_id and not sync_id:
            continue  # 项目摘要或 Project 本地行
        if not z_id or not UID_RE.fullmatch(z_id) or z_id == '0' or z_id in tagged or uid == '0':
            fail(f'{label} 的禅道任务 ID 无效或重复')
        if not sync_id or (batch and batch != sync_id):
            fail(f'{label} 的同步批次缺失或不一致')
        batch = batch or sync_id
        tagged.add(z_id)
        task_links.add(uid)

    if not batch:
        fail('找不到同步批次，空迭代需要保留同步主题')
    resource_uids = set()
    for resource in resources:
        uid = check_uid(resource, 'Resource', resource_uids)
        if uid != '0' and text(resource, 'IsNull') != '1' and not text(resource, 'Name'):
            fail(f'Resource UID {uid} 名称为空')

    assignment_uids, assigned = set(), set()
    for assignment in assignments:
        uid = check_uid(assignment, 'Assignment', assignment_uids)
        task = text(assignment, 'TaskUID')
        resource = text(assignment, 'ResourceUID')
        check_duration(assignment, f'Assignment UID {uid}')
        if task not in uids:
            fail(f'Assignment UID {uid} 缺少对应任务')
        if resource in ('-65535', '0'):
            continue  # Project 自动生成的未分配占位
        if resource not in resource_uids:
            fail(f'Assignment UID {uid} 缺少对应资源')
        if task in task_links and task in assigned:
            fail(f'Task UID {task} 同时分配多个资源')
        assigned.add(task)

    if errors:
        print(f'[FAIL] 共 {len(errors)} 项异常，最多展示前 20 项')
        for message in errors[:20]:
            print(f'       - {message}')
        return 1
    print(f'[PASS] 任务 {len(tasks)}，关联禅道 {len(tagged)}，资源 {len(resources)}，分配 {len(assignments)}')
    return 0


if __name__ == '__main__':
    if len(sys.argv) != 2:
        print('用法 python -I check_mspdi.py <mspdi.xml>')
        sys.exit(1)
    sys.exit(check_file(sys.argv[1]))
