# 禅道 ↔ MS Project 排期同步

用 MS Project 排期、用禅道记进度的同事，可以用这个工具让两边的排期保持一致：

- 把禅道里一个迭代的任务导出成 MS Project 能打开的文件；
- 在 Project 里改完排期后，把改动写回禅道。写回前先列出要改的内容，确认后才写。

这个工具是一个 skill，通过 AI 助手（Claude Code、DSH 等）使用：装好后对 AI 说「把禅道导出到 Project」或「把 Project 里改的排期同步回禅道」，AI 会按 [SKILL.md](SKILL.md) 带着操作。

## 安装

1. 把整个文件夹复制到 AI 助手的 skill 目录，文件夹名保持 `zentao-project-sync`：
   - Claude Code：`C:\Users\<用户名>\.claude\skills\zentao-project-sync`
   - DSH：`C:\Users\<用户名>\.agents\skills\zentao-project-sync`
2. 重开 AI 助手，说一句「把禅道导出到 Project」。第一次使用时，AI 会检查电脑上有没有 Node.js 和禅道命令行工具，没有的会带着安装，再请你用自己的禅道账号登录。

需要的软件：Node.js 18 或以上、禅道命令行工具 zentao-cli、MS Project 桌面版。

## 目录

| 路径 | 内容 |
|---|---|
| `SKILL.md` | AI 照着执行的步骤 |
| `scripts/` | 同步脚本，入口是 `scripts/sync.js` |
| `vendor/dproject/` | 读写 Project XML 文件的第三方库，随包附带，不用另外安装 |
| `config.example.json` | 配置示例，第一次使用时复制到 `.zentao-sync/config.json` |
| `dev/` | 开发自测用的演示脚本，日常使用用不到，试用包里不带 |

## 开发

- 打试用包：`node dev/build.js`，生成 `dist/zentao-project-sync.zip`，不含 `dev/`。
- 跑完整演示：`ZENTAO_SYNC_DEMO=1 node dev/demo.js`。演示会在配置的 `demoExecution` 迭代里新建 2 条测试任务，跑完自动删除。
