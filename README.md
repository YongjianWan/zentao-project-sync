# 禅道 ↔ MS Project 排期双向同步

用 MS Project 排期、用禅道记进度，两边互相同步。本机没装 MS Project，所以走**文件中转**：

```
禅道（你的项目某个迭代）
   │  node sync.js export --exec=<迭代ID>
   ▼
~/.zentao-sync/out/plan.xml（MSPDI，即 MS Project「另存为 XML」的同款格式）
   │  在 MS Project 里打开、改、另存为 XML
   ▼
~/.zentao-sync/out/plan-edited.xml（或你另存的名字）
   │  node sync.js plan --file=…      ← 预演：列改动、冲突、写不回去的项，产出清单
   │  node sync.js apply --plan=…     ← 正式写回：只执行清单，写完逐字段读回比对
   ▼
禅道
```

反向（禅道 → Project）由 `export` 本身覆盖：禅道里改了什么，下次导出的 XML 里就有。

**两种用法**：用 AI 助手（Claude Code、DSH 等读 SKILL.md 的工具）的话，直接把 skill 包交给它，用自然语言说「把 Project 排期同步到禅道」即可；不用 AI 就照本文直接在终端跑命令。

**安全闸门（做在工具里，不靠人自觉）**：

1. `apply` 只执行先前预演产出的那份清单；不给清单直接拒绝。预演之后禅道或文件又变了的条目，**逐条拒绝并列出**，其余照常。
2. 允许同步的项目是**每个人自己 `config.json` 里的白名单**。没配置、或项目不在白名单里，导出/预演/写回一律拒绝。
3. 演示脚本（会在禅道里新建任务）必须显式开关 `ZENTAO_SYNC_DEMO=1` 才能跑。

---

## 第一次使用（同事视角）

### 1. 装什么

| 依赖 | 说明 |
|---|---|
| Node.js 18+ | https://nodejs.org/ 装 LTS，装完重开终端，`node --version` 验证 |
| zentao-cli | `npm install -g zentao-cli`，装完 `zentao --version` 验证 |
| MS Project（桌面版） | 用来打开导出的 XML、改排期、另存为 XML。ProjectLibre / GanttProject 也能读，但没有验证过真机流程 |
| Python 3（可选） | 多一套 XML 格式校验；没有也能用，`validate` 会自动跳过 |

第三方 XML 库 `dproject` 已经随仓库带在 `vendor/dproject/`，**不需要 `npm install`**。

### 2. 用自己的账号登录

```bash
zentao login --web
```

浏览器里填你自己的禅道地址、账号、密码（AI 不碰密码）。登录成功后：

```bash
zentao token --format=json     # 能出 token 就说明登录成功；输出别外传
```

工具不存密码、不存 token；每次运行都从 `zentao` 命令取当前登录态。**站点地址和账号也不写死在代码里**，换禅道环境只需重新 `zentao login`。

### 3. 建自己的配置（每人一份，不进版本库）

工具的数据目录默认是 `~/.zentao-sync/`（Windows 下即 `C:\Users\<你的用户名>\.zentao-sync`）。可以用 `--data=<目录>` 或环境变量 `ZENTAO_SYNC_DATA` 换地方。

```bash
# 建目录、复制示例配置
mkdir -p ~/.zentao-sync
cp config.example.json ~/.zentao-sync/config.json
```

编辑 `~/.zentao-sync/config.json`：

```json
{
  "allowedProjects": [760],
  "defaultExecution": "821",
  "demoExecution": "821"
}
```

- `allowedProjects`：**你允许同步的项目 ID**，工具只认这几个。白名单外的项目在发出任何写请求之前就会被拒绝。
- `defaultExecution` / `demoExecution`：迭代 ID，可先留空。

查迭代 ID：

```bash
node sync.js executions
```

它只列 `allowedProjects` 下的迭代，输出示例：

```
允许项目：760（来自 C:\Users\<你>\.zentao-sync\config.json）

迭代（execution）列表：
ID  | 名称                 | 项目 | 开始       | 结束       | 状态
----+----------------------+------+------------+------------+-------
763 | 第一迭代 11-02~11-06 | 760  | 2026-11-02 | 2026-11-06 | closed
821 | 第三迭代 11-16~11-27 | 760  | 2026-11-16 | 2026-11-27 | doing
```

把要同步的迭代 ID 填进配置。

### 4. 日常流程

**第一步：导出（禅道 → Project）**

```bash
node sync.js export --exec=<迭代ID>
```

