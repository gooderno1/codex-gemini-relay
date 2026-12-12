using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// Real mouse input targets only the new button in this fixture's own window.
internal sealed class ModePointerFixture : Form {
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams {
        get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80; return p; }
    }

    private static void ClickTarget(Button button, IntPtr foreground, Func<bool> changed) {
        var point = button.PointToScreen(new Point(button.Width / 2, button.Height / 2));
        if (Desktop.GetForegroundWindow() != foreground || Desktop.WindowFromPoint(point) != button.Handle)
            throw new InvalidOperationException("测试坐标未命中隔离窗口的目标按钮。");
        Cursor.Position = point;
        if (Cursor.Position != point || Desktop.WindowFromPoint(point) != button.Handle)
            throw new InvalidOperationException("测试按钮的位置已改变。");
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        try { Application.DoEvents(); } finally { mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
        var wait = Stopwatch.StartNew();
        while (!changed() && wait.ElapsedMilliseconds < 1000) {
            Application.DoEvents();
            Thread.Sleep(10);
        }
        if (!changed() || Desktop.GetForegroundWindow() != foreground)
            throw new InvalidOperationException("未收到预期的按钮事件，或原窗口焦点已改变。");
    }

    [STAThread] public static void Main(string[] args) {
        Desktop.SetProcessDpiAwarenessContext(new IntPtr(-4));
        var original = Cursor.Position;
        var focus = Desktop.GetForegroundWindow();
        var controls = new List<string>();
        string windowAction=null;
        var labels = new List<string>();
        bool helpOpened = false, helpClosed = false, bodyPassesThrough = false, updateClicked = false;
        string error = null;
        try {
            using (var host = new ModePointerFixture())
            using (var card = new QuotaCard(false, false, controls.Add, () => updateClicked = true, action=>windowAction=action)) {
                host.FormBorderStyle = FormBorderStyle.None;
                host.StartPosition = FormStartPosition.Manual;
                host.ShowInTaskbar = false;
                var screen = Screen.PrimaryScreen.WorkingArea;
                host.Bounds = new Rectangle(screen.Left + 12, screen.Top + 12, 300, 365);
                // An unrelated pinned app would promote its owned test host into
                // the topmost band, above the normal docked card being tested.
                if(Desktop.IsTopmost(focus)) host.Show();
                else host.Show(new Owner(focus));
                ShowWindow(host.Handle, 4); // SW_SHOWNOACTIVATE when the test runner starts hidden
                SetWindowPos(host.Handle, IntPtr.Zero, 0, 0, 0, 0, 0x13);
                Application.DoEvents();
                card.Present(host.Handle, host.Bounds, ChatSurface.Conversation, "accessibility");
                var mode = new CardMode { available = true, active = true, hookState = "ready" };
                typeof(QuotaCard).GetField("cardMode", BindingFlags.NonPublic | BindingFlags.Instance).SetValue(card, mode);
                for (int n = 0; n < 3; n++) {
                    mode.fullExecution = n == 1;
                    string reason = card.Present(host.Handle, host.Bounds, ChatSurface.Conversation, "accessibility");
                    if (reason != null) throw new InvalidOperationException("隔离额度卡未显示。" + reason);
                    Application.DoEvents();
                    var target = card.OwnedForms.OfType<CardHelpButton>().Single(f => f.Button.AccessibleName == "agy 全量执行").Button;
                    labels.Add(target.Text);
                    if (!target.Text.Contains(mode.fullExecution ? "开" : "关")) throw new InvalidOperationException("显示状态错误。");
                    if (n < 2) ClickTarget(target, focus, () => controls.Count == n + 1 && controls[n] == "fullExecution");
                }
                var buttons = card.OwnedForms.OfType<CardHelpButton>().ToArray();
                mode.hookState = "action_required";
                mode.hint = "设置 → Hooks";
                card.Present(host.Handle, host.Bounds, ChatSurface.Conversation, "accessibility");
                Application.DoEvents();
                var notice = buttons.Single(f => f.Button.StatusKind == "action_required").Button;
                var help = buttons.Single(f => f.Button.AccessibleName == "agy 使用说明").Button;
                var update = buttons.Single(f => f.Button.AccessibleName == "更新");
                ClickTarget(update.Button, focus, () => updateClicked);
                var reception = buttons.Single(f => f.Button.AccessibleName == "本聊天由 agy 接待");
                Action refresh = () => card.Present(host.Handle, host.Bounds, ChatSurface.Conversation, "accessibility");
                ClickTarget(notice, focus, () => { refresh(); return !reception.Visible && !update.Visible && !notice.Visible; });
                helpOpened = true;
                var body = card.PointToScreen(new Point(card.Width / 2, card.Height / 2));
                bodyPassesThrough = Desktop.WindowFromPoint(body) == host.Handle;
                ClickTarget(help, focus, () => { refresh(); return reception.Visible && update.Visible; });
                helpClosed = true;
                mode.hookState = "unknown";
                refresh();
                ClickTarget(notice, focus, () => controls.Count == 3 && controls[2] == "refreshHooks");
                mode.available = false;
                mode.hookState = null;
                refresh();
                if (reception.Visible || !notice.Visible) throw new InvalidOperationException("未识别聊天时应只保留提示。");
                ClickTarget(notice, focus, () => controls.Count == 4 && controls[3] == "refreshHooks");
                var settings=buttons.Single(f=>f.Button.AccessibleName=="窗口设置");
                ClickTarget(settings.Button,focus,()=>windowAction=="settings");
                var display=buttons.Single(f=>f.Button.AccessibleName.StartsWith("显示方式"));
                var menu=(ContextMenuStrip)typeof(QuotaCard).GetField("displayMenu",BindingFlags.NonPublic|BindingFlags.Instance).GetValue(card);
                ClickTarget(display.Button,focus,()=>menu.Visible);
                ((ToolStripMenuItem)menu.Items[1]).PerformClick();
                menu.Close();
                if(windowAction!="detach") throw new InvalidOperationException("未发出独立窗口请求。");
                mode.label = "同名聊天，开关暂不可用";
                mode.hookState = "ready";
                refresh();
                if (notice.StatusTitle != "Hooks 已就绪" || reception.Visible) throw new InvalidOperationException("同项目的核验状态被隐藏。");
                mode.hookState = "action_required";
                refresh();
                ClickTarget(notice, focus, () => { refresh(); return !notice.Visible && !update.Visible; });
                ClickTarget(help, focus, () => { refresh(); return notice.Visible && update.Visible && !reception.Visible; });
                if (!bodyPassesThrough) throw new InvalidOperationException("说明正文挡住了下方窗口。");
            }
        } catch (Exception ex) { error = ex.Message; }
        finally { Cursor.Position = original; }
        File.WriteAllText(args[0], new JavaScriptSerializer().Serialize(new { passed = error == null, labels, controls, windowAction, updateClicked, helpOpened, helpClosed, bodyPassesThrough, error }));
        Environment.ExitCode = error == null ? 0 : 1;
    }
}
