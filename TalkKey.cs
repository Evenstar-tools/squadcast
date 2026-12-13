using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Local host only. Windows dispatches the registered shortcut to this thread.
internal static class TalkKey
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Message
    {
        public IntPtr Window;
        public uint Type;
        public IntPtr WParam, LParam;
        public uint Time;
        public int X, Y;
        public uint Reserved;
    }

    [DllImport("user32.dll")]
    internal static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);

    [DllImport("user32.dll")]
    internal static extern bool UnregisterHotKey(IntPtr window, int id);

    [DllImport("user32.dll")]
    private static extern uint MsgWaitForMultipleObjectsEx(uint count, ref IntPtr handle, uint timeout, uint mask, uint flags);

    [DllImport("user32.dll")]
    private static extern bool PeekMessageW(out Message msg, IntPtr window, uint min, uint max, uint flags);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);

    private static void Toggle(Process parent, uint modifiers, uint key, bool allowFallback)
    {
        const int Id = 1;
        const uint MOD_NOREPEAT = 0x4000;
        const uint WM_HOTKEY = 0x0312, QS_HOTKEY = 0x0080, MWMO_INPUTAVAILABLE = 4, PM_REMOVE = 1;
        IntPtr handle = parent.Handle;
        modifiers |= MOD_NOREPEAT;
        bool primary = RegisterHotKey(IntPtr.Zero, Id, modifiers, key);
        if (!primary && (!allowFallback || !RegisterHotKey(IntPtr.Zero, Id, modifiers, 'K')))
        {
            Console.WriteLine("unavailable");
            return;
        }
        try
        {
            Console.WriteLine(primary ? "ready" : "ready-k");
            // Sleep until the parent exits (index 0) or a hotkey arrives (index 1).
            while (MsgWaitForMultipleObjectsEx(1, ref handle, UInt32.MaxValue, QS_HOTKEY, MWMO_INPUTAVAILABLE) == 1)
            {
                Message msg;
                while (PeekMessageW(out msg, IntPtr.Zero, WM_HOTKEY, WM_HOTKEY, PM_REMOVE))
                {
                    if (msg.Type == WM_HOTKEY && msg.WParam == (IntPtr)Id)
                        Console.WriteLine("toggle");
                }
            }
        }
        finally
        {
            UnregisterHotKey(IntPtr.Zero, Id);
        }
    }

    private static void PushToTalk(Process parent, int key)
    {
        bool? previous = null;
        while (!parent.HasExited)
        {
            bool pressed = (GetAsyncKeyState(key) & 0x8000) != 0;
            if (pressed != previous)
            {
                Console.WriteLine(pressed ? "1" : "0");
                previous = pressed;
            }
            Thread.Sleep(16);
        }
    }

    [STAThread]
    public static void Main(string[] args)
    {
        int pid;
        if (args.Length == 0 || !Int32.TryParse(args[0], out pid) || pid <= 0) return;
        Process parent;
        try { parent = Process.GetProcessById(pid); }
        catch (ArgumentException) { return; }
        try
        {
            uint modifiers;
            int key;
            if (args.Length == 1) PushToTalk(parent, 0xA3);
            else if (args.Length == 2 && args[1] == "--toggle") Toggle(parent, 3, 'M', true);
            else if (args.Length == 2 && args[1] == "--overlay") SquadOverlay.Run(parent);
            else if (Int32.TryParse(args[args.Length - 1], out key) && key > 0 && key < 255)
            {
                if (args.Length == 3 && args[1] == "--ptt") PushToTalk(parent, key);
                else if (args.Length == 4 && args[1] == "--toggle" &&
                         UInt32.TryParse(args[2], out modifiers) && modifiers <= 15)
                    Toggle(parent, modifiers, (uint)key, false);
            }
        }
        catch (IOException) { /* Parent pipe closed during shutdown. */ }
        finally { parent.Dispose(); }
    }
}

