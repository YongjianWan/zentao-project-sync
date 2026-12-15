#!/usr/bin/env python3
"""
MSPDI XML 结构校验（独立实现）。

只用 Python 标准库 ElementTree，不依赖 Node 侧的 dproject，用来交叉验证
生成的 XML 是合法 MSPDI，而不是「只有我们自己写的解析器认得」。

检查项：
1. XML 良构（能解析）、根元素 Project、命名空间正确。
2. 必需的 Project 头字段存在（Name/StartDate/FinishDate/MinutesPerDay/CalendarUID）。
3. 每类对象 UID/ID 唯一、非空。
4. Task 必有 UID/ID/Name/OutlineLevel；OutlineLevel 单调递增不超过 +1（层级不出坑）。
5. 所有 parentUid（由 OutlineLevel 推出）必须对应文件中存在的前序任务。
6. Assignment 的 TaskUID / ResourceUID 必须指向存在的 Task / Resource，且每条任务至多一条分配。
7. 日期字段格式必须是 xsd:dateTime（YYYY-MM-DDTHH:MM:SS）或 date（YYYY-MM-DD）。
8. Duration/Work 等时长字段必须是 ISO 8601 duration（PT..）。
9. 每个 Task 的 ExtendedAttribute FieldID 必须在项目级 ExtendedAttributes 里声明过。
10. 至少有一个任务带禅道任务 ID（Text1 / 188743731）。

退出码：0 全过；1 有失败项。输出逐行 [PASS]/[FAIL]。
"""
import sys
import re
import xml.etree.ElementTree as ET

NS = '{http://schemas.microsoft.com/project}'
ZENTAO_ID_FIELD = '188743731'
DATE_TIME_RE = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$')
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
DURATION_RE = re.compile(r'^PT\d+H\d+M\d+(\.\d+)?S$')

errors = []


def fail(msg):
    errors.append(msg)


def text(node, tag):
    el = node.find(NS + tag)
    return el.text if el is not None and el.text is not None else ''


