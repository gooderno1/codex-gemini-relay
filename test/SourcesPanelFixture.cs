using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Exercise the same UIA reader and placement code as the installed card. Only
// this fixture changes its controls. The user's Codex window stays in front.
internal sealed class SourcesPanelFixture : Form {
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
    private readonly SourcesPanelMonitor monitor = new SourcesPanelMonitor();
    private readonly Timer timer = new Timer { Interval = 50 };
    private readonly Panel gutter = new Panel();
    private readonly CheckBox tabs = new CheckBox { Text = "Show tabs", Width = 120 };
    private readonly Button closeImage = new Button { Text = "关闭图片预览", Width = 120 };
    private readonly GroupBox viewer = new GroupBox { Text = "Image preview" };
    private readonly QuotaCard quota = new QuotaCard(false);
    private readonly TextBox draft = new TextBox { Text = "未发送的合成草稿 / draft", Left = 30, Top = 240, Width = 220 };
    private Panel card;
    private readonly Stopwatch elapsed = new Stopwatch();
    private readonly List<object> samples = new List<object>();
    private readonly string output;
    private static readonly string[] States = { "initial", "expand", "collapse", "widen", "fill-height", "removed", "recreated",
        "tabs-pressed", "both-open", "preview-closed-first", "both-reopened", "tabs-closed-first", "back-to-chat",
        "viewer-without-close-button", "unverified-window", "restored", "covered-by-host", "host-recreated" };
    private int index;
    private bool retainedDuringRemoval, reachedHidden, reproducedCover;
    private IntPtr replacedHost;
    private ChatSurface expectedView;
    private Rectangle? beforeRemoval;

