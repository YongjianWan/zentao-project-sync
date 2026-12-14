/**
 * 生成可交付的 skill 包：
 *   skill/zentao-project-sync/    ← 同事拿到 zip 解压后直接用（自包含：脚本 + 示例配置 + 说明）
 *   dist/zentao-project-sync-skill.zip
 *
 * skill/zentao-project-sync/ 里的 SKILL.md、INSTALL.md 是手写的真源；脚本、
 * vendor/dproject、config.example.json 由本脚本从仓库源拷过去（覆盖同名文件，不删别的）。
 * 数据目录默认 ~/.zentao-sync，脚本目录里不落任何真实数据。
 *
 * 用法：node build-skill.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './config.js';

const SKILL_DIR = path.join(ROOT, 'skill', 'zentao-project-sync');
const DIST_DIR = path.join(ROOT, 'dist');
const ZIP_NAME = 'zentao-project-sync-skill.zip';

const SCRIPTS = ['sync.js', 'config.js', 'zentao-rest.js', 'mspdi.js', 'check_mspdi.py', 'demo.js', 'prepare-test-tasks.js', 'simulate-project-edit.js'];

function copyFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) copyFile(s, d);
  }
}

function buildSkillDir() {
  if (!fs.existsSync(path.join(SKILL_DIR, 'SKILL.md')) || !fs.existsSync(path.join(SKILL_DIR, 'INSTALL.md'))) {
    throw new Error(`skill/zentao-project-sync/ 缺少手写的 SKILL.md 或 INSTALL.md，先补上再生成`);
  }
  for (const s of SCRIPTS) copyFile(path.join(ROOT, s), path.join(SKILL_DIR, s));
  copyDir(path.join(ROOT, 'vendor'), path.join(SKILL_DIR, 'vendor'));
  copyFile(path.join(ROOT, 'config.example.json'), path.join(SKILL_DIR, 'config.example.json'));
  copyFile(path.join(ROOT, 'package.json'), path.join(SKILL_DIR, 'package.json'));
  console.log(`[build-skill] 脚本已同步到 ${SKILL_DIR}`);
}

function buildZip() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const zipPath = path.join(DIST_DIR, ZIP_NAME);
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath);
  // 用 PowerShell 的 Compress-Archive；zip 里顶层目录就叫 zentao-project-sync
  const tmpParent = path.join(DIST_DIR, `_zip-src-${Date.now()}`);
  copyDir(SKILL_DIR, path.join(tmpParent, 'zentao-project-sync'));
  const src = path.join(tmpParent, 'zentao-project-sync').replace(/'/g, "''");
  const dst = zipPath.replace(/'/g, "''");
  execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${src}' -DestinationPath '${dst}' -Force`], { stdio: 'inherit' });
  fs.rmSync(tmpParent, { recursive: true, force: true });
  console.log(`[build-skill] 打包 ${zipPath}（${(fs.statSync(zipPath).size / 1024).toFixed(1)} KB）`);
  return zipPath;
}

buildSkillDir();
buildZip();