产出 `~/.zentao-sync/out/plan.xml` 和基线 `~/.zentao-sync/state.json`（判断「哪边改过」的依据，别删）。用 MS Project 打开 `plan.xml`，改排期，**另存为 XML**（例如另存到 `plan-edited.xml`）。

**第二步：预演（Project → 禅道，不写）**

```bash
node sync.js plan --file=~/.zentao-sync/out/plan-edited.xml
```

输出两类东西：终端里的逐条差异表，和一份写回清单 `~/.zentao-sync/out/plan-<时间>.json`。看不懂表格就问 AI 助手，让它翻译成「哪条任务哪个字段从什么改成什么、哪些不写、为什么」。

**第三步：写回（只在确认之后）**

```bash
node sync.js apply --plan=~/.zentao-sync/out/plan-<时间>.json
```

- 只执行清单里的条目；清单产出来之后禅道或文件又变了的条目会被点名拒绝，其余照常
- 写完逐字段读回比对，`读回` 与 `写入` 不一致的列出来并标失败（退出码非 0）
- 退出码 0 = 全部成功；2 = 有失败或有被拒条目（输出里写明哪些）

**第四步：复核**

```bash
node sync.js verify --file=~/.zentao-sync/out/plan-edited.xml
```

正常应只剩「冲突」和「不支持」两类；还有「可写」差异说明有东西没写进去。

### 5. 出错时看什么

| 现象 | 处理 |
|---|---|
| `没有配置文件，拒绝…` | 还没建 `~/.zentao-sync/config.json`，按上面第 3 步 |
| `项目 X 不在允许清单 allowedProjects (…) 里` | 白名单没放这个项目。确认要同步就把它加进 `allowedProjects`；不确定就别加 |
| `没有指定迭代` | `export` 要带 `--exec=<迭代ID>`；用 `executions` 查 |
| `调用 zentao CLI 失败` / `zentao token 未返回 token` | 登录态无效，重跑 `zentao login --web` |
| `没有指定清单。正式写回只认…` | 先跑 `plan`，用它产出的清单文件 |
| `清单里记录的文件 … 不存在` | 文件被挪走/改名了；重新 `plan` |
| `预演后禅道该字段已变` / `预演后文件该字段已变` | 安全行为：预演之后有变化。重新 `plan` 生成新清单再写 |
| `XML 里没有带禅道任务 ID 的任务` | 传错了文件，要传本工具导出的文件或其另存版本 |
| `dproject 结构校验：失败` | XML 格式坏了，让 Project 重新另存为 XML |
| `清单版本 N 不认识` | 清单是旧版本工具产出的，重新 `plan` |

---

## 演示（可选，会写禅道的测试任务）

演示会在你的 `demoExecution` 迭代里**新建 2 条**名称以 `[同步原型测试]` 开头的任务，跑完后**自动删除并读回确认**。为防止被随手跑起来，必须显式开关：

```bash
export ZENTAO_SYNC_DEMO=1          # Windows PowerShell: $env:ZENTAO_SYNC_DEMO="1"
node demo.js
```

演示覆盖：建任务 → 导出 → 模拟改文件 → 预演 → 中途在禅道改同一字段 → 写回（该条被拒、其余照写）→ 预演后文件又变 → 再写回（该条被拒）→ 复核 → 删除测试任务。没开开关时 `demo.js`、`prepare-test-tasks.js`、`simulate-project-edit.js` 全部拒绝执行（退出码 1）。

演示脚本本机实测在禅道 22.2 上跑通（见本文末「验证记录」）。**演示任务会真实写进你的禅道**，请只在测试迭代里跑，并确认配置里 `demoExecution` 指向的就是它。

---

## 字段映射

### 双向（Project 与禅道都能改，写回已验证）

| 禅道字段 | MSPDI | 说明 |
|---|---|---|
| `estStarted` 预计开始 | `<Start>` | 日期，取 `YYYY-MM-DD` |
| `deadline` 截止日期 | `<Finish>` / `<Deadline>` | 禅道截止日不能晚于迭代结束日，否则写回被拒 |
| `estimate` 预计工时(h) | `<Work>` / `<Duration>` | 小时 ↔ PTnHnM0S |
| `left` 预计剩余(h) | `<RemainingWork>` | 进行中任务不能写 0（要完成请走完成度 100） |
| `consumed` 已消耗(h) | `<ActualWork>` | **只能增不能减** |
| `assignedTo` 指派人 | Assignment → Resource | 资源名 = 禅道账号 |
| 完成度 `progress`（派生） | `<PercentComplete>` | 禅道 progress 是派生的，不能直写；100% → `finish`，<100% → `activate` |

