# 禅道 ↔ MS Project 排期同步（维护说明）

本仓库是「禅道 ↔ MS Project 排期同步」skill 的源码仓库，根目录即 skill。给同事的命令、流程和判定规则写在 [SKILL.md](SKILL.md) 和三份 references 里，本文件只讲开发、编译和打包。

## 源码结构

| 路径 | 内容 |
|---|---|
| `SKILL.md` | skill 主说明，同事的 AI 助手照着执行 |
| `references/` | 三份参考文件：首次使用、字段与禅道限制、异常情况处理 |
| `CHANGELOG.md` | 版本记录；版本号与 SKILL.md 表头的 `version`、`metadata.version` 保持一致 |
| `config.example.json` | 配置示例；正常流程由网页保存自动写 `~/.zentao-sync/config.json`，只在高级手动配置时照它复制 |
| `scripts/cli.js` | exe 入口，规整命令行参数后交给 `scripts/sync.js` |
| `scripts/sync.js` | 各子命令（login、setup、executions、export、plan、apply、verify、validate）与三方比对、写回闸门 |
| `scripts/zentao-rest.js` | 禅道 REST v2 读写（任务列表按 pager 分页读全）、登录态读取、项目/迭代列表、实测接口限制 |
| `scripts/login.js` | 网页登录：本机临时网页服务、登录换令牌写 `auth.json`、选项目和迭代写 `config.json` |
| `scripts/webui.js` | 网页服务公共件：一次性口令、只绑 127.0.0.1、Host/Origin 校验、打开浏览器/默认程序、.xml 默认程序探测 |
| `scripts/pages.js` | 登录页、选项目迭代页、结果页的 HTML（样式脚本全内联） |
| `scripts/report.js` | 预演报告的 HTML（单文件、样式内联、不引外部资源） |
| `scripts/config.js` | 配置加载、允许项目校验、数据目录与路径 |
| `scripts/mspdi.js` | 禅道任务 ↔ MSPDI XML 的生成与解析 |
| `vendor/dproject/` | 读写 Project XML 的第三方库，随仓库走，同事不用装依赖 |
| `dev/build.js` | 打包脚本 |
| `dev/demo.js` 等 | 演示与测试脚本，需环境变量 `ZENTAO_SYNC_DEMO=1` 才运行 |

## 开发

开发机需要 Node.js 18 以上。代码只引用 `vendor/` 和 Node 内置模块，没有 npm 依赖，不用 `npm install`。

直接用 Node 跑同一套代码：

```bash
node scripts/sync.js <login|setup|executions|export|plan|apply|verify|validate>
node dev/build.js
```

开发机登录态：`~/.zentao-sync/auth.json` 不存在时，工具会回退到 PATH 里的 `zentao` 命令行工具的已保存登录态；正式交付包里没有这条回退路径。`setup` 要利用这条回退直接进选择页需要 `ZENTAO_SYNC_DEV=1`（只在开发机上用，SKILL.md 不提）。

`--no-open` 或环境变量 `ZENTAO_SYNC_NO_OPEN=1` 关掉 export 打开文件、plan 打开预演报告这两处自动打开；自动化测试和截图时用。

演示脚本会在禅道里新建两条测试任务并跑完整条链路（导出、模拟改动、预演、制造冲突、写回、读回），结束自动删除测试任务：

```bash
ZENTAO_SYNC_DEMO=1 node dev/demo.js
```

演示要求 `config.json` 里的 `allowedProjects` 含演示项目、`demoExecution` 指向一个测试迭代。

## 编译与打包

```bash
node dev/build.js
```

打包做两件事：

1. 用 `bun build --compile --target=bun-windows-x64` 从 `scripts/cli.js` 编出 `dist/zentao-sync.exe`。exe 内含运行环境和 `scripts/`、`vendor/dproject/` 的全部代码。
2. 把 `SKILL.md`、`README.md`、`config.example.json`、`CHANGELOG.md` 和整个 `references/` 目录拷进临时目录，连同 exe 用 Windows 自带的 `System32\tar.exe` 打成 `dist/zentao-project-sync.zip`。zip 内路径用正斜杠。

exe 和 zip 不进版本库，`dist/` 在 `.gitignore` 里。

## 交付包内容

| 文件 | 用途 |
|---|---|
| `SKILL.md` | 主说明 |
| `references/` | 三份参考文件 |
| `CHANGELOG.md` | 版本记录 |
| `config.example.json` | 配置示例 |
| `zentao-sync.exe` | 同步工具本体 |
| `README.md` | 本文件（维护说明，随包附带） |

同事把整个文件夹复制到 AI 助手的 skill 目录、文件夹名保持 `zentao-project-sync`，重开 AI 助手即可使用。

## 改文档时的版本约定

改 `SKILL.md` 表头的 `version` 与 `metadata.version` 时同步改 `CHANGELOG.md` 最新条目，两处与 `CHANGELOG.md` 三者一致。`validation` 按实际验证状态填。

写回清单的格式版本（`MANIFEST_VERSION`，`scripts/sync.js`）改过时，`references/异常情况处理.md` 里「清单版本〈N〉不认识」那一行的 N 要同步改。
