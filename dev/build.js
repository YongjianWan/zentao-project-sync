/**
 * node dev/build.js             Node 源码包 + Windows x64 独立程序及其 Skill 包
 * node dev/build.js --node-only 仅 Node 源码包。无需安装 npm 依赖或外部归档工具。
 * 可通过 BUN_EXE 指定已有的 Bun，不会自行安装或修改 PATH。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { ROOT } from '../scripts/config.js';

const dist = path.join(ROOT, 'dist');
const exe = 'zentao-sync.exe';
const shared = [
  'SKILL.md',
  'README.md',
  'CHANGELOG.md',
  'config.example.json',
  'references/办理步骤.md',
  'references/字段与禅道限制.md',
  'references/异常情况处理.md',
  'references/命令行.md',
  'vendor/dproject/LICENSE',
  'vendor/dproject/NOTICE.md',
];

// 限定目录、扩展名和固定文档。工作区中的登录态、配置、个人 XML、清单及整个 dist 均不会递归打包。
function sources(dir, pattern) {
  return fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .filter((item) => item.isFile() && pattern.test(item.name))
    .map((item) => dir + '/' + item.name)
    .sort();
}

function nodeFiles() {
  return [
    ...shared,
    'package.json',
    '使用说明.txt',
    'docs/preview.png',
    'docs/Product-Design-Spec.md',
    'docs/verification-2.1.md',
    'dev/build.js',
    'dev/demo.js',
    'dev/benchmark.js',
    'dev/test.js',
    'dev/check_mspdi.py',
    'dev/project-roundtrip.ps1',
    'dev/mock-site.js',
    'dev/browser-flow.js',
    'dev/browser-office.ps1',
    'vendor/dproject/dproject.js',
    'vendor/dproject/package.json',
    ...sources('scripts', /^[a-z0-9-]+\.js$/),
    ...sources('test', /^[a-z0-9.-]+\.test\.js$/),
    ...sources('vendor/dproject/src', /\.js$/),
    ...sources('vendor/dproject/src/types', /\.js$/),
  ];
}

function buildExe() {
  const localBun = path.join(dist, 'build-tools', 'node_modules', '@oven', 'bun-windows-x64', 'bin', 'bun.exe');
  const bun = process.env.BUN_EXE || (fs.existsSync(localBun) ? localBun : 'bun');
  const temp = path.join(dist, 'build-' + randomUUID() + '.exe');
  const flags = [
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    '--windows-hide-console',
    '--windows-title=ZenTao Project Sync',
    '--windows-version=2.1.0.0',
  ];
  // Windows Bun 1.4.5 从中文路径复制自身到编译产物时报 ENOENT。
  // 仅把同一份编译运行时暂存到独立临时目录，原工具路径和目标路径保持不变。
  let staging;
  try {
    if (process.platform === 'win32' && process.arch === 'x64' && /[^\x00-\x7f]/.test(bun)) {
      if (/[^\x00-\x7f]/.test(os.tmpdir())) throw new Error('请将 BUN_EXE 指向不含中文的 Bun 程序路径');
      staging = fs.mkdtempSync(path.join(os.tmpdir(), 'zentao-build-'));
      const runtime = path.join(staging, 'bun.exe');
      fs.copyFileSync(bun, runtime, fs.constants.COPYFILE_EXCL);
      flags.push('--compile-executable-path=' + runtime);
    }
    execFileSync(
      bun,
      [
        'build',
        '--compile',
        '--target=bun-windows-x64',
        ...flags,
        '--outfile=' + temp,
        path.join(ROOT, 'scripts', 'cli.js'),
      ],
      { cwd: ROOT, stdio: 'inherit', windowsHide: true }
    );
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('请用 BUN_EXE 指定 Bun，或运行 node dev/build.js --node-only');
    throw error;
  } finally {
    if (staging) {
      const runtime = path.join(staging, 'bun.exe');
      if (fs.existsSync(runtime)) fs.unlinkSync(runtime);
      fs.rmdirSync(staging);
    }
  }
  if (!fs.statSync(temp).size) throw new Error('Bun 未生成有效的可执行程序');
  if (process.platform === 'win32' && process.arch === 'x64') {
    const version = execFileSync(temp, ['--version'], {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    }).trim();
    const expected = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    if (version !== expected) throw new Error('请检查独立程序的命令入口和 package.json 版本是否一致');
  }
  fs.renameSync(temp, path.join(dist, exe));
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

try {
  if (process.argv.slice(2).some((flag) => flag !== '--node-only'))
    throw new Error('用法 node dev/build.js [--node-only]');
  fs.mkdirSync(dist, { recursive: true });
  buildZip('zentao-project-sync-node.zip', nodeFiles());
  if (!process.argv.includes('--node-only')) {
    buildExe();
    buildZip('zentao-project-sync.zip', [
      '使用说明.txt',
      exe,
      ...shared.filter((f) => !['config.example.json', 'README.md'].includes(f)),
    ]);
  }
} catch (error) {
  console.error('[build] ' + error.message);
  process.exitCode = 1;
}
