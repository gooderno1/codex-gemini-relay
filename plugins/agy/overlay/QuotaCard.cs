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
    [DllImport("user32.dll")] internal static extern bool ShowWindow(IntPtr h, int command);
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
    internal static void SetPinned(IntPtr window,bool pinned) {
        SetWindowPos(window,new IntPtr(pinned?-1:-2),0,0,0,0,KeepSize|KeepPosition|NoActivate);
    }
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
    private static long verifiedStart;
    internal static bool IsClient(Process p) {
        if (p.Id == verifiedPid && p.StartTime.Ticks == verifiedStart) return true;
        if (!String.Equals(p.ProcessName, "ChatGPT", StringComparison.OrdinalIgnoreCase) &&
            !String.Equals(p.ProcessName, "Codex", StringComparison.OrdinalIgnoreCase)) return false;
        string exe = p.MainModule.FileName;
        if (exe.IndexOf(@"\WindowsApps\OpenAI.Codex_", StringComparison.OrdinalIgnoreCase) < 0) return false;
        verifiedStart = p.StartTime.Ticks;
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
    private static readonly int CurrentSession=Process.GetCurrentProcess().SessionId;
    internal static bool ClientOpen() {
        foreach (string name in new[] { "ChatGPT", "Codex" })
            foreach (var p in Process.GetProcessesByName(name)) using (p) {
                try { if (p.SessionId==CurrentSession && p.MainWindowHandle != IntPtr.Zero && IsClient(p)) return true; }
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
public class HookCheck {
    public string name { get; set; }
    public string status { get; set; }
    public string Label {
        get {
            switch (status) {
                case "ready": return "已就绪";
                case "disabled": return "未启用";
                case "missing": return "未登记";
                case "review_required": return "待审阅";
                default: return "未核验";
            }
        }
    }
}
public class KiroOption {
    public string id {get;set;}
    public string label {get;set;}
}
public class CardMode {
    public bool kiro {get;set;}
    public bool kiroReady {get;set;}
    public string credits {get;set;}
    public string model {get;set;}
    public KiroOption[] models {get;set;}
    public string warning {get;set;}
    public bool newChat {get;set;}
    public bool projectUnverified {get;set;}
    public bool locating {get;set;}
    public bool stale {get;set;}
    public HookCheck[] checks {get;set;}
    public bool available {get;set;}
    public bool readOnly {get;set;}
    public bool background {get;set;}
    public bool active {get;set;}
    public bool fullExecution {get;set;}
    public string token {get;set;}
    public string label {get;set;}
    public string hint {get;set;}
    public string hookState {get;set;}
    public string hookLabel {get;set;}
}
public class Snapshot {
    public string kiro {get;set;}
    public CardOptions settings {get;set;}
    public bool open {get;set;} public bool preview {get;set;} public bool reset {get;set;}
    public bool probeDock {get;set;} public int attempt {get;set;} public bool ping {get;set;}
    public string @checked { get; set; } public Group[] groups { get; set; } public bool capture { get; set; }
    public bool partial { get; set; } public bool invalidate { get; set; } public bool routeChanged { get; set; } public CardMode cardMode { get; set; } public long sequence { get; set; } }
internal sealed class Owner : IWin32Window {
    public IntPtr Handle { get; private set; }
    public Owner(IntPtr handle) { Handle = handle; }
}

// Only this small target accepts pointer input. The quota body remains a
// transparent layered window so clicks outside it reach the original host.
internal sealed class PointerButton : Button {
    private bool pressed,hot;
    internal void HoverFrame() { hot=true; }
    protected override void OnMouseEnter(EventArgs e) {base.OnMouseEnter(e);hot=true;Invalidate();}
    protected override void OnMouseLeave(EventArgs e) {base.OnMouseLeave(e);hot=false;Invalidate();}
    internal string Token, PressedToken;
    internal string SwitchLabel;
    internal bool SwitchOn, Dark, Gear, Selector, IsTitle;
    internal string StatusTitle, StatusAction, StatusDetail, StatusKind;
    private void DrawStatus(Graphics g, float s, TextFormatFlags flags) {
        bool ok = StatusKind == "ready", pending = StatusKind == "action_required";
        bool neutral = StatusKind=="draft" || StatusKind=="locating";
        var palette=new RelayPalette(Dark);
        Color tint=ok?palette.GoodFill:pending?palette.PendingFill:palette.Info;
        Color ink=ok?palette.Good:pending?palette.Pending:palette.Blue;
        if(neutral) {
            tint=Dark ? Color.FromArgb(55,68,86) : Color.FromArgb(242,245,249);
            ink=Dark ? Color.FromArgb(210,223,241) : Color.FromArgb(66,86,110);
        }
        if (SystemInformation.HighContrast) { tint = SystemColors.Highlight; ink = SystemColors.HighlightText; }
        var box = new RectangleF(1,1,Width-2,Height-2);
        using (var edge = QuotaCard.Rounded(box, 5*s))
        using (var fill = new SolidBrush(tint))
        using (var stroke = new Pen(Color.FromArgb(50,ink),s)) {
            g.FillPath(fill,edge); g.DrawPath(stroke,edge);
        }
        int height = StatusDetail == null ? Height : (int)(25*s);
        float x = 13*s, y = height / 2f;
        using (var pen = new Pen(ink,1.3f*s)) {
            pen.StartCap = pen.EndCap = LineCap.Round;
            g.DrawEllipse(pen,x-6*s,y-6*s,12*s,12*s);
            if (ok) g.DrawLines(pen,new[]{new PointF(x-3*s,y),new PointF(x-s,y+2*s),new PointF(x+3*s,y-2*s)});
            else {
                int dir = pending ? 1 : -1;
                g.DrawLine(pen,x,y-3*s*dir,x,y+s*dir);
                g.DrawLine(pen,x,y+3*s*dir,x+.1f*s,y+3*s*dir);
            }
        }
        var line = new Rectangle((int)(24*s),0,Width-(int)(31*s),height);
        TextRenderer.DrawText(g,StatusTitle,Font,line,ink,flags);
        TextRenderer.DrawText(g,StatusAction,Font,line,ink,flags|TextFormatFlags.Right);
        if (StatusDetail != null) {
            using (var sub = new Font(Font.FontFamily,11*s,GraphicsUnit.Pixel))
                TextRenderer.DrawText(g,StatusDetail,sub,new Rectangle((int)(8*s),height-2,Width-(int)(16*s),Height-height),ink,flags|TextFormatFlags.EndEllipsis);
        }
    }
    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        g.Clear(BackColor);
        float s = Font.Size / 12f;
        int pad = (int)Math.Round(6 * s);
        var ink = Enabled ? ForeColor : SystemColors.GrayText;
        var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        if (StatusTitle != null) { DrawStatus(g,s,flags); return; }
        var palette=new RelayPalette(Dark);
        bool contrast=SystemInformation.HighContrast;
        bool hover=hot && Enabled;
        var edgeInk=contrast?palette.Ink:Color.FromArgb(84,palette.Blue);
        var textInk=hover && contrast?SystemColors.HighlightText:palette.Blue;
        var box=new RectangleF(1,1,Width-3,Height-3);
        if(Gear || Text=="×") {
            if(hover) {
                using(var bg=new SolidBrush(palette.Hover))
                using(var edge=QuotaCard.Rounded(box,6*s)) g.FillPath(bg,edge);
            }
            Color color=hover?textInk:palette.Muted;
            if(Gear) {
                using(var font=new Font("Segoe MDL2 Assets",16*s,GraphicsUnit.Pixel))
                    TextRenderer.DrawText(g,"\uE713",font,ClientRectangle,color,flags|TextFormatFlags.HorizontalCenter);
            } else {
                float x=Width/2f,y=Height/2f;
                using(var pen=new Pen(color,1.55f*s)) {
                    pen.StartCap=pen.EndCap=LineCap.Round;
                    g.DrawLine(pen,x-4*s,y-4*s,x+4*s,y+4*s);
                    g.DrawLine(pen,x-4*s,y+4*s,x+4*s,y-4*s);
                }
            }
            return;
        }
        if(SwitchLabel==null) {
            bool help=Text=="?";
            if(!IsTitle || hover) {
                Color fill=hover?palette.Hover:help?palette.Surface:palette.Info;
                using(var bg=new SolidBrush(fill))
                using(var edge=QuotaCard.Rounded(box,help?box.Height/2:6*s))
                using(var pen=new Pen(hover?palette.Blue:edgeInk,s)) {
                    g.FillPath(bg,edge);
                    g.DrawPath(pen,edge);
                }
            }
            if(Selector) {
                var accent=IsTitle && !hover?palette.Ink:textInk;
                using(var f=new Font(Font.FontFamily,(IsTitle?15:12)*s,IsTitle?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel))
                    TextRenderer.DrawText(g,Text,f,new Rectangle(0,0,Width-(int)((IsTitle?11:15)*s),Height),accent,flags|TextFormatFlags.HorizontalCenter|TextFormatFlags.EndEllipsis);
                float x=Width-(IsTitle?7:10)*s,y=Height/2f;
                using(var pen=new Pen(accent,1.45f*s)) {
                    pen.LineJoin=LineJoin.Round;
                    g.DrawLines(pen,new[]{new PointF(x-3*s,y-s),new PointF(x,y+2*s),new PointF(x+3*s,y-s)});
                }
            } else {
                TextRenderer.DrawText(g,Text,Font,ClientRectangle,textInk,flags|TextFormatFlags.HorizontalCenter);
            }
            return;
        }
        float h = 15 * s, w = 30 * s;
        var track = new RectangleF(Width - pad - w, (Height - h) / 2, w, h);
        using (var path = QuotaCard.Rounded(track, h / 2))
        using (var fill = new SolidBrush(SwitchOn
            ? palette.Action
            : (Dark ? Color.FromArgb(114,129,148) : Color.FromArgb(174,189,209))))
        using (var thumb = new SolidBrush(Color.White)) {
            g.FillPath(fill, path);
            g.FillEllipse(thumb, SwitchOn ? track.Right - h + s : track.Left + s, track.Top + s, h - 2*s, h - 2*s);
        }
        var label = new Rectangle(pad, 0, (int)track.Left - 2 * pad, Height);
        TextRenderer.DrawText(g, SwitchLabel, Font, label, ink, flags | TextFormatFlags.EndEllipsis);
        using (var pen = new Pen(palette.Line)) g.DrawLine(pen, 0, Height - 1, Width, Height - 1);
    }
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; } // MA_NOACTIVATE
        if (m.Msg == 0x201 || m.Msg == 0x203) {
            PressedToken=Token; pressed = true; Capture = true; return;
        }
        if (m.Msg == 0x202) {
            int xy = unchecked((int)m.LParam.ToInt64());
            bool click = pressed && ClientRectangle.Contains((short)(xy & 0xffff), (short)(xy >> 16));
            pressed = false; Capture = false;
            if (click && Enabled && Token == PressedToken) OnClick(EventArgs.Empty);
            return;
        }
        if (m.Msg == 0x215 || m.Msg == 0x1f) pressed = false;
        base.WndProc(ref m);
    }
}
internal sealed class CardHelpButton : Form {
    internal readonly PointerButton Button = new PointerButton();
    internal readonly ToolTip Hint = new ToolTip();
    private Font displayFont;
    internal void ScaleText(float factor) {
        float pixels = 12 * factor;
        if (displayFont != null && Math.Abs(displayFont.Size - pixels) < 0.01f) return;
        var old = displayFont;
        displayFont = new Font("Microsoft YaHei UI", pixels, GraphicsUnit.Pixel);
        Button.Font = displayFont;
        if (old != null) old.Dispose();
    }
    protected override void Dispose(bool disposing) {
        if (disposing) { Hint.Dispose(); if (displayFont != null) displayFont.Dispose(); }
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
        Button.Cursor = Cursors.Hand;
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
internal sealed partial class QuotaCard : Form {
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 250 };
    private readonly SourcesPanelMonitor panelMonitor;
    private readonly CardHelpButton helpButton;
    private readonly CardHelpButton hookButton;
    private readonly CardHelpButton updateButton;
    private Process updateWindow;
    private readonly CardHelpButton modeButton;
    private readonly CardHelpButton kiroButton, modelButton, balanceButton;
    private readonly CardHelpButton fullExecutionButton;
    private CardMode cardMode = new CardMode();
    private long sequence;
    private bool probing;
    private DateTime nextMode;
    private IntPtr modeHost;
    private bool showHelp;
    private bool shortHelp;
    private static readonly string[,] Rules = {
        { "装好后", "首次安装或更新命令：文件 → 新建窗口。" },
        { "启用", "在设置 → Hooks 审阅并启用「登记本条消息」「核对接单与工具顺序」「核对最终回执」。" },
        { "开启", "选 agy 或 Kiro，也可发 /agy 或 /kiro。" },
        { "更新", "点额度卡右上角的「更新」，查看版本并安装。" },
        { "默认分工", "Codex 执行，接待方验收并回复。" },
        { "全量执行", "打开后由接待方执行和验收。" },
        { "切换", "关闭接待回到 Codex。切换时重置全量执行。" },
        { "权限", "沿用本聊天的授权和审批。" }
    };
    private Snapshot data;
    private string lastStatus, paintedAt;
    private DateTime nextRead, nextHostCheck, closedSince;
    private float scale = 1;
    private bool compact;
    private bool dark;
    private readonly bool userSession;
    private const int ValueWidth = 45, ResetWidth = 77, CompactNameWidth = 55, SetupHeight = 28;
    // No project means there is no safe switch target. Show a two-line explanation instead.
    private static int BodyOffset(bool available) { return available ? SetupHeight : -6; }
    private string KiroMeter { get { return cardMode.credits ?? (data==null ? null : data.kiro); } }
    private int Extra { get { return (cardMode.kiro ? 28 : 0) + (String.IsNullOrEmpty(KiroMeter) ? 0 : 48); } }
    private int CurrentBodyOffset { get { return BodyOffset(cardMode.available)+Extra; } }
    private RelayPalette Palette {get{return new RelayPalette(dark);}}
    private Color Surface {get{return Palette.Surface;}}
    private Color Ink {get{return Palette.Ink;}}
    private Color Muted {get{return Palette.Muted;}}
    private static readonly Color ClearKey = Color.Magenta;
    private static readonly Group[] Waiting = new[] {
        new Group { name = "agy", rows = new[] { new Bucket { label = "正在读取…" } } },
        new Group { name = "Codex", rows = new[] { new Bucket { label = "正在读取…" } } }
    };
    private Group[] Groups { get { return data == null ? Waiting : data.groups; } }

    private readonly CardHelpButton displayButton, settingsButton;
    private readonly ContextMenuStrip displayMenu = new ContextMenuStrip();
    private readonly Action<string> windowCommand;
    private void HideActions() {
        if(displayMenu.Visible) displayMenu.Close();
        displayButton.Hide();
        settingsButton.Hide();
    }
    private void OpenDisplayMenu() {
        if(displayMenu.Visible) {displayMenu.Close();return;}
        if(!Visible || showHelp) return;
        displayMenu.ShowCheckMargin=SystemInformation.HighContrast;
        displayMenu.AutoSize=false;
        displayMenu.Padding=new Padding(0,3,0,3);
        displayMenu.Size=new Size(ToPixels(164,scale),ToPixels(32,scale)*2+6);
        if(SystemInformation.HighContrast) displayMenu.RenderMode=ToolStripRenderMode.System;
        else displayMenu.Renderer=new DisplayMenuRenderer(dark);
        for(int i=0;i<2;i++) {
            var item=(ToolStripMenuItem)displayMenu.Items[i];
            item.Checked=!preview && detached==(i==1);
            item.Font=displayButton.Button.Font;
            item.Size=new Size(displayMenu.Width,ToPixels(32,scale));
        }
        var at=displayButton.Bounds;
        displayMenu.Show(new Point(at.Left,at.Bottom+ToPixels(3,scale)));
    }
    private void AddMode(string label,bool separate) {
        var item=new ToolStripMenuItem(label){AutoSize=false};
        item.Click+=delegate {
            if(Visible && (preview || separate!=detached))
                windowCommand(separate?"detach":"dock");
        };
        displayMenu.Items.Add(item);
    }
    public QuotaCard(bool live = true, bool userSession = false, Action<string> onModeClick = null, Action onUpdateClick = null, Action<string> onWindowCommand = null) {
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
        Action<string> clickMode = onModeClick ?? ProbeMode;
        Action toggleHelp = delegate {
            if (!Visible) return;
            showHelp = !showHelp;
            if (live) {
                if (!showHelp) clickMode("refreshHooks");
                TickWindow();
            }
            Invalidate();
        };
        windowCommand=onWindowCommand ?? (action=>Emit(new {kind="window-command",action}));
        settingsButton=new CardHelpButton(delegate {
            // The non-activating button gets the input, but the tray owns the dialog.
            // Pass the foreground request only on this click, to this tray instance.
            uint owner;
            if(UInt32.TryParse(Environment.GetEnvironmentVariable("CODEX_AGY_TRAY_PID"),out owner)
                && owner>0 && owner<UInt32.MaxValue) AllowSetForegroundWindow(owner);
            windowCommand("settings");
        },"窗口设置");
        settingsButton.Button.Gear=true;
        settingsButton.Hint.SetToolTip(settingsButton.Button,"窗口设置");
        displayButton=new CardHelpButton(OpenDisplayMenu,"吸附");
        displayButton.Button.Selector=true;
        displayMenu.ShowCheckMargin=true; displayMenu.ShowImageMargin=false;
        AddMode("吸附在 Codex 内",false);
        AddMode("独立窗口",true);
        Disposed+=delegate {displayMenu.Dispose();};
        helpButton = new CardHelpButton(toggleHelp);
        hookButton = new CardHelpButton(delegate {
            if (!Visible || showHelp || pendingClick) return;
            if (hookButton.Button.StatusKind=="draft" || hookButton.Button.StatusKind=="locating") return;
            if (detached && Desktop.ForegroundHost()==IntPtr.Zero) {
                cardMode.label="请先回到 Codex 聊天"; Invalidate(); TickWindow(); return;
            }
            if (cardMode.hookState == "action_required") toggleHelp();
            else clickMode("refreshHooks");
        }, "Hooks");
        closeButton=new CardHelpButton(HideDetached,"×");
        closeButton.Button.AccessibleName="收回托盘";
        closeButton.Hint.SetToolTip(closeButton.Button,"收回托盘");
        updateButton = new CardHelpButton(onUpdateClick ?? OpenUpdateWindow, "更新");
        updateButton.Hint.SetToolTip(updateButton.Button, "检查 Codex Gemini Relay 更新");
        modeButton = new CardHelpButton(delegate { clickMode("reception"); }, "本聊天由 agy 接待");
        kiroButton = new CardHelpButton(delegate { clickMode("kiro"); }, "Kiro 接待");
        fullExecutionButton = new CardHelpButton(delegate { clickMode(cardMode.kiro ? "kiroFull" : "fullExecution"); }, "agy 全量执行");
        modelButton = new CardHelpButton(delegate {
            if (!Visible || !cardMode.kiro || pendingClick) return;
            if (cardMode.models==null || cardMode.models.Length==0) {clickMode("kiroModels");return;}
            string token=cardMode.token;
            var menu=new ContextMenuStrip();
            AddModels(menu,cardMode,delegate(string op) { if (token==cardMode.token) clickMode(op); });
            menu.Closed+=delegate { BeginInvoke((Action)menu.Dispose); };
            menu.Show(modelButton.Left,modelButton.Bottom);
        },"Kiro 模型");
        modelButton.Button.Selector=true;
        balanceButton = new CardHelpButton(delegate {
            try { Process.Start(new ProcessStartInfo("https://app.kiro.dev/account/usage"){UseShellExecute=true}); }
            catch { Emit(new {kind="warning",text="请在 Kiro 账户页面查看用量"}); }
        },"Kiro 余额未获取 · 查看 ↗");
        if (!live) return;
        headers = new HeaderReader(delegate(IntPtr source) {
            try { BeginInvoke((Action)delegate {
                if (source != IntPtr.Zero && source != modeHost) return;
                if (modeHost != IntPtr.Zero) ResetIdentity(IntPtr.Zero);
                TickWindow();
            }); } catch (InvalidOperationException) { }
        });
        panelMonitor = new SourcesPanelMonitor(delegate {
            try { BeginInvoke((Action)TickWindow); } catch (InvalidOperationException) { }
        });
        new Thread(ReadUpdates) { IsBackground = true }.Start();
        timer.Tick += delegate { TickWindow(); };
        timer.Start();
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(uint processId);
    private void OpenUpdateWindow() {
        try {
            if (updateWindow != null && !updateWindow.HasExited) {
                updateWindow.Refresh();
                var window = updateWindow.MainWindowHandle;
                if (window != IntPtr.Zero) {
                    Desktop.ShowWindow(window, 9);
                    ActivateUpdate(window);
                }
                return;
            }
            if (updateWindow != null) { updateWindow.Dispose(); updateWindow = null; }
            // Keep the result window alive when the updater restarts this card.
            updateWindow = Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--update-dialog") {
                UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(Application.ExecutablePath)
            });
        } catch (Exception e) { MessageBox.Show("无法打开更新窗口。" + e.Message, "插件更新"); }
    }
    [DllImport("user32.dll", EntryPoint = "SetForegroundWindow")]
    private static extern bool ActivateUpdate(IntPtr handle);
    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            if(detached) {
                cp.Style |= 0x80000 | 0x20000; // system menu, taskbar minimize
                cp.ExStyle |= 0x40000;
                return cp;
            }
            // WS_EX_NOACTIVATE | TOOLWINDOW | TRANSPARENT | LAYERED
            cp.ExStyle |= 0x08000000 | 0x80 | 0x20 | 0x80000;
            return cp;
        }
    }
    protected override void WndProc(ref Message m) {
        if (detached && DetachedMessage(ref m)) return;
        if (!detached && m.Msg == 0x84) { m.Result = new IntPtr(-1); return; }  // HTTRANSPARENT
        base.WndProc(ref m);
    }
    private void ReadUpdates() {
        string line;
        try {
            while ((line = Console.ReadLine()) != null) {
                var update = new JavaScriptSerializer().Deserialize<Snapshot>(line);
                if (update!=null && (update.settings!=null || update.probeDock || update.ping)) {
                    BeginInvoke((Action)delegate { Configure(update); });
                    continue;
                }
                if (update != null && update.invalidate) {
                    BeginInvoke((Action)delegate {
                        if (update.routeChanged && modeHost!=IntPtr.Zero) { ResetIdentity(IntPtr.Zero); TickWindow(); }
                        else if (!pendingClick) { nextMode=DateTime.MinValue; ProbeMode(null); }
                    });
                    continue;
                }
                if (update != null && update.cardMode != null) {
                    BeginInvoke((Action)delegate {
                        if (update.sequence != sequence) return;
                        if (modeHost != Desktop.ForegroundHost()) { ResetIdentity(IntPtr.Zero); TickWindow(); return; }
                        if(pendingClick && (update.cardMode.stale || !update.cardMode.available)) Emit(new {kind="stale"});
                        probing = false;
                        pendingClick = false;
                        nextMode = DateTime.UtcNow.AddMilliseconds(update.cardMode.available ? 350 : Backoff());
                        if (update.cardMode.available) retryIndex=0;
                        bool headerChanged = cardMode.available != update.cardMode.available || cardMode.hookState != update.cardMode.hookState ||
                            cardMode.kiro != update.cardMode.kiro || cardMode.credits != update.cardMode.credits;
                        cardMode = update.cardMode;
                        if (!cardMode.available && !cardMode.newChat && cardMode.label=="正在识别当前聊天")
                            cardMode.locating=DateTime.UtcNow<resolvingUntil;
                        if (Visible) TickWindow();
                        if (headerChanged) Invalidate();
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
                string folder = Application.StartupPath;
                using (var img = new Bitmap(Width, Height)) {
                    DrawToBitmap(img, new Rectangle(Point.Empty, Size));
                    foreach(var part in OwnedForms.OfType<CardHelpButton>().Where(f=>f.Visible)) {
                        part.Button.DrawToBitmap(img, new Rectangle(part.Left-Left,part.Top-Top,part.Width,part.Height));
                    }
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
    internal static bool DarkTheme() {
        object value = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
        return Object.Equals(value, 0);
    }
    private static int MeasureHelpHeight(int width, bool firstSteps = false) {
        using (var image = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(image)) {
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            return (int)Math.Ceiling(HelpRows(g, width - 1, Color.Black, false, firstSteps)) + 8;
        }
    }
    private static readonly Lazy<int> wideHelpHeight = new Lazy<int>(() => MeasureHelpHeight(260));
    private static readonly Lazy<int> narrowHelpHeight = new Lazy<int>(() => MeasureHelpHeight(188));
    private static readonly Lazy<int> firstStepsHeight = new Lazy<int>(() => MeasureHelpHeight(188, true));
    internal static Rectangle Place(Rectangle host, int dpi, int groups, int rows, out bool small, Rectangle? panel = null, bool help = false, bool firstSteps = false, bool available = true, int checkCount = 0, int extra = 0) {
        float scale = dpi / 96f;
        int gap = ToPixels(12, scale), edge = ToPixels(8, scale);
        int border = Math.Max(1, ToPixels(1, scale));
        // UIA reports the inner bounds of the top card. Include its border and
        // the transparent pixel at our own left edge to align the painted outlines.
        int right = panel.HasValue ? Math.Min(host.Right, panel.Value.Right + border) : host.Right - edge + 1;
        int left = panel.HasValue ? Math.Max(host.Left, panel.Value.Left - 2 * border) : right - ToPixels(302, scale);
        int bottom = panel.HasValue ? panel.Value.Bottom : host.Top + ToPixels(341, scale);
        int top = bottom + gap;
        int wideHeight = 126 + 24 * groups + 21 * rows, narrowHeight = 118 + 40 * groups;
        wideHeight += BodyOffset(available)+extra; narrowHeight += BodyOffset(available)+extra;
        if (firstSteps) wideHeight = narrowHeight = firstStepsHeight.Value;
        else if (help) { wideHeight = wideHelpHeight.Value; narrowHeight = narrowHelpHeight.Value; }
        if (help && !firstSteps) { wideHeight += 21*checkCount; narrowHeight += 21*checkCount; }
        int fullHeight = ToPixels(wideHeight, scale);
        small = host.Width < ToPixels(1230, scale) || right - left < ToPixels(260, scale) ||
            top + fullHeight + edge > host.Bottom;
        int width = Math.Min(host.Width, small ? ToPixels(188, scale) : right - left);
        int height = small ? ToPixels(narrowHeight, scale) : fullHeight;
        if (width < ToPixels(188, scale) || height > host.Height) return Rectangle.Empty;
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
    private void ShowModeButton(CardHelpButton target, Rectangle bounds, string label, bool on, string state) {
        string text = (target==modeButton ? "本聊天由 agy 接待" : label) + (state == null ? "" : " · " + state);
        target.ScaleText(label=="待生效" ? 0.83f*scale : scale);
        if (target.Bounds != bounds) target.Bounds = bounds;
        target.Button.Enabled = cardMode.available && !cardMode.readOnly && !pendingClick;
        target.Button.Token = cardMode.token;
        target.Button.SwitchLabel = label;
        target.Button.SwitchOn = on;
        target.Button.Dark = dark;
        target.Button.Text = text;
        if (target==fullExecutionButton) target.Button.AccessibleName=cardMode.kiro ? "Kiro 全量执行" : "agy 全量执行";
        target.Button.AccessibleDescription = cardMode.hint == null ? text : text + "。" + cardMode.hint;
        string hint = cardMode.background ? "请先切回目标 Codex 聊天，再操作开关。" :
            cardMode.readOnly ? "按前台标题匹配。确认聊天标识后可在此切换，或在当前聊天使用 /agy。" : cardMode.hint;
        if (!cardMode.readOnly && !cardMode.background) {
            if (target==kiroButton) hint="开启后将本聊天后续开发任务和必要证据交给 Kiro，默认由 Codex 执行。关闭后回到 Codex。";
            if (target==modeButton) hint="开启后将当前聊天可导出的历史和后续任务交给 agy。关闭后回到 Codex。";
        }
        if (target.Hint.GetToolTip(target.Button) != (hint ?? "")) target.Hint.SetToolTip(target.Button, hint);
        target.Button.BackColor = Surface;
        target.Button.ForeColor = Ink;
        ShowTarget(target);
        Desktop.EnsureAboveOwner(target.Handle, Handle);
    }
    private void ShowHooks(Rectangle bounds) {
        var button = hookButton.Button;
        // Project readiness is independent of permission to switch this chat.
        string state = cardMode.hookState;
        bool ready = state == "ready", pending = state == "action_required";
        bool noProject = (!cardMode.available || cardMode.newChat) && String.IsNullOrEmpty(state);
        bool checking = state == "checking";
        bool draft=noProject && cardMode.newChat && !cardMode.projectUnverified;
        bool locating=noProject && cardMode.locating;
        bool narrow=bounds.Width<215*scale;
        if (draft || locating) state=draft?"draft":"locating";
        string label = checking ? "正在核验 Hooks" : draft ? (cardMode.available ? "首条消息时核验 Hooks" : "新聊天") : locating ? "正在识别当前聊天" :
            noProject ? (cardMode.projectUnverified ? "暂未确认项目" : narrow?"未识别聊天":"暂未识别当前聊天") : ready ? "Hooks 已就绪" :
            pending ? (cardMode.hookLabel ?? "Hooks 需处理") : "Hooks 未核验";
        string action = draft || locating ? "" : checking ? "…" : ready ? "3/3" : pending ? (narrow ? "步骤" : "查看步骤 ›") : "重试";
        string detail = null;
        if (!cardMode.available) {
            detail = cardMode.label;
            if (cardMode.projectUnverified) detail="请确认项目名称和主目录";
            else if (draft) detail="首条消息可用 /agy 开头";
            else if (locating) detail="正在读取聊天信息";
            else if (cardMode.newChat && narrow) detail="首条可用 /agy 开头";
            else if (String.IsNullOrEmpty(detail) || detail == "正在识别当前聊天") detail="请确认已打开目标聊天";
        }
        string hint = checking ? "正在核验当前项目的三项 Hooks。" : pending ? cardMode.hint : ready ? "当前项目的三项 Hooks 已就绪，点击重新检查。" :
            draft || locating ? detail : noProject ? "尚未确认当前项目。点击重试。" : "未能读取当前项目的 Hooks，点击重试。";
        if (!cardMode.available && detail != null && detail.StartsWith("同名聊天"))
            hint += "可在当前聊天用 /agy 或 /agyoff 切换接待。";
        if (pendingClick) {
            state="checking"; label="正在核对接待设置"; action=""; hint="正在重新确认前台聊天和接待设置。";
        } else if (!String.IsNullOrEmpty(cardMode.warning)) {
            state="action_required"; label="Kiro 设置未更改"; action=""; hint=cardMode.warning;
        } else if (cardMode.kiro && ready && !cardMode.kiroReady) {
            state="action_required"; label="Kiro 需更新 Hooks"; action=""; hint="请更新插件并重新审阅三项 Hooks。";
        }
        hookButton.ScaleText(scale);
        if (hookButton.Bounds != bounds) hookButton.Bounds = bounds;
        string text = action.Length==0 ? label : label + " · " + action;
        button.Cursor=draft || locating ? Cursors.Default : Cursors.Hand;
        if (button.Text != text || button.StatusDetail != detail || button.Dark != dark || button.StatusKind != state) {
            button.StatusTitle = label; button.StatusAction = action; button.StatusDetail = detail;
            button.StatusKind = state; button.Dark = dark;
            button.Text = text; button.AccessibleName = text;
            button.Invalidate();
        }
        button.AccessibleDescription = hint;
        if (hookButton.Hint.GetToolTip(button) != hint) hookButton.Hint.SetToolTip(button,hint);
        button.BackColor = Surface;
        ShowTarget(hookButton);
        Desktop.EnsureAboveOwner(hookButton.Handle, Handle);
    }
    private void ShowTarget(CardHelpButton target) {
        if(rendering) { parts.Add(target);return; }
        // A newly shown, unpinned owned form can demote the entire owner
        // group. Match the owner before Windows positions the target.
        bool pinned=detached && options.top;
        if(target.TopMost!=pinned) target.TopMost=pinned;
        if(!target.Visible) target.Show(this);
    }
    private void PlaceAction(CardHelpButton target, Rectangle rect, Color color) {
        target.ScaleText(scale);
        target.Button.Dark=dark;
        target.Button.BackColor=Surface;
        target.Button.ForeColor=color;
        if (target.Bounds!=rect) target.Bounds=rect;
        ShowTarget(target);
        Desktop.EnsureAboveOwner(target.Handle,Handle);
    }
    private void LayoutButtons(Rectangle bounds) {
        // Round cumulative offsets, not button widths. At 125% the last
        // pixel matters on the 188 and 260 DIP layouts.
        int edge=8;
        Func<int,Rectangle> take=delegate(int width) {
            int right=bounds.Right-ToPixels(edge,scale);
            edge+=width;
            int left=bounds.Right-ToPixels(edge,scale);
            edge+=4;
            return new Rectangle(left,bounds.Top+ToPixels(6,scale),right-left,ToPixels(23,scale));
        };
        if(detached) PlaceAction(closeButton,take(23),Muted);
        if(showHelp) {
            updateButton.Hide();
            HideActions();
            PlaceAction(helpButton,take(23),Muted);
        } else {
            bool small=SmallHeader(bounds.Width/scale);
            PlaceAction(settingsButton,take(23),Muted);
            PlaceAction(updateButton,take(40),Ink);
            PlaceAction(helpButton,take(23),Muted);
            string mode=preview?"临时":detached?"独立":"吸附";
            var b=displayButton.Button;
            b.IsTitle=small;
            b.Text=small?"订阅额度":mode;
            b.AccessibleName="显示方式 · "+mode;
            string tip=preview?"临时查看，关闭后恢复吸附":"切换显示方式";
            DateTime at;
            if (!HasTimestamp(bounds.Width/scale) && data!=null && DateTime.TryParse(data.@checked,out at))
                tip+=" · 上次刷新 "+at.ToLocalTime().ToString("HH:mm");
            if(displayButton.Hint.GetToolTip(b)!=tip) displayButton.Hint.SetToolTip(b,tip);
            PlaceAction(displayButton,take(small?74:46),Ink);
        }
        int inset = ToPixels(8,scale);
        if (showHelp) hookButton.Hide();
        else ShowHooks(new Rectangle(bounds.Left + inset,bounds.Top + ToPixels(34,scale),
            bounds.Width - 2 * inset, ToPixels(cardMode.available ? 24 : 47,scale)));
        if (showHelp || !cardMode.available) { modeButton.Hide(); kiroButton.Hide(); fullExecutionButton.Hide(); }
        else {
            var modeBounds = new Rectangle(bounds.Left + inset,bounds.Top + ToPixels(33 + SetupHeight,scale),
                bounds.Width - 2 * inset,ToPixels(28,scale));
            bool pending = cardMode.active && (cardMode.hookState != "ready" || (cardMode.kiro && !cardMode.kiroReady));
            bool agy=cardMode.active && !cardMode.kiro;
            bool narrow=modeBounds.Width<210*scale;
            var left=modeBounds;
            left.Width=modeBounds.Width/2+(narrow && pending && agy ? ToPixels(4,scale):0);
            var right=Rectangle.FromLTRB(left.Right,modeBounds.Top,modeBounds.Right,modeBounds.Bottom);
            string reception=pending && agy ? (narrow ? "待生效" : "agy 待生效") : (narrow ? "agy" : "agy 接待");
            ShowModeButton(modeButton,left,reception,agy,agy ? "开" : "关");
            ShowModeButton(kiroButton,right,narrow ? "Kiro" : "Kiro 接待",cardMode.kiro,cardMode.kiro ? "开" : "关");
            modeBounds.Offset(0,ToPixels(29,scale));
            bool waiting = cardMode.fullExecution && (!cardMode.active || pending);
            ShowModeButton(fullExecutionButton,modeBounds,waiting ? "全量执行 · 待生效" : (cardMode.kiro ? "Kiro" : "agy")+" 全量执行",
                cardMode.fullExecution && cardMode.active,waiting ? null : cardMode.fullExecution ? "开" : "关");
        }
        if (showHelp || !cardMode.kiro) modelButton.Hide();
        else {
            var list=cardMode.models ?? new KiroOption[0];
            var item=list.FirstOrDefault(m=>m.id==cardMode.model);
            modelButton.Button.Enabled=!cardMode.readOnly && !pendingClick;
            modelButton.Button.Token=cardMode.token;
            modelButton.Button.Text=item!=null && bounds.Width/scale>=300 ? item.label : cardMode.model;
            modelButton.Button.AccessibleName="Kiro 模型 · "+(item==null ? cardMode.model : item.label);
            modelButton.Hint.SetToolTip(modelButton.Button,item==null ? "点击刷新可用模型" : item.label+"，点击切换模型");
            PlaceAction(modelButton,new Rectangle(bounds.Left+inset,bounds.Top+ToPixels(120,scale),
                bounds.Width-2*inset,ToPixels(24,scale)),Ink);
        }
        if (showHelp || String.IsNullOrEmpty(KiroMeter)) balanceButton.Hide();
        else {
            balanceButton.Hint.SetToolTip(balanceButton.Button,KiroMeter+"。账户余额以 Kiro 官方用量页为准。");
            PlaceAction(balanceButton,new Rectangle(bounds.Left+inset,bounds.Top+ToPixels(66+CurrentBodyOffset,scale),
                bounds.Width-2*inset,ToPixels(23,scale)),Palette.Blue);
        }
    }
    private bool Follow(IntPtr host, Rectangle bounds) {
        if (host == IntPtr.Zero) {
            HideActions();
            closeButton.Hide();
            helpButton.Hide();
            hookButton.Hide();
            updateButton.Hide();
            modeButton.Hide();
            kiroButton.Hide(); modelButton.Hide(); balanceButton.Hide();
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
            if (!showHelp && modeHost != host) ResetIdentity(host);
            LayoutButtons(bounds);
            return true;
        }
        HideActions();
        helpButton.Hide();
        hookButton.Hide();
        updateButton.Hide();
        modeButton.Hide();
        kiroButton.Hide(); modelButton.Hide(); balanceButton.Hide();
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
    private readonly HeaderReader headers;
    private bool pendingClick, reading;
    private int retryIndex;
    private long epoch;
    private string lastProject, lastTitle, lastRoute;
    private bool lastDraft;
    private DateTime resolvingUntil;
    private CardMode WaitingForHeader() {
        return new CardMode {locating=DateTime.UtcNow<resolvingUntil};
    }
    private static readonly int[] retries = {100,250,500,1000};
    private int Backoff() { return retries[Math.Min(retryIndex++,retries.Length-1)]; }
    private void ResetIdentity(IntPtr host) {
        if(pendingClick) Emit(new {kind="stale"});
        resolvingUntil=DateTime.UtcNow.AddSeconds(3);
        modeHost = host; cardMode = WaitingForHeader(); sequence++; epoch++;
        lastDraft=false;
        lastProject = lastTitle = lastRoute = null;
        probing = pendingClick = reading = false; retryIndex = 0; nextMode = DateTime.MinValue;
        modeButton.Button.Enabled = fullExecutionButton.Button.Enabled = kiroButton.Button.Enabled = modelButton.Button.Enabled = false;
        if (headers != null) Emit(new {kind="cancel-read",sequence=sequence});
    }
    private void ProbeMode(string control) {
        bool click = control == "reception" || control == "fullExecution" || control == "kiro" || control=="kiroFull" ||
            control=="kiroModels" || (control!=null && control.StartsWith("kiroModel:",StringComparison.Ordinal));
        var host = Desktop.ForegroundHost();
        if (headers == null || !Visible || host == IntPtr.Zero || modeHost != host || showHelp || pendingClick ||
            (click && (!cardMode.available || cardMode.readOnly || String.IsNullOrEmpty(cardMode.token)))) return;
        if (control == null && (reading || probing || DateTime.UtcNow < nextMode)) return;
        var token = click ? cardMode.token : null;
        if (control != null) { sequence++; epochRead++; }
        long job=++epochRead;
        long origin=epoch;
        reading=true; pendingClick=click;
        headers.Request(host,click,delegate(HeaderReader.Header info) {
            try { BeginInvoke((Action)delegate {
                if (epoch != origin || epochRead != job) return;
                reading=false;
                if (host != Desktop.ForegroundHost() || !Visible || showHelp) { ResetIdentity(IntPtr.Zero); return; }
                if (info==null || (!info.newChat && String.IsNullOrWhiteSpace(info.title))) {
                    int delay = Backoff();
                    if (lastDraft || !String.IsNullOrEmpty(lastTitle)) ResetIdentity(host);
                    cardMode=WaitingForHeader();
                    pendingClick=probing=false;
                    nextMode=DateTime.UtcNow.AddMilliseconds(delay);
                    TickWindow();
                    return;
                }
                if (lastDraft != info.newChat || lastProject != info.project || lastTitle != info.title || lastRoute != info.documentRoute) {
                    ResetIdentity(host);
                    lastDraft=info.newChat; lastProject=info.project; lastTitle=info.title; lastRoute=info.documentRoute;
                    token=null; control=null;
                    Invalidate();
                }
                info.epoch=epoch;
                probing=true;
                Emit(new {kind="chat-mode",sequence=++sequence,header=info,control=control,clickedToken=token});
                if (token==null && !cardMode.available) TickWindow();
            }); } catch (InvalidOperationException) { }
        });
    }
    private long epochRead;
    private void TickWindow() {
        if(detached) { TickDetached(); return; }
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
        timer.Interval = retryIndex > 0 && retryIndex < 4 ? 65 : 150;
        int dpi = (int)Desktop.GetDpiForWindow(host);
        if (dpi == 0) dpi = 96;
        scale = dpi / 96f;
        var panel = panelMonitor.Read(host, area, dpi, out anchorMode, out view);
        var bounds = view == ChatSurface.Conversation ?
            Place(area, dpi, Groups.Length, Groups.Sum(g => g.rows.Length), out compact, panel, showHelp, false, cardMode.available,
                cardMode.checks == null ? 0 : cardMode.checks.Length, Extra) : Rectangle.Empty;
        shortHelp = bounds.IsEmpty && showHelp && view == ChatSurface.Conversation;
        if (shortHelp) bounds = Place(area, dpi, Groups.Length, Groups.Sum(g => g.rows.Length), out compact, panel, true, true);
        if (bounds.IsEmpty && shortHelp) {
            showHelp = false;
            bounds = Place(area, dpi, Groups.Length, Groups.Sum(g => g.rows.Length), out compact, panel, false, false, cardMode.available,0,Extra);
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
            helpOpen = showHelp, helpTargetVisible = helpButton.Visible, settingsVisible=settingsButton.Visible, displayVisible=displayButton.Visible, newChat = cardMode.newChat, modeAvailable = cardMode.available, modeActive = cardMode.active,
            modeReadOnly = cardMode.readOnly, hookState = cardMode.hookState, hookVisible = hookButton.Visible,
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
    internal static GraphicsPath Rounded(RectangleF rect, float radius) {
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
    private static float HelpRows(Graphics g, float w, Color ink, bool paint, bool firstSteps = false, HookCheck[] checks = null) {
        float rowY = 32;
        if (!firstSteps && checks != null) {
            foreach (var check in checks) {
                if (paint) {
                    Label(g,check.name,11,rowY,w-73,20,11,ink,false,false);
                    Label(g,check.Label,w-62,rowY,51,20,11,ink,true,true);
                }
                rowY += 21;
            }
        }
        using (var font = new Font("Microsoft YaHei UI", 11, GraphicsUnit.Pixel))
        using (var bold = new Font(font, FontStyle.Bold))
        using (var brush = new SolidBrush(ink)) {
            const int bodyX = 64;
            for (int i = 0; i < (firstSteps ? 3 : Rules.GetLength(0)); i++) {
                int bodyWidth = Math.Max(1, (int)w - bodyX - 10);
                float height = (float)Math.Ceiling(g.MeasureString(Rules[i,1], font, bodyWidth).Height) + 2;
                if (paint) g.DrawString(Rules[i,0], bold, brush, 12, rowY);
                if (paint) g.DrawString(Rules[i,1], font, brush, new RectangleF(bodyX, rowY, bodyWidth, height));
                rowY += height + 4;
            }
        }
        return rowY;
    }
    private static bool SmallHeader(float width) { return width<250; }
    private bool HasTimestamp(float width) {return width>=(detached?298:271);}
    private static float TitleWidth(float width) { return SmallHeader(width) ? 74 : 76; }
    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        g.Clear(ClearKey);
        g.ScaleTransform(scale, scale);
        // A color-keyed window has binary transparency. Unblended edge pixels
        // avoid a colored fringe when the desktop composites the rounded card.
        g.SmoothingMode = SmoothingMode.None;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        float w = ClientSize.Width / scale, h = ClientSize.Height / scale;
        var ink = Ink;
        var muted = Muted;
        var ruleColor = Palette.Line;
        using (var bg = new SolidBrush(Surface))
        using (var border = new Pen(Palette.Edge))
        using (var outline = Rounded(new RectangleF(1, 1, w - 2, h - 2), 12)) {
            g.FillPath(bg, outline);
            g.DrawPath(border, outline);
        }
        if (showHelp) {
            Label(g, "接待使用说明", 12, 4, w - 47, 24, 14, ink, true, false);
            if (detached) ScrollBody(g,w,32);
            HelpRows(g, w, ink, true, shortHelp, cardMode.checks);
            return;
        }
        float offset = CurrentBodyOffset;
        if (!String.IsNullOrEmpty(KiroMeter))
            Label(g,KiroMeter,9,45+offset,w-18,19,w<230 ? 10 : 11,ink,false,false);
        float y = (compact ? 112 : 115) + offset;
        float resetWidth = !compact && w < 280 ? 72 : ResetWidth;
        float valueX = w - 11 - ValueWidth, resetX = valueX - resetWidth - 2;
        if(!SmallHeader(w)) Label(g, "订阅额度", 7, 3, 76, 28, 16, ink, true, false);
        DateTime at;
        if (HasTimestamp(w) && data != null && DateTime.TryParse(data.@checked, out at))
            Label(g, at.ToLocalTime().ToString("HH:mm"), w - (detached?222:195), 3, 40, 28, 11, muted, false, true);
        if(detached) ScrollBody(g,w,93+offset);
        if (compact) {
            Label(g, "最低剩余", 10, 93 + offset, w - 72, 19, 10, muted, false, false);
            Label(g, "手动重置", w - 62, 93 + offset, 52, 19, 10, muted, false, true);
        } else {
            Label(g, "额度窗口", 11, 93 + offset, resetX - 14, 19, 10, muted, false, false);
            Label(g, "下次重置", resetX, 93 + offset, resetWidth, 19, 10, muted, false, false);
            Label(g, "剩余", valueX, 93 + offset, ValueWidth, 19, 10, muted, false, true);
        }
        foreach (var group in Groups) {
            bool agy = group.name == "agy";
            var band = SystemInformation.HighContrast ? Surface : agy ?
                (dark ? Color.FromArgb(47,70,101) : Color.FromArgb(239,246,255)) :
                (dark ? Color.FromArgb(34,75,80) : Color.FromArgb(234,249,246));
            var accent = SystemInformation.HighContrast ? Ink : agy ?
                Palette.Blue :
                (dark ? Color.FromArgb(121,233,220) : Color.FromArgb(0,117,114));
            using (var tint = new SolidBrush(band))
            using (var stripe = new SolidBrush(accent)) {
                g.FillRectangle(tint,7,y+1,w-14,21);
                g.FillRectangle(stripe,9,y+6,3,11);
            }
            if (compact) {
                var low = LowestWindow(group);
                Label(g, group.name, 15, y, CompactNameWidth-4, 22, 13, ink, true, false);
                Label(g, Percent(low == null ? null : low.value), 10 + CompactNameWidth, y, ValueWidth, 22, 13, accent, true, false);
                Label(g, ManualResets(group, true), w - 62, y, 52, 22, 11, muted, false, true);
                Label(g, "下次重置 " + ResetAt(low == null ? null : low.reset), 10, y + 21, w - 20, 17, 11, muted, false, false);
                y += 40;
                continue;
            }
            Label(g, group.name, 15, y, 59, 23, 14, ink, true, false);
            Label(g, ManualResets(group, false), 75, y, w - 90, 23, 11, muted, false, true);
            y += 24;
            foreach (var row in group.rows) {
                Label(g, row.label, 11, y, resetX - 13, 21, w < 280 ? 11 : 12, ink, false, false);
                Label(g, ResetAt(row.reset), resetX, y, resetWidth, 21, 11, muted, false, false);
                Label(g, Percent(row.value), valueX, y, ValueWidth, 21, 13, accent, true, true);
                y += 21;
                using (var rule = new Pen(ruleColor)) g.DrawLine(rule, 9, y, w - 9, y);
            }
        }
        paintedAt = data == null ? null : data.@checked;
    }
    protected override void Dispose(bool disposing) {
        if (disposing) {
            timer.Dispose();
            if (helpButton != null) helpButton.Dispose();
            if (hookButton != null) hookButton.Dispose();
            if (updateButton != null) updateButton.Dispose();
            if (displayButton != null) displayButton.Dispose();
            if (settingsButton != null) settingsButton.Dispose();
            if (updateWindow != null) updateWindow.Dispose();
            if (modeButton != null) modeButton.Dispose();
            if (kiroButton != null) kiroButton.Dispose();
            if (modelButton != null) modelButton.Dispose();
            if (balanceButton != null) balanceButton.Dispose();
            if (fullExecutionButton != null) fullExecutionButton.Dispose();
            if (closeButton != null) closeButton.Dispose();
            if (headers != null) headers.Dispose();
            if (panelMonitor != null) panelMonitor.Dispose();
        }
        base.Dispose(disposing);
    }

    [STAThread] public static void Main(string[] args) {
        Desktop.SetProcessDpiAwarenessContext(new IntPtr(-4));
        if(args.Contains("--tray-status") || args.Contains("--stop-tray") || args.Contains("--tray") || args.Contains("--login") || args.Contains("--startup") || args.Contains("--remove-startup")) {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            TrayHost.Start(args);
            return;
        }
        if (args.Length == 1 && args[0] == "--update-dialog") {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            TrayHost.RunUpdater();
            return;
        }
        var encoding = new UTF8Encoding(false);
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), encoding) { AutoFlush = true });
        Console.SetIn(new StreamReader(Console.OpenStandardInput(), encoding));
        if (args.Length == 2 && args[0] == "--native-view") {
            try { NativeView(args[1]); }
            catch(Exception e){ Console.Error.WriteLine(e.Message);Environment.ExitCode=1; }
            return;
        }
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
            var narrow = Place(new Rectangle(0, 0, 1050, 740), 120, 2, 5, out small);
            bool compactBelow = small && narrow.Top == reference.Top && narrow.Bottom <= 740;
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
            using (var titleFont = new Font("Microsoft YaHei UI", 16, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var percentFont = new Font("Microsoft YaHei UI", 13, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var resetFont = new Font("Microsoft YaHei UI", 11, FontStyle.Regular, GraphicsUnit.Pixel)) {
                graphics.ScaleTransform(1.25f, 1.25f);
                graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                helpFits = true;
                var shortArea = new Rectangle(0, 0, 800, firstStepsHeight.Value);
                helpFits &= Place(shortArea, 96, 2, 5, out small, null, true).IsEmpty &&
                    !Place(shortArea, 96, 2, 5, out small, null, true, true).IsEmpty;
                foreach (int dpi in new[] {96,120,144,168,192}) {
                    foreach (int panelWidth in new[] {188,260,302}) {
                        float factor = dpi / 96f;
                        var area = new Rectangle(0, 0, ToPixels(1500,factor), ToPixels(900,factor));
                        var panel = new Rectangle(ToPixels(1000,factor), 0, ToPixels(panelWidth,factor), ToPixels(160,factor));
                        Rectangle box = Place(area, dpi, 2, 5, out small, panel, true);
                        graphics.ResetTransform();
                        graphics.ScaleTransform(factor, factor);
                        float headerSpace = TitleWidth(box.Width/factor);
                        if (graphics.MeasureString("订阅额度", titleFont).Width > headerSpace)
                            throw new InvalidOperationException("额度卡标题空间不足：" + dpi + " DPI / " + panelWidth);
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
            bool hides, restores, helpToggle, helpHides, executionToggle, controlsFit = true;
            string clickedControl = null;
            using (var fixture = new Form())
            using (var card = new QuotaCard(false, false, control => clickedControl = control)) {
                var offscreen = new Rectangle(-20000, -20000, 240, 200);
                fixture.ShowInTaskbar = false;
                fixture.StartPosition = FormStartPosition.Manual;
                fixture.Bounds = offscreen;
                // A hidden-start process can suppress its first ShowWindow call.
                Desktop.ShowWindow(fixture.Handle, 4);
                Desktop.ShowWindow(fixture.Handle, 4);
                card.Follow(fixture.Handle, offscreen);
                executionToggle = !card.fullExecutionButton.Visible;
                controlsFit &= !card.modeButton.Visible && !card.fullExecutionButton.Visible && card.hookButton.Visible &&
                    card.hookButton.Button.StatusTitle == "正在识别当前聊天" && card.helpButton.Button.Text == "?";
                card.cardMode= new CardMode();
                card.LayoutButtons(offscreen);
                card.hookButton.Button.PerformClick();
                controlsFit &= clickedControl == "refreshHooks" && !card.showHelp;
                if(!controlsFit) Console.Error.WriteLine("initial control state failed " + clickedControl);
                foreach (int dpi in new[] {96,120,144,168,192}) {
                    card.scale = dpi / 96f;
                    foreach (int width in new[] {188,260,302}) {
                        var area = new Rectangle(-20000, -20000, ToPixels(width,card.scale), ToPixels(230,card.scale));
                        foreach (string state in new[] {"ready","action_required","unknown","unbound","shared-ready","shared-pending"}) {
                            bool shared = state.StartsWith("shared-");
                            string hookState = state == "unbound" ? null : state == "shared-ready" ? "ready" :
                                state == "shared-pending" ? "action_required" : state;
                            card.cardMode = new CardMode {available = state != "unbound" && !shared, active = true, fullExecution = true,
                                label = shared ? "同名聊天，开关暂不可用" : null,
                                hookState = hookState, hint = hookState == "ready" ? null : "设置 → Hooks"};
                            card.Follow(fixture.Handle, area);
                            var topTargets=new[]{card.settingsButton,card.helpButton,card.displayButton,card.updateButton};
                            controlsFit &= topTargets.All(a=>a.Visible && card.Bounds.Contains(a.Bounds)
                                && topTargets.Count(b=>a.Bounds.IntersectsWith(b.Bounds))==1);
                            var badge = card.hookButton.Button;
                            string expected = hookState == "ready" ? "Hooks 已就绪" : hookState == "action_required" ? "Hooks 需处理" :
                                hookState == null ? (width==188?"未识别聊天":"暂未识别当前聊天") : "Hooks 未核验";
                            controlsFit &= badge.StatusTitle == expected && card.helpButton.Button.Text == "?" && card.hookButton.Visible;
                            controlsFit &= card.modeButton.Visible == card.cardMode.available && card.fullExecutionButton.Visible == card.cardMode.available;
                            var flags = TextFormatFlags.SingleLine | TextFormatFlags.NoPadding;
                            int neededWidth = TextRenderer.MeasureText(badge.StatusTitle,badge.Font,Size.Empty,flags).Width +
                                TextRenderer.MeasureText(badge.StatusAction,badge.Font,Size.Empty,flags).Width + ToPixels(34,card.scale);
                            if(neededWidth>badge.Width) Console.Error.WriteLine("Status fit: "+dpi+" "+state+" "+neededWidth+" > "+badge.Width);
                            controlsFit &= neededWidth <= badge.Width && card.Bounds.Contains(card.hookButton.Bounds) &&
                                !card.hookButton.Bounds.IntersectsWith(card.helpButton.Bounds) && !card.hookButton.Bounds.IntersectsWith(card.updateButton.Bounds);
                            if (!card.cardMode.available) {
                                using (var sub = new Font(badge.Font.FontFamily,11*card.scale,GraphicsUnit.Pixel))
                                    controlsFit &= TextRenderer.MeasureText(badge.StatusDetail,sub,Size.Empty,flags).Width +
                                        ToPixels(16,card.scale) <= badge.Width;
                                continue;
                            }
                            controlsFit &= !card.hookButton.Bounds.IntersectsWith(card.modeButton.Bounds);
                            if (state == "action_required") controlsFit &= card.modeButton.Button.SwitchLabel.Contains("待生效");
                            foreach (var control in new[] {card.modeButton,card.kiroButton,card.fullExecutionButton,card.helpButton,card.updateButton}) {
                                var button = control.Button;
                                Size needed = TextRenderer.MeasureText(button.SwitchLabel ?? button.Text, button.Font, Size.Empty,
                                    TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
                                needed.Width += ToPixels(button.SwitchLabel == null ? 4 : 48, card.scale);
                                needed.Height += ToPixels(2, card.scale);
                                if (!card.Bounds.Contains(control.Bounds) || needed.Width > control.Button.Width || needed.Height > control.Button.Height) {
                                    Console.Error.WriteLine("Control {0} at {1} DPI needs {2}, has {3}", control.Button.Text, dpi, needed, control.Button.Size);
                                    controlsFit = false;
                                }
                            }
                            controlsFit &= !card.modeButton.Bounds.IntersectsWith(card.helpButton.Bounds) &&
                                !card.updateButton.Bounds.IntersectsWith(card.helpButton.Bounds) &&
                                !card.updateButton.Bounds.IntersectsWith(card.modeButton.Bounds) &&
                                !card.modeButton.Bounds.IntersectsWith(card.fullExecutionButton.Bounds);
                        }
                        card.cardMode=new CardMode { available=true,active=true,kiro=true,kiroReady=true,
                            hookState="ready",model="claude-sonnet-4.5",credits="上轮 0.0102 · 本聊天累计 1.25 点" };
                        card.Follow(fixture.Handle,area);
                        var activeTargets=new[]{card.modeButton,card.kiroButton,card.fullExecutionButton,card.modelButton,card.balanceButton};
                        controlsFit &= activeTargets.All(a=>a.Visible && card.Bounds.Contains(a.Bounds) &&
                            activeTargets.Count(b=>a.Bounds.IntersectsWith(b.Bounds))==1);
                        controlsFit &= !card.modeButton.Button.SwitchOn && card.kiroButton.Button.SwitchOn;
                        card.fullExecutionButton.Button.PerformClick();
                        controlsFit &= clickedControl=="kiroFull";
                        card.kiroButton.Button.PerformClick();
                        controlsFit &= clickedControl=="kiro";
                        card.modelButton.Button.PerformClick();
                        controlsFit &= clickedControl=="kiroModels";
                    }
                }
                card.scale = 1;
                card.cardMode = new CardMode {available = true, active = true, hookState = "ready"};
                card.Follow(fixture.Handle, offscreen);
                controlsFit &= !card.modelButton.Visible && !card.balanceButton.Visible && !card.kiroButton.Button.SwitchOn;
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
                helpHides = !card.showHelp && !card.helpButton.Visible && !card.hookButton.Visible && !card.fullExecutionButton.Visible;
                hides = !card.Visible && !Desktop.IsWindowVisible(card.Handle);
                offscreen.Offset(25, 45);
                card.Follow(fixture.Handle, offscreen);
                restores = card.Visible && card.Bounds == offscreen && Desktop.GetWindow(card.Handle, 4) == fixture.Handle;
            }
            Console.WriteLine(new JavaScriptSerializer().Serialize(new { reference = Box(reference), paintedInCrop = Box(painted),
                gap, anchored, follows, scales, compactBelow, compactBeside, adjusts, avoids, hidesWhenFull,
                resetDetails, numericColumnsFit, helpFits, controlsFit, hides, restores, helpToggle, helpHides, executionToggle }));
            Environment.ExitCode = anchored && follows && scales && compactBelow && compactBeside && adjusts && avoids &&
                hidesWhenFull && resetDetails && numericColumnsFit && helpFits && controlsFit && hides && restores && helpToggle && helpHides && executionToggle ? 0 : 1;
            return;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var card = new QuotaCard(true, args.Contains("--session"))) Application.Run();
    }
}
