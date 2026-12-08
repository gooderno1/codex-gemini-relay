using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using UIA = System.Windows.Automation;
using Microsoft.Win32;

// The quota card follows the foreground desktop window without taking focus.
internal static class Desktop {
    [StructLayout(LayoutKind.Sequential)] internal struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] internal static extern bool GetClientRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] internal static extern bool ClientToScreen(IntPtr h, ref Point p);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] internal static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetClassName(IntPtr h, StringBuilder text, int count);
    [DllImport("user32.dll")] internal static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] internal static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] internal static extern IntPtr GetWindow(IntPtr h, uint what);
    private delegate bool WindowVisitor(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowVisitor visit, IntPtr context);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowStyle(IntPtr h, int index);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
    private const uint PreviousWindow = 3, KeepSize = 1, KeepPosition = 2, NoActivate = 0x10, KeepOwnerOrder = 0x200;
    internal const uint WindowOwner = 4;

    internal static bool IsTopmost(IntPtr window) { return (GetWindowStyle(window, -20) & 8) != 0; }
    internal static bool IsAbove(IntPtr card, IntPtr host) {
        if (GetWindow(host, PreviousWindow) == card) return true;
        bool above = false;
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            if (window == card) above = true;
            return window != card && window != host;
        }, IntPtr.Zero);
        return above;
    }
    internal static bool EnsureAboveOwner(IntPtr card, IntPtr host) {
        if (!IsWindowVisible(card) || GetWindow(card, WindowOwner) != host) return false;
        if (IsAbove(card, host)) return true;
        // A recreated desktop window can cover its visible, click-through owned card.
        // Insert immediately above that window, preserving other windows and input focus.
        IntPtr previous = GetWindow(host, PreviousWindow);
        if (previous == card) return true;
        if (previous != IntPtr.Zero && IsTopmost(previous)) previous = IntPtr.Zero; // HWND_TOP in the normal band
        return SetWindowPos(card, previous, 0, 0, 0, 0, KeepSize | KeepPosition | NoActivate | KeepOwnerOrder)
            && IsAbove(card, host);
    }

    private static int verifiedPid;
    private static bool IsClient(Process p) {
        if (p.Id == verifiedPid) return true;
        if (!String.Equals(p.ProcessName, "ChatGPT", StringComparison.OrdinalIgnoreCase) &&
            !String.Equals(p.ProcessName, "Codex", StringComparison.OrdinalIgnoreCase)) return false;
        string exe = p.MainModule.FileName;
        if (exe.IndexOf(@"\WindowsApps\OpenAI.Codex_", StringComparison.OrdinalIgnoreCase) < 0) return false;
        verifiedPid = p.Id;
        return true;
    }
    internal static IntPtr ForegroundHost() {
        var h = GetForegroundWindow();
        if (h == IntPtr.Zero || !IsWindowVisible(h) || IsIconic(h) || GetWindow(h, 4) != IntPtr.Zero) return IntPtr.Zero;
        var cls = new StringBuilder(80);
        GetClassName(h, cls, cls.Capacity);
        if (cls.ToString() != "Chrome_WidgetWin_1") return IntPtr.Zero;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        try { using (var p = Process.GetProcessById((int)pid)) return IsClient(p) ? h : IntPtr.Zero; }
        catch (Exception) { return IntPtr.Zero; }
    }
    internal static bool ClientOpen() {
        foreach (string name in new[] { "ChatGPT", "Codex" })
            foreach (var p in Process.GetProcessesByName(name)) using (p) {
                try { if (p.MainWindowHandle != IntPtr.Zero && IsClient(p)) return true; }
                catch (Exception) { }
            }
        return false;
    }
    internal static Rectangle ClientArea(IntPtr h) {
        Rect r;
        Point origin = Point.Empty;
        if (!GetClientRect(h, out r) || !ClientToScreen(h, ref origin)) return Rectangle.Empty;
        return new Rectangle(origin.X, origin.Y, r.Right - r.Left, r.Bottom - r.Top);
    }
}

public class Bucket {
    public string label { get; set; }
    public int? value { get; set; }
    public string reset { get; set; }
}
public class Group {
    public string name { get; set; }
    public long? manualResetsRemaining { get; set; }
    public Bucket[] rows { get; set; }
}
public class CardMode { public bool available { get; set; } public bool active { get; set; } public bool fullExecution { get; set; } public string token { get; set; } public string label { get; set; } public string hint { get; set; } }
public class Snapshot { public string @checked { get; set; } public Group[] groups { get; set; } public bool capture { get; set; }
    public CardMode cardMode { get; set; } public long sequence { get; set; } }
internal sealed class Owner : IWin32Window {
    public IntPtr Handle { get; private set; }
    public Owner(IntPtr handle) { Handle = handle; }
}

