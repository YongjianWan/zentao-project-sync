// 针对本机生成的 Windows 组件做隔离检查。仅构造本进程自己的隐藏窗体，不显示工作台，
// 不启动用户服务、不模拟桌面输入、不连接禅道。编译时使用与客户端相同的图标。
using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

internal static class TrayCheck {
    [StructLayout(LayoutKind.Sequential)]
    struct IconId { public uint size; public IntPtr hwnd; public uint id; public Guid guid; }
    [StructLayout(LayoutKind.Sequential)]
    struct Bounds { public int left, top, right, bottom; }
    [DllImport("shell32.dll", ExactSpelling = true)]
    static extern int Shell_NotifyIconGetRect(ref IconId key, out Bounds rect);

    static T Member<T>(object owner, string name) {
        var field = owner.GetType().GetField(name, BindingFlags.Instance | BindingFlags.NonPublic);
        if (field == null) throw new InvalidOperationException("Unsupported field " + name);
        return (T)field.GetValue(owner);
    }

    static void Verify(bool ok, string why) {
        if (!ok) throw new InvalidOperationException(why);
    }

    [STAThread]
    static int Main(string[] args) {
        try {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var type = Assembly.LoadFrom(Path.GetFullPath(args[0])).GetType("Hexu.MainWindow", true);
            using (var form = (Form)Activator.CreateInstance(type, true)) {
                Verify(!form.Visible, "The fixture must stay hidden");
                var tray = Member<NotifyIcon>(form, "tray");
                var menu = tray.ContextMenuStrip;
                Verify(tray.Visible && tray.Icon != null && tray.Text.Contains("合序"), "Tray icon");
                Verify(menu != null && menu.Items.Count == 3 && menu.Items[0].Text == "打开合序"
                    && menu.Items[0].Enabled && menu.Items[1] is ToolStripSeparator
                    && menu.Items[2].Text == "完全退出" && menu.Items[2].Enabled, "Tray menu");

                // NotifyIcon 的窗口与标识只取自当前 .NET Framework 测试对象。
                var key = new IconId {
                    size = (uint)Marshal.SizeOf(typeof(IconId)),
                    hwnd = Member<NativeWindow>(tray, "window").Handle,
                    id = (uint)Member<int>(tray, "id"),
                };
                Bounds rect;
                int hr = -1;
                for (int i = 0; i < 20; i++) {
                    Application.DoEvents();
                    hr = Shell_NotifyIconGetRect(ref key, out rect);
                    if (hr >= 0) break;
                    Thread.Sleep(100);
                }
                Verify(hr >= 0, "Windows could not locate the test tray icon: " + hr);
                Console.WriteLine("PASS Windows shell registered the fixture icon, menu and tooltip verified");
                menu.Items[2].PerformClick();
                Verify(Member<bool>(form, "done") && Member<bool>(form, "exiting") && !tray.Visible,
                    "Exit action must clear the icon");
                Verify(Shell_NotifyIconGetRect(ref key, out rect) < 0, "Tray icon still registered");
                Console.WriteLine("PASS isolated exit menu callback and shell icon removal");
            }
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.GetBaseException().Message);
            return 1;
        }
    }
}
