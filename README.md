# 禅道 ↔ Microsoft Project

把一个禅道迭代导出为 Project XML。在 Project 排期后，工具比较上次同步记录、当前文件和禅道现值，把双方的独立改动合在一起。写回前展示清单，完成后生成新的 XML。原文件始终保留。

当前版本 **2.0.0**。已验证 Microsoft Project 16.0 桌面版文件往返和禅道 22.2 只读接口。写入测试使用本机模拟接口。其他站点请先用自己的测试迭代验证写权限和字段行为。

## 先试用

源码版需要 Node.js 18 以上，使用内置模块和随包的 dproject。进入仓库根目录即可执行，不需要 npm install。以下命令不会接触真实禅道。

```sh
node scripts/sync.js help
node dev/demo.js
```

在支持本地 Skill 和终端命令的助手中，把含 [SKILL.md](SKILL.md) 的目录作为 Skill 加载。首次可说「把指定迭代导出为 Project XML」。日常可以说「预演这份 XML，告诉我哪些会写入禅道，哪些会带回 Project」。宿主需要开放本地命令、文件与目标网络能力。没有安装 Skill 的环境也可直接用同一 CLI。所有命令的业务判定都在代码里执行。

## 连接自己的禅道

首次运行先确认允许的项目编号。下列项目 7 和迭代 21 是示例。Windows x64 独立包将 `node scripts/sync.js` 换成 `.\zentao-sync.exe`。

```sh
node scripts/sync.js login
node scripts/sync.js init --projects=7
node scripts/sync.js doctor --online=true
node scripts/sync.js executions
node scripts/sync.js export --exec=21
```

已登录官方禅道 CLI 时，可省略 login，给每条联网命令附加 `--auth=cli`。使用自己的项目和迭代编号。令牌失效时通过 `zentao auth login --web --select` 登录，再执行诊断。数据目录默认是 `~/.zentao-sync`，[首次使用和迁移](references/首次使用.md)说明多账号、多迭代和换机方法。

## 日常同步

1. 用 Project 打开新导出的 XML，修改后另存 XML。已有批次直接预演，重新导出会让旧批次失效。
2. 运行 `node scripts/sync.js plan --file="排期.xml"`。检查写入、拉取、冲突与跳过项。仅拉最新数据加 `--direction=pull`，仅提交本地改动加 `--direction=push`。
3. 对写入逐项确认后执行预演输出的 apply 命令。只读拉取无需确认码。写回会校验文件、登录身份、项目、迭代、基线、清单和服务端变化，并重新读取任务详情。预演到执行之间数据变化时，请重新预演。
4. 用 `node scripts/sync.js verify --file="本次输出的新文件.xml"` 复核。继续编辑新文件。命令返回 2 时仍有待处理事项，按[异常恢复指南](references/异常情况处理.md)核对。

支持名称、开始与完成日期、预计工时、实际工时、剩余工时和指派人。可触发开始、完成和重新激活。禅道新任务可拉到文件中，Project 新行要明确指定 UID 和任务类型才能创建。支持按字段选取冲突来源。保留本地备注和依赖，缺行不自动删除。详细规则见[字段和限制](references/字段与禅道限制.md)。

工具以文件交换为单位，不提供后台实时同步，不直接读写 .mpp。对多人分配、复杂分时工时、自动汇总或手动修改标识等高风险情况，先核对再继续。客户端读回检查不能消除最后一次读与写之间的并发窗口。

## 集成与维护

- 调用方可给业务命令附加 `--format=json`。标准输出包含 ok、command、code、data，失败时包含 error。预演数据中的 plan.changes、additions、creates、links、issues 和 notes 分别表示变更、拉取新增、创建、关联、待处理项和提示。0 表示当前命令成功，1 表示错误，2 表示需要处理。命令成功与整个迭代完成同步需要分别判断。
- `scripts/planner.js` 只做三方比对。`scripts/engine.js` 负责预演、复核、执行与读回。`scripts/storage.js` 管理批次、文件、清单和本地日志。`scripts/mspdi.js`、`merge.js` 和 XML 辅助模块负责 Project 数据。`scripts/zentao-rest.js` 和 `login.js` 负责禅道接口与登录。
- `npm test` 运行全部离线测试。`node dev/benchmark.js` 测量合成任务的处理时间。`dev/project-roundtrip.ps1` 在 Windows PowerShell 5.1 和已安装的 Project 上复验合成场景，已有 Project 进程时会退出。`python dev/check_mspdi.py 文件.xml` 使用独立解析器交叉检查。
- `node dev/build.js --node-only` 生成跨平台源码包。Windows x64 上另备 Bun，执行 `node dev/build.js` 可生成独立程序与两个 Skill 压缩包。使用 BUN_EXE 指定已有 Bun 均可。构建默认不打包个人数据。请核对输出的 SHA-256。
- [版本记录](CHANGELOG.md)列出变更、测试结果、性能口径和迁移注意事项。第三方库与许可见 [dproject](vendor/dproject/NOTICE.md)。
