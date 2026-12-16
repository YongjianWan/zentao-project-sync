import { fileURLToPath } from 'node:url';
import { run } from './sync.js';

// Bun 独立程序的 argv[1] 是虚拟入口；Node 与 Bun 源码入口需连同脚本重启登录窗口。
const script = fileURLToPath(import.meta.url);
const bundled = typeof Bun !== 'undefined' && /^(?:[a-z]:)?[\\/](?:~bun|\$bunfs)[\\/]/i.test(script);
run(process.argv, bundled ? [process.execPath] : [process.execPath, script]);
