// 停用旧版在线演示，保留此入口以便原有调用者看见迁移提示。
console.error('旧版演示已停用。未创建或删除任何任务。请改用 node dev/demo.js 运行离线验证。');
process.exitCode = 1;
