using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("合序")]
[assembly: AssemblyProduct("合序 · 项目同步助手")]
[assembly: AssemblyVersion("3.1.6.0")]
[assembly: AssemblyFileVersion("3.1.6.0")]

namespace Hexu {
    internal static class Program {
        [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
        static extern int SetCurrentProcessExplicitAppUserModelID(string id);

        [STAThread]
        static void Main() {
            // Local scopes objects to the interactive session. Different users never share the service.
            string key = @"Local\Hexu.ProjectSync.Desktop." + WindowsIdentity.GetCurrent().User.Value;
            bool first;
            using (var mutex = new Mutex(true, key, out first))
            using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, key + ".Restore")) {
                if (!first) {
                    GrantForegroundToPrimary();
                    wake.Set();
                    return;
                }
                SetCurrentProcessExplicitAppUserModelID("Hexu.ProjectSync.Desktop");
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try {
                    using (var main = new MainWindow()) {
                        var handle = main.Handle;
                        var wait = ThreadPool.RegisterWaitForSingleObject(wake, (o, t) =>
                            main.OnUI(main.Reopen), null, Timeout.Infinite, false);
                        try { Application.Run(main); }
                        finally { wait.Unregister(null); }
                    }
                } catch (Exception) {
                    MessageBox.Show("无法启动合序。请检查程序是否完整、是否装有 Microsoft Edge WebView2 运行时。", "合序", MessageBoxButtons.OK, MessageBoxIcon.Error);
                } finally { mutex.ReleaseMutex(); }
            }
        }

        static void GrantForegroundToPrimary() {
            using (var self = Process.GetCurrentProcess())
            foreach (var p in Process.GetProcessesByName(self.ProcessName)) {
                using (p) try {
                    if (p.Id != self.Id && p.SessionId == self.SessionId &&
                        String.Equals(p.MainModule.FileName, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase))
                        Windows.AllowSetForegroundWindow(p.Id);
                } catch (Exception) { /* The primary may be exiting. */ }
            }
        }
    }

    internal static class Windows {
        [StructLayout(LayoutKind.Sequential)]
        struct Rect { internal int Left, Top, Right, Bottom; }
        [DllImport("user32.dll")] internal static extern bool AllowSetForegroundWindow(int processId);
        [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
        [StructLayout(LayoutKind.Sequential)]
        struct InputMoment { internal uint size, tick; }
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref InputMoment info);
        internal static uint CurrentInputTick() {
            var info = new InputMoment { size = 8 };
            return GetLastInputInfo(ref info) ? info.tick : 0;
        }
        [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern IntPtr GetLastActivePopup(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int command);
        [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] internal static extern bool PostMessage(IntPtr hwnd, int message, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] internal static extern bool IsWindowEnabled(IntPtr hwnd);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder s, int n);

        internal static bool IsOwnedDialog(IntPtr main, IntPtr popup) {
            if (popup == main || popup == IntPtr.Zero || !IsWindowVisible(popup)) return false;
            int owner, child;
            GetWindowThreadProcessId(main, out owner);
            GetWindowThreadProcessId(popup, out child);
            var s = new System.Text.StringBuilder(64);
            GetClassName(popup, s, s.Capacity);
            return owner == child && s.ToString() == "#32770" && !IsWindowEnabled(main);
        }
        internal static void Raise(IntPtr window) {
            if (window == IntPtr.Zero) return;
            // A minimized window needs a completed restore before Z-order activation.
            if (IsIconic(window)) ShowWindowAsync(window, 9); // SW_RESTORE
            var popup = GetLastActivePopup(window);
            if (popup != IntPtr.Zero && IsWindowVisible(popup) && !IsWindowEnabled(window)) window = popup;
            BringWindowToTop(window);
            SetForegroundWindow(window);
        }
        internal static bool IsPresented(IntPtr hwnd) {
            Rect r;
            return hwnd != IntPtr.Zero && GetForegroundWindow() == hwnd && !IsIconic(hwnd) &&
                IsWindowEnabled(hwnd) && IsWindowVisible(hwnd) && GetWindowRect(hwnd, out r) &&
                Screen.AllScreens.AnyVisible(Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom));
        }

        internal static async System.Threading.Tasks.Task<bool> Present(IntPtr hwnd, int pid) {
            // Restoring a minimized application is asynchronous. Wait for its content
            // window before testing foreground ownership; never pin it above other apps.
            if (IsIconic(hwnd)) {
                ShowWindowAsync(hwnd, 9);
                for (int i = 0; i < 15 && IsIconic(hwnd); i++)
                    await System.Threading.Tasks.Task.Delay(70);
                if (IsIconic(hwnd)) return false;
                // Allow the restore animation and pending Window.Activate events to finish.
                await System.Threading.Tasks.Task.Delay(280);
            }
            for (int i = 0; i < 10; i++) {
                int current;
                GetWindowThreadProcessId(hwnd, out current);
                if (pid != current) return false;
                if (!IsWindowEnabled(hwnd)) { Raise(hwnd); return false; }
                if (!IsPresented(hwnd)) {
                    AllowSetForegroundWindow(pid);
                    Raise(hwnd);
                    await System.Threading.Tasks.Task.Delay(110);
                }
                if (IsPresented(hwnd)) {
                    await System.Threading.Tasks.Task.Delay(260);
                    if (IsPresented(hwnd)) return true;
                }
            }
            return false;
        }
        internal static void Center(IntPtr dialog, Rectangle bounds) {
            Rect r;
            if (!GetWindowRect(dialog, out r)) return;
            Rectangle area = Screen.FromRectangle(bounds).WorkingArea;
            int width = Math.Min(area.Width, r.Right - r.Left), height = Math.Min(area.Height, r.Bottom - r.Top);
            int x = Math.Max(area.Left, Math.Min(area.Right - width, bounds.X + (bounds.Width - width) / 2));
            int y = Math.Max(area.Top, Math.Min(area.Bottom - height, bounds.Y + (bounds.Height - height) / 2));
            SetWindowPos(dialog, IntPtr.Zero, x, y, width, height, 0x14); // keep other apps' Z order
            Raise(dialog);
        }
    }
}
