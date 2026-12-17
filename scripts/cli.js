// Windows 双击入口和 Node 源码入口共用同一个从 Project 出发的流程。
import { launch } from './studio.js';
launch().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
