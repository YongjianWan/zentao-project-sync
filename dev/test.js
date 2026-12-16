/** 仅发现本仓库 test 下的用例，避免把解压包、基准版本等开发副本重复计入结果。 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../scripts/config.js';
const tests = fs
  .readdirSync(new URL('../test/', import.meta.url))
  .filter((f) => f.endsWith('.test.js'))
  .sort();
if (!tests.length) throw new Error('未找到本仓库的测试。');
const child = spawnSync(process.execPath, ['--test', ...tests.map((f) => 'test/' + f)], {
  cwd: ROOT,
  stdio: 'inherit',
  windowsHide: true,
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