// The local room supplies only the latest display state. No media or keystrokes enter this window.
internal sealed class SquadOverlay : Form
{
    public sealed class Member
    {
        public string name { get; set; }
        public bool speaking { get; set; }
        public bool mic { get; set; }
        public bool self { get; set; }
        public bool offline { get; set; }
    }

    public sealed class Frame
    {
        public string corner { get; set; }
        public int opacity { get; set; }
        public bool mic { get; set; }
        public bool sharing { get; set; }
        public int viewers { get; set; }
        public int? rtt { get; set; }
        public Member[] members { get; set; }
    }

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint color, byte alpha, uint flags);

    private readonly Color accent = Color.FromArgb(192, 249, 135);
    private readonly Color muted = Color.FromArgb(179, 194, 213);
    private readonly Color warning = Color.FromArgb(255, 160, 161);
    private readonly Font body, heading;
    private readonly float scale;
    private Frame current, pending;
    private volatile bool finished;
    private const int HideId = 2;
    private bool hideRegistered, hidden;

    private SquadOverlay()
    {
        Text = "同频 · 游戏悬浮窗";
        ShowInTaskbar = false;
        TopMost = true;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        DoubleBuffered = true;
        BackColor = Color.FromArgb(15, 23, 34);
        ForeColor = Color.FromArgb(243, 246, 253);
        using (Graphics g = CreateGraphics()) scale = g.DpiX / 96f;
        body = new Font("Microsoft YaHei UI", Px(14), FontStyle.Regular, GraphicsUnit.Pixel);
        heading = new Font(body, FontStyle.Bold);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            if (hideRegistered && IsHandleCreated) TalkKey.UnregisterHotKey(Handle, HideId);
            if (body != null) body.Dispose();
            if (heading != null) heading.Dispose();
        }
        base.Dispose(disposing);
    }

    private int Px(int value) { return (int)Math.Round(scale * value); }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0312 && m.WParam.ToInt32() == HideId && hideRegistered)
        {
            hidden = !hidden;
            if (hidden) Hide();
            else if (current != null) Show();
            Console.WriteLine(hidden ? "hidden" : "visible");
            return;
        }
        base.WndProc(ref m);
    }
    protected override CreateParams CreateParams
    {
        get
        {
            // 隐藏启动时仅设置 Form.TopMost 可能丢失置顶样式，在创建句柄时一并指定。
            const int Layered = 0x80000, Transparent = 0x20, NoActivate = 0x8000000, ToolWindow = 0x80, AlwaysOnTop = 0x8;
            CreateParams p = base.CreateParams;
            p.ExStyle |= Layered | Transparent | NoActivate | ToolWindow | AlwaysOnTop;
            return p;
        }
    }

    private void Display(Frame next)
    {
        current = next;
        Rectangle area = Screen.PrimaryScreen.WorkingArea;
        int w = Px(232), h = Px(78 + current.members.Length * 26);
        bool right = next.corner == "tr" || next.corner == "br";
        bool bottom = next.corner == "bl" || next.corner == "br";
        int x = right ? area.Right - w - Px(16) : area.Left + Px(16);
        int y = bottom ? area.Bottom - h - Px(16) : area.Top + Px(16);
        if (Width != w || Height != h)
        {
            using (GraphicsPath path = new GraphicsPath())
            {
                int d = Px(20);
                path.AddArc(0, 0, d, d, 180, 90);
                path.AddArc(w - d, 0, d, d, 270, 90);
                path.AddArc(w - d, h - d, d, d, 0, 90);
                path.AddArc(0, h - d, d, d, 90, 90);
                path.CloseFigure();
                Region = new Region(path);
            }
        }
        SetBounds(x, y, w, h);
        int alpha = Math.Max(50, Math.Min(100, next.opacity)) * 255 / 100;
        SetLayeredWindowAttributes(Handle, 0, (byte)alpha, 2);
        if (!Visible && !hidden) Show();
        Invalidate();
    }

    private void DrawText(Graphics g, string text, Font font, Color color, int x, int y, int width, bool right)
    {
        const TextFormatFlags flags = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
            TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
        TextRenderer.DrawText(g, text, font, new Rectangle(Px(x), Px(y), Px(width), Px(26)),
            color, flags | (right ? TextFormatFlags.Right : TextFormatFlags.Left));
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (current == null) return;
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        int footer = 40 + current.members.Length * 26;
        using (Pen line = new Pen(Color.FromArgb(47, 60, 76)))
        using (Pen wave = new Pen(accent, Px(3)))
        {
            g.DrawLine(line, Px(13), Px(35), Px(219), Px(35));
            g.DrawLine(line, Px(13), Px(footer + 3), Px(219), Px(footer + 3));
            wave.StartCap = wave.EndCap = LineCap.Round;
            int[] heights = { 2, 6, 4, 7, 2 };
            for (int i = 0; i < heights.Length; i++)
                g.DrawLine(wave, Px(15 + i * 5), Px(18 - heights[i]), Px(15 + i * 5), Px(18 + heights[i]));
        }
        DrawText(g, "同频", heading, ForeColor, 44, 5, 80, false);
        if (current.rtt.HasValue)
            DrawText(g, current.rtt + " ms", body, muted, 130, 5, 88, true);
        for (int i = 0; i < current.members.Length; i++)
        {
            Member m = current.members[i];
            if (m == null) continue;
            int y = 40 + i * 26;
            bool open = m.self ? current.mic : m.mic;
            bool talking = m.speaking && open && !m.offline;
            Color tint = talking ? accent : muted;
            string name = (m.name ?? "").Replace('\n', ' ').Replace('\r', ' ');
            string status = m.offline ? "重连中" : talking ? "说话中" : !open ? "已关麦" : "";
            using (Brush dot = new SolidBrush(talking ? accent : Color.FromArgb(95, 112, 134)))
                g.FillEllipse(dot, Px(14), Px(y + 10), Px(7), Px(7));
            DrawText(g, (m.self ? "我 · " : "") + name, body, talking ? accent : ForeColor, 30, y, 135, false);
            DrawText(g, status, body, tint, 165, y, 53, true);
        }
        DrawText(g, current.mic ? "麦克风已开" : "麦克风已关", heading, current.mic ? accent : warning,
            14, footer + 7, 90, false);
        if (current.sharing)
            DrawText(g, "共享 · " + current.viewers + " 人观看", body, ForeColor, 102, footer + 7, 116, true);
    }

    private void ReadFrames()
    {
        JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8192, RecursionLimit = 6 };
        try
        {
            using (StreamReader input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
            {
                string line;
                while ((line = input.ReadLine()) != null)
                {
                    try
                    {
                        Frame next = json.Deserialize<Frame>(line);
                        if (next != null && next.members != null && next.members.Length <= 6)
                            Interlocked.Exchange(ref pending, next);
                    }
                    catch (ArgumentException) { }
                    catch (InvalidOperationException) { }
                }
            }
        }
        catch (IOException) { }
        finally { finished = true; }
    }

    private void RefreshFrame()
    {
        Frame next = Interlocked.Exchange(ref pending, null);
        if (next != null) Display(next);
    }

    public static void Run(Process parent)
    {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        using (SquadOverlay overlay = new SquadOverlay())
        using (System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer { Interval = 80 })
        {
            tick.Tick += delegate
            {
                if (overlay.finished || parent.HasExited) { Application.ExitThread(); return; }
                overlay.RefreshFrame();
            };
            tick.Start();
            new Thread(overlay.ReadFrames) { IsBackground = true }.Start();
            Console.WriteLine("ready");
            overlay.hideRegistered = TalkKey.RegisterHotKey(overlay.Handle, HideId, 0x4003, 'H');
            Console.WriteLine(overlay.hideRegistered ? "hide-ready" : "hide-unavailable");
            Application.Run();
        }
    }
}