### 单向

| 方向 | 字段 | 说明 |
|---|---|---|
| 禅道 → Project | 任务名称 | 写进 `<Name>`，同时写 Text2 保留原名 |
| 禅道 → Project | 任务 ID | Text1 自定义字段（FieldID 188743731） |
| 禅道 → Project | 父任务/层级 | `<OutlineLevel>` 结构，改动不回写 |
| 禅道 → Project | `pri` 优先级 | `<Priority>`，改动不回写 |
| Project → 禅道 | 完成百分比 100% | 触发「完成」，禅道侧置 done、剩余清零 |
| Project → 禅道 | 完成百分比 <100%（原 done） | 触发 `activate` 退回 doing |

### 不支持（同步不了，输出里会列出来，不会悄悄丢）

| 条目 | 原因 |
|---|---|
| 任务依赖（前置/后置，PredecessorLink） | 禅道 22.2 开源版没有依赖接口 |
| 直接改状态 status / 进度 progress | REST PUT 静默忽略（返回 success，读回不变）；只能经 start/finish/activate 推 |
| 已消耗工时下降 | 禅道「总计消耗」只增不减 |
| 进行中任务剩余工时 = 0 | 禅道拒绝，完成必须走 finish |
| 跨迭代移动任务 | 无可用接口 |
| 任务名称改名 | 原型不回写名称（Text2 保留原名可对照） |
| 任务层级/父任务变动 | 无接口 |
| 描述 `desc`（HTML）、模块、关联需求 | 不动（desc 是 HTML，写回容易破坏原格式） |
| closed / cancel 终态任务的状态回退 | 无接口，也不该做 |
| Project 独有：资源费率/成本、日历变更、约束类型、实际工期、基线 | 原型不读 |

---

## 依赖与设计选择

| 选择 | 理由 |
|---|---|
| **MSPDI XML**（不是 .mpp） | .mpp 是二进制私有格式；MSPDI 是 Project 原生「另存为 XML」格式，ProjectLibre / GanttProject / MPXJ 都能读，离线可校验 |
| 禅道 ID 放 **Text1 自定义字段** | Project 内置「文本1」列，用户乱改也动不到它；不用 `<UID>` 是因为 Project 会重排 UID |
| 日历 **周一至周五 8h/天** | 禅道按工时记，Project 按工期×每日工时算；换算基准必须一致，否则工期翻倍 |
| 日期 `YYYY-MM-DDT08:00:00` 无时区后缀 | 加 `Z` 会按 UTC 落小时，跨时区打开时间漂 |
| **dproject** 随仓库带在 `vendor/dproject/` | 第三方 MSPDI 解析器，MIT，零依赖；同事拿包即用，不必 npm install |
| **Python ElementTree** 做第二套校验 | 独立实现交叉验证；没有 Python 自动跳过 |
| 写回走 **REST v2，不走 zentao CLI** | CLI 0.4.4 的 `task update` 拒收 left/consumed/realStarted（2009）；REST PUT 实测能写 |
| **写回清单（manifest）作为闸门** | 预演产出 `out/plan-<时间>.json`，记录每条的目标值与预演时的禅道/文件值；`apply` 只认它并逐条复核，模型没法绕过 |
| **配置放数据目录，不进仓库** | 每人一份白名单，仓库里只有 `config.example.json` |

---

## 验证记录（2026-12-14，禅道 22.2，项目 760 迭代 821）

| 结论 | 证据 |
|---|---|
| 导出 → 两套解析器校验通过 | `validate --file=out/plan.xml`：dproject 通过，Python `[PASS]`（92 任务，92/92 带禅道 ID） |
| 预演产出清单，apply 只执行清单 | demo 输出：先 `plan`，再从清单目录拿 `plan-<时间>.json` 调 `apply` |
| 预演后禅道改字段 → 该条拒绝、其余照写、被拒值未被覆盖 | demo 标准 3 环节：1028x 演示B 预计开始被点名拒绝，读回 `2026-11-19（未被覆盖）`；演示A 5 条条目照常写入 |
| 预演后文件又变 → 该条拒绝 | demo 标准 3 后半：演示A 预计工时文件 +1h，同一清单再 apply，该条被点名拒绝 |
| 没有清单直接 apply → 拒绝（退出码 1，无写请求） | demo 标准 1 环节 |
| 白名单外项目 → 在发出写请求前拒绝 | demo 标准 4 环节：执行 643（项目 536）被拒「项目 536 不在允许清单 allowedProjects (760) 里」 |
| 演示脚本无开关拒绝执行 | `node demo.js` / `prepare-test-tasks.js` / `simulate-project-edit.js` 退出码 1 |
| 写回后读回逐字段比对 | demo apply 环节 `✓ 对上`（预计开始/截止/工时/指派人/start） |
| 试用包不含个人数据 | 解压后搜 32 位 hex token、`3156`、`wan19`、`192.168`、`out/` 数据文件均零命中 |

