/**
 * zentao-sync.exe 的入口（bun build --compile 从这里打包）。
 *
 * argv 规则：被 node / bun 直接运行时是 [node, 脚本路径, 参数…]；bun 编译成 exe
 * 后是 [bun, 虚拟脚本路径, 参数…]（虚拟路径不在磁盘上，用它区分两种情况）。
 * 这里统一成 [程序, 脚本, 参数…]，再交给 sync.js 的 main。
 *
 * 另外把 exe 路径记到 ZENTAO_SYNC_EXE：login 另开窗口时要重新拉起自己。
 */
import fs from 'node:fs';
import path from 'node:path';
import { main } from './sync.js';

process.env.ZENTAO_SYNC_EXE = process.execPath;

// 用户参数从哪起：argv[1] 是磁盘上真实存在的脚本路径时（`node scripts/cli.js xxx`），
// 参数从 argv[2] 起；否则是编译后的 exe（bun 编译的 argv 是 [bun, 虚拟路径, 参数…]，
// 那个虚拟路径映射在内存文件系统里、磁盘上不存在），从 argv[1] 起。
const scriptArg = process.argv[1];
const scriptOnDisk = scriptArg && fs.existsSync(scriptArg);
const userArgs = process.argv.slice(scriptOnDisk ? 2 : 1);
const argv = [process.execPath, process.execPath, ...userArgs];

main(argv, { self: [process.execPath] })
  .then((code) => process.exit(code ?? 0))
  .catch((e) => {
    console.error(`[sync] 失败：${e?.message || e}`);
    process.exit(1);
  });