// Only this small target accepts pointer input. The quota body remains a
// transparent layered window so clicks outside it reach the original host.
internal sealed class PointerButton : Button {
    private bool pressed;
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; } // MA_NOACTIVATE
        if (m.Msg == 0x201 || m.Msg == 0x203) {
            pressed = true; Capture = true; return;
        }
        if (m.Msg == 0x202) {
            int xy = unchecked((int)m.LParam.ToInt64());
            bool click = pressed && ClientRectangle.Contains((short)(xy & 0xffff), (short)(xy >> 16));
            pressed = false; Capture = false;
            if (click && Enabled) OnClick(EventArgs.Empty);
            return;
        }
        if (m.Msg == 0x215 || m.Msg == 0x1f) pressed = false;
        base.WndProc(ref m);
    }
}
internal sealed class CardHelpButton : Form {
    internal readonly Button Button = new PointerButton();
    internal readonly ToolTip Hint = new ToolTip();
    protected override void Dispose(bool disposing) {
        if (disposing) Hint.Dispose();
        base.Dispose(disposing);
    }
    internal CardHelpButton(Action toggle, string label = "?") {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        ShowInTaskbar = false;
        Button.Text = label;
        Button.AccessibleName = label == "?" ? "agy 使用说明" : label;
        Button.Dock = DockStyle.Fill;
        Button.TabStop = false;
        Button.FlatStyle = FlatStyle.Flat;
        Button.FlatAppearance.BorderSize = 0;
        Button.Click += delegate { toggle(); };
        Controls.Add(Button);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80; return p; }
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; }
        base.WndProc(ref m);
    }
}
internal sealed class QuotaCard : Form {
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 250 };
    private readonly SourcesPanelMonitor panelMonitor;
    private readonly CardHelpButton helpButton;
    private readonly CardHelpButton modeButton;
    private readonly CardHelpButton fullExecutionButton;
    private CardMode cardMode = new CardMode();
    private long sequence;
    private bool probing;
    private DateTime nextMode;
    private IntPtr modeHost;
    private bool showHelp;
    private static readonly string[,] Rules = {
        { "装好后", "首次安装或更新命令：文件 → 新建窗口。" },
        { "审阅", "设置 → Hooks，逐项审阅 3 项 agy Hooks。" },
        { "开启", "打开接待开关，或发送 /agy。" },
        { "默认分工", "Codex 执行，agy 验收并回复。" },
        { "全量执行", "打开开关，或单次指定 agy 执行。" },
        { "切换", "关全量恢复交办；关接待或用 /agyoff 退出。" },
        { "权限", "沿用本聊天的授权和审批。" }
    };
    private Snapshot data;
    private string lastStatus, paintedAt;
    private DateTime nextRead, nextHostCheck, closedSince;
    private float scale = 1;
    private bool compact;
    private bool dark;
    private readonly bool userSession;
    private const int ValueWidth = 54, ResetWidth = 74, CompactNameWidth = 55;
    private static readonly Color ClearKey = Color.Magenta;
    private static readonly Group[] Waiting = new[] {
        new Group { name = "agy", rows = new[] { new Bucket { label = "正在读取…" } } },
        new Group { name = "Codex", rows = new[] { new Bucket { label = "正在读取…" } } }
    };
    private Group[] Groups { get { return data == null ? Waiting : data.groups; } }

    public QuotaCard(bool live = true, bool userSession = false, Action<string> onModeClick = null) {
        this.userSession = userSession;
        Text = "Codex · 订阅额度";
        AccessibleName = "订阅额度";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        AutoScaleMode = AutoScaleMode.None;
        DoubleBuffered = true;
        BackColor = ClearKey;
        TransparencyKey = ClearKey;
        var handle = Handle;
        helpButton = new CardHelpButton(delegate {
            if (!Visible) return;
            showHelp = !showHelp;
            if (live) TickWindow();
            Invalidate();
        });
        Action<string> clickMode = onModeClick ?? ProbeMode;
        modeButton = new CardHelpButton(delegate { clickMode("reception"); }, "本聊天由 agy 接待");
        fullExecutionButton = new CardHelpButton(delegate { clickMode("fullExecution"); }, "agy 全量执行");
        if (!live) return;
        panelMonitor = new SourcesPanelMonitor(delegate {
            try { BeginInvoke((Action)TickWindow); } catch (InvalidOperationException) { }
        });
        new Thread(ReadUpdates) { IsBackground = true }.Start();
        timer.Tick += delegate { TickWindow(); };
        timer.Start();
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            // WS_EX_NOACTIVATE | TOOLWINDOW | TRANSPARENT | LAYERED
            cp.ExStyle |= 0x08000000 | 0x80 | 0x20 | 0x80000;
            return cp;
        }
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x84) { m.Result = new IntPtr(-1); return; }  // HTTRANSPARENT
        base.WndProc(ref m);
    }
    private void ReadUpdates() {
        string line;
        try {
            while ((line = Console.ReadLine()) != null) {
                var update = new JavaScriptSerializer().Deserialize<Snapshot>(line);
                if (update != null && update.cardMode != null) {
                    BeginInvoke((Action)delegate {
                        if (update.sequence != sequence) return;
                        probing = false;
                        pendingClick = false;
                        cardMode = update.cardMode;
                        if (Visible) TickWindow();
                    });
                    continue;
                }
                if (update != null && update.capture) {
                    BeginInvoke((Action)CaptureOwnCard);
                    continue;
                }
                if (update == null || update.groups == null || update.groups.Length == 0) continue;
                BeginInvoke((Action)delegate {
                    data = update;
                    AccessibleDescription = String.Join("。", Groups.Select(g => g.name + "，" +
                        ManualResets(g, false) + "。" + String.Join("。", g.rows.Select(r => r.label + " " +
                        Percent(r.value) + "，下次重置 " + ResetAt(r.reset)))));
                    TickWindow();
                    Invalidate();
                });
            }
        } finally {
            try { BeginInvoke((Action)Application.ExitThread); } catch (InvalidOperationException) { }
        }
    }
    private void Emit(object obj) { Console.WriteLine(json.Serialize(obj)); Console.Out.Flush(); }
    private void CaptureOwnCard() {
        bool saved = false;
        if (Visible && data != null) {
            try {
                string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "codex-agy", "overlay");
                using (var img = new Bitmap(Width, Height)) {
                    DrawToBitmap(img, new Rectangle(Point.Empty, Size));
                    img.MakeTransparent(ClearKey);
                    img.Save(Path.Combine(folder, "quota-card.png"), System.Drawing.Imaging.ImageFormat.Png);
                    saved = true;
                }
            } catch (IOException) { } catch (ExternalException) { }
        }
        Emit(new { kind = "capture", saved = saved });
    }
    private void Report(object obj) {
        string status = json.Serialize(obj);
        if (status == lastStatus) return;
        lastStatus = status;
        Console.WriteLine(status);
        Console.Out.Flush();
    }
    private static bool DarkTheme() {
        object value = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
        return Object.Equals(value, 0);
    }
    private static int MeasureHelpHeight(int width) {
        using (var image = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(image)) {
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            return (int)Math.Ceiling(HelpRows(g, width - 1, Color.Black, false)) + 8;
        }
    }
    private static readonly Lazy<int> wideHelpHeight = new Lazy<int>(() => MeasureHelpHeight(260));
    private static readonly Lazy<int> narrowHelpHeight = new Lazy<int>(() => MeasureHelpHeight(188));
    internal static Rectangle Place(Rectangle host, int dpi, int groups, int rows, out bool small, Rectangle? panel = null, bool help = false) {
        float scale = dpi / 96f;
        int gap = ToPixels(12, scale), edge = ToPixels(8, scale);
        int border = Math.Max(1, ToPixels(1, scale));
        // UIA reports the inner bounds of the top card. Include its border and
        // the transparent pixel at our own left edge to align the painted outlines.
        int right = panel.HasValue ? Math.Min(host.Right, panel.Value.Right + border) : host.Right - edge + 1;
        int left = panel.HasValue ? Math.Max(host.Left, panel.Value.Left - 2 * border) : right - ToPixels(302, scale);
        int bottom = panel.HasValue ? panel.Value.Bottom : host.Top + ToPixels(341, scale);
        int top = bottom + gap;
        int fullHeight = ToPixels(help ? wideHelpHeight.Value : 118 + 24 * groups + 21 * rows, scale);
        small = host.Width < ToPixels(1230, scale) || right - left < ToPixels(260, scale) ||
            top + fullHeight + edge > host.Bottom;
        int width = Math.Min(host.Width, small ? ToPixels(188, scale) : right - left);
        int desired = small ? ToPixels(help ? narrowHelpHeight.Value : 79 + 40 * groups, scale) : fullHeight;
        if (help && (width < ToPixels(188, scale) || desired > host.Height)) return Rectangle.Empty;
        int height = Math.Min(host.Height, desired);
        int x = Math.Max(host.Left, right - width);
        if (top + height <= host.Bottom) return new Rectangle(x, top, width, height);
        int y = Math.Max(host.Top, host.Bottom - edge - height);
        if (left - gap - width >= host.Left) return new Rectangle(left - gap - width, y, width, height);
        if (right + gap + width <= host.Right) return new Rectangle(right + gap, y, width, height);
        if (!panel.HasValue) return new Rectangle(x, y, width, height);
        int above = panel.Value.Top - gap - height;
        return above >= host.Top ? new Rectangle(x, above, width, height) : Rectangle.Empty;
    }
    private static int ToPixels(int dip, float scale) { return (int)Math.Round(dip * scale); }
    private static int[] Box(Rectangle r) { return new[] { r.X, r.Y, r.Width, r.Height }; }
    private void ShowModeButton(CardHelpButton target, Rectangle bounds, string text) {
        if (target.Bounds != bounds) target.Bounds = bounds;
        target.Button.Enabled = cardMode.available && !pendingClick;
        target.Button.Text = text;
        target.Button.AccessibleDescription = cardMode.hint == null ? text : text + "。" + cardMode.hint;
        if (target.Hint.GetToolTip(target.Button) != (cardMode.hint ?? "")) target.Hint.SetToolTip(target.Button, cardMode.hint);
        target.Button.BackColor = helpButton.Button.BackColor;
        target.Button.ForeColor = helpButton.Button.ForeColor;
        if (!target.Visible) target.Show(this);
        Desktop.EnsureAboveOwner(target.Handle, Handle);
    }
    private bool Follow(IntPtr host, Rectangle bounds) {
        if (host == IntPtr.Zero) {
            helpButton.Hide();
            modeButton.Hide();
            fullExecutionButton.Hide();
            if (modeHost != IntPtr.Zero) ResetIdentity(IntPtr.Zero);
            showHelp = false;
            if (Visible) Hide();
            return false;
        }
        if (Visible && (Desktop.GetWindow(Handle, Desktop.WindowOwner) != host || !Desktop.IsWindowVisible(Handle))) Hide();
        if (Bounds != bounds) Bounds = bounds;
        if (!Visible) Show(new Owner(host));
        if (Desktop.EnsureAboveOwner(Handle, host)) {
            int side = ToPixels(25, scale);
            var target = new Rectangle(bounds.Right - side - ToPixels(5, scale), bounds.Top + ToPixels(3, scale), side, side);
            if (helpButton.Bounds != target) helpButton.Bounds = target;
            helpButton.Button.BackColor = dark ? Color.FromArgb(60,65,63) : Color.FromArgb(238,243,240);
            helpButton.Button.ForeColor = dark ? Color.WhiteSmoke : Color.FromArgb(62,79,73);
            if (!helpButton.Visible) helpButton.Show(this);
            Desktop.EnsureAboveOwner(helpButton.Handle, Handle);
            if (showHelp) { modeButton.Hide(); fullExecutionButton.Hide(); }
            else {
                if (modeHost != host) ResetIdentity(host);
                var modeBounds = new Rectangle(bounds.Left + ToPixels(8,scale),bounds.Top + ToPixels(compact ? 3 : 32,scale),
                    Math.Min(ToPixels(compact ? 143 : 188,scale),bounds.Width-side-ToPixels(14,scale)),ToPixels(21,scale));
                ShowModeButton(modeButton, modeBounds, cardMode.label ?? (cardMode.available ? "本聊天由 agy 接待   "+(cardMode.active ? "● 开" : "○ 关") : "当前聊天待识别"));
                modeBounds.Offset(0,ToPixels(24,scale));
                string executionState = cardMode.fullExecution ? (cardMode.active ? "● 开" : "已选 · 待审阅") : "○ 关";
                ShowModeButton(fullExecutionButton, modeBounds, "agy 全量执行   " + (cardMode.available ? executionState : "—"));
            }
            return true;
        }
        helpButton.Hide();
        modeButton.Hide();
        fullExecutionButton.Hide();
        showHelp = false;
        Hide();
        return false;
    }
    internal string Present(IntPtr host, Rectangle bounds, ChatSurface view, string anchorMode) {
        string reason;
        switch (view) {
            case ChatSurface.ImagePreview: reason = "image-preview"; break;
            case ChatSurface.RightPanel: reason = "right-panel"; break;
            case ChatSurface.Conversation:
                reason = anchorMode == "pending" ? "locating-panel" : bounds.IsEmpty ? "no-free-space" : null;
                break;
            default: reason = "unverified-view"; break;
        }
        bool shown = Follow(reason == null ? host : IntPtr.Zero, bounds);
        return reason ?? (shown ? null : "window-order");
    }
    internal bool TakeRefreshIfDue(DateTime now, string hiddenReason) {
        if (hiddenReason != null || now < nextRead) return false;
        nextRead = now.AddMinutes(2);
        return true;
    }
    private bool pendingClick;
    private void ResetIdentity(IntPtr host) {
        modeHost = host; cardMode = new CardMode(); sequence++;
        probing = false; pendingClick = false; nextMode = DateTime.MinValue;
    }
    private void ProbeMode(string control) {
        bool click = control != null;
        var host = Desktop.ForegroundHost();
        if (!Visible || host == IntPtr.Zero || modeHost != host || showHelp || (click && (!cardMode.available || pendingClick))) return;
        if (!click && (probing || DateTime.UtcNow < nextMode)) return;
        string project = "", title = "";
        try {
            var root = UIA.AutomationElement.FromHandle(host);
            var bar = root.FindFirst(UIA.TreeScope.Descendants, new UIA.OrCondition(
                new UIA.PropertyCondition(UIA.AutomationElement.NameProperty, "聊天工具栏"),
                new UIA.PropertyCondition(UIA.AutomationElement.NameProperty, "Chat toolbar")));
            if (bar != null) {
                var nodes = bar.FindAll(UIA.TreeScope.Descendants, new UIA.OrCondition(
                    new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty, UIA.ControlType.Text),
                    new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty, UIA.ControlType.Image)));
                foreach (UIA.AutomationElement e in nodes) {
                    var name = e.Current.Name;
                    if (e.Current.ControlType == UIA.ControlType.Image) {
                        foreach (var prefix in new[]{"项目：","项目:","Project:","專案："}) if (name.StartsWith(prefix)) project=name.Substring(prefix.Length).Trim();
                    } else if (!String.IsNullOrWhiteSpace(name)) {
                        if (title.Length > 0) { title = ""; break; }
                        title = name;
                    }
                }
            }
            uint pid;
            Desktop.GetWindowThreadProcessId(host,out pid);
            long started;
            using (var p = Process.GetProcessById((int)pid)) started = new DateTimeOffset(p.StartTime).ToUnixTimeMilliseconds();
            if (host != Desktop.ForegroundHost()) { ResetIdentity(IntPtr.Zero); return; }
            probing = true; pendingClick = click;
            nextMode = DateTime.UtcNow.AddSeconds(1);
            Emit(new {kind="chat-mode",sequence=++sequence, header=new {pid,started,hwnd=host.ToInt64(),project,title}, control, clickedToken=click ? cardMode.token : null});
        } catch (Exception) { ResetIdentity(host); nextMode=DateTime.UtcNow.AddSeconds(1); }
    }
    private void TickWindow() {
        var now = DateTime.UtcNow;
        var host = Desktop.ForegroundHost();
        var area = host == IntPtr.Zero ? Rectangle.Empty : Desktop.ClientArea(host);
        string anchorMode;
        ChatSurface view;
        if (area.Width < 180 || area.Height < 150) {
            panelMonitor.Read(IntPtr.Zero, Rectangle.Empty, 96, out anchorMode, out view);
            Follow(IntPtr.Zero, Rectangle.Empty);
            timer.Interval = 750;
            Report(new { kind = "window", mode = "hidden", reason = "inactive-window", nativeVisible = Desktop.IsWindowVisible(Handle) });
            if (userSession) return;
            if (now >= nextHostCheck) {
                nextHostCheck = now.AddSeconds(4);
                if (Desktop.ClientOpen()) closedSince = DateTime.MinValue;
                else if (closedSince == DateTime.MinValue) closedSince = now;
                else if ((now - closedSince).TotalSeconds >= 12) Application.ExitThread();
            }
            return;
        }
        closedSince = DateTime.MinValue;
        timer.Interval = 250;
        int dpi = (int)Desktop.GetDpiForWindow(host);
        if (dpi == 0) dpi = 96;
        scale = dpi / 96f;
        var panel = panelMonitor.Read(host, area, dpi, out anchorMode, out view);
        var bounds = view == ChatSurface.Conversation ?
            Place(area, dpi, Groups.Length, Groups.Sum(g => g.rows.Length), out compact, panel, showHelp) : Rectangle.Empty;
        if (bounds.IsEmpty && showHelp && view == ChatSurface.Conversation) {
            showHelp = false;
            bounds = Place(area, dpi, Groups.Length, Groups.Sum(g => g.rows.Length), out compact, panel);
        }
        string reason = Present(host, bounds, view, anchorMode);
        if (reason == null && !showHelp) ProbeMode(null);
        if (TakeRefreshIfDue(now, reason)) {
            dark = DarkTheme();
            Invalidate();
            Emit(new { kind = "refresh" });
        }
        if (reason != null) {
            Report(new { kind = "window", mode = "hidden", anchorMode, reason, nativeVisible = Desktop.IsWindowVisible(Handle) });
            return;
        }
        var probe = new Point(bounds.Left + bounds.Width / 2, bounds.Top + bounds.Height / 2);
        var hit = Desktop.WindowFromPoint(probe);
        Report(new {
            kind = "window", mode = "visible", layout = compact ? "compact" : "full",
            bounds = Box(Bounds), hostBounds = Box(area), dpi = dpi, anchorMode,
            panelBounds = panel.HasValue ? Box(panel.Value) : null,
            foregroundMatches = Desktop.GetForegroundWindow() == host,
            ownerMatches = Desktop.GetWindow(Handle, Desktop.WindowOwner) == host,
            nativeVisible = Desktop.IsWindowVisible(Handle), aboveOwner = Desktop.IsAbove(Handle, host),
            systemTopmost = Desktop.IsTopmost(Handle),
            clickThrough = Desktop.GetAncestor(hit, 2) == host,
            helpOpen = showHelp, helpTargetVisible = helpButton.Visible, modeAvailable = cardMode.available, modeActive = cardMode.active,
            fullExecution = cardMode.fullExecution, fullExecutionVisible = fullExecutionButton.Visible,
            paintedAt = paintedAt
        });
    }
    private static string Percent(int? value) { return value.HasValue ? value.Value + "%" : "—"; }
    private static string ResetAt(string timestamp) {
        DateTimeOffset time;
        if (!DateTimeOffset.TryParse(timestamp, CultureInfo.InvariantCulture, DateTimeStyles.None, out time)) return "未提供";
        return time <= DateTimeOffset.UtcNow ? "待更新" : time.ToLocalTime().ToString("MM/dd HH:mm", CultureInfo.InvariantCulture);
    }
    private static string ManualResets(Group group, bool countOnly) {
        if (!group.manualResetsRemaining.HasValue) return countOnly ? "未提供" : "手动重置次数未提供";
        return (countOnly ? "" : "可手动重置 ") + group.manualResetsRemaining.Value + " 次";
    }
    private static Bucket LowestWindow(Group group) {
        // For a tie, prefer the earliest published reset. The time and percent
        // must always come from the same window.
        return group.rows.Where(r => r.value.HasValue).OrderBy(r => r.value.Value)
            .ThenBy(r => r.reset == null).ThenBy(r => r.reset, StringComparer.Ordinal).FirstOrDefault();
    }
    private static GraphicsPath Rounded(RectangleF rect, float radius) {
        float d = 2 * radius;
        var p = new GraphicsPath();
        p.AddArc(rect.Left, rect.Top, d, d, 180, 90);
        p.AddArc(rect.Right-d, rect.Top, d, d, 270, 90);
        p.AddArc(rect.Right-d, rect.Bottom-d, d, d, 0, 90);
        p.AddArc(rect.Left, rect.Bottom-d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }
    private static void Label(Graphics g, string text, float x, float y, float w, float h, float size, Color color, bool bold, bool right) {
        using (var font = new Font("Microsoft YaHei UI", size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
        using (var ink = new SolidBrush(color))
        using (var fmt = new StringFormat { Alignment = right ? StringAlignment.Far : StringAlignment.Near,
            LineAlignment = StringAlignment.Center, Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
            g.DrawString(text, font, ink, new RectangleF(x, y, w, h), fmt);
    }
    private static float HelpRows(Graphics g, float w, Color ink, bool paint) {
        float rowY = 32;
        using (var font = new Font("Microsoft YaHei UI", 11, GraphicsUnit.Pixel))
        using (var bold = new Font(font, FontStyle.Bold))
        using (var brush = new SolidBrush(ink)) {
            const int bodyX = 64;
            for (int i = 0; i < Rules.GetLength(0); i++) {
                int bodyWidth = Math.Max(1, (int)w - bodyX - 10);
                float height = (float)Math.Ceiling(g.MeasureString(Rules[i,1], font, bodyWidth).Height) + 2;
                if (paint) g.DrawString(Rules[i,0], bold, brush, 12, rowY);
                if (paint) g.DrawString(Rules[i,1], font, brush, new RectangleF(bodyX, rowY, bodyWidth, height));
                rowY += height + 4;
            }
        }
        return rowY;
    }
    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        g.Clear(ClearKey);
        g.ScaleTransform(scale, scale);
        // A color-keyed window has binary transparency. Unblended edge pixels
        // avoid a colored fringe when the desktop composites the rounded card.
        g.SmoothingMode = SmoothingMode.None;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        float w = ClientSize.Width / scale, h = ClientSize.Height / scale;
        var ink = dark ? Color.WhiteSmoke : Color.FromArgb(36, 41, 43);
        var muted = dark ? Color.Silver : Color.FromArgb(94, 101, 104);
        var accent = dark ? Color.FromArgb(130, 213, 188) : Color.FromArgb(36, 114, 93);
        using (var bg = new SolidBrush(dark ? Color.FromArgb(39, 42, 43) : Color.FromArgb(253, 254, 253)))
        using (var border = new Pen(dark ? Color.FromArgb(73, 78, 79) : Color.FromArgb(216, 222, 220)))
        using (var outline = Rounded(new RectangleF(1, 1, w - 2, h - 2), 11)) {
            g.FillPath(bg, outline);
            g.DrawPath(border, outline);
        }
        if (showHelp) {
            Label(g, "agy 使用说明", 12, 4, w - 47, 24, 14, ink, true, false);
            HelpRows(g, w, ink, true);
            return;
        }
        float y = compact ? 70 : 104;
        float valueX = w - 14 - ValueWidth, resetX = valueX - ResetWidth - 2;
        if (compact) {
            Label(g, "最低剩余", 10, 52, w - 72, 18, 10, muted, false, false);
            Label(g, "手动重置", w - 62, 52, 52, 18, 10, muted, false, true);
        }
        if (!compact) {
            Label(g, "订阅额度", 14, 7, w - 86, 26, 15, ink, true, false);
            DateTime at;
            string time = data != null && DateTime.TryParse(data.@checked, out at) ? at.ToLocalTime().ToString("HH:mm") : "";
            Label(g, time, w - 97, 7, 56, 26, 12, muted, false, true);
            Label(g, "额度窗口", 14, 84, resetX - 19, 17, 10, muted, false, false);
            Label(g, "下次重置", resetX, 84, ResetWidth, 17, 10, muted, false, false);
            Label(g, "剩余", valueX, 84, ValueWidth, 17, 10, muted, false, true);
        }
        foreach (var group in Groups) {
            if (compact) {
                var low = LowestWindow(group);
                Label(g, group.name, 10, y, CompactNameWidth, 22, 13, ink, true, false);
                Label(g, Percent(low == null ? null : low.value), 10 + CompactNameWidth, y, ValueWidth, 22, 13, accent, true, false);
                Label(g, ManualResets(group, true), w - 62, y, 52, 22, 11, muted, false, true);
                Label(g, "下次重置 " + ResetAt(low == null ? null : low.reset), 10, y + 21, w - 20, 17, 11, muted, false, false);
                y += 40;
                continue;
            }
            Label(g, group.name, 14, y, w - 90, 23, 14, ink, true, false);
            Label(g, ManualResets(group, false), 75, y, w - 90, 23, 11, muted, false, true);
            y += 24;
            foreach (var row in group.rows) {
                Label(g, row.label, 15, y, resetX - 20, 21, 12, muted, false, false);
                Label(g, ResetAt(row.reset), resetX, y, ResetWidth, 21, 11, muted, false, false);
                Label(g, Percent(row.value), valueX, y, ValueWidth, 21, 13, accent, true, true);
                y += 21;
            }
        }
        paintedAt = data == null ? null : data.@checked;
    }
    protected override void Dispose(bool disposing) {
        if (disposing) {
            timer.Dispose();
            if (helpButton != null) helpButton.Dispose();
            if (modeButton != null) modeButton.Dispose();
            if (fullExecutionButton != null) fullExecutionButton.Dispose();
            if (panelMonitor != null) panelMonitor.Dispose();
        }
        base.Dispose(disposing);
    }

    [STAThread] public static void Main(string[] args) {
        var encoding = new UTF8Encoding(false);
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), encoding) { AutoFlush = true });
        Console.SetIn(new StreamReader(Console.OpenStandardInput(), encoding));
        Desktop.SetProcessDpiAwarenessContext(new IntPtr(-4));
        if (args.Length == 1 && args[0] == "--self-test") {
            bool small;
            var client = new Rectangle(0, 0, 2560, 1380);
            var reference = Place(client, 120, 2, 5, out small);
            // The 2125 x 1268 screenshot starts at (435,112) in the real client.
            // Inclusive native border spans x=1739..2115 and ends near y=314.
            var crop = new Point(435, 112);
            var nativeCard = Rectangle.FromLTRB(1739, 10, 2116, 315);
            var painted = Rectangle.FromLTRB(reference.Left + 1 - crop.X, reference.Top + 1 - crop.Y,
                reference.Right - crop.X, reference.Bottom - crop.Y);
            int gap = painted.Top - nativeCard.Bottom;
            bool anchored = !small && Math.Abs(painted.Left - nativeCard.Left) <= 1 &&
                Math.Abs(painted.Right - nativeCard.Right) <= 1 && gap >= 12 && gap <= 20;
            var resized = Place(new Rectangle(0, 0, 2560, 920), 120, 2, 5, out small);
            var moved = Place(new Rectangle(-2560, 32, 2560, 1380), 120, 2, 5, out small);
            bool follows = resized == reference && moved.X == reference.X - 2560 && moved.Y == reference.Y + 32;
            var dpi96 = Place(new Rectangle(0, 0, 2048, 1104), 96, 2, 5, out small);
            bool scales = !small && Math.Abs(reference.Top - 1.25 * dpi96.Top) <= 1 &&
                Math.Abs(reference.Width - 1.25 * dpi96.Width) <= 1;
            var narrow = Place(new Rectangle(0, 0, 1050, 700), 120, 2, 5, out small);
            bool compactBelow = small && narrow.Top == reference.Top && narrow.Bottom <= 700;
            var shortWindow = new Rectangle(0, 0, 1700, 440);
            var beside = Place(shortWindow, 120, 2, 5, out small);
            bool compactBeside = small && shortWindow.Contains(beside) && beside.Right < shortWindow.Right - reference.Width;
            var actual = new Rectangle(2175, 122, 375, 304);
            var measured = Place(client, 120, 2, 5, out small, actual);
            var expanded = new Rectangle(actual.Left, actual.Top, actual.Width, 573);
            var lower = Place(client, 120, 2, 5, out small, expanded);
            var wider = Rectangle.FromLTRB(actual.Left - 50, actual.Top, actual.Right, actual.Bottom - 80);
            var raised = Place(client, 120, 2, 5, out small, wider);
            bool adjusts = measured == reference && lower.Top - measured.Top == expanded.Height - actual.Height &&
                raised.Top == wider.Bottom + 15 && raised.Right == reference.Right && raised.Left == reference.Left - 50;
            var shortPanel = new Rectangle(1315, 60, 375, 370);
            var compactCard = Place(shortWindow, 120, 2, 5, out small, shortPanel);
            bool avoids = small && shortWindow.Contains(compactCard) && compactCard.Right <= shortPanel.Left - 15;
            var tiny = new Rectangle(0, 0, 300, 170);
            bool hidesWhenFull = Place(tiny, 120, 2, 5, out small, tiny).IsEmpty;
            var soon = DateTimeOffset.UtcNow.AddDays(1);
            var earliest = new Bucket { value = 5, reset = soon.ToString("o") };
            var sample = new Group { manualResetsRemaining = 0, rows = new[] {
                new Bucket { value = 80, reset = soon.AddHours(-2).ToString("o") },
                new Bucket { value = 5 }, new Bucket { value = 5, reset = soon.AddHours(1).ToString("o") }, earliest
            } };
            bool resetDetails = LowestWindow(sample) == earliest && ManualResets(sample, true) == "0 次" &&
                ResetAt(earliest.reset) == soon.ToLocalTime().ToString("MM/dd HH:mm", CultureInfo.InvariantCulture) &&
                ResetAt(null) == "未提供" && ResetAt(soon.AddDays(-3).ToString("o")) == "待更新";
            sample.manualResetsRemaining = null;
            resetDetails &= ManualResets(sample, true) == "未提供";
            bool numericColumnsFit, helpFits;
            using (var bitmap = new Bitmap(378, 279))
            using (var graphics = Graphics.FromImage(bitmap))
            using (var percentFont = new Font("Microsoft YaHei UI", 13, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var resetFont = new Font("Microsoft YaHei UI", 11, FontStyle.Regular, GraphicsUnit.Pixel)) {
                graphics.ScaleTransform(1.25f, 1.25f);
                graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                helpFits = true;
                foreach (int dpi in new[] {96,120,144}) {
                    foreach (int panelWidth in new[] {188,260,302}) {
                        float factor = dpi / 96f;
                        var area = new Rectangle(0, 0, ToPixels(1500,factor), ToPixels(900,factor));
                        var panel = new Rectangle(ToPixels(1000,factor), 0, ToPixels(panelWidth,factor), ToPixels(160,factor));
                        Rectangle box = Place(area, dpi, 2, 5, out small, panel, true);
                        graphics.ResetTransform();
                        graphics.ScaleTransform(factor, factor);
                        float needed = HelpRows(graphics, box.Width/factor, Color.Black, false) + 4;
                        if (box.IsEmpty || needed > box.Height/factor) {
                            Console.Error.WriteLine("Help height at {0} DPI, width {1}: needs {2}, got {3}", dpi, panelWidth, needed, box.Height/factor);
                            helpFits = false;
                        }
                    }
                }
                graphics.ResetTransform();
                graphics.ScaleTransform(1.25f, 1.25f);
                numericColumnsFit = graphics.MeasureString("100%", percentFont).Width <= ValueWidth &&
                    graphics.MeasureString("Codex", percentFont).Width <= CompactNameWidth &&
                    graphics.MeasureString("12/28 23:59", resetFont).Width <= ResetWidth;
            }
            bool hides, restores, helpToggle, helpHides, executionToggle;
            string clickedControl = null;
            using (var fixture = new Form())
            using (var card = new QuotaCard(false, false, control => clickedControl = control)) {
                var offscreen = new Rectangle(-20000, -20000, 240, 200);
                card.Follow(fixture.Handle, offscreen);
                executionToggle = !card.fullExecutionButton.Button.Enabled;
                card.cardMode = new CardMode {available = true, active = true};
                card.Follow(fixture.Handle, offscreen);
                card.fullExecutionButton.Button.PerformClick();
                executionToggle &= clickedControl == "fullExecution" && card.fullExecutionButton.Button.Text.Contains("关");
                card.cardMode.fullExecution = true;
                card.compact = true;
                card.Follow(fixture.Handle, offscreen);
                executionToggle &= card.fullExecutionButton.Visible && card.fullExecutionButton.Button.Text.Contains("开") &&
                    card.Bounds.Contains(card.fullExecutionButton.Bounds) && !card.modeButton.Bounds.IntersectsWith(card.fullExecutionButton.Bounds);
                card.helpButton.Button.PerformClick();
                helpToggle = card.showHelp && card.helpButton.Visible && card.Bounds.Contains(card.helpButton.Bounds);
                card.helpButton.Button.PerformClick();
                helpToggle &= !card.showHelp;
                card.helpButton.Button.PerformClick();
                card.Follow(IntPtr.Zero, Rectangle.Empty);
                helpHides = !card.showHelp && !card.helpButton.Visible && !card.fullExecutionButton.Visible;
                hides = !card.Visible && !Desktop.IsWindowVisible(card.Handle);
                offscreen.Offset(25, 45);
                card.Follow(fixture.Handle, offscreen);
                restores = card.Visible && card.Bounds == offscreen && Desktop.GetWindow(card.Handle, 4) == fixture.Handle;
            }
            Console.WriteLine(new JavaScriptSerializer().Serialize(new { reference = Box(reference), paintedInCrop = Box(painted),
                gap, anchored, follows, scales, compactBelow, compactBeside, adjusts, avoids, hidesWhenFull,
                resetDetails, numericColumnsFit, helpFits, hides, restores, helpToggle, helpHides, executionToggle }));
            Environment.ExitCode = anchored && follows && scales && compactBelow && compactBeside && adjusts && avoids &&
                hidesWhenFull && resetDetails && numericColumnsFit && helpFits && hides && restores && helpToggle && helpHides && executionToggle ? 0 : 1;
            return;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var card = new QuotaCard(true, args.Contains("--session"))) Application.Run();
    }
}