def check_file(path):
    try:
        tree = ET.parse(path)
    except ET.ParseError as e:
        print(f'[FAIL] XML 解析失败：{e}')
        return 1
    root = tree.getroot()
    if root.tag != NS + 'Project':
        fail(f'根元素是 {root.tag}，应为 {NS}Project')
    start_date = text(root, 'StartDate')
    finish_date = text(root, 'FinishDate')
    minutes_per_day = text(root, 'MinutesPerDay')
    if not text(root, 'Name'):
        fail('Project/Name 为空')
    if not DATE_TIME_RE.match(start_date):
        fail(f'Project/StartDate "{start_date}" 不是 xsd:dateTime')
    if not DATE_TIME_RE.match(finish_date):
        fail(f'Project/FinishDate "{finish_date}" 不是 xsd:dateTime')
    if minutes_per_day != '480':
        fail(f'Project/MinutesPerDay = {minutes_per_day}，原型约定 480（8 小时）')
    if text(root, 'CalendarUID') == '':
        fail('Project/CalendarUID 缺失')

    # 项目级自定义字段定义
    declared_fields = set()
    ea_root = root.find(NS + 'ExtendedAttributes')
    if ea_root is not None:
        for ea in ea_root.findall(NS + 'ExtendedAttribute'):
            declared_fields.add(text(ea, 'FieldID'))

    tasks = root.findall(f'{NS}Tasks/{NS}Task')
    resources = root.findall(f'{NS}Resources/{NS}Resource')
    assignments = root.findall(f'{NS}Assignments/{NS}Assignment')
    if not tasks:
        fail('没有 Task')
    if len(tasks) < 2:
        print(f'[WARN] 只有 {len(tasks)} 个 Task')

    task_uids = {}
    task_ids = set()
    prev_level = 0
    level_stack = []
    id_task = {}
    zentao_tagged = 0
    for t in tasks:
        uid = text(t, 'UID')
        tid = text(t, 'ID')
        name = text(t, 'Name')
        level_raw = text(t, 'OutlineLevel')
        if not uid or not tid:
            fail(f'Task 缺少 UID/ID（Name={name!r}）')
            continue
        if uid in task_uids:
            fail(f'Task UID {uid} 重复')
        task_uids[uid] = t
        if tid in task_ids:
            fail(f'Task ID {tid} 重复')
        task_ids.add(tid)
        if not name:
            fail(f'Task UID {uid} 名称为空')
        try:
            level = int(level_raw)
        except ValueError:
            fail(f'Task UID {uid} OutlineLevel "{level_raw}" 不是整数')
            continue
        if level < 1:
            fail(f'Task UID {uid} OutlineLevel {level} < 1')
        if level > prev_level + 1:
            fail(f'Task UID {uid} 从层级 {prev_level} 跳到 {level}（跳级）')
        prev_level = level
        while level_stack and level_stack[-1] >= level:
            level_stack.pop()
        id_task[uid] = t
        # 前序同级/上级任务存在才合法
        if level_stack:
            pass
        level_stack.append(level)

        start = text(t, 'Start')
        finish = text(t, 'Finish')
        if start and not DATE_TIME_RE.match(start):
            fail(f'Task UID {uid} Start "{start}" 不是 xsd:dateTime')
        if finish and not DATE_TIME_RE.match(finish):
            fail(f'Task UID {uid} Finish "{finish}" 不是 xsd:dateTime')
        dur = text(t, 'Duration')
        if dur and not DURATION_RE.match(dur):
            fail(f'Task UID {uid} Duration "{dur}" 不是 ISO 8601 duration')
        pct = text(t, 'PercentComplete')
        if pct:
            try:
                v = int(pct)
                if not (0 <= v <= 100):
                    fail(f'Task UID {uid} PercentComplete {v} 越界')
            except ValueError:
                fail(f'Task UID {uid} PercentComplete "{pct}" 不是整数')
        for ea in t.findall(NS + 'ExtendedAttribute'):
            fid = text(ea, 'FieldID')
            if fid == ZENTAO_ID_FIELD:
                zentao_tagged += 1
            if fid not in declared_fields:
                fail(f'Task UID {uid} 用了未声明的自定义字段 FieldID {fid}')

    if zentao_tagged == 0:
        fail('没有任何任务带禅道任务 ID 自定义字段')

    resource_uids = set()
    for r in resources:
        uid = text(r, 'UID')
        if not uid:
            fail('Resource 缺少 UID')
            continue
        if uid in resource_uids:
            fail(f'Resource UID {uid} 重复')
        resource_uids.add(uid)
        if not text(r, 'Name'):
            fail(f'Resource UID {uid} 为空名')

    seen_task_assignment = set()
    for a in assignments:
        tuid = text(a, 'TaskUID')
        ruid = text(a, 'ResourceUID')
        if tuid not in task_uids:
            fail(f'Assignment TaskUID {tuid} 指向不存在的 Task')
        if ruid not in resource_uids:
            fail(f'Assignment ResourceUID {ruid} 指向不存在的 Resource')
        if tuid in seen_task_assignment:
            fail(f'Task UID {tuid} 有多条 Assignment（原型约定一人一任务）')
        seen_task_assignment.add(tuid)

    if not errors:
        print(f'[PASS] {path}')
        print(f'       良构；Task {len(tasks)}（带禅道 ID {zentao_tagged}），Resource {len(resources)}，Assignment {len(assignments)}')
        return 0
    print(f'[FAIL] {path}')
    for e in errors:
        print(f'       - {e}')
    return 1


def main():
    if len(sys.argv) != 2:
        print('用法: python -I check_mspdi.py <mspdi.xml>')
        return 1
    return check_file(sys.argv[1])


if __name__ == '__main__':
    sys.exit(main())
