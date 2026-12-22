using Microsoft.Web.WebView2.Core;
using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Hexu {
    internal sealed partial class MainWindow {
        // Only activate the application the OS launched for this request. Never
        // pick an arbitrary existing browser tab or another user's document.
        async void LaunchExternal(ProcessStartInfo start, string fallback) {
            if (done || exiting) return;
            try {
                using (var child = Process.Start(start)) {
                    if (child != null && !child.HasExited) Windows.AllowSetForegroundWindow(child.Id);
                    for (int attempt = 0; attempt < 22; attempt++) {
                        await Task.Delay(160);
                        if (done || exiting || !Visible || WindowState == FormWindowState.Minimized) return;
                        var foreground = Windows.GetForegroundWindow();
                        if (foreground != IntPtr.Zero && foreground != Handle && Windows.IsPresented(foreground)) return;
                        if (child == null || child.HasExited) continue;
                        child.Refresh();
                        var hwnd = child.MainWindowHandle;
                        if (hwnd != IntPtr.Zero && await Windows.Present(hwnd, child.Id)) return;
                    }
                }
            } catch (Exception) { }
            if (!exiting && !done && Visible && Windows.GetForegroundWindow() == Handle)
                MessageBox.Show(this, fallback, "合序", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        void ConfigureWeb() {
            var core = web.CoreWebView2;
            var settings = core.Settings;
            web.AllowExternalDrop = false;
            settings.IsWebMessageEnabled = false;
            settings.AreHostObjectsAllowed = false;
            settings.IsStatusBarEnabled = false;
            settings.AreDevToolsEnabled = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.IsPasswordAutosaveEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.IsSwipeNavigationEnabled = false;
            settings.IsZoomControlEnabled = true;
            core.PermissionRequested += (s,e) => e.State = CoreWebView2PermissionState.Deny;
            core.NavigationStarting += (s,e) => {
                // Keep the original page in this view. Allow native template downloads.
                if (home == null || !(e.Uri == home || e.Uri == home + "template" || e.Uri == home + "example"))
                    e.Cancel = true;
            };
            core.NavigationCompleted += (s,e) => {
                // A user may have closed to tray while the WebView was initializing.
                // Visible on a child is false whenever the parent window is hidden.
                if (exiting || done || navigated) return;
                if (!e.IsSuccess) {
                    OnUI(() => Fail("本机工作台未能加载，请重新打开合序。"));
                    return;
                }
                startup.Stop();
                navigated = true;
                loading.Visible = false;
                if (Visible && ContainsFocus) web.Focus();
            };
            core.ProcessFailed += (s,e) => {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                    e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                    OnUI(() => Fail("显示进程已停止。请重开合序核对本次结果，避免重复发布。"));
            };
            core.NewWindowRequested += (s,e) => {
                e.Handled = true;
                if (!e.IsUserInitiated || home == null) return;
                string destination = e.Uri;
                if (destination.StartsWith(home, StringComparison.Ordinal)) {
                    var name = destination.Substring(home.Length);
                    if (Regex.IsMatch(name, @"\A(Manrope-OFL|NotoSansSC-OFL|Lucide-LICENSE|DProject)\.txt\z")) {
                        var license = Path.Combine(baseDir, "licenses", name);
                        OnUI(() => LaunchExternal(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "notepad.exe"),
                            "\"" + license + "\""), "未能确认许可窗口已显示。可在安装目录的 licenses 文件夹查看许可。"));
                    }
                    return;
                }
                Uri url;
                if (Uri.TryCreate(destination, UriKind.Absolute, out url) &&
                    (url.Scheme == "https" || url.Scheme == "http") && !url.IsLoopback &&
                    url.UserInfo.Length == 0 && url.Query.Length == 0 && url.Fragment.Length == 0 &&
                    Regex.IsMatch(url.AbsolutePath, @"/task-view-[1-9][0-9]*\.html\z")) {
                    OnUI(() => LaunchExternal(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true },
                        "未能确认浏览器已显示。请在浏览器核对禅道任务，或再次点击任务编号。"));
                }
            };
            core.DownloadStarting += (s,e) => {
                var deferral = e.GetDeferral();
                e.Handled = true;
                // Never run a native modal loop from inside the WebView2 callback.
                OnUI(() => {
                    try {
                        var name = Path.GetFileName(e.ResultFilePath);
                        string ext = Path.GetExtension(name).ToLowerInvariant();
                        if (exiting || picking || !(ext == ".mpp" || ext == ".json" || ext == ".html")) {
                            e.Cancel = true;
                            return;
                        }
                        string target = ChooseFile("download", name);
                        if (target == null) e.Cancel = true;
                        else e.ResultFilePath = target;
                    } catch (Exception) {
                        e.Cancel = true;
                        MessageBox.Show(this, "未能保存文件，请检查保存位置后重试。", "合序");
                    } finally { deferral.Complete(); }
                });
            };
        }

        string ChooseFile(string kind, string downloadName) {
            if (picking || exiting) return null;
            bool save = kind == "savePlan" || kind == "download";
            bool transfer = kind == "handoff";
            string extension = downloadName != null ? Path.GetExtension(downloadName).TrimStart('.').ToLowerInvariant()
                : transfer ? "json" : "mpp";
            Reopen();
            picking = true;
            try {
                using (FileDialog dialog = save ? (FileDialog)new SaveFileDialog { OverwritePrompt = false }
                                                : new OpenFileDialog { Multiselect = false, CheckFileExists = true }) {
                    dialog.Title = downloadName != null ? "保存文件" : save ? "保存新主计划 · 文件名将作为建议项目名称" :
                        transfer ? "选择同步交接记录" : "选择已保存并关闭的 Project 主计划";
                    dialog.FileName = downloadName ?? "";
                    dialog.AutoUpgradeEnabled = true;
                    dialog.CheckPathExists = true;
                    dialog.RestoreDirectory = true;
                    dialog.DefaultExt = extension;
                    dialog.AddExtension = true;
                    dialog.Filter = extension == "mpp" ? "Microsoft Project (*.mpp)|*.mpp" :
                        extension == "json" ? "合序交接记录 (*.json)|*.json" : "同步报告 (*.html)|*.html";
                    dialog.FileOk += (s,e) => {
                        string tip = null;
                        string file = dialog.FileName;
                        if (!String.Equals(Path.GetExtension(file), "." + extension, StringComparison.OrdinalIgnoreCase))
                            tip = "请选择 ." + extension + " 文件。";
                        else if (!Path.IsPathRooted(file) || file.StartsWith(@"\\") || file.Substring(2).Contains(":"))
                            tip = "请选择本机文件夹。";
                        else if (save && File.Exists(file))
                            tip = "同名文件已存在。请换一个文件名，原文件将保留。";
                        if (tip == null) return;
                        e.Cancel = true;
                        MessageBox.Show(new DialogOwner(Windows.GetLastActivePopup(Handle)), tip, "合序", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    };
                    // Shell dialogs remember the previous location, sometimes on a disconnected screen.
                    // Center once, then let the user move the dialog freely.
                    using (var position = new Timer { Interval = 45 }) {
                        position.Tick += (s,e) => {
                            var popup = Windows.GetLastActivePopup(Handle);
                            if (!Windows.IsOwnedDialog(Handle, popup)) return;
                            position.Stop();
                            if (exiting) Windows.PostMessage(popup, 0x10, IntPtr.Zero, IntPtr.Zero);
                            else Windows.Center(popup, Bounds);
                        };
                        position.Start();
                        var result = dialog.ShowDialog(this);
                        return !exiting && result == DialogResult.OK ? dialog.FileName : null;
                    }
                }
            } finally {
                picking = false;
                if (!exiting && !done) web.Focus();
            }
        }
        sealed class DialogOwner : IWin32Window {
            public IntPtr Handle { get; private set; }
            internal DialogOwner(IntPtr h) { Handle = h; }
        }
    }
}
