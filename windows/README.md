# 合序 3.1.7 Windows 客户端构建与验证

用户安装 MSI 后用桌面或开始菜单快捷方式打开。旧版压缩包不参与升级，勿同时用两个版本处理同一主计划。客户端只允许当前 Windows 用户在当前会话中运行一份。工作台、核对和同步结果共用原页面，登录与历史记录继续由原服务管理。

## 运行结构

- 合序.exe 负责单实例、托盘、窗口、文件框与指定的 Project 文档激活。图标沿用 assets/hexu.ico。关闭窗口只隐藏，单击托盘或再次启动恢复原窗口。托盘完全退出和页面退出等待服务完成在途写入后结束。
- engine/Hexu.Service.exe 负责本机工作台、当前身份、目录、MPP 核对、禅道业务和记录。它是客户端的私有子进程，单独启动无法恢复会话。WebView2 会按系统需要创建渲染等进程，判断重复启动应看主窗口和服务实例数量。
- 两者使用标准管道通信，页面只访问本次会话的本机回环地址。WebView2 使用独立的 InPrivate 配置，不保存网页登录密码。选定文件由 Windows 文件框返回，服务再次核验，普通网页不能提交本机路径。托盘常驻不会取消禅道会话失效、发布令牌过期和路径保护。
- 打开计划只激活用户选定的文件，不代替用户保存或退出正在编辑的 Project。通过 IDispatch 读取已打开文档的完整路径并在必要时激活匹配项。最小化不能只靠 Application.Visible 判断。对于刚启动且暂不可读取自动化对象的 Project，必须匹配本次唯一新进程及文件标题。目标还原后核对可见区域、焦点和活动文档，应用接到返回结果后短暂监测自抢焦点，遇到用户输入立即停止。真正的 MPP 读写仍经原有隔离副本处理。
- 系统要求为 Windows x64、.NET Framework 4.8、Microsoft Edge WebView2 Evergreen，以及操作 MPP 所需的桌面 Project 与 Windows PowerShell 5.1。桌面安装包只面向当前用户。若企业策略要求签名，正式分发前需由发布方完成签名。

## 构建

准备 Windows x64、Node、.NET Framework 4.8 自带的 x64 csc.exe，在仓库根目录执行。以下工具只放在当前工程的 dist 内，不加入系统 PATH。已配置 BUN_EXE 时可复用可信的本机版本。构建不会下载安装或启动客户端。

| 工具及版本 | 本地位置 |
|---|---|
| [Bun 1.4.5 x64](https://www.npmjs.com/package/@oven/bun-windows-x64/v/1.4.5) | dist/build-tools/node_modules/@oven/bun-windows-x64/bin/bun.exe 或 BUN_EXE |
| [Microsoft.Web.WebView2 1.0.4402.50](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4402.50) | 将 NuGet 包解到 dist/windows-tools/webview2，保留 lib、runtimes 及许可 |
| [WiX Toolset 3.14.1](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm) | 将 wix314-binaries.zip 解到 dist/windows-tools/wix314 |
| [Bun 对应许可和重新链接说明](https://github.com/oven-sh/bun/blob/bun-v1.4.5/LICENSE.md) | dist/windows-tools/Bun-LICENSE.md |

可选用 windows/prepare-tools.ps1 在当前工程下下载表中指定版本并核对文件摘要。已有工具会先检查，不覆盖不匹配的文件。

```powershell
npm run build:windows
node dev/desktop-smoke.js
node dev/desktop-tray-check.js
node dev/browser31-navigation.js
node dev/build.js --node-only
```

安装包位于 dist/installer，未安装的完整客户端位于 dist/desktop。不可只取出主程序。传统源码命令行仍然走浏览器，不能用它代替桌面交互验收。需要同时保留一份运行中的构建时可在构建和 desktop 系列验证命令末尾使用 --verify，输出目录改为 dist/verify。正式打包必须重新构建服务，不要带 --host-only。

## 复测

多项目专项用 node dev/browser31-navigation.js 检查 3 份模拟计划、搜索、返回定位、快速切换及窄屏。用 node dev/office-31-switch.js 做 3 份真实 MPP 的本地联调，需先保存退出 Project。两个脚本均使用本机隔离站点，文件选择使用测试替身。前者需要 Playwright 和本机 Chromium，后者需要桌面 Project。两项验证不使用公司数据。

1. npm test 检查业务、文件安全、进度消息、托盘常驻和退出。node dev/browser31-check.js 使用本机 Playwright 和 Chromium，完整拦截业务请求。node dev/browser-studio.js 检查本地演示。无真实禅道写入。
2. node dev/desktop-smoke.js 用空配置核实服务启动、父端断开、托盘停止和页面退出后的端口释放。
3. 保存并退出 Project 后串行运行 node dev/desktop-directory.js 和 node dev/desktop-bridge-check.js。前者以 超过一千个合成账号建立真实 MPP 并回读。后者启动打包后的服务和本机模拟站点，核对 6 页人员、文件选择取消、生成、打开失败和重试。文件选择及前台窗口为测试替身。这两项检查不触碰公司禅道。
4. 在交互式桌面逐项验收两次启动、最小化、托盘恢复、完全退出、文件弹窗归属和取消、自动打开、再次打开和下载。投产前还须按正式权限和规范核对真实发布、通知、跨屏以及不同 Office 版本。
5. node dev/desktop-tray-check.js 在独立进程加载构建后的窗体，向 Windows 查询其自身的通知图标，核对菜单和完全退出后的图标注销。该检查不模拟鼠标，不操作正在运行的用户窗口。是否能在当前 Windows 个性化设置下直接看到图标，仍需查看任务栏或隐藏图标区。
