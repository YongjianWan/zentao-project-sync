# 禅道 × Microsoft Project

从禅道导出排期，用 Project 编辑，再把双方各自的改动合在一起。写回前可以逐项核对。原文件保留，每次同步生成一份新 XML。

**[下载 Windows 64 位单包](https://github.com/zhujiatengjiyunhudong-a11y/zentao-project-sync/raw/refs/heads/main/downloads/zentao-project-sync.zip)**　·　[首次使用](references/首次使用.md)　·　[异常恢复](references/异常情况处理.md)　·　[校验值](https://github.com/zhujiatengjiyunhudong-a11y/zentao-project-sync/blob/main/downloads/SHA256SUMS.txt)

解压后双击 **zentao-sync.exe**。浏览器会在本机打开排期助手。无需安装禅道 CLI、Node.js、Bun 或 Python，也不用在终端输入命令。需要能访问禅道的账号和网络。编辑排期时需有 Microsoft Project 或兼容的 XML 编辑工具。本包不含 Office，可执行程序未做数字签名。

## 第一次怎么用

1. **登录并选迭代**。粘贴禅道首页链接，在本机页面输入账号和密码。搜索项目和迭代名称，保存选择。
2. **在 Project 排期**。导出并打开任务。改完选择「文件 → 另存为」，文件类型选 XML。不要直接提交 MPP。
3. **核对并同步**。把另存的 XML 拖回网页，核对要写到禅道和要带回文件的两组改动。对冲突字段逐项选择来源，确认后再写入。
4. **下次继续**。打开本次生成的新文件。没有本地编辑时，直接用上次文件查看团队的新进展，不必每次重新导出。

![两端修改同一截止日期时，在页面上选择保留哪个值](docs/preview.png)

图为本机浏览器测试，使用模拟数据。上方摘要按方向统计，下面逐项展示任务和数值。预览阶段不会写入禅道。

## 能同步哪些内容

| 场景 | 助手如何处理 |
|---|---|
| 两端分别改了不同字段 | 合并任务名称、预计开始、截止日期、预计工时、实际工时和剩余工时、指派人。可选择双向、只更新文件或只写禅道 |
| 两端改了同一字段 | 显示上次值和双方当前值，可以选一边或暂不处理 |
| 禅道增加任务 | 合入新副本。已有的本地备注、依赖和任务标识继续保留 |
| Project 新增任务 | 默认留在文件。可以明确选择新建，或在核对身份后关联已有同名任务 |
| 开始、完成和重新激活 | 根据实际与剩余工时、状态等预演具体动作。成功后读回核对 |
| 一边缺行、失去权限、提交中断 | 不推断删除，不自动重试写入。对缺失或未核实的任务保留提示 |

工具通过 XML 交换排期，不在后台持续轮询。多人分配、复杂分时工时和状态变化有额外限制。详见[字段与禅道限制](references/字段与禅道限制.md)。

## 使用 AI 助手

将解压后含有 [SKILL.md](SKILL.md) 的整个目录导入支持本地工具的助手。可以说「打开禅道排期助手，我来选这次要排期的项目」或「核对这份排期，只告诉我两边改了什么」。密码只在本机登录页输入。宿主若不能启动本地应用，可以直接双击使用。

## 维护与验证

本版 **2.1.1** 只改了文档，程序与 2.1.0 相同。2.1.0 合并了上游 [1.2.0 的网页流程](https://github.com/YongjianWan/zentao-project-sync/commit/aff348284f12caf83480b288ca9e756e564f770b) 和本分支的双向引擎。见[对照评估与验证记录](docs/verification-2.1.md)和[变更日志](CHANGELOG.md)。真实禅道 22.2 做了只读验证。写入、创建和断线恢复通过本机模拟接口验证。

<details>
<summary>源码运行、测试与打包</summary>

源码使用 Node.js 18 以上和 [dproject](vendor/dproject/NOTICE.md)。无需安装运行依赖。常规离线测试不访问个人项目。

```sh
node scripts/sync.js start
npm test
node dev/demo.js
node dev/benchmark.js
node dev/build.js --node-only
```

Windows x64 开发机另备 Bun 后运行 `node dev/build.js`，可用 `BUN_EXE` 指定现有二进制文件。产出独立程序、Windows 单包和 Node 源码包。验收通过后才将 Windows 包和 SHA-256 校验值放入 downloads。

`dev/project-roundtrip.ps1` 使用桌面版 Project 复验合成数据。可选的 `npm run test:browser` 需要开发机有 Playwright 和 Chromium，`WEB_TEST_BROWSER` 可指定 Chrome 路径，`SYNC_TEST_EXE` 可指定待测的 Windows 程序。指定 `SYNC_TEST_OFFICE=1` 可以把真实 Project 编辑和重新打开也纳入浏览器验收。已有 Project 进程时该测试会退出，避免干扰用户工作。

[命令行参数](references/命令行.md) · [本机页面规格](docs/Product-Design-Spec.md) · [第三方许可](vendor/dproject/LICENSE)

</details>
