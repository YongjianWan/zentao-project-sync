using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Globalization;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace Hexu {
    // Interacting with the user's visible editor is limited to reading identity and activating
    // the selected document. Opening by path goes through Project, not through a shell command.
    internal static class ProjectWindow {
        const string Unverified = "未确认这份计划已在前台显示。请检查 Project 是否有提示框，再点「打开计划」。";
        const string Busy = "Project 正在等待处理，请先完成其中的提示或保存退出后重试。";
        static readonly string[] RegistryPaths = {
            @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WINPROJ.EXE",
            @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\WINPROJ.EXE"
        };
        static string FindEditor() {
            foreach (var key in RegistryPaths) using (var k = Registry.LocalMachine.OpenSubKey(key)) {
                string exe = k == null ? null : k.GetValue(null) as string;
                if (String.IsNullOrEmpty(exe)) continue;
                exe = exe.Trim('"');
                if (String.Equals(Path.GetFileName(exe), "WINPROJ.EXE", StringComparison.OrdinalIgnoreCase)
                    && Path.IsPathRooted(exe) && File.Exists(exe)) return exe;
            }
            return null;
        }
        static bool Matches(string actual, string requested) {
            return !String.IsNullOrEmpty(actual) && Path.IsPathRooted(actual) &&
                String.Equals(Path.GetFullPath(actual), requested, StringComparison.OrdinalIgnoreCase);
        }
        static void Release(object obj) {
            if (obj != null && Marshal.IsComObject(obj)) Marshal.ReleaseComObject(obj);
        }
        // Project 2024 can return E_NOTIMPL when dynamic binding asks for type info.
        // IDispatch property access still works. No Office interop assembly is required.
        static object Read(object target, string property, params object[] arguments) {
            return target.GetType().InvokeMember(property, BindingFlags.GetProperty, null,
                target, arguments, CultureInfo.InvariantCulture);
        }
        enum Probe { Unavailable, Other, Same }
        static Probe CheckProject(string file, bool allowSwitch) {
            object app = null, projects = null, active = null;
            try {
                app = Marshal.GetActiveObject("MSProject.Application");
                // This Project version reports Application.Visible=false while minimized.
                // A real top-level WINPROJ window was already selected. Verify its document
                // by path before restoring it, then verify the visible HWND after restore.
                projects = Read(app, "Projects");
                int count = Convert.ToInt32(Read(projects, "Count"));
                if (count == 0) return Probe.Other;
                active = Read(app, "ActiveProject");
                if (Matches((string)Read(active, "FullName"), file)) return Probe.Same;
                if (!allowSwitch) return Probe.Other;
                for (int i = 1; i <= count; i++) {
                    object project = null;
                    try {
                        project = Read(projects, "Item", i);
                        if (!Matches((string)Read(project, "FullName"), file)) continue;
                        project.GetType().InvokeMember("Activate", BindingFlags.InvokeMethod, null,
                            project, null, CultureInfo.InvariantCulture);
                        Release(active);
                        active = null;
                        active = Read(app, "ActiveProject");
                        return Matches((string)Read(active, "FullName"), file) ? Probe.Same : Probe.Unavailable;
                    } finally { Release(project); }
                }
                return Probe.Other;
            } catch (Exception) { return Probe.Unavailable; }
            finally { Release(active); Release(projects); Release(app); }
        }
        // An editor showing an Office prompt may block a COM call. Never block the UI thread.
        static async Task<Probe> Inspect(string path, bool switchTo) {
            var source = new TaskCompletionSource<Probe>();
            var t = new Thread(() => source.TrySetResult(CheckProject(path, switchTo)));
            t.IsBackground = true;
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
            if (await Task.WhenAny(source.Task, Task.Delay(2200)) != source.Task) throw new TimeoutException();
            return await source.Task;
        }
        static IntPtr FindWindow(int sessionId, out int pid, out string title) {
            IntPtr result = IntPtr.Zero;
            pid = 0;
            title = "";
            foreach (var p in Process.GetProcessesByName("WINPROJ")) {
                using (p) try {
                    if (p.SessionId != sessionId || p.MainWindowHandle == IntPtr.Zero || !Windows.IsWindowVisible(p.MainWindowHandle)) continue;
                    if (result != IntPtr.Zero) throw new ApplicationException("multiple");
                    result = p.MainWindowHandle;
                    pid = p.Id;
                    title = p.MainWindowTitle;
                } catch (InvalidOperationException) { }
            }
            return result;
        }
        internal static async Task<string> Open(string file, Action<IntPtr,int> rememberTarget) {
            if (String.IsNullOrEmpty(file) || !Path.IsPathRooted(file) || file.StartsWith(@"\\") ||
                file.IndexOf('"') >= 0 || !String.Equals(Path.GetExtension(file), ".mpp", StringComparison.OrdinalIgnoreCase)
                || !File.Exists(file)) return "请重新选择已保存的本机主计划。";
            file = Path.GetFullPath(file);
            string exe = FindEditor();
            if (exe == null) return "未找到桌面版 Microsoft Project，请检查安装。";
            int session, pid, launched = 0;
            using (var self = Process.GetCurrentProcess()) session = self.SessionId;
            try {
                string title;
                var existing = FindWindow(session, out pid, out title);
                bool ready = false;
                if (existing != IntPtr.Zero) {
                    if (!Windows.IsWindowEnabled(existing)) { Windows.Raise(existing); return Busy; }
                    // Only raise a known document. Another open plan must not flash in front.
                    var state = await Inspect(file, true);
                    if (state == Probe.Unavailable) {
                        await Task.Delay(220);
                        state = await Inspect(file, true);
                    }
                    if (state == Probe.Unavailable) return Unverified;
                    ready = state == Probe.Same;
                }
                if (!ready) {
                    using (var child = Process.Start(new ProcessStartInfo(exe, "\"" + file + "\"") { UseShellExecute = false })) {
                        if (child == null) return Unverified;
                        launched = child.Id;
                        Windows.AllowSetForegroundWindow(launched);
                    }
                }
                var since = Stopwatch.StartNew();
                while (since.ElapsedMilliseconds < 18000) {
                    int current;
                    IntPtr win = FindWindow(session, out current, out title);
                    if (win != IntPtr.Zero) {
                        string name = Path.GetFileName(file);
                        bool showsName = title.StartsWith(name + " - ", StringComparison.OrdinalIgnoreCase) ||
                            title.EndsWith(" - " + name, StringComparison.OrdinalIgnoreCase) ||
                            String.Equals(title, name, StringComparison.OrdinalIgnoreCase);
                        if (ready || showsName || since.ElapsedMilliseconds >= 2200) {
                            if (!Windows.IsWindowEnabled(win)) { Windows.Raise(win); return Busy; }
                            var probe = await Inspect(file, false);
                            // Some Office versions publish the automation object only on losing focus.
                            // A fresh, unique process we started with this path must also show the filename.
                            bool direct = existing == IntPtr.Zero && launched == current && showsName && probe == Probe.Unavailable;
                            if (probe == Probe.Same || direct) {
                                if (!await Windows.Present(win, current)) return Unverified;
                                var final = await Inspect(file, false);
                                if (final == Probe.Other || (final == Probe.Unavailable && !direct)) return Unverified;
                                if (!Windows.IsPresented(win)) return Unverified;
                                rememberTarget(win, current);
                                return null;
                            }
                        }
                    }
                    await Task.Delay(240);
                }
                return Unverified;
            } catch (TimeoutException) { return Busy; }
            catch (ApplicationException) { return "检测到多个 Project 窗口，无法确认目标文件。请保存并退出其他 Project 实例后重试。"; }
            catch (Exception) { return Unverified; }
        }
    }
}