    private SourcesPanelFixture(string output) {
        this.output = output;
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        var screen = Screen.PrimaryScreen.WorkingArea;
        Bounds = new Rectangle(screen.Left + 8, screen.Top + 8, Math.Min(2100, screen.Width - 16),
            Math.Min(1100, screen.Height - 16));
        Controls.Add(new Button { Text = "Sources", Bounds = new Rectangle(20, 40, 120, 32) });
        Controls.Add(gutter);
        Controls.Add(draft);
        tabs.Location = new Point(ClientSize.Width - 145, 8);
        closeImage.Location = new Point(ClientSize.Width / 2, 50);
        viewer.Bounds = new Rectangle(20, 80, ClientSize.Width / 2, ClientSize.Height / 2);
        Controls.Add(new CheckBox { Text = "隐藏侧边栏", Checked = true, Left = 10, Top = 5 });
        Controls.Add(new PictureBox { AccessibleName = "图片预览", Bounds = new Rectangle(25, 110, 80, 70) });
        Controls.Add(new Button { Text = "打开图片预览", Left = 25, Top = 190, Width = 120 });
        Controls.Add(tabs);
        Controls.Add(closeImage);
        Controls.Add(viewer);
        Shown += delegate {
            SetWindowPos(Handle, new IntPtr(1), 0, 0, 0, 0, 0x13); // bottom, no activation or move
            SetState();
            timer.Start();
        };
        timer.Tick += delegate { Sample(); };
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80; return p; }
    }
    private void SetState() {
        var stage = States[index];
        if (stage == "covered-by-host") {
            // Reproduce a visible owned window underneath its own host.
            bool moved = SetWindowPos(quota.Handle, Handle, 0, 0, 0, 0, 0x213);
            reproducedCover = moved && Desktop.IsWindowVisible(quota.Handle)
                && Desktop.GetWindow(quota.Handle, Desktop.WindowOwner) == Handle && !Desktop.IsAbove(quota.Handle, Handle);
        } else if (stage == "host-recreated") {
            replacedHost = Handle;
            RecreateHandle();
        }
        bool sidebar = stage == "tabs-pressed" || stage == "both-open" || stage == "preview-closed-first" || stage == "both-reopened";
        bool image = stage == "both-open" || stage == "both-reopened" || stage == "tabs-closed-first";
        tabs.Visible = stage != "unverified-window";
        tabs.Checked = sidebar && stage != "preview-closed-first";
        tabs.Text = stage == "preview-closed-first" ? "隐藏标签页" : "Show tabs";
        closeImage.Visible = image;
        viewer.Visible = stage == "viewer-without-close-button";
        expectedView = image || viewer.Visible ? ChatSurface.ImagePreview : sidebar ? ChatSurface.RightPanel :
            stage == "unverified-window" ? ChatSurface.Unknown : ChatSurface.Conversation;
        reachedHidden = false;
        elapsed.Restart();
        if (index > Array.IndexOf(States, "recreated")) return;
        if (States[index] == "removed") {
            card.Dispose();
            card = null;
        } else {
            if (card == null) {
                card = new Panel();
                gutter.Controls.Add(card);
                foreach (string text in new[] { "Changes", "Sources" }) {
                    var row = new Panel { Height = 38, Width = 300, Top = card.Controls.Count * 45 };
                    row.Controls.Add(new Button { Text = text, Bounds = new Rectangle(12, 3, 240, 32) });
                    card.Controls.Add(row);
                }
            }
            int width = index >= 3 ? 430 : 350;
            int height;
            switch (States[index]) {
                case "initial": height = 220; break;
                case "expand": height = 427; break;
                case "fill-height": height = ClientSize.Height - 78 + 60; break;
                case "recreated": height = 270; break;
                default: height = 147; break;
            }
            gutter.Bounds = new Rectangle(ClientSize.Width - width - 26, 78, width + 10, height);
            card.Bounds = new Rectangle(0, 0, width, height);
        }
    }
    private static int[] Box(Rectangle r) { return new[] { r.X, r.Y, r.Width, r.Height }; }
    private void Sample() {
        var area = Desktop.ClientArea(Handle);
        int dpi = (int)Desktop.GetDpiForWindow(Handle);
        string mode;
        ChatSurface view;
        var panel = monitor.Read(Handle, area, dpi, out mode, out view);
        bool small;
        var placed = QuotaCard.Place(area, dpi, 2, 5, out small, panel);
        int gap = (int)Math.Round(12 * dpi / 96.0);
        int border = Math.Max(1, (int)Math.Round(dpi / 96.0));
        var expected = card == null ? Rectangle.Empty : card.RectangleToScreen(card.ClientRectangle);
        if (card == null && mode == "last-known" && panel == beforeRemoval) retainedDuringRemoval = true;
        bool beside = States[index] == "fill-height";
        bool aligned = beside ? small && placed.Right <= expected.Left - gap && !placed.IntersectsWith(expected) :
            placed.Top - expected.Bottom == gap && placed.Right == expected.Right + border &&
            (small || placed.Left == expected.Left - 2 * border);
        bool foundCard = beside && panel.HasValue ? Rectangle.Intersect(panel.Value, area) == Rectangle.Intersect(expected, area) :
            panel == expected;
        bool matched = card == null ? mode == "calibrated" && !panel.HasValue && retainedDuringRemoval :
            mode == "accessibility" && foundCard && area.Contains(placed) && aligned;
        // Always supply nonempty candidate bounds, even when a preview is open.
        // Verify the native window is hidden, including repeated paints while blocked.
        var offscreen = new Rectangle(-20000, -20000, placed.Width, placed.Height);
        var focus = Desktop.GetForegroundWindow();
        var reason = quota.Present(Handle, offscreen, view, mode);
        bool? draftPreserved = null;
        if (States[index] == "initial" && reason == null) {
            ActiveControl = draft;
            draft.Select(3, 2);
            string before = draft.Text;
            var target = Array.Find(quota.OwnedForms, f => f is CardHelpButton && ((CardHelpButton)f).Button.AccessibleName == "agy 使用说明") as CardHelpButton;
            if (target == null) throw new InvalidOperationException("Missing owned help target");
            target.Button.PerformClick();
            bool first = draft.Text == before && ActiveControl == draft && draft.SelectionStart == 3 && draft.SelectionLength == 2;
            target.Button.PerformClick();
            draftPreserved = first && draft.Text == before && ActiveControl == draft &&
                draft.SelectionStart == 3 && draft.SelectionLength == 2 && Desktop.GetForegroundWindow() == focus;
            matched &= draftPreserved.Value;
        }
        bool nativeVisible = Desktop.IsWindowVisible(quota.Handle);
        bool aboveOwner = nativeVisible && Desktop.GetWindow(quota.Handle, Desktop.WindowOwner) == Handle
            && Desktop.IsAbove(quota.Handle, Handle);
        bool focusPreserved = Desktop.GetForegroundWindow() == focus;
        bool systemTopmost = Desktop.IsTopmost(quota.Handle);
        bool wantVisible = expectedView == ChatSurface.Conversation;
        matched = view == expectedView && !systemTopmost && focusPreserved && (wantVisible ? matched && aboveOwner && reason == null :
            !panel.HasValue && !nativeVisible && reason != null);
        if (States[index] == "covered-by-host") matched &= reproducedCover;
        if (States[index] == "host-recreated") matched &= replacedHost != Handle;
        if (!matched && !reachedHidden && elapsed.ElapsedMilliseconds < 8000) return;
        if (matched && !wantVisible) {
            reachedHidden = true;
            if ((States[index] == "tabs-pressed" || States[index] == "tabs-closed-first" ||
                States[index] == "unverified-window") && elapsed.ElapsedMilliseconds < 2500) return;
        }
        // Move past the two-minute refresh interval at every stage without slowing down the fixture.
        var due = DateTime.UtcNow.Date.AddMinutes(3 * index);
        bool refreshRequested = quota.TakeRefreshIfDue(due, reason);
        matched &= refreshRequested == wantVisible && !quota.TakeRefreshIfDue(due.AddMilliseconds(250), reason);
        samples.Add(new { stage = States[index], elapsedMs = elapsed.ElapsedMilliseconds, mode, view = view.ToString(), refreshRequested,
            nativeVisible, aboveOwner, systemTopmost, focusPreserved, draftPreserved, reason, matched, dpi,
            expected = card == null ? null : Box(expected), panel = panel.HasValue ? Box(panel.Value) : null,
            quota = Box(placed), gap = panel.HasValue ? (int?)(beside ? panel.Value.Left - placed.Right : placed.Top - panel.Value.Bottom) : null });
        if (card != null) beforeRemoval = panel;
        index++;
        if (!matched || index == States.Length) {
            timer.Stop();
            File.WriteAllText(output, new JavaScriptSerializer().Serialize(new { passed = matched, retainedDuringRemoval, samples }));
            Environment.ExitCode = matched ? 0 : 1;
            Close();
        } else SetState();
    }
    protected override void Dispose(bool disposing) {
        if (disposing) { timer.Dispose(); monitor.Dispose(); quota.Dispose(); }
        base.Dispose(disposing);
    }
    [STAThread] public static void Main(string[] args) {
        Desktop.SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        using (var f = new SourcesPanelFixture(args[0])) {
            // Showing a nonactivating form explicitly also works when started hidden.
            f.Show();
            Application.Run(f);
        }
    }
}
