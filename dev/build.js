/**
 * 生成可交付的 skill 包。
 *
 * 仓库根目录本身就是 skill 目录（SKILL.md + README.md + scripts/ + vendor/ + 示例配置），
 * 本脚本把它整个拷到临时目录（剔除 dev/、dist/、node_modules/ 和本地数据），
 * 再打成 dist/zentao-project-sync.zip。同事解压后直接把 zentao-project-sync 文件夹
 * 复制进 AI 助手的 skill 目录即可。
 *
 * 只有 SKILL.md、README.md 是随仓库根手写的；scripts/ 下的代码无需再同步第二份。
 *
 * 用法：node dev/build.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../scripts/config.js';

const DIST_DIR = path.join(ROOT, 'dist');
const ZIP_NAME = 'zentao-project-sync.zip';
// 不进试用包的东西：开发自测、构建产物、依赖目录、本地数据/配置/日志
const EXCLUDE_DIRS = new Set(['.git', 'dev', 'dist', 'node_modules', 'out']);
const EXCLUDE_FILES = new Set(['state.json', 'config.json']);
const EXCLUDE_RE = [/\.log$/i, /^tmp_/];

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      copyTree(path.join(src, entry.name), path.join(dst, entry.name));
    } else if (entry.isFile()) {
      if (EXCLUDE_FILES.has(entry.name) || EXCLUDE_RE.some((re) => re.test(entry.name))) continue;
      fs.copyFileSync(path.join(src, entry.name), path.join(dst, entry.name));
    }
  }
}

function buildZip() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const zipPath = path.join(DIST_DIR, ZIP_NAME);
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath);
  const tmpParent = path.join(DIST_DIR, `.zip-src-${Date.now()}`);
  copyTree(ROOT, path.join(tmpParent, 'zentao-project-sync'));
  const src = path.join(tmpParent, 'zentao-project-sync').replace(/'/g, "''");
  const dst = zipPath.replace(/'/g, "''");
  execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${src}' -DestinationPath '${dst}' -Force`], { stdio: 'inherit' });
  fs.rmSync(tmpParent, { recursive: true, force: true });
  console.log(`[build] 打包 ${zipPath}（${(fs.statSync(zipPath).size / 1024).toFixed(1)} KB）`);
  return zipPath;
}

buildZip();
