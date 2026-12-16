/**
 * MSPDI 子集。DProject 默认分词器会忽略多余的根、错误实体和文档尾部，
 * 也不保留位置。读取和局部修改共用这一棵树，所有偏移均针对原 JS 字符串。
 * 保留 QName 以便写回；只给 Project 命名空间的节点去掉前缀交给 DProject。
 */
const MSPDI = 'http://schemas.microsoft.com/project';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const INVALID_CHAR = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function assertXMLText(value, label) {
  if (typeof value !== 'string' || INVALID_CHAR.test(value)) {
    throw new Error(`${label} 含有非法 XML 字符，请清理后再试。`);
  }
  return value;
}

function decode(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:(lt|gt|amp|quot|apos|#\d+|#x[\da-fA-F]+);)?/g, (_, ref) => {
    if (!ref) throw new Error('XML 中的 & 未转义或实体无效，请在 Project 中重新另存为 XML。');
    if (ref[0] !== '#') return ENTITIES[ref];
    const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    if (code > 0x10ffff) throw new Error('XML 字符引用超出 Unicode 范围。');
    return assertXMLText(String.fromCodePoint(code), 'XML 字符引用');
  });
}

export function parseProjectXML(xml) {
  assertXMLText(xml, 'Project XML');
  const name = /[\p{L}_][\p{L}\p{N}_.-]*(?::[\p{L}_][\p{L}\p{N}_.-]*)?/uy;
  const space = /[ \t\r\n]*/y;
  const stack = [];
  let root;
  const start = xml.startsWith('\uFEFF') ? 1 : 0;
  let pos = start;
  let count = 0;
  const fail = (reason) => {
    throw new Error(`Project XML 第 ${pos + 1} 个字符附近${reason}，请用 Project 重新另存为 XML。`);
  };
  function consume(re) {
    re.lastIndex = pos;
    const match = re.exec(xml);
    if (!match) fail('缺少合法的 XML 名称');
    pos = re.lastIndex;
    return match[0];
  }
  function until(mark, prefixLength) {
    const end = xml.indexOf(mark, pos + prefixLength);
    if (end < 0) fail('标记未结束');
    const body = xml.slice(pos + prefixLength, end);
    pos = end + mark.length;
    return body;
  }
  while (pos < xml.length) {
    const current = stack.at(-1);
    if (xml[pos] !== '<') {
      const end = xml.indexOf('<', pos);
      const part = xml.slice(pos, end < 0 ? xml.length : end);
      if (part.includes(']]>')) fail('出现非法的 ]]>');
      if (current) current.node.text += decode(part);
      else if (/[^ \t\n\r]/.test(part)) fail('根节点之外有多余内容');
      pos += part.length;
      continue;
    }
    if (xml.startsWith('<!--', pos)) {
      const body = until('-->', 4);
      if (body.includes('--') || body.endsWith('-')) fail('XML 注释无效');
      continue;
    }
    if (xml.startsWith('<![CDATA[', pos)) {
      if (!current) fail('CDATA 不在元素中');
      current.node.text += until(']]>', 9);
      continue;
    }
    if (xml.startsWith('<?', pos)) {
      const at = pos;
      const body = until('?>', 2);
      if (!/^[\p{L}_][\p{L}\p{N}_.-]*(?:\s|$)/u.test(body)) fail('处理指令无效');
      if (/^xml(?:\s|$)/i.test(body) && (at !== start ||
          !/^xml\s+version\s*=\s*(['"])1\.0\1(?:\s+encoding\s*=\s*(['"])UTF-?(?:8|16(?:LE|BE)?)\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*$/i.test(body))) {
        fail('声明无效或编码不支持');
      }
      continue;
    }
    if (xml.startsWith('<!', pos)) fail('不允许 DTD、外部实体或其他声明');
    if (xml.startsWith('</', pos)) {
      pos += 2;
      const closeStart = pos - 2;
      if (consume(name) !== current?.node.qname) fail('结束标签不匹配');
      consume(space);
      if (xml[pos++] !== '>') fail('结束标签无效');
      current.node.closeStart = closeStart;
      current.node.end = pos;
      current.node.text = current.node.text.trim();
      stack.pop();
      continue;
    }

    if (root && !current) fail('存在多个根节点');
    if (stack.length >= 128 || ++count > 2_000_000) fail('层级过深或节点过多');
    const tagStart = pos++;
    const qname = consume(name);
    const attrs = Object.create(null);
    let namespaces = current?.namespaces ?? new Map([['', ''], ['xml', XML_NS]]);
    let prefixed = false;
    while (pos < xml.length) {
      const ws = consume(space);
      if (xml[pos] === '>' || xml[pos] === '/') break;
      if (!ws) fail('属性间缺少空格');
      const key = consume(name);
      if (Object.hasOwn(attrs, key)) fail('属性重复');
      consume(space);
      if (xml[pos++] !== '=') fail('属性缺少等号');
      consume(space);
      const quote = xml[pos];
      if (quote !== '"' && quote !== "'") fail('属性值缺少引号');
      const raw = until(quote, 1);
      if (raw.includes('<')) fail('属性值含非法字符');
      attrs[key] = decode(raw);
      if (key === 'xmlns' || key.startsWith('xmlns:')) {
        const prefix = key === 'xmlns' ? '' : key.slice(6);
        if ((prefix && !attrs[key]) || prefix === 'xmlns' || attrs[key] === 'http://www.w3.org/2000/xmlns/' ||
            (prefix === 'xml') !== (attrs[key] === XML_NS)) fail('命名空间声明无效');
        if (namespaces === current?.namespaces) namespaces = new Map(namespaces);
        namespaces.set(prefix, attrs[key]);
      } else if (key.includes(':')) prefixed = true;
    }
    if (prefixed) {
      const used = new Set();
      for (const key of Object.keys(attrs)) {
        if (!key.includes(':') || key.startsWith('xmlns:')) continue;
        const [prefix, attr] = key.split(':');
        if (!namespaces.has(prefix)) fail('属性的命名空间未声明');
        const canonical = namespaces.get(prefix) + '\0' + attr;
        if (used.has(canonical)) fail('命名空间属性重复');
        used.add(canonical);
      }
    }
    const selfClosing = xml[pos] === '/';
    if (selfClosing) pos++;
    if (xml[pos++] !== '>') fail('开始标签无效');
    const sep = qname.indexOf(':');
    const ns = namespaces.get(sep < 0 ? '' : qname.slice(0, sep));
    if (ns === undefined) fail('命名空间未声明');
    const local = qname.slice(sep + 1);
    if (!current && (local !== 'Project' || (ns && ns !== MSPDI))) fail('根节点不是 MS Project');
    const node = {
      name: !current || ns === root.namespace ? local : `{${ns}}${local}`,
      qname, namespace: ns, attrs, children: [], text: '', start: tagStart, openEnd: pos,
      closeStart: selfClosing ? pos - 2 : null, end: selfClosing ? pos : null, selfClosing,
    };
    if (current) current.node.children.push(node);
    else root = node;
    if (!selfClosing) stack.push({ node, namespaces });
  }
  if (!root || stack.length) fail('缺少完整的 Project 根节点');
  return root;
}
