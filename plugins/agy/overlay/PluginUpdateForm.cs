using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class PluginUpdateForm : Form {
    public sealed class Hooks { public HookCheck[] checks { get; set; } public string status { get; set; } public string hint { get; set; } }
    public sealed class Marketplace { public string name { get; set; } public string root { get; set; } }
    public sealed class Registry { public Marketplace[] marketplaces { get; set; } }
    public sealed class Result {
        public string status { get; set; }
        public string installed { get; set; }
        public string latest { get; set; }
        public string message { get; set; }
        public Hooks hooks { get; set; }
        public string cardNotice { get; set; }
    }

    private readonly Color accent = SystemInformation.HighContrast ? SystemColors.Highlight : Color.FromArgb(9,105,218);
    private readonly Color muted = SystemInformation.HighContrast ? SystemColors.WindowText : Color.FromArgb(88,106,130);
    private readonly TableLayoutPanel hookRows = new TableLayoutPanel { Dock = DockStyle.Top, Height = 124, ColumnCount = 2, RowCount = 4 };
    private readonly Label hookSummary = HookLabel(false), hookCount = HookLabel(true);
    private readonly Label[] names = new Label[3], states = new Label[3];
    private readonly Font bodyFont = new Font("Microsoft YaHei UI", 10);
    private readonly Font headingFont = new Font("Microsoft YaHei UI", 17, FontStyle.Bold);
    private readonly Font valueFont = new Font("Segoe UI", 20, FontStyle.Bold);
    private readonly Font symbolFont = new Font("Segoe UI Symbol", 20, FontStyle.Bold);
    private readonly Label heading = new Label { Dock = DockStyle.Top, Height = 37 };
    private readonly Label symbol = new Label { Anchor = AnchorStyles.Top | AnchorStyles.Left, Size = new Size(45, 45), TextAlign = ContentAlignment.MiddleCenter };
    private readonly Label current = new Label { Text = "—", AccessibleName = "当前版本" };
    private readonly Label latest = new Label { Text = "—", AccessibleName = "最新正式版" };
    private readonly Label detail = new Label { AutoSize = true, Dock = DockStyle.Top, AccessibleName = "更新结果" };
    private readonly Panel notes = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
    private readonly ContextMenuStrip noteMenu = new ContextMenuStrip();
    private readonly Button check = new Button { Text = "重新检查" };
    private readonly Button install = new Button { Visible = false };
    private string target;
    private bool busy, installing;

    internal PluginUpdateForm() {
        Text = "Codex Gemini Relay · 插件更新";
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = bodyFont;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(504, 392);
        MinimumSize = new Size(432, 428);
        BackColor = SystemColors.Window;
        ForeColor = SystemInformation.HighContrast ? SystemColors.WindowText : Color.FromArgb(52,68,92);
        ShowIcon = false;

        var main = new Panel { Dock = DockStyle.Fill, Padding = new Padding(20, 12, 20, 0) };
        var header = new TableLayoutPanel { Dock = DockStyle.Top, Height = 69, ColumnCount = 2, RowCount = 1 };
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 62));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        header.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        symbol.Margin = new Padding(0, 8, 0, 0);
        symbol.Font = symbolFont;
        symbol.ForeColor = SystemInformation.HighContrast ? SystemColors.HighlightText : Color.White;
        symbol.Resize += delegate {
            if (symbol.Width < 1 || symbol.Height < 1) return;
            using (var path = new GraphicsPath()) {
                path.AddEllipse(symbol.ClientRectangle);
                var old = symbol.Region;
                symbol.Region = new Region(path);
                if (old != null) old.Dispose();
            }
        };
        var titles = new Panel { Dock = DockStyle.Fill, Margin = Padding.Empty };
        heading.Font = headingFont;
        var brand = new Label { Text = "Codex Gemini Relay", Dock = DockStyle.Top, Height = 23, ForeColor = muted };
        titles.Controls.Add(brand);
        titles.Controls.Add(heading);
        header.Controls.Add(symbol, 0, 0);
        header.Controls.Add(titles, 1, 0);

        var versions = new TableLayoutPanel { Dock = DockStyle.Top, Height = 78, ColumnCount = 3, RowCount = 1,
            BackColor = SystemInformation.HighContrast ? SystemColors.Control : Color.FromArgb(239,246,255) };
        versions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        versions.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 1));
        versions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        versions.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        versions.Controls.Add(VersionColumn("当前版本", current, ForeColor), 0, 0);
        versions.Controls.Add(new Panel { Dock = DockStyle.Fill, BackColor = SystemColors.ControlDark, Margin = new Padding(0, 14, 0, 14) }, 1, 0);
        versions.Controls.Add(VersionColumn("最新正式版", latest, accent), 2, 0);
        notes.Padding = new Padding(0, 6, 0, 0);
        detail.ForeColor = muted;
        noteMenu.Items.Add("复制说明", null, delegate { if (detail.Text.Length > 0) Clipboard.SetText(detail.Text); });
        detail.ContextMenuStrip = noteMenu;
        notes.Controls.Add(detail);
        notes.Resize += delegate { detail.MaximumSize = new Size(Math.Max(1, notes.ClientSize.Width - SystemInformation.VerticalScrollBarWidth), 0); };
        hookRows.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        hookRows.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,105));
        hookRows.RowStyles.Add(new RowStyle(SizeType.Absolute,34));
        hookRows.Controls.Add(hookSummary,0,0);
        hookRows.Controls.Add(hookCount,1,0);
        for (int i=0; i<3; i++) {
            hookRows.RowStyles.Add(new RowStyle(SizeType.Percent,100f/3));
            hookRows.Controls.Add(names[i]=HookLabel(false),0,i+1);
            hookRows.Controls.Add(states[i]=HookLabel(true),1,i+1);
        }
        main.Controls.Add(notes);
        main.Controls.Add(hookRows);
        main.Controls.Add(new Panel { Dock=DockStyle.Top, Height=11 });
        main.Controls.Add(versions);
        main.Controls.Add(header);

        var footer = new Panel { Dock = DockStyle.Bottom, Height = 61, Padding = new Padding(20, 0, 20, 0) };
        var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft, WrapContents = false, Padding = new Padding(0, 10, 0, 0) };
        StyleAction(check, true);
        StyleAction(install, true);
        actions.Controls.Add(install);
        actions.Controls.Add(check);
        footer.Controls.Add(actions);
        footer.Controls.Add(new Panel { Height = 1, Dock = DockStyle.Top, BackColor = SystemColors.ControlLight });
        Controls.Add(main);
        Controls.Add(footer);
        ResumeLayout(true);
        check.Click += async delegate { await Run(null); };
        install.Click += async delegate { if (target != null) await Run(target); };
        Shown += async delegate { await Run(null); };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (installing && e.CloseReason == CloseReason.UserClosing) e.Cancel = true;
        };
    }

    private static Label HookLabel(bool right) {
        return new Label { Dock=DockStyle.Fill, Margin=Padding.Empty, Padding=new Padding(10,0,10,0),
            TextAlign=right ? ContentAlignment.MiddleRight : ContentAlignment.MiddleLeft, AutoEllipsis=true };
    }

    private void ShowHooks(Hooks hooks, bool loading = false) {
        var items = hooks == null ? null : hooks.checks;
        bool known = items != null && items.Length == 3 && items.All(item => item != null) &&
            (hooks.status == "action_required" || hooks.status == "ready");
        int ready = known ? items.Count(item => item.status == "ready") : 0;
        var pending = known ? items.Where(item=>item.status!="ready").Select(item=>item.Label).Distinct().ToArray() : new string[0];
        string summary = !known ? (loading ? "正在检查…" : "未核验") : ready == 3 ? "已就绪" :
            pending.Length == 1 ? pending[0] : "需处理";
        Color green = Color.FromArgb(17,107,71), amber = Color.FromArgb(140,72,0);
        var tint = !known ? Color.FromArgb(239,246,255) : ready == 3 ? Color.FromArgb(235,249,242) : Color.FromArgb(255,245,223);
        var ink = !known ? muted : ready == 3 ? green : amber;
        hookSummary.Text = "安装目录的 Hooks " + summary;
        hookCount.Text = known ? ready + "/3 就绪" : "";
        hookCount.BackColor = hookSummary.BackColor = SystemInformation.HighContrast ? SystemColors.Control : tint;
        hookCount.ForeColor = hookSummary.ForeColor = SystemInformation.HighContrast ? SystemColors.ControlText : ink;
        for (int i=0;i<3;i++) {
            names[i].Text = known ? items[i].name : "";
            states[i].Text = known ? items[i].Label : "";
            states[i].ForeColor = SystemInformation.HighContrast ? ForeColor : known && items[i].status=="ready" ? green : amber;
        }
    }

    private Panel VersionColumn(string name, Label value, Color color) {
        var panel = new Panel { Dock = DockStyle.Fill, Padding = new Padding(18, 10, 8, 6), Margin = Padding.Empty };
        var caption = new Label { Text = name, Dock = DockStyle.Top, Height = 24, ForeColor = muted };
        value.Font = valueFont;
        value.ForeColor = color;
        value.Dock = DockStyle.Fill;
        panel.Controls.Add(value);
        panel.Controls.Add(caption);
        return panel;
    }

    private void StyleAction(Button button, bool primary) {
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderColor = primary ? accent : SystemColors.ControlDark;
        button.BackColor = primary ? accent : BackColor;
        button.ForeColor = primary ? SystemColors.HighlightText : ForeColor;
        button.AutoSize = true;
        button.MinimumSize = new Size(98, 36);
        button.Padding = new Padding(9, 1, 9, 1);
        button.Margin = new Padding(8, 0, 0, 0);
    }

    private void SetStatus(string title, string mark, bool error = false) {
        heading.Text = title;
        symbol.Text = mark;
        symbol.BackColor = SystemInformation.HighContrast ? accent : error ? Color.FromArgb(158, 72, 41) : Color.FromArgb(48, 132, 75);
    }

    private void ShowNote(string text) {
        detail.Text = text;
        notes.Visible = text.Length != 0;
        if (text.Length == 0 || !IsHandleCreated) return;
        int needed = detail.GetPreferredSize(new Size(detail.MaximumSize.Width, 0)).Height + notes.Padding.Vertical + 8;
        int growth = needed - notes.ClientSize.Height;
        if (growth > 0) Height = Math.Min(Screen.FromControl(this).WorkingArea.Height, Height + growth);
    }

    protected override void Dispose(bool disposing) {
        base.Dispose(disposing);
        if (disposing) { bodyFont.Dispose(); headingFont.Dispose(); valueFont.Dispose(); symbolFont.Dispose(); noteMenu.Dispose(); }
    }

    private static string ReadOutput(string binary, string args, string cwd, int timeout, out int exitCode) {
        var info = new ProcessStartInfo(binary, args) {
            WorkingDirectory = cwd, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
        };
        // A user-initiated updater may restart the signed-in user's card.
        info.EnvironmentVariables.Remove("CODEX_AGY_QUOTA_WORKER");
        using (var process = Process.Start(info)) {
            var output = process.StandardOutput.ReadToEndAsync();
            if (!process.WaitForExit(timeout)) {
                process.Kill();
                throw new IOException("读取 Codex 插件登记超时，请重新检查。");
            }
            exitCode = process.ExitCode;
            return output.GetAwaiter().GetResult();
        }
    }

    private static Result Request(string version) {
        string codex = Environment.GetEnvironmentVariable("CODEX_AGY_CARD_CODEX");
        string node = Environment.GetEnvironmentVariable("CODEX_AGY_CARD_NODE");
        if (!File.Exists(node) || !File.Exists(codex)) throw new IOException("找不到 Codex CLI 或 Node.js，请检查本机安装。");
        // The old versioned plugin cache can disappear during installation.
        // Resolve the registered checkout for every action, including a post-update recheck.
        int code;
        string output = ReadOutput(codex, "plugin marketplace list --json", AppDomain.CurrentDomain.BaseDirectory, 30000, out code);
        if (code != 0) throw new IOException("无法读取 Codex 插件市场登记。");
        var json = new JavaScriptSerializer();
        var list = json.Deserialize<Registry>(output);
        var source = list == null || list.marketplaces == null ? null : list.marketplaces.FirstOrDefault(m => m.name == "codex-agy-local");
        if (source == null || String.IsNullOrEmpty(source.root) || !Path.IsPathRooted(source.root) ||
            !File.Exists(Path.Combine(source.root, "scripts", "update.mjs")))
            throw new IOException("找不到原安装目录的更新器，请按安装指南的首次升级步骤操作。");
        string action = version == null ? "--check" : "--expected-version=" + version;
        output = ReadOutput(node, "scripts/update.mjs --json " + action, source.root, -1, out code);
        var result = json.Deserialize<Result>(output);
        if (result == null || String.IsNullOrEmpty(result.status)) throw new IOException("未收到更新结果。");
        if (code != 0 && result.status != "error") throw new IOException(result.message ?? "更新器执行失败。");
        return result;
    }

    private async Task Run(string version) {
        if (busy) return;
        busy = true;
        installing = version != null;
        install.Visible = false;
        check.Enabled = false;
        ShowHooks(null,true);
        if (!installing) current.Text = latest.Text = "—";
        SetStatus(installing ? "正在安装 " + version : "正在检查正式版…", installing ? "↓" : "↻");
        ShowNote(installing ? "正在更新插件并验证安装结果，请稍候。" : "");
        Result result = null;
        try {
            result = await Task.Run(() => Request(version));
            if (IsDisposed) return;
            ShowHooks(result.hooks);
            if (!String.IsNullOrEmpty(result.installed)) current.Text = result.installed;
            if (!String.IsNullOrEmpty(result.latest)) latest.Text = result.latest;
            if (result.status == "error") throw new IOException(result.message ?? "更新器执行失败。");
            target = null;
            var message = new StringBuilder();
            switch (result.status) {
                case "available":
                    if (!Regex.IsMatch(result.latest ?? "", @"^\d+\.\d+\.\d+$")) throw new IOException("正式版版本号无效。");
                    target = result.latest;
                    SetStatus("发现新版本", "↓");
                    break;
                case "updated":
                    SetStatus("已更新至 " + result.installed, "✓");
                    if (result.hooks == null || result.hooks.status != "action_required")
                        message.AppendLine("在 Codex 选择「文件 → 新建窗口」加载新版。");
                    break;
                case "current": SetStatus("已是最新正式版", "✓"); break;
                case "ahead": SetStatus("本机版本高于最新正式版", "✓"); break;
                default: throw new IOException("无法识别更新结果，请重新检查。");
            }
            if (result.hooks != null && result.hooks.status == "action_required")
                message.AppendLine("文件 → 新建窗口，再到设置 → Hooks 逐项审阅并启用。");
            else if (result.hooks == null || result.hooks.status != "ready")
                message.AppendLine("未能核验安装目录的 Hooks。请重新检查。");
            else message.AppendLine("在目标聊天查看额度卡，确认该项目的 Hooks 状态。");
            if (!String.IsNullOrEmpty(result.cardNotice)) message.AppendLine(result.cardNotice);
            ShowNote(message.ToString().TrimEnd());
        } catch (Exception error) {
            if (IsDisposed) return;
            if (result == null) ShowHooks(null);
            target = version;
            SetStatus(installing ? "更新未完成" : "检查更新失败", "!", true);
            ShowNote(error.Message);
        } finally {
            busy = false;
            installing = false;
            if (!IsDisposed) {
                StyleAction(check,target == null);
                check.Enabled = true;
                install.Text = "安装 " + target;
                install.Visible = target != null;
            }
        }
    }
}
