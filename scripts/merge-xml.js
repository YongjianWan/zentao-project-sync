/**
 * 只编辑同步涉及的节点。原 XML 的属性、命名空间、注释、CDATA、缩进和未知
 * 扩展仍取自原始字符串。现有兄弟节点的顺序保持不变，只在其间插入新元素。
 */
import { assertXMLText } from './xml-tree.js';

const ORDER = {
  Project: 'Name Title Subject Author Manager Company ExtendedAttributes Calendars Tasks Resources Assignments',
  Task: 'UID ID Name Active Manual Type IsNull CreateDate WBS OutlineNumber OutlineLevel Priority StartText FinishText DurationText Start Finish Duration ManualStart ManualFinish ManualDuration DurationFormat Work Stop Resume EffortDriven Recurring OverAllocated Estimated Milestone Summary Critical IsSubproject ExternalTask EarlyStart EarlyFinish PercentComplete PercentWorkComplete Cost ActualStart ActualFinish ActualDuration ActualCost ActualWork RemainingDuration RemainingCost RemainingWork ConstraintType CalendarUID ConstraintDate Deadline Notes PredecessorLink ExtendedAttribute Baseline TimephasedData',
  Assignment: 'UID TaskUID ResourceUID PercentWorkComplete ActualCost ActualFinish ActualStart ActualWork Cost Delay Finish LevelingDelay RemainingCost RemainingWork Start Units Work ExtendedAttribute Baseline TimephasedData',
  ExtendedAttribute: 'FieldID FieldName Alias Value ValueID',
};
for (const key of Object.keys(ORDER)) ORDER[key] = ORDER[key].split(' ');

export const many = (parent, name) => parent?.children.filter(c => c.name === name) || [];

export function one(parent, name) {
  const matches = many(parent, name);
  if (matches.length > 1) throw new Error(`Project 的 ${parent.name} 内有重复的 ${name}，无法确定应更新哪一项。`);
  return matches[0];
}

export const get = (parent, name) => one(parent, name)?.text ?? '';

export function element(parent, name) {
  const prefix = parent.qname.slice(0, parent.qname.lastIndexOf(':') + 1);
  return { name, qname: prefix + name, children: [], text: '' };
}

export function add(parent, name, values = {}) {
  const node = element(parent, name);
  const order = ORDER[parent.name];
  const at = order?.indexOf(name) ?? -1;
  const before = at < 0 ? -1 : parent.children.findIndex(c => order.indexOf(c.name) > at);
  if (before < 0) parent.children.push(node);
  else parent.children.splice(before, 0, node);
  for (const [key, value] of Object.entries(values)) set(node, key, value);
  return node;
}

export function set(parent, name, value) {
  let node = one(parent, name);
  if (!node && value == null) return;
  if (!node) node = add(parent, name);
  if (node.children.length) throw new Error(`Project 的 ${name} 含有子元素，无法安全替换。`);
  node.removed = value == null;
  const text = value == null ? '' : assertXMLText(String(value), name);
  if (text !== node.text) {
    node.text = text;
    node.changed = true;
  }
}

function escape(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function render(xml, root) {
  function emit(node) {
    if (node.removed) return '';
    const { start, openEnd, end, qname, children } = node;
    if (start == null) {
      const content = children.length ? children.map(emit).join('') : escape(node.text);
      return `<${qname}>${content}</${qname}>`;
    }
    if (!node.changed && !children.length) return xml.slice(start, end);
    const result = [xml.slice(start, openEnd).replace(/\/>$/, '>')];
    let pos = openEnd;
    if (node.changed) {
      result.push(escape(node.text));
      pos = node.closeStart;
    }
    for (const child of children) {
      if (child.start != null) {
        if (child.start < pos) throw new Error('Project 原有节点顺序发生变化，已停止合并。');
        result.push(xml.slice(pos, child.start));
        pos = child.end;
      }
      result.push(emit(child));
    }
    result.push(node.selfClosing ? `</${qname}>` : xml.slice(pos, end));
    return result.join('');
  }
  // 文件层统一输出 UTF-8，包括从 Project 读取的 UTF-16 XML。
  const header = xml.slice(0, root.start).replace(
    /^(\uFEFF?<\?xml\s[^?]*?encoding\s*=\s*['"])utf-?16(le|be)?/i, '$1UTF-8');
  return header + emit(root) + xml.slice(root.end);
}