### 读代码推断（未实测）

- MSPDI `FieldID 188743731` = Project 的 Text1：取自社区常用约定，**未在真 Project 里验证「文本1」列确实读得到它**。若真机对不上，换常量即可。
- Project 打开本文件会不会弹「需要修复」：未验证。

### 未验证

- MS Project 真机打开、编辑、另存，全链路（本机无 Project）。
- 跨时区打开文件的时间是否漂。
- 真并发（两人同时导出/写回）只做了顺序冲突演示。
- `zentao login --web` 登录换号后工具自动跟随：代码从 CLI 取 token，逻辑成立，但本机没实测换号。

---

## 文件清单

| 文件 | 作用 |
|---|---|
| `sync.js` | 主命令：`executions` / `export` / `plan` / `apply` / `verify` / `validate` |
| `config.js` | 配置加载（白名单、数据目录、演示开关） |
| `zentao-rest.js` | 禅道 REST v2 读写层（站点/账号/Token 从 `zentao token` 取） |
| `mspdi.js` | 禅道任务 ↔ MSPDI XML 双向转换 |
| `check_mspdi.py` | Python 标准库写的独立结构校验 |
| `vendor/dproject/` | 第三方 MSPDI 解析/序列化库（MIT，随包） |
| `config.example.json` | 配置示例（复制到 `~/.zentao-sync/config.json` 用） |
| `skill/zentao-project-sync/` | 给 AI 助手用的自包含 skill 包（SKILL.md + 脚本副本 + INSTALL.md） |
| `build-skill.js` | 把仓库脚本同步进 skill 目录并打包 `dist/zentao-project-sync-skill.zip` |
| `demo.js` / `prepare-test-tasks.js` / `simulate-project-edit.js` | 演示链路（需 `ZENTAO_SYNC_DEMO=1`） |
| `zentao-api.js` | 前一轮留下的旧 API 层（走 CLI），当前不被引用；按「不删文件」保留 |

### 试用包（给同事）

`node build-skill.js` 产出 `dist/zentao-project-sync-skill.zip`（不进版本库）。包内 `INSTALL.md` 写了 Claude Code 和 DSH 各放哪个目录、怎么装依赖和登录。

---

## 已知限制

1. **MS Project 真机打开：未验证。** 本机没装 Project。格式合法性靠两个独立实现证明；Project 打开时可能有兼容提示。
2. **「模拟 Project 改文件」是脚本改 XML，不是真机操作。** 真实用户在 Project 里改完另存为 XML，同一套 plan/apply 能用。
3. **已消耗工时只能增不能减**：Project 里把实际工时改小，写回会被跳过并说明原因。
4. **完成度只能落两档**：100% 触发 finish，done 任务改回 <100% 触发 activate，中间值不回写。
5. **REST PUT 的两个坑已处理**：不传 `realStarted` 会清空（进行中任务），不传 `pri` 会归 0；写回时回填这两个保护字段。
6. **`/activate` 必须带 `assignedTo`**，否则报「指派给不能为空」。
7. **日期越界**：禅道任务截止日不能晚于迭代结束日。真实数据里本来就有越界任务，导出照实写，写回时会被禅道拒——那是数据本身的问题，不是同步问题。导出时 `<Start>` 用「预计开始」而非「实际开始」；实际开始只在写回时回填 `realStarted`。
8. **冲突策略**：同一任务同一字段自上次同步以来两边都改过 → 本字段不写，列进冲突清单；同一任务其它字段照常。有冲突的任务不推进基线。
9. **删除不处理**：禅道里的任务不在文件里只列出来、不删；文件里新加的任务没有禅道 ID，被忽略。
10. **冲突清单与预演输出另有机器可读清单**（`plan-<时间>.json`），这是 apply 的输入。
11. **前一轮开发中的一次违规**：有小弟为了「清理实验临时文件」删了 13 个自己生成的中间文件，违反任务单「不删文件」。文件是实验抓取、无长期价值，但这是执行错误，如实记录。
