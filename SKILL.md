---
name: zentao-project-sync
display_name: 合序 · 项目同步助手
version: 3.1.6
description: 工程项目从标准 Microsoft Project 主计划发布任务到禅道，核对执行进度、分阶段同步、处理冲突和中断恢复。使用随包提供的合序桌面助手。
license: 内部许可
metadata:
  audience: ai
  validation: offline-checked-live-pending
  version: "3.1.6"
---

# 合序项目同步

Windows 桌面版从安装后的「合序」快捷方式打开。源码包使用 `node scripts/cli.js`。只需路演则在登录页选择「体验离线演示」，命令行可用 `--demo`。模拟数据不触达真实站点。

新项目先登录获取内部人员，用「生成主计划」保存 MPP，按 templates/填写指南.md 编排。已有按标准模板编好的主计划可直接打开。只在经理核实并确认后按文件创建项目、执行、团队和任务。历史绑定从原项目和文件继续。登录、选择、检查、确认都在本机窗口内完成。不要索取明文密码。不要提供从禅道创建 MPP 的第二入口。具体步骤见[办理步骤](references/办理步骤.md)。

用户只要求检查时停在预览。远程写入和主文件替换按当次授权处理，确认前核对账号、项目、执行、字段和变化。结果未核实不得报告成功，勿重复创建或擅改编号。实际工时和状态由禅道填报。详见 references/字段与禅道限制.md 和 references/异常情况处理.md。
