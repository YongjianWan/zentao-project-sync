using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Hexu {
    internal sealed partial class MainWindow : Form {
        readonly WebView2 web = new WebView2();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly ContextMenuStrip trayMenu = new ContextMenuStrip();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 65536 };
        readonly Label loading = new Label();
        readonly Timer startup = new Timer { Interval = 30000 };
        Process service;
        string home;
        bool done, exiting, notified, errorShown, stopped, picking, navigated;
        bool restoreSurface;
        int handoff;
        FormWindowState normalState = FormWindowState.Normal;
        readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        internal MainWindow() {
            Text = "合序 · 项目同步助手";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(244, 248, 255);
            AutoScaleMode = AutoScaleMode.None;
            var area = Screen.FromPoint(Cursor.Position).WorkingArea;
            float scale;
            using (var dc = Graphics.FromHwnd(IntPtr.Zero)) scale = dc.DpiX / 96f;
            MinimumSize = new Size(Math.Min((int)(570 * scale), area.Width), Math.Min((int)(450 * scale), area.Height));
            Size = new Size(Math.Min((int)(1320 * scale), area.Width * 95 / 100), Math.Min((int)(900 * scale), area.Height * 93 / 100));
            loading.Text = "正在启动合序…";
            loading.Font = new Font("Microsoft YaHei UI", 11);
            loading.ForeColor = Color.FromArgb(56, 76, 103);
            loading.TextAlign = ContentAlignment.MiddleCenter;
            loading.Dock = DockStyle.Fill;
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = BackColor;
            Controls.Add(web);
            Controls.Add(loading);
            loading.BringToFront();

            trayMenu.Items.Add("打开合序", null, (s,e) => Reopen());
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("完全退出", null, (s,e) => RequestExit());
            tray.Icon = Icon;
            tray.Text = "合序 · 项目同步助手";
            tray.ContextMenuStrip = trayMenu;
            tray.MouseClick += (s,e) => { if (e.Button == MouseButtons.Left) Reopen(); };
            tray.BalloonTipClicked += (s,e) => Reopen();
            tray.Visible = true;
            Microsoft.Win32.SystemEvents.SessionSwitch += SessionChanged;
            Resize += (s,e) => {
                if (WindowState == FormWindowState.Minimized) { restoreSurface = true; return; }
                normalState = WindowState;
                if (restoreSurface) OnUI(RepairSurface);
            };
            Activated += (s,e) => { if (restoreSurface) OnUI(RepairSurface); };
            Shown += BeginStartup;
            FormClosing += HandleClosing;
            startup.Tick += (s,e) => Fail("启动超时。请检查本机 WebView2 运行时和程序文件，然后重新打开合序。");
        }

        void SessionChanged(object sender, Microsoft.Win32.SessionSwitchEventArgs e) {
            if (e.Reason != Microsoft.Win32.SessionSwitchReason.SessionUnlock &&
                e.Reason != Microsoft.Win32.SessionSwitchReason.RemoteConnect) return;
            OnUI(() => { restoreSurface = true; RepairSurface(); });
        }
        void RepairSurface() {
            if (!restoreSurface || exiting || !navigated || !Visible || picking ||
                WindowState == FormWindowState.Minimized || Windows.IsIconic(Handle)) return;
            restoreSurface = false;
            // A display or desktop change may leave the child surface at the minimized
            // coordinates. Recompute its native bounds without navigation or reload.
            bool hadInput = web.ContainsFocus;
            web.Visible = false;
            web.Dock = DockStyle.None;
            web.SetBounds(0, 0, Math.Max(1, ClientSize.Width - 1), ClientSize.Height);
            web.Dock = DockStyle.Fill;
            web.Visible = true;
            web.Invalidate();
            if (hadInput && Windows.IsPresented(Handle)) web.Focus();
        }

        internal void OnUI(Action action) {
            if (IsDisposed || !IsHandleCreated || done) return;
            try { BeginInvoke((Action)(() => { if (!done && !IsDisposed) action(); })); }
            catch (InvalidOperationException) { }
        }
        internal void Reopen() {
            if (done) return;
            handoff++;
            if (!Visible || WindowState == FormWindowState.Minimized) restoreSurface = true;
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = normalState;
            if (!Screen.AllScreens.AnyVisible(Bounds)) CenterToScreen();
            if (!picking) Activate();
            Windows.Raise(Handle);
            if (restoreSurface) OnUI(RepairSurface);
            if (!picking && !exiting && web.Visible && web.CoreWebView2 != null) web.Focus();
        }
        void HandleClosing(object sender, FormClosingEventArgs e) {
            if (done) return;
            if (e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing) {
                exiting = true;
                Send(new { type = "stop" });
                return;
            }
            e.Cancel = true;
            if (picking) { Windows.Raise(Handle); return; }
            restoreSurface = true;
            Hide();
            if (!notified && !exiting) {
                notified = true;
                tray.ShowBalloonTip(3200, "合序已收起", "单击托盘图标或双击快捷方式可继续。右键托盘图标可完全退出。", ToolTipIcon.Info);
            }
        }

        // Do not kill a live publication, Office instance or an unrelated process.
        void RequestExit() {
            if (done || exiting) return;
            exiting = true;
            startup.Stop();
            tray.Text = "合序 · 正在安全退出";
            if (picking) {
                var dialog = Windows.GetLastActivePopup(Handle);
                if (Windows.IsOwnedDialog(Handle, dialog)) Windows.PostMessage(dialog, 0x10, IntPtr.Zero, IntPtr.Zero);
            }
            loading.Text = "正在完成当前操作，随后自动退出合序…";
            loading.Visible = true;
            loading.BringToFront();
            if (service == null) { Finish(); return; }
            if (!Send(new { type = "stop" })) CloseInput();
            if (!Visible) tray.ShowBalloonTip(2200, "合序", "正在安全退出，已开始的操作完成后将关闭。", ToolTipIcon.Info);
        }
        void CloseInput() {
            if (service != null) try { service.StandardInput.Close(); } catch (Exception) {}
        }
        void Finish() {
            if (done) return;
            done = true;
            startup.Stop();
            tray.Visible = false;
            CloseInput();
            Close();
        }
        void Fail(string reason) {
            if (done || errorShown) return;
            errorShown = true;
            startup.Stop();
            Reopen();
            MessageBox.Show(this, reason, "合序", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            RequestExit();
            if (service == null || service.HasExited) Finish();
        }
        protected override void Dispose(bool disposing) {
            if (disposing) {
                done = true;
                Microsoft.Win32.SystemEvents.SessionSwitch -= SessionChanged;
                startup.Dispose();
                tray.Visible = false;
                tray.Dispose();
                trayMenu.Dispose();
                CloseInput();
                if (service != null) service.Dispose();
            }
            base.Dispose(disposing);
        }

        async void BeginStartup(object sender, EventArgs e) {
            startup.Start();
            try {
                string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Hexu", "WebView");
                var env = await CoreWebView2Environment.CreateAsync(null, data);
                if (done || exiting) return;
                var options = env.CreateCoreWebView2ControllerOptions();
                options.IsInPrivateModeEnabled = true;
                await web.EnsureCoreWebView2Async(env, options);
                if (done || exiting) return;
                ConfigureWeb();
                StartService();
            } catch (WebView2RuntimeNotFoundException) {
                Fail("缺少 Microsoft Edge WebView2 运行时。请安装 Microsoft 提供的 WebView2 Evergreen 运行时后再启动合序。");
            } catch (Exception) {
                Fail("合序未能启动。请检查程序目录和 WebView2 运行时，或尝试修复安装。");
            }
        }
        void StartService() {
            var info = new ProcessStartInfo(Path.Combine(baseDir, "engine", "Hexu.Service.exe")) {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = baseDir,
                RedirectStandardInput = true, RedirectStandardOutput = true,
                RedirectStandardError = true, StandardOutputEncoding = new UTF8Encoding(false)
            };
            var child = new Process { StartInfo = info };
            if (!child.Start()) throw new IOException();
            service = child;
            service.OutputDataReceived += (s,e) => {
                if (e.Data != null) OnUI(() => Receive(e.Data));
            };
            // Do not log private payloads, URLs, names or credentials.
            service.ErrorDataReceived += (s,e) => {};
            service.BeginOutputReadLine();
            service.BeginErrorReadLine();
            Task.Run(() => {
                child.WaitForExit();
                OnUI(() => {
                    if (!stopped && !exiting && !errorShown) Fail("本机服务意外结束。如正在发布，请重开合序核对已有记录，避免重复发布。");
                    Finish();
                });
            });
            if (!Send(new {type = "start"})) Fail("本机服务未能启动。请重新打开合序。");
        }
        bool Send(object message) {
            if (service == null) return false;
            try {
                if (service.HasExited) return false;
                byte[] bytes = Encoding.UTF8.GetBytes(json.Serialize(message) + "\n");
                var stream = service.StandardInput.BaseStream;
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush();
                return true;
            } catch (Exception) { return false; }
        }
        async void KeepTargetInFront(IntPtr hwnd, int pid) {
            // WebView2 can re-activate its owner while consuming the HTTP reply.
            // Only correct that specific bounce, never a later user-initiated switch.
            int ticket = ++handoff;
            uint input = Windows.CurrentInputTick();
            if (input == 0) return;
            for (int i=0; i<14; i++) {
                await Task.Delay(110);
                if (done || exiting || ticket != handoff || picking || !Visible ||
                    input != Windows.CurrentInputTick()) return;
                int current;
                Windows.GetWindowThreadProcessId(hwnd, out current);
                if (current != pid || Windows.IsIconic(hwnd) || !Windows.IsWindowVisible(hwnd)) return;
                IntPtr foreground = Windows.GetForegroundWindow();
                if (foreground == hwnd || foreground == IntPtr.Zero) continue;
                if (foreground != Handle) return;
                Windows.Raise(hwnd);
            }
        }
        sealed class Command {
            public string type { get; set; }
            public string url { get; set; }
            public int id { get; set; }
            public string file { get; set; }
        }
        async void Receive(string line) {
            Command cmd;
            try { cmd = json.Deserialize<Command>(line); }
            catch (Exception) { Fail("本机服务返回了无法识别的消息，请重新打开合序。"); return; }
            if (cmd == null) return;
            if (cmd.type == "stopped") { stopped = true; return; }
            if (exiting) return;
            if (cmd.type == "ready" && home == null) {
                if (!Regex.IsMatch(cmd.url ?? "", @"\Ahttp://127\.0\.0\.1:[0-9]{1,5}/[a-f0-9]{64}/\z")) {
                    Fail("本机工作台地址异常。"); return;
                }
                home = cmd.url;
                web.CoreWebView2.Navigate(home);
                return;
            }
            if (cmd.id < 1) return;
            object result = null;
            string error = null;
            IntPtr target = IntPtr.Zero;
            int editorPid = 0;
            try {
                switch (cmd.type) {
                    case "savePlan":
                    case "file":
                    case "handoff": result = ChooseFile(cmd.type, null); break;
                    case "open":
                        error = await ProjectWindow.Open(cmd.file, (window,pid) => { target=window; editorPid=pid; });
                        result = error == null;
                        break;
                    default: error = "不支持的窗口操作。"; break;
                }
            } catch (Exception) {
                error = cmd.type == "open" ? "未能确认 Project 窗口。请检查文件和桌面版 Project 后重试。" : "无法选择文件。请检查本机文件夹权限后重试。";
            }
            if (!exiting && !done && !Send(new { type = "reply", id = cmd.id, value = result, error = error })) CloseInput();
            if (!exiting && !done && target != IntPtr.Zero && error == null) KeepTargetInFront(target, editorPid);
        }
    }
    static class WorkArea {
        internal static bool AnyVisible(this Screen[] screens, Rectangle bounds) {
            foreach (var screen in screens) if (Rectangle.Intersect(screen.WorkingArea, bounds).Height >= 50 &&
                Rectangle.Intersect(screen.WorkingArea, bounds).Width >= 90) return true;
            return false;
        }
    }
}
