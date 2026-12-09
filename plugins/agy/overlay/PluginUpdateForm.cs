using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class PluginUpdateForm : Form {
    public sealed class Hooks { public string status { get; set; } public string hint { get; set; } }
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

    private readonly Label heading = new Label { Dock = DockStyle.Top, Height = 32 };
    private readonly TextBox detail = new TextBox { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true,
        BorderStyle = BorderStyle.None, ScrollBars = ScrollBars.Vertical, TabStop = false, AccessibleName = "版本与更新结果" };
    private readonly Button check = new Button { Text = "重新检查", AutoSize = true };
    private readonly Button install = new Button { AutoSize = true, Visible = false };
    private string target;
    private bool busy, installing;

    internal PluginUpdateForm() {
        Text = "Codex Gemini Relay · 插件更新";
        Font = SystemFonts.MessageBoxFont;
        AutoScaleMode = AutoScaleMode.Font;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(430, 230);
        MinimumSize = new Size(330, 240);
        Padding = new Padding(16);
        var actions = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, FlowDirection = FlowDirection.RightToLeft };
        actions.Controls.Add(install);
        actions.Controls.Add(check);
        Controls.Add(detail);
        Controls.Add(heading);
        Controls.Add(actions);
        check.Click += async delegate { await Run(null); };
        install.Click += async delegate { if (target != null) await Run(target); };
        Shown += async delegate { await Run(null); };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (installing && e.CloseReason == CloseReason.UserClosing) e.Cancel = true;
        };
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
        if (code != 0 || result.status == "error") throw new IOException(result.message ?? "更新器执行失败。");
        return result;
    }

    private async Task Run(string version) {
        if (busy) return;
        busy = true;
        installing = version != null;
        install.Visible = false;
        check.Enabled = false;
        heading.Text = installing ? "正在安装 " + version : "正在检查正式版…";
        detail.Text = installing ? "正在更新插件并验证安装结果，请稍候。" : "";
        try {
            var result = await Task.Run(() => Request(version));
            if (IsDisposed) return;
            target = null;
            detail.Text = "已安装  " + result.installed + Environment.NewLine + "最新正式版  " + result.latest;
            switch (result.status) {
                case "available":
                    if (!Regex.IsMatch(result.latest ?? "", @"^\d+\.\d+\.\d+$")) throw new IOException("正式版版本号无效。");
                    target = result.latest;
                    heading.Text = "有新版本可用";
                    break;
                case "updated":
                    heading.Text = "已更新至 " + result.installed;
                    detail.AppendText(Environment.NewLine + "在 Codex 选择「文件 → 新建窗口」加载新版。");
                    break;
                case "current": heading.Text = "已是最新正式版"; break;
                case "ahead": heading.Text = "本机版本高于最新正式版"; break;
                default: throw new IOException("无法识别更新结果，请重新检查。");
            }
            if (result.hooks != null) detail.AppendText(Environment.NewLine +
                (result.hooks.hint ?? (result.hooks.status == "ready" ? "三项 agy Hooks 已就绪。" : "三项 agy Hooks 尚未核验。")));
            if (!String.IsNullOrEmpty(result.cardNotice)) detail.AppendText(Environment.NewLine + result.cardNotice);
        } catch (Exception error) {
            if (IsDisposed) return;
            target = version;
            heading.Text = installing ? "更新未完成" : "检查更新失败";
            detail.Text = error.Message;
        } finally {
            busy = false;
            installing = false;
            if (!IsDisposed) {
                check.Enabled = true;
                install.Text = "安装 " + target;
                install.Visible = target != null;
            }
        }
    }
}
