/**
 * 只运行本地集成用例，数据和禅道接口均由测试创建。
 * 不继承禅道配置，避免开发机上的 Profile、站点或路径影响演示。
 */
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../scripts/config.js';

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^ZENTAO(?:_|$)/i.test(key)));
env.ZENTAO_SYNC_DATA = path.join(os.tmpdir(), 'zentao-demo-' + randomUUID());
console.log('离线演示使用模拟任务和本地接口，不访问真实禅道，不修改个人排期。');
const result = spawnSync(process.execPath, ['--test', 'test/sync.test.js'], {
  cwd: ROOT, env, stdio: 'inherit', windowsHide: true,
});
if (result.error) console.error('请检查 Node.js 和 test/sync.test.js 是否可用。');
process.exitCode = result.status ?? 1;
