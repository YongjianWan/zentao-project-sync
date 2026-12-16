/**
 * 生成可交付的 skill 包。
 *
 * 同事只装这一个文件夹：SKILL.md、zentao-sync.exe、config.example.json、README.md。
 * exe 由 bun build --compile 从 scripts/cli.js 编出（Windows x64），里面包含运行环境
 * 和 scripts/ + vendor/dproject 的全部代码，同事电脑上什么都不用装。
 *
 * 流程：先编 exe → 拷进临时目录 → 用 Windows 自带 tar.exe 打 zip（正斜杠路径）→
 * 清理临时目录。exe 和 zip 都不进 git（dist/ 已在 .gitignore）。
 *
 * 用法：node dev/build.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../scripts/config.js';

const DIST_DIR = path.join(ROOT, 'dist');
const EXE_NAME = 'zentao-sync.exe';
const ZIP_NAME = 'zentao-project-sync.zip';
// 发给同事的文件（其余一律不进包）
const PACK_FILES = ['SKILL.md', 'README.md', 'config.example.json', 'CHANGELOG.md'];
// 整目录进包（目录里的文件全带）
const PACK_DIRS = ['references'];

function buildExe() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const exePath = path.join(DIST_DIR, EXE_NAME);
  if (fs.existsSync(exePath)) fs.rmSync(exePath);
  execFileSync('bun', [
    'build', '--compile',
    '--target=bun-windows-x64',
    `--outfile=${exePath}`,
    path.join(ROOT, 'scripts', 'cli.js'),
  ], { stdio: 'inherit', cwd: ROOT });
  if (!fs.existsSync(exePath)) throw new Error('bun build 没有产出 exe，停止');
  console.log(`[build] exe ${exePath}（${(fs.statSync(exePath).size / 1024 / 1024).toFixed(1)} MB）`);
  return exePath;
}

function buildZip(exePath) {
  const zipPath = path.join(DIST_DIR, ZIP_NAME);
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath);
  // 每次新建临时目录
  const tmpParent = path.join(DIST_DIR, `.zip-src-${Date.now()}`);
  fs.mkdirSync(tmpParent, { recursive: true });

  for (const f of PACK_FILES) {
    const src = path.join(ROOT, f);
    if (!fs.existsSync(src)) throw new Error(`${src} 不存在，停止`);
    fs.copyFileSync(src, path.join(tmpParent, f));
  }
  for (const d of PACK_DIRS) {
    const srcDir = path.join(ROOT, d);
    if (!fs.existsSync(srcDir)) throw new Error(`${srcDir} 不存在，停止`);
    const destDir = path.join(tmpParent, d);
    fs.mkdirSync(destDir, { recursive: true });
    for (const f of fs.readdirSync(srcDir)) {
      const src = path.join(srcDir, f);
      if (!fs.statSync(src).isFile()) throw new Error(`${src} 不是文件，references 下不放子目录，停止`);
      fs.copyFileSync(src, path.join(destDir, f));
    }
  }
  fs.copyFileSync(exePath, path.join(tmpParent, EXE_NAME));

  // Windows 自带 tar.exe（System32 下的 bsdtar）打包，路径用正斜杠（unzip 不再警告）。
  // 不用 PATH 里的 tar：Git Bash 的 GNU tar 不认 -a，也不在 Windows 上默认存在。
  // --options hdrcharset=UTF-8：zip 头写 UTF-8 标志位，中文文件名（references/ 下的文件）
  // 在别的解压工具里也显示正常；不加时 bsdtar 把中文名按本地代码页写，换台机器打开是乱码。
  const tarExe = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'tar.exe')
    : 'tar';
  if (!fs.existsSync(tarExe) && tarExe !== 'tar') throw new Error(`找不到 ${tarExe}，停止`);
  const memberPaths = [...PACK_FILES, ...PACK_DIRS, EXE_NAME].map((p) => p.split(path.sep).join('/'));
  execFileSync(tarExe, ['--options', 'hdrcharset=UTF-8', '-a', '-c', '-f', zipPath, '-C', tmpParent, ...memberPaths], { stdio: 'inherit' });
  fs.rmSync(tmpParent, { recursive: true, force: true });
  if (!fs.existsSync(zipPath)) throw new Error('tar 没有产出 zip，停止');
  console.log(`[build] zip ${zipPath}（${(fs.statSync(zipPath).size / 1024 / 1024).toFixed(1)} MB）`);
  return zipPath;
}

const exe = buildExe();
buildZip(exe);
