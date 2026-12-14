---
name: zentao-project-sync
description: 在禅道和 MS Project 之间双向同步项目排期：把禅道迭代导出成 MS Project 能打开的 XML（导出禅道到 Project），把同事在 Project 里改完的排期预演核对后写回禅道（把 Project 排期同步到禅道）。当同事说「把 Project 排期同步到禅道」「导出禅道到 Project」「禅道和 Project 对一下排期」「用 Project 排期、用禅道记进度」时使用。写回禅道前必须先预演、给同事看清单、等同事确认，不许直接写。
license: MIT
metadata:
  author: 神思项目组
  keywords: [zentao, 禅道, ms-project, mspdi, 排期, 同步, project]
  version: 0.2.0
---

# 禅道 ↔ MS Project 排期同步

给同事当操作员：先用自然语言把事办完，命令在背后跑。原则只有一条——

**禅道里的排期是真数据。先预演、同事点头、再写回。** 工具会把这个闸门强制住（`apply` 只认事先产出的清单），不靠自觉。

## 0. 先检查环境（第一次用才会缺）

动手前逐项确认，缺什么就带着同事装什么。**不要问同事要密码，不要读、不要打印任何 token 或配置文件内容。**

```bash
node --version            # 需要 18 或以上
zentao --version          # 需要已装 zentao-cli
zentao token --format=json  # 能出 token 就说明已登录
```

| 缺什么 | 怎么办 |
|---|---|
| Node 没装或版本低于 18 | 让同事去 https://nodejs.org/ 装 LTS 版本；装完重开终端 |
| `zentao` 命令不存在 | `npm install -g zentao-cli`（需要先有 Node）；装完重开终端 |
| `zentao token` 报错或没有 token | 在终端跑 `zentao login --web`，**保持进程运行**，请同事在本机浏览器里用自己的禅道账号登录；成功后重试。浏览器打不开就让他跑 `zentao login --no-browser` 按提示走。同事用浏览器登录完告诉我一声，我再继续 |

注意：`zentao token` 的输出含 token，**不要把它整段贴到对话里或写进任何文件**。只要确认命令能成功即可。

## 1. 数据目录与配置（每人一份，不进版本库）

工具的数据都放 `~/.zentao-sync/`（可以用 `--data=<目录>` 或环境变量 `ZENTAO_SYNC_DATA` 换）。第一次用要建配置：

```bash
node <本skill目录>/sync.js --help   # 确认脚本能跑
```

1. 把本目录的 `config.example.json` 复制到 `~/.zentao-sync/config.json`（Windows 下 `~` 是 `C:\Users\<用户名>`）。
2. 问同事**允许同步哪些项目**（项目 ID）。只把他明确同意的项目 ID 填进 `allowedProjects`。**没配置或项目不在清单里，工具会拒绝导出和写回**——这是故意的，别绕。
3. 帮同事找到迭代 ID：`node <skill目录>/sync.js executions`，列出允许项目下的迭代。让同事挑这次要同步的迭代，填进 `defaultExecution`（日常用）和 `demoExecution`（只有跑演示才用）。

配置里的 `allowedProjects` 是**每个同事自己的白名单**，不要替他把不相关的项目加进去。

## 2. 导出（禅道 → Project）

```bash
node <skill目录>/sync.js export --exec=<迭代ID>
```

产出在 `~/.zentao-sync/out/plan.xml`（MS Project 原生「另存为 XML」格式），同时记一份基线 `~/.zentao-sync/state.json`（判断「哪边改过」的依据）。

告诉同事：用 MS Project（或 ProjectLibre、GanttProject 等能读 MSPDI 的工具）打开这个文件，改排期，**另存为 XML**（文件名随意，例如 `plan-edited.xml` 放在同一目录），然后回来找我。

## 3. 预演（Project → 禅道，不写）

```bash
node <skill目录>/sync.js plan --file=~/.zentao-sync/out/plan-edited.xml
```

