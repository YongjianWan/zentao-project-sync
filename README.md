# 禅道 ↔ MS Project 排期同步

用 MS Project 排期、用禅道记进度的同事，可以用这个工具让两边的排期保持一致：

- 把禅道里一个迭代的任务导出成 MS Project 能打开的文件；
- 在 Project 里改完排期后，把改动写回禅道。写回前先列出要改的内容，确认后才写。

这个工具是一个 skill，通过 AI 助手（Claude Code、DSH 等）使用：装好后对 AI 说「把禅道导出到 Project」或「把 Project 里改的排期同步回禅道」，AI 会按 [SKILL.md](SKILL.md) 带着操作。

## 安装

1. 把整个文件夹复制到 AI 助手的 skill 目录，文件夹名保持 `zentao-project-sync`：
   - Claude Code：`C:\Users\<用户名>\.claude\skills\zentao-project-sync`
   - DSH：`C:\Users\<用户名>\.agents\skills\zentao-project-sync`
2. 重开 AI 助手，说一句「把禅道导出到 Project」。第一次使用时，AI 会让你运行 `zentao-sync.exe login`，在弹出的窗口里输自己的禅道账号和密码。

需要的软件：MS Project 桌面版。除此之外不用装任何东西。

## 目录

| 路径 | 内容 |
|---|---|
| `SKILL.md` | AI 照着执行的步骤 |
| `zentao-sync.exe` | 同步工具本体，所有命令都从这里跑 |
| `config.example.json` | 配置示例，第一次使用时复制到 `.zentao-sync/config.json` |

## 开发

- 打包：`node dev/build.js`，先用 bun 编出 `dist/zentao-sync.exe`，再把 exe 和 SKILL.md、README.md、config.example.json 打成 `dist/zentao-project-sync.zip`。exe 和 zip 都不进 git。
- exe 里的代码：`scripts/cli.js`（入口）、`scripts/sync.js`（各子命令）、`scripts/login.js`（登录窗口，调禅道 REST `POST /api.php/v1/tokens` 换令牌）、`vendor/dproject/`（读写 Project XML 的第三方库）。开发时也可以直接用 `node scripts/sync.js <子命令>` 跑同一套代码。
- 跑完整演示：`ZENTAO_SYNC_DEMO=1 node dev/demo.js`。演示会在配置的 `demoExecution` 迭代里新建 2 条测试任务，跑完自动删除。
