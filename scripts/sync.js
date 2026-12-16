import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paths, cliArg, positiveID, loadConfig } from './config.js';
import { runWizard } from './wizard.js';
import { writeReport } from './report.js';
import { openInProject, openWithDefaultApp } from './webui.js';
import { listExecutions, authInfo } from './zentao-rest.js';
import { labels } from './planner.js';
import { config, exportProject, preview, apply } from './engine.js';
import { absolute, serialize, exclusive, read, decode, inspect } from './storage.js';

const usage = `禅道 ↔ Microsoft Project  2.1.0
  start                                  打开本机排期助手（无参数或双击可直接打开）
  login                                  在本机网页登录并选择项目和迭代
  setup                                  重新选择项目和迭代，首次使用自动引导登录
  init --projects=7,9                    首次建立项目白名单，不覆盖已有配置
  doctor [--online=true]                 本地诊断，可选只读验证迭代接口
  executions                             查看允许项目下的迭代
  export [--exec=21] [--out=新文件.xml]    建立新基线，旧文件保留但旧批次停用
  validate --file=排期.xml               离线校验 Project XML
  plan --file=排期.xml                   双向预演，生成清单，不写禅道
    --direction=both|pull|push           双向、只拉到新 XML、只写回
    --resolve=105.deadline=zentao        冲突逐字段选 zentao 或 project，逗号分隔
    --create=7,8 --type=devel            仅创建指定 Project UID 的未开始任务
    --link=7:105                         关联同名的未绑定 UID 和禅道 ID
  apply --plan=清单.json [--confirm=码]  涉及真实写入必须确认，输出新 XML
  verify --file=结果.xml                 只读核对，仍有待处理项返回 2

  --no-open                              关闭自动打开文件、报告和浏览器
通用选项  --data=目录  --config=配置路径  --auth=file|cli  --format=text|json
Node 版执行 node scripts/sync.js 命令，Windows 版执行 .\\zentao-sync.exe 命令。
`;
const commands = {
  init: ['projects'],
  doctor: ['online'],
  login: [],
  start: [],
  setup: [],
  executions: [],
  export: ['exec', 'out'],
  validate: ['file'],
  plan: ['file', 'direction', 'resolve', 'create', 'type', 'link', 'manifest'],
  verify: ['file'],
  apply: ['plan', 'confirm'],
  help: [],
};
function optionsOf(argv) {
  const cmd = argv[2] || 'start';
  if (!Object.hasOwn(commands, cmd)) throw new Error('未知命令。请运行 help 查看用法。');
  const allowed = new Set([...commands[cmd], 'data', 'config', 'format', 'auth']);
  const o = {};
  for (let i = 3; i < argv.length; i++) {
    const key = argv[i].split('=')[0].slice(2);
    if (['--no-open', '--no-open=1', '--no-open=true'].includes(argv[i])) {
      if (o.noOpen) throw new Error('--no-open 重复指定。');
      o.noOpen = true;
      continue;
    }
    if (!argv[i].startsWith('--') || !allowed.has(key))
      throw new Error('参数不适用于本命令。请运行 help 查看用法。');
    o[key] = cliArg(key);
    if (!argv[i].includes('=')) i++;
  }
  if (o.auth) process.env.ZENTAO_SYNC_AUTH = o.auth;
  if (!['file', 'cli'].includes(process.env.ZENTAO_SYNC_AUTH ?? 'file'))
    throw new Error('--auth 只接受 file 或 cli。');
  if (o.format && !['text', 'json'].includes(o.format)) throw new Error('--format 只接受 text 或 json。');
  for (const key of {
    plan: ['file'],
    verify: ['file'],
    apply: ['plan'],
    init: ['projects'],
    validate: ['file'],
  }[cmd] ?? []) {
    if (!o[key]) throw new Error('请显式指定 --' + key + '，不自动选择上次文件或清单。');
  }
  if (process.env.ZENTAO_SYNC_NO_OPEN === '1') o.noOpen = true;
  return o;
}
const show = (v) => (v === '' ? '（空）' : v == null ? '（缺失）' : String(v));
const safe = (s) => String(s).replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ');
function describe(p) {
  const { execution: e, plan: d } = p;
  const lines = [
    '项目 ' + e.project + ' · 迭代 ' + e.id + ' ' + e.name,
    '写入禅道 ' +
      p.writeCount +
      ' 个任务，拉取新增 ' +
      d.additions.length +
      ' 个，待处理 ' +
      d.issues.length +
      ' 项',
  ];
  for (const c of d.changes) {
    const prefix = '#' + c.id + ' ' + c.name + '  ';
    for (const dir of ['push', 'pull'])
      for (const [k, v] of Object.entries(c[dir])) {
        const from = dir === 'push' ? c.before[k] : c.file[k];
        lines.push(
          prefix +
            (dir === 'push' ? '写入禅道  ' : '合入 XML  ') +
            labels[k] +
            '  ' +
            show(from) +
            ' → ' +
            show(v)
        );
      }
    if (c.action)
      lines.push(
        prefix +
          '状态 ' +
          c.before.status +
          ' → ' +
          { start: '开始', finish: '完成', activate: '重新激活' }[c.action.kind] +
          '  ' +
          JSON.stringify(c.action.body)
      );
    if (c.agreed.length) lines.push(prefix + '更新比对基线  ' + c.agreed.map((k) => labels[k]).join('、'));
  }
  for (const a of d.additions) lines.push('合入 XML  新增 #' + a.id + ' ' + a.name);
  for (const a of d.links) lines.push('本地关联 UID ' + a.uid + ' → #' + a.id + ' ' + a.name);
  for (const a of d.creates) lines.push('在禅道创建 UID ' + a.uid + '  ' + JSON.stringify(a.body));
  for (const i of d.issues)
    lines.push(
      '待处理 #' +
        i.id +
        ' ' +
        (labels[i.field] || '任务') +
        '  ' +
        i.reason +
        ('base' in i
          ? '  基线 ' +
            show(i.base) +
            '  Project ' +
            show(i.file) +
            '  禅道 ' +
            show(i.zentao) +
            '  [' +
            i.id +
            '.' +
            i.field +
            ']'
          : '')
    );
  // 导入大型项目时，只读的重复提示按原因汇总。真正的写入和冲突始终逐条展示。
  const hints = new Map();
  for (const n of d.notes) {
    if (!hints.has(n.reason)) hints.set(n.reason, []);
    hints.get(n.reason).push(n.id);
  }
  for (const [reason, ids] of hints)
    lines.push(
      '提示  ' +
        reason +
        '  ' +
        ids.length +
        ' 条（' +
        ids.slice(0, 8).join('、') +
        (ids.length > 8 ? '…' : '') +
        '）'
    );
  if (p.manifest) {
    lines.push('清单 ' + p.manifest);
    if (p.writeCount) lines.push('本次将修改真实禅道。请核对以上每项并明确同意后再执行。');
    lines.push('apply --plan="' + p.manifest + '"' + (p.writeCount ? ' --confirm=' + p.confirm : ''));
  } else if (!p.effective && !d.issues.length) lines.push('本次范围内没有待同步的差异。');
  return lines.join('\n');
}
export async function main(argv) {
  if (argv[2] === '--help' || argv[2] === 'help') {
    console.log(usage);
    return 0;
  }
  if (argv[2] === '--version') {
    console.log('2.1.0');
    return 0;
  }
  const cmd = argv[2] || 'start',
    o = optionsOf(argv);
  function output(data, message, code = 0) {
    if (o.format === 'json') console.log(JSON.stringify({ ok: code === 0, command: cmd, code, data }));
    else console.log(safe(message));
    return code;
  }
  switch (cmd) {
    case 'login':
    case 'setup':
    case 'start':
      return runWizard({ mode: cmd, noOpen: !!o.noOpen, format: o.format });
    case 'init': {
      const file = absolute(o.config || process.env.ZENTAO_SYNC_CONFIG || paths().configFile);
      const cfg = {
        allowedProjects: [...new Set(o.projects.split(',').map((v) => Number(positiveID(v, '项目 ID'))))],
      };
      if (path.extname(file).toLowerCase() !== '.json') throw new Error('配置文件需为 JSON 格式。');
      exclusive(file, serialize(cfg));
      return output({ file, ...cfg }, '配置已创建 ' + file + '\n下一步  executions');
    }
    case 'doctor': {
      const cfg = loadConfig();
      const auth = process.env.ZENTAO_SYNC_AUTH ?? 'file';
      const report = {
        auth,
        configured: Boolean(cfg),
        credential: false,
        verified: false,
        dataDir: paths().data,
      };
      if (o.online && !['true', 'false'].includes(o.online)) throw new Error('--online 只接受 true 或 false。');
      try {
        report.credential = Boolean(authInfo());
      } catch (e) {
        report.hint = e.message;
      }
      if (o.online === 'true' && cfg && report.credential) {
        const all = await listExecutions();
        report.verified = true;
        report.visible = all.filter((e) => cfg.allowedProjects.includes(Number(e.project))).length;
      }
      return output(
        report,
        [
          '数据目录 ' + report.dataDir,
          '身份来源 ' + auth,
          '配置 ' + (cfg ? '已就绪' : '未找到，请打开排期助手（setup）选择项目'),
          report.hint ||
            (report.verified ? '只读验证成功，可见迭代 ' + report.visible + ' 个' : '找到了凭据，尚未联网验证'),
        ].join('\n'),
        cfg && report.credential ? 0 : 2
      );
    }
    case 'executions': {
      const cfg = config();
      const all = (await listExecutions())
        .filter((e) => cfg.allowedProjects.includes(Number(e.project)))
        .map(({ id, name, project, begin, end, status }) => ({ id, name, project, begin, end, status }));
      return output(
        all,
        all.length
          ? '迭代 ID | 名称 | 项目 ID | 开始 | 结束 | 状态\n' +
              all.map((e) => Object.values(e).join(' | ')).join('\n')
          : '白名单项目下没有可见迭代，请核对权限和项目 ID。'
      );
    }
    case 'export': {
      const r = await exportProject(o.exec, o.out);
      if (!o.noOpen && o.format !== 'json') r.opened = await openInProject(r.file);
      return output(
        r,
        [
          '已导出 ' + r.total + ' 条任务  ' + r.file,
          ...(r.warnings || []),
          ...(r.opened === undefined
            ? []
            : [
                r.opened
                  ? '已请求 Microsoft Project 打开文件。'
                  : '未能自动打开，请在 Project 中选择“文件 → 打开”。',
              ]),
          '用 Project 打开并另存为 XML 后，运行 plan --file="另存后的路径"。',
        ].join('\n')
      );
    }
    case 'validate': {
      const r = inspect(decode(read(absolute(o.file), 'xml')));
      const d = {
        tasks: r.tasks.filter((t) => t.uid && !t.isNull).length,
        linked: r.tasks.filter((t) => t.zentaoID).length,
        batch: Boolean(r.syncId),
      };
      return output(
        d,
        'XML 结构校验通过，共 ' +
          d.tasks +
          ' 条任务，关联 ' +
          d.linked +
          ' 条。' +
          (d.batch ? '' : '未找到同步批次，不能直接预演。')
      );
    }
    case 'verify':
    case 'plan': {
      const { direction = 'both', resolve, create, type, link } = o;
      const check = cmd === 'verify';
      const p = await preview(o.file, { direction, resolve, create, type, link }, o.manifest, check);
      let message = describe(p);
      if (!check) {
        try {
          p.report = writeReport(p);
          message += '\n预演报告 ' + p.report;
          if (!o.noOpen && o.format !== 'json') {
            p.opened = await openWithDefaultApp(p.report);
            if (!p.opened) message += '\n请在浏览器里打开上面的预演报告。';
          }
        } catch {
          p.reportWarning = '本机报告未能保存，请检查目录权限。请先核对逐项差异。';
          message += '\n' + p.reportWarning;
        }
      }
      return output(p, message, p.plan.issues.length || (check && p.effective) ? 2 : 0);
    }
    case 'apply': {
      const r = await apply(o.plan, o.confirm);
      const lines = r.results.map(
        (t) =>
          '#' +
          t.id +
          ' ' +
          labels[t.field] +
          '  目标 ' +
          show(t.target) +
          '  读回 ' +
          show(t.read) +
          '  ' +
          (t.ok ? '一致' : '失败')
      );
      for (const f of r.failures)
        lines.push('已中止  ' + f.message + '  请检查日志和禅道现值后重新预演，勿直接重试。');
      for (const link of r.links)
        lines.push(
          (r.file ? '新建并关联 UID ' : '待核对 UID ') +
            link.uid +
            ' → #' +
            link.id +
            (r.file ? '' : '  核对身份后用 --link=' + link.uid + ':' + link.id)
        );
      if (r.file)
        lines.push(
          '写回 ' +
            r.written +
            ' 个，新建 ' +
            r.created +
            ' 个，拉取更新 ' +
            r.pulled +
            ' 个，拉取新增 ' +
            r.imported +
            ' 个。',
          '请继续使用新文件  ' + r.file,
          '核对  verify --file="' + r.file + '"'
        );
      if (r.issues.length) lines.push('仍有 ' + r.issues.length + ' 项未解决，详见预演。');
      lines.push('运行记录  ' + r.journal);
      return output(r, lines.join('\n'), r.failures.length || r.issues.length ? 2 : 0);
    }
  }
}
export function run(argv) {
  main(argv)
    .then((code) => {
      process.exitCode = code ?? 0;
    })
    .catch((e) => {
      const message = safe(e.message || '操作失败，请检查输入和权限。');
      if (argv.includes('--format=json') || argv[argv.indexOf('--format') + 1] === 'json') {
        console.log(
          JSON.stringify({ ok: false, code: 1, error: { message, http: e.http, uncertain: e.uncertain } })
        );
      } else console.error('未完成  ' + message);
      process.exitCode = 1;
    });
}
const script = fileURLToPath(import.meta.url);
if (
  path.basename(script) === 'sync.js' &&
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fs.existsSync(script) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(script)
)
  run(process.argv);