命令会产出：
- 终端表格：逐条列出「改了什么」，冲突（两边都改的）、不支持的条目（依赖、改名、优先级等）
- 一个**写回清单**文件 `~/.zentao-sync/out/plan-<时间>.json`

**到这里必须停下来，把清单翻译成同事能看的话**：
- 哪些任务哪个字段从什么改成什么
- 哪些因为冲突不写，为什么
- 哪些字段同步不了（任务依赖、任务改名、优先级、描述不改写……）
- 问一句：确认按这份清单写回禅道吗？

同事说不行或者要改：让他回 Project 改完另存，重新跑 plan（别用旧清单）。

## 4. 写回（只在同事确认之后）

```bash
node <skill目录>/sync.js apply --plan=<第3步产出的清单文件>
```

`apply` 自己会再检查一遍：清单写完之后禅道或文件又变了的条目，**该条拒绝、单独列出来**，其余照常写；写完逐字段读回比对。

跑完告诉同事：写了哪些、被拒了哪些及原因、读回是否全对上。**读回对不上的，一律算这次没成功**，别报成「差不多好了」。

## 5. 复核

```bash
node <skill目录>/sync.js verify --file=~/.zentao-sync/out/plan-edited.xml
```

应该只剩冲突和不支持项。还有「可写」的差异说明有条目没写进去，回去查。

## 硬规矩（每次都要守）

1. **只碰同事自己 `allowedProjects` 里的项目。** 导出、预演、写回都会被工具挡；也不要手工绕过工具直接改禅道。
2. **先预演、同事确认、再写回。** 没有清单不许 apply；同事没说「写吧」，不许 apply。
3. **读回对不上就如实报失败**，不要用「应该没问题了」糊过去。
4. **不碰密码和 token。** 登录让同事自己在浏览器做；token 只由 `zentao` 命令内部用，不要打印、不要保存。
5. **数据目录里的东西（`state.json`、`out/`、配置）不要提交进任何版本库**，那是同事自己的数据。

## 出错时看哪里

| 现象 | 原因与处理 |
|---|---|
| `没有配置文件` / `项目 X 不在允许清单` | 同事还没建 `~/.zentao-sync/config.json`，或项目 ID 没写进去。按第 1 节补，别替他放宽 |
| `调用 zentao CLI 失败` / 没有 token | 登录态丢了，让同事跑 `zentao login --web` |
| `没有指定迭代` | `export` 要带 `--exec=<ID>`，或用 `executions` 子命令看 ID |
| plan 说「文件里没有带禅道任务 ID 的任务」 | 传错文件了：要传**本工具 export 出来的**文件，或在 Project 里基于它的另存版本 |
| apply 说「没有指定清单」 | 先跑 plan，拿它产出的清单文件 |
| apply 里大量条目「预演后…已变」 | 正常的安全行为：预演之后禅道或文件又改了。重新跑 plan 生成新清单 |
| `dproject 结构校验：失败` | Project 存出来的文件有问题（或被别的工具改坏）。让同事重新另存为 XML |

## 同步不了的东西（提前告诉同事）

- **任务依赖（前置/后置）**：禅道 22.2 没有依赖接口，只存在 Project 里，写不回去
- **任务改名**：不回写名称（文件里另存了原名可对照）
- **优先级**：只从禅道导出到 Project，改了不回写
- **描述、模块、关联需求**：不动
- **跨迭代移动任务**：没有接口
- **已消耗工时只能增不能减；进行中任务剩余不能为 0**（要完成就把完成度改成 100）
- **完成度只能落两档**：100% ↔ 未完成（禅道的进度是派生的，没有中间值可写）

## 脚本在哪

本 skill 目录下（和 SKILL.md 同级）：`sync.js`（主命令）、`config.js`、`zentao-rest.js`、`mspdi.js`、`vendor/dproject/`（第三方 XML 库，随包带）、`check_mspdi.py`（可选，有 Python 时的第二套校验）、`demo.js` + `prepare-test-tasks.js` + `simulate-project-edit.js`（演示，默认关闭）。

纯 Node 实现，不需要 npm install。命令都从本 skill 目录跑，或者用绝对路径。
