// Windows 独立版和 Node 共用入口，不启动控制台子进程，也不需要外部 CLI。
import { run } from './sync.js';
run(process.argv);
