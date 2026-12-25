/**
 * node dev/build.js             Node 源码包 + Windows x64 独立程序及其 Skill 包
 * node dev/build.js --node-only 仅 Node 源码包。无需安装 npm 依赖或外部归档工具。
 * 可通过 BUN_EXE 指定已有的 Bun 1.4.5，不会自行安装或修改 PATH。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { ROOT } from '../scripts/config.js';

const dist = path.join(ROOT, 'dist', 'hexu');
const exe = '合序.exe';
const engine = process.argv.includes('--desktop-engine');
const shared = [
  'README.md',
  'SKILL.md',
  '使用说明.txt',
  'CHANGELOG.md',
  'references/办理步骤.md',
  'references/字段与禅道限制.md',
  'references/异常情况处理.md',
  'references/命令行.md',
  'templates/标准项目计划.mpp',
  'templates/示例项目计划.mpp',
  'templates/填写指南.md',
  'assets/Manrope-OFL.txt',
  'assets/NotoSansSC-OFL.txt',
  'assets/Lucide-LICENSE.txt',
  'vendor/dproject/LICENSE',
  'vendor/dproject/NOTICE.md',
];
const runtimeFiles = [
  'assets/app.js',
  'assets/index.html',
  'assets/icons.js',
  'assets/style.css',
  'assets/ribbon.png',
  'assets/mark.svg',
  'assets/Manrope.ttf',
  'assets/NotoSansSC.ttf',
  'scripts/office-bridge.ps1',
  'vendor/dproject/LICENSE',
  ...shared.filter((n) => n.endsWith('.mpp') || (n.endsWith('.txt') && n.startsWith('assets/'))),
];
function sources(folder, match) {
  return fs
    .readdirSync(path.join(ROOT, folder), { withFileTypes: true })
    .filter((f) => f.isFile() && match.test(f.name))
    .map((f) => folder + '/' + f.name)
    .sort();
}
function nodeFiles() {
  return [
    ...new Set([
      ...shared,
      ...runtimeFiles,
      'assets/hexu.ico',
      'config.example.json',
      'package.json',
      'docs/Product-Design-Spec.md',
      'docs/接口契约.md',
      'docs/开发任务.md',
      'docs/项目现状与沟通确认记录.md',
      'docs/验收记录.md',
      'docs/设计系统.md',
      'dev/build.js',
      'dev/build-windows.js',
      'dev/desktop-smoke.js',
      'dev/desktop-tray-check.js',
      'dev/desktop-tray-check.cs',
      'dev/desktop-directory.js',
      'dev/desktop-bridge-check.js',
      ...sources('windows', /\.(?:cs|config|manifest|wxs|md|txt|ps1)$/),
      'dev/test.js',
      ...sources('dev', /^benchmark[a-z0-9-]*31[.]js$/),
      'dev/browser-studio.js',
      'dev/browser-load.js',
      'dev/studio-fixture.js',
      'dev/fixture31-workspace.js',
      'dev/studio-office.js',
      'dev/mock-site.js',
      'dev/compat-v2.js',
      'dev/office-verify.js',
      ...sources('dev', /^(?:office-31[a-z0-9-]*|fixture31|browser31[a-z0-9-]*)\.(?:js|ps1)$/),
      'dev/office-native301.ps1',
      'dev/office-native301.js',
      'dev/office-boundary301.js',
      'dev/office-fixtures.ps1',
      'dev/office-templates.ps1',
      'dev/edit-example.ps1',
      'dev/verify-dialog.ps1',
      'vendor/dproject/dproject.js',
      'vendor/dproject/package.json',
      ...sources('scripts', /^[a-z0-9-]+\.js$/),
      ...sources('test', /^[a-z0-9.-]+\.test\.js$/),
      ...sources('vendor/dproject/src', /\.js$/),
      ...sources('vendor/dproject/src/types', /\.js$/),
    ]),
  ];
}
function buildExe() {
  const local = path.join(ROOT, 'dist/build-tools/node_modules/@oven/bun-windows-x64/bin/bun.exe');
  const bin = process.env.BUN_EXE || (fs.existsSync(local) ? local : 'bun');
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'hexu-build-'));
  const out = path.join(staging, 'hexu.exe'),
    app = path.join(staging, 'entry.js');
  const ico = path.join(staging, 'hexu.ico'),
    compiler = path.join(staging, 'bun.exe');
  const resources = Object.fromEntries(
    runtimeFiles.map((rel) => [rel, fs.readFileSync(path.join(ROOT, rel)).toString('base64')])
  );
  try {
    const flags = [
      'build',
      '--compile',
      '--target=bun-windows-x64',
      '--no-compile-autoload-dotenv',
      '--no-compile-autoload-bunfig',
      ...(engine ? [] : ['--windows-hide-console']),
      '--windows-title=Hexu Project Sync',
      '--windows-version=3.1.7.0',
      '--windows-icon=' + ico,
    ];
    if (fs.existsSync(bin)) {
      fs.copyFileSync(bin, compiler, fs.constants.COPYFILE_EXCL);
      flags.push('--compile-executable-path=' + compiler);
    }
    fs.copyFileSync(path.join(ROOT, 'assets/hexu.ico'), ico);
    const from = JSON.stringify(path.join(ROOT, engine ? 'scripts/windows-host.js' : 'scripts/studio.js').replaceAll('\\', '/'));
    fs.writeFileSync(
      app,
      (engine ? 'import {serveDesktop} from ' : 'import {launch} from ') +
        from +
        ';\nglobalThis.hexuResources=' +
        JSON.stringify(resources) +
        (engine
          ? ";\nif(process.argv.includes('--version'))console.log('3.1.7');else serveDesktop().then(()=>process.exit(0),()=>process.exit(1));"
          : ';\nlaunch().catch(e=>{console.error(e.message);process.exitCode=1});')
    );
    execFileSync(bin, [...flags, '--outfile=' + out, app], {
      cwd: ROOT,
      stdio: 'inherit',
      windowsHide: true,
    });
    const actual = execFileSync(out, ['--version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    }).trim();
    if (actual !== JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'))).version)
      throw new Error('构建版本不符');
    fs.copyFileSync(out, path.join(dist, engine ? 'Hexu.Service.exe' : exe));
  } finally {
    for (const target of [out, app, ico, compiler]) if (fs.existsSync(target)) fs.unlinkSync(target);
    fs.rmdirSync(staging);
  }
}
// ZIP32。路径用正斜杠和 UTF-8，固定归档时间，兼容 Windows 资源管理器和跨平台解压工具。
// Node 22 之前的 zlib 没有 crc32。保留同等算法供 Node 18/20 打包。
function crc32(bytes) {
  if (zlib.crc32) return zlib.crc32(bytes);
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(name, entries) {
  const blocks = [];
  const directory = [];
  let offset = 0;
  for (const entry of entries) {
    const source = path.join(entry === exe ? dist : ROOT, entry);
    if (!fs.lstatSync(source).isFile()) throw new Error('请检查打包所需文件 ' + entry);
    const bytes = fs.readFileSync(source);
    const data = zlib.deflateRawSync(bytes, { level: 6 });
    const filename = Buffer.from(entry);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8
    local.writeUInt16LE(8, 8); // DEFLATE
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    blocks.push(local, filename, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(
    directory.reduce((sum, part) => sum + part.length, 0),
    12
  );
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...blocks, ...directory, end]);
  const target = path.join(dist, name);
  const temp = target + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, zip, { flag: 'wx' });
  fs.renameSync(temp, target);
  console.log(
    `[build] ${target}  ${entries.length} 项  SHA-256 ${createHash('sha256').update(zip).digest('hex')}`
  );
}

fs.mkdirSync(dist, { recursive: true });
if (!process.argv.includes('--node-only') && !process.argv.includes('--package-only')) buildExe();
if (!process.argv.includes('--exe-only') && !engine) {
  buildZip('合序-3.1.7-源码与测试.zip', nodeFiles());
  if (!process.argv.includes('--node-only')) buildZip('合序-3.1.7-传统网页启动版.zip', [exe, ...shared]);
}
