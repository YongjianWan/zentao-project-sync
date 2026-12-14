# 安装说明（给同事）

这个包是「禅道 ↔ MS Project 排期同步」的 AI 技能（skill）。解压后是一个文件夹 `zentao-project-sync/`，里面 `SKILL.md` 是给 AI 看的说明书，其余是脚本。

## 1. 装到 AI 工具的 skill 目录

### Claude Code

把整个 `zentao-project-sync` 文件夹放进下面任一目录：

- 个人用：`~/.claude/skills/zentao-project-sync/`（Windows 是 `C:\Users\<你的用户名>\.claude\skills\zentao-project-sync\`）
- 或项目内：`<项目目录>/.claude/skills/zentao-project-sync/`

放好后重启 Claude Code，输入 `/zentao-project-sync` 能看到这个技能，或者直接说「把 Project 排期同步到禅道」，它应当自动发现这个技能。

### DSH（DeepSeek Harness）

放进 `~/.agents/skills/zentao-project-sync/`（Windows 是 `C:\Users\<你的用户名>\.agents\skills\zentao-project-sync\`），重启 DSH。

## 2. 装依赖

只需要两样：

1. **Node.js 18 或以上**：https://nodejs.org/ 装 LTS 版，装完重开终端，`node --version` 能出 18+ 即可。
2. **zentao-cli**：`npm install -g zentao-cli`，装完 `zentao --version` 能出版本号。

Python 3 可选（用来多一道 XML 格式校验），没有也能用。

## 3. 用自己的禅道账号登录（密码只你自己输入）

在终端跑：

```bash
zentao login --web
```

它会开一个本机浏览器页面，你在里面填自己的禅道地址、用户名和密码。**登录过程不要让 AI 代填**，AI 也看不到你的密码。看到命令行提示登录成功后就可以关掉页面。

## 4. 第一次配置

1. 建数据目录：`~/.zentao-sync/`（Windows：`C:\Users\<你的用户名>\.zentao-sync`）
2. 把本 skill 目录里的 `config.example.json` 复制成 `~/.zentao-sync/config.json`
3. 编辑它：
   - `allowedProjects`：写上**你允许同步的项目 ID**（至少一个）。不在这张清单里的项目，导出/写回一律被拒，这是安全闸门。
   - `defaultExecution`、`demoExecution`：先留空，下一步查出来再填
4. 查迭代 ID：`node ~/.agents/skills/zentao-project-sync/sync.js executions`（路径按你实际放的位置改），把要用的迭代 ID 填进去。

## 5. 开始用

告诉 AI「把 Project 排期同步到禅道」或「导出禅道到 Project」，AI 会按 SKILL.md 的步骤带你看环境、配置、导出、预演、确认、写回。你也可以直接在终端用命令（见 SKILL.md「脚本在哪」）。

## 出问题

读不到技能：确认文件夹名字是 `zentao-project-sync`、里面直接是 `SKILL.md`（不是多套了一层文件夹），然后重启 AI 工具。

命令跑不起来：按 SKILL.md「0. 先检查环境」逐项核对 Node 和 zentao-cli。
