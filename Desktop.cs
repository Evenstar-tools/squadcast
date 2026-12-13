using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32.SafeHandles;

[assembly: AssemblyTitle("同频")]
[assembly: AssemblyProduct("同频 SquadCast")]

internal static class Desktop
{
    internal static readonly string App = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    [STAThread]
    static void Main()
    {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\SquadCast.Desktop", out first))
        {
            if (!first) { activate.Set(); return; }
            try {
                CheckFiles();
                Run(activate);
            }
            catch (Exception e) {
                string reason = e is FileLoadException || e is BadImageFormatException ?
                    "无法加载客户端组件，请重新运行同频安装程序。\n" + e.Message :
                    "无法启动同频。\n" + e.Message;
                MessageBox.Show(reason, "同频", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    static void CheckFiles()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        foreach (string name in new[] {
            "同频.exe.config", @"app\Microsoft.Web.WebView2.Core.dll",
            @"app\Microsoft.Web.WebView2.WinForms.dll", @"app\WebView2Loader.dll",
            @"app\bin\node.exe", @"app\server.mjs", @"app\public\index.html"
        }) {
            if (!File.Exists(Path.Combine(root, name)))
                throw new FileNotFoundException("找不到「" + name + "」。请重新运行安装程序，或完整解压便携版。");
        }
    }

    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
    static void Run(EventWaitHandle activate)
    {
        CoreWebView2Environment.SetLoaderDllFolderPath(App);
        using (var window = new RoomWindow(activate)) Application.Run(window);
    }
}

internal sealed class RoomWindow : Form
{
    readonly WebView2 view = new WebView2();
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer { Interval = 300 };
    readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
        Text = "正在启动同频…", ForeColor = Color.FromArgb(192, 249, 135) };
    Process service;
    SafeFileHandle job;
    bool stopped, failed, full;
    FormWindowState previousState;
    Rectangle previousBounds;

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    public RoomWindow(EventWaitHandle activate)
    {
        Text = "同频";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font = new Font("Microsoft YaHei UI", 11);
        BackColor = Color.FromArgb(10, 16, 25);
        StartPosition = FormStartPosition.CenterScreen;
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        using (var graphics = CreateGraphics())
        {
            float scale = graphics.DpiX / 96f;
            MinimumSize = new Size(Math.Min(area.Width, (int)(740 * scale)), Math.Min(area.Height, (int)(540 * scale)));
            Size = new Size(Math.Min(area.Width, (int)(1100 * scale)), Math.Min(area.Height, (int)(740 * scale)));
        }
        view.Dock = DockStyle.Fill;
        view.DefaultBackgroundColor = BackColor;
        view.AllowExternalDrop = false;
        Controls.Add(status);
        Controls.Add(view);
        poll.Tick += (sender, args) => {
            if (activate.WaitOne(0)) {
                if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                Activate();
            }
            if (service != null && service.HasExited) Fail("同频服务已退出，请重新打开客户端。");
        };
        Shown += Start;
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int dark = 1;
        DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
    }

    async void Start(object sender, EventArgs args)
    {
        try {
            string node = Path.Combine(Desktop.App, "bin", "node.exe");
            var ready = new TaskCompletionSource<string>();
            service = Process.Start(new ProcessStartInfo(node, "server.mjs --desktop") {
                WorkingDirectory = Desktop.App, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            });
            job = ServiceJob.Attach(service);
            service.OutputDataReceived += (s, line) => {
                if (line.Data == null) return;
                var match = Regex.Match(line.Data, @"^SQUADCAST_READY (http://127\.0\.0\.1:[0-9]{1,5})$");
                if (match.Success) ready.TrySetResult(match.Groups[1].Value);
            };
            service.BeginOutputReadLine();
            service.BeginErrorReadLine();
            poll.Start();
            string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "SquadCast", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, data);
            if (stopped) return;
            await view.EnsureCoreWebView2Async(env);
            if (stopped) return;
            if (await Task.WhenAny(ready.Task, Task.Delay(15000)) != ready.Task) {
                Fail("本机服务启动超时，请重新打开同频。");
                return;
            }
            if (!stopped) Open(view.CoreWebView2, await ready.Task);
        }
        catch (WebView2RuntimeNotFoundException) {
            Fail("这台电脑缺少 Microsoft Edge WebView2 运行时。请安装 Windows x64 常青版运行时后重新打开同频。");
        }
        catch (Exception e) { Fail("无法启动同频。\n" + e.Message); }
    }

    void Open(CoreWebView2 core, string origin)
    {
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsSwipeNavigationEnabled = false;
        core.Settings.IsBuiltInErrorPageEnabled = false;
        core.ContextMenuRequested += (s, e) => e.Handled = !e.ContextMenuTarget.IsEditable;
        core.NewWindowRequested += (s, e) => e.Handled = true;
        core.LaunchingExternalUriScheme += (s, e) => e.Cancel = true;
        core.DownloadStarting += (s, e) => e.Cancel = true;
        core.NavigationStarting += (s, e) => e.Cancel = !e.Uri.StartsWith(origin + "/", StringComparison.Ordinal);
        core.FrameNavigationStarting += (s, e) => e.Cancel = true;
        // 仅本机页面可触发 WebView2 自带的麦克风授权和屏幕选择框。
        core.PermissionRequested += (s, e) => {
            if (!e.Uri.StartsWith(origin + "/", StringComparison.Ordinal))
                e.State = CoreWebView2PermissionState.Deny;
        };
        core.NavigationCompleted += (s, e) => {
            if (e.IsSuccess) {
                status.Hide();
                view.Focus();
            } else if (e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                Fail("无法连接本机服务，请重新打开同频。");
        };
        core.ProcessFailed += (s, e) => {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                Fail("同频窗口意外中断，请重新打开客户端。");
        };
        core.ContainsFullScreenElementChanged += (s, e) => SetFullScreen(core.ContainsFullScreenElement);
        core.Navigate(origin + "/");
    }

    void SetFullScreen(bool enabled)
    {
        if (full == enabled) return;
        full = enabled;
        if (full) {
            previousState = WindowState;
            previousBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            var screen = Screen.FromControl(this).Bounds;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = screen;
        } else {
            FormBorderStyle = FormBorderStyle.Sizable;
            Bounds = previousBounds;
            WindowState = previousState;
        }
    }

    void Fail(string message)
    {
        if (stopped || failed) return;
        failed = true;
        BeginInvoke(new Action(() => {
            if (stopped) return;
            Shutdown();
            MessageBox.Show(this, message, "同频", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }));
    }

    void Shutdown()
    {
        if (stopped) return;
        stopped = true;
        poll.Dispose();
        try {
            view.Dispose();
            if (service != null && !service.HasExited) {
                service.StandardInput.Close();
                if (!service.WaitForExit(1200)) service.Kill();
            }
        } catch (IOException) { }
          catch (InvalidOperationException) { }
        finally {
            if (job != null) job.Dispose();
            if (service != null) service.Dispose();
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) Shutdown();
        base.Dispose(disposing);
    }
}

// 桌面窗口意外终止时，系统连同本机服务、临时隧道和快捷键子进程一起回收。
internal static class ServiceJob
{
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
        public ulong Reads, Writes, Others, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeFileHandle CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref ExtendedLimits info, int length);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);

    public static SafeFileHandle Attach(Process process)
    {
        var job = CreateJobObject(IntPtr.Zero, null);
        var limits = new ExtendedLimits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!job.IsInvalid && SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)) &&
            AssignProcessToJobObject(job, process.Handle)) return job;
        var error = new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        job.Dispose();
        throw error;
    }
}
