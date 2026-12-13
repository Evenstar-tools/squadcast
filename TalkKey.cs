using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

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
    private static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);

    [DllImport("user32.dll")]
    private static extern bool UnregisterHotKey(IntPtr window, int id);

    [DllImport("user32.dll")]
    private static extern uint MsgWaitForMultipleObjectsEx(uint count, ref IntPtr handle, uint timeout, uint mask, uint flags);

    [DllImport("user32.dll")]
    private static extern bool PeekMessageW(out Message msg, IntPtr window, uint min, uint max, uint flags);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);

    private static void Toggle(Process parent)
    {
        const int Id = 1;
        const uint MOD_ALT = 1, MOD_CONTROL = 2, MOD_NOREPEAT = 0x4000;
        const uint WM_HOTKEY = 0x0312, QS_HOTKEY = 0x0080, MWMO_INPUTAVAILABLE = 4, PM_REMOVE = 1;
        IntPtr handle = parent.Handle;
        const uint modifiers = MOD_ALT | MOD_CONTROL | MOD_NOREPEAT;
        bool primary = RegisterHotKey(IntPtr.Zero, Id, modifiers, 'M');
        if (!primary && !RegisterHotKey(IntPtr.Zero, Id, modifiers, 'K'))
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

    private static void PushToTalk(Process parent)
    {
        const int RightControl = 0xA3;
        bool? previous = null;
        while (!parent.HasExited)
        {
            bool pressed = (GetAsyncKeyState(RightControl) & 0x8000) != 0;
            if (pressed != previous)
            {
                Console.WriteLine(pressed ? "1" : "0");
                previous = pressed;
            }
            Thread.Sleep(16);
        }
    }

    public static void Main(string[] args)
    {
        int pid;
        if (args.Length == 0 || !Int32.TryParse(args[0], out pid)) return;
        Process parent;
        try { parent = Process.GetProcessById(pid); }
        catch (ArgumentException) { return; }
        using (parent)
        {
            if (args.Length == 2 && args[1] == "--toggle") Toggle(parent);
            else if (args.Length == 1) PushToTalk(parent);
        }
    }
}
