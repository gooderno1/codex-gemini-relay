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

internal sealed class PluginUpdateForm : RelayDialog {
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

    // Use real native labels and buttons so the version, hook results and commands
    // remain readable to assistive technology independently of the painted chrome.
    private readonly Label heading,brand,current,latest,currentCaption,latestCaption,hookSummary;
    private readonly CountLabel hookCount=new CountLabel();
    private readonly Label[] names=new Label[3], states=new Label[3];
    private readonly Mark[] rowMarks=new Mark[3];
    private readonly TextBox detail;
    private readonly ContextMenuStrip noteMenu=new ContextMenuStrip();
    private readonly Command check,install;
    private readonly Func<string,Result> request;
    private string target;
    private bool busy,installing;
    private enum Mark {Checking,Download,Success,Error}
    private Mark mark;
    private Color statusFill, statusInk;
    private int noteHeight;

    internal PluginUpdateForm() : this(Request,QuotaCard.DarkTheme()) {}
    internal PluginUpdateForm(Func<string,Result> load,bool darkMode) : base("插件更新",418,darkMode) {
        request=load;
        // Keep this title for taskbar identity and single-instance activation.
        Text="Codex Gemini Relay · 插件更新";
        heading=Field("");
        brand=Field("Codex Gemini Relay",true);
        currentCaption=Field("当前版本");
        latestCaption=Field("最新正式版");
        current=Field("—"); current.AccessibleName=currentCaption.Text;
        latest=Field("—"); latest.AccessibleName=latestCaption.Text;
        current.BackColor=latest.BackColor=currentCaption.BackColor=latestCaption.BackColor=palette.Info;
        currentCaption.ForeColor=latestCaption.ForeColor=muted;
        latest.ForeColor=blue;
        hookSummary=Field("安装目录的 Hooks");
        Controls.Add(hookCount);
        string[] labels={"登记本条消息","核对接单与工具顺序","核对最终回执"};
        for(int i=0;i<3;i++) {
            names[i]=Field(labels[i]);
            states[i]=Field("",true);
        }
        detail=new TextBox {Multiline=true,ReadOnly=true,WordWrap=true,BorderStyle=BorderStyle.None,
            AccessibleName="更新说明",BackColor=BackColor,ForeColor=muted,TabStop=false,HideSelection=false};
        noteMenu.Items.Add("复制说明",null,delegate {
            if(detail.TextLength>0) Clipboard.SetText(detail.SelectedText.Length>0?detail.SelectedText:detail.Text);
        });
        detail.ContextMenuStrip=noteMenu;
        Controls.Add(detail);
        check=Add<Command>(this,"重新检查");
        install=Add<Command>(this,"安装");
        check.Primary=install.Primary=true;
        check.TabIndex=0; install.TabIndex=1; detail.TabIndex=2;
        install.Visible=false;
        check.Click+=async delegate {await Run(null);};
        install.Click+=async delegate {if(target!=null) await Run(target);};
        CancelButton=close;
        ShowHooks(null,true);
        SetStatus("正在检查正式版…",Mark.Checking);
        InitializeDialog();
        Shown+=async delegate {await Run(null);};
        FormClosing+=delegate(object sender, FormClosingEventArgs e) {
            if(installing && e.CloseReason==CloseReason.UserClosing) e.Cancel=true;
        };
    }

    private sealed class CountLabel:Label {
        internal Color Fill;
        protected override void OnPaint(PaintEventArgs e) {
            var g=e.Graphics;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            using(var path=QuotaCard.Rounded(new RectangleF(0,0,Width-1,Height-1),(Height-1)/2f))
            using(var brush=new SolidBrush(Fill)) {
                g.FillPath(brush,path);
                if(SystemInformation.HighContrast) g.DrawPath(SystemPens.WindowText,path);
            }
            TextRenderer.DrawText(g,Text,Font,ClientRectangle,ForeColor,
                TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine);
        }
    }
    private Label Field(string text,bool right=false) {
        var label=new Label {Text=text,AutoEllipsis=true,UseMnemonic=false,
            TextAlign=right?ContentAlignment.MiddleRight:ContentAlignment.MiddleLeft};
        Controls.Add(label);
        return label;
    }
    private void Style(Control control,float size,bool bold=false) {
        float pixels=size*scale;
        var old=control.Font;
        if(old.Unit==GraphicsUnit.Pixel && Math.Abs(old.Size-pixels)<.01f && old.Bold==bold) return;
        control.Font=new Font("Microsoft YaHei UI",pixels,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);
        if(old!=Font) old.Dispose();
    }
    private void ShowHooks(Hooks hooks,bool loading=false) {
        var items=hooks==null?null:hooks.checks;
        bool known=items!=null && items.Length==3 && items.All(item=>item!=null) &&
            (hooks.status=="action_required" || hooks.status=="ready");
        int count=known?items.Count(item=>item.status=="ready"):0;
        hookCount.Text=known?count+"/3 就绪":loading?"检查中":"未核验";
        hookCount.Fill=!known?palette.Info:count==3?palette.GoodFill:palette.PendingFill;
        hookCount.ForeColor=!known?muted:count==3?palette.Good:palette.Pending;
        for(int i=0;i<3;i++) {
            if(known && !String.IsNullOrEmpty(items[i].name)) names[i].Text=items[i].name;
            states[i].Text=known?items[i].Label:loading?"检查中":"未核验";
            rowMarks[i]=loading?Mark.Checking:known && items[i].status=="ready"?Mark.Success:Mark.Error;
            states[i].ForeColor=!known?muted:items[i].status=="ready"?palette.Good:palette.Pending;
        }
        Invalidate();
    }
    private void SetStatus(string title,Mark kind) {
        mark=kind;
        bool ok=kind==Mark.Success, error=kind==Mark.Error;
        statusFill=ok?palette.GoodFill:error?palette.ErrorFill:palette.Info;
        statusInk=ok?palette.Good:error?palette.Error:blue;
        heading.Text=title;
        heading.ForeColor=error?statusInk:ink;
        heading.BackColor=brand.BackColor=statusFill;
        brand.ForeColor=muted;
        Invalidate();
    }
    private void ShowNote(string text) {
        detail.Text=text;
        detail.ForeColor=mark==Mark.Error?palette.Error:muted;
        detail.SelectionStart=0;
        detail.Visible=text.Length!=0;
        SizeFor((int)Desktop.GetDpiForWindow(Handle));
    }

    protected override int ExtraHeight() {
        // Use the actual edit control's wrapping, including explicit line breaks,
        // long paths and unbroken errors. Limit growth and keep the actions fixed.
        Style(detail,12);
        detail.ScrollBars=ScrollBars.None;
        detail.Width=Px(406);
        int lines=detail.TextLength==0?1:detail.GetLineFromCharIndex(detail.TextLength)+1;
        noteHeight=(int)Math.Ceiling((lines*detail.Font.Height+4)/scale);
        return Math.Min(118,Math.Max(0,noteHeight-29));
    }
    protected override void LayoutBody() {
        Place(heading,52,54,212,33); Style(heading,15,true);
        Place(brand,264,54,152,33); Style(brand,12);
        Place(currentCaption,31,106,180,21); Style(currentCaption,13);
        Place(latestCaption,236,106,180,21); Style(latestCaption,13);
        Place(current,30,128,181,39); Style(current,24,true);
        Place(latest,235,128,181,39); Style(latest,24,true);
        Place(hookSummary,16,183,306,34); Style(hookSummary,15,true);
        Place(hookCount,346,188,80,24); Style(hookCount,12,true);
        for(int i=0;i<3;i++) {
            Place(names[i],21,219+32*i,287,29); Style(names[i],13);
            Place(states[i],369,219+32*i,55,29); Style(states[i],13);
        }
        int h=logicalHeight-389;
        detail.ScrollBars=noteHeight>h?ScrollBars.Vertical:ScrollBars.None;
        detail.TabStop=noteHeight>h;
        Place(detail,20,326,406,h);
        int installWidth=Math.Min(232,Math.Max(110,40+8*(target??"").Length));
        int top=logicalHeight-43;
        Place(install,426-installWidth,top,installWidth,32);
        Place(check,target==null?320:310-installWidth,top,106,32);
    }

    private static void DrawMark(Graphics g,float x,float y,float radius,Color color,Mark kind) {
        using(var pen=new Pen(color,radius>8?1.65f:1.4f)) {
            pen.StartCap=pen.EndCap=LineCap.Round;
            pen.LineJoin=LineJoin.Round;
            float k=radius/10;
            g.DrawEllipse(pen,x-radius,y-radius,radius*2,radius*2);
            if(kind==Mark.Success) {
                g.DrawLines(pen,new[]{new PointF(x-4.5f*k,y),new PointF(x-1.5f*k,y+3*k),new PointF(x+4.5f*k,y-3*k)});
            } else if(kind==Mark.Download) {
                g.DrawLine(pen,x,y-5,x,y+2);
                g.DrawLines(pen,new[]{new PointF(x-3,y-1),new PointF(x,y+2),new PointF(x+3,y-1)});
                g.DrawLine(pen,x-4,y+5,x+4,y+5);
            } else if(kind==Mark.Checking) {
                g.DrawLine(pen,x,y,x,y-5*k);
                g.DrawLine(pen,x,y,x+3*k,y+2*k);
            } else {
                g.DrawLine(pen,x,y-5*k,x,y+k);
                g.DrawLine(pen,x,y+4*k,x,y+4.25f*k);
            }
        }
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        var g=e.Graphics;
        Box(g,statusFill,high?ink:Color.Empty,18,52,408,37,7);
        DrawMark(g,39,70.5f,9.5f,statusInk,mark);
        Box(g,palette.Info,high?ink:Color.Empty,18,101,408,73,8);
        using(var pen=new Pen(palette.Edge,1)) g.DrawLine(pen,222,114,222,161);
        using(var pen=new Pen(line,1)) {
            for(int i=0;i<3;i++) {
                int y=218+i*32;
                g.DrawLine(pen,18,y+31.5f,426,y+31.5f);
                var s=states[i];
                DrawMark(g,361,y+15.5f,6.8f,s.ForeColor,rowMarks[i]);
            }
        }
    }
    protected override void Dispose(bool disposing) {
        if(disposing && !IsDisposed) {
            noteMenu.Dispose();
            foreach(Control c in Controls) if((c is Label || c==detail) && c.Font!=Font) c.Font.Dispose();
        }
        base.Dispose(disposing);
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
        target = null;
        install.Visible = false;
        close.Enabled = !installing;
        check.Enabled = false;
        ShowHooks(null,true);
        if (!installing) current.Text = latest.Text = "—";
        SetStatus(installing ? "正在安装 " + version : "正在检查正式版…", installing ? Mark.Download : Mark.Checking);
        ShowNote(installing ? "正在更新插件并验证安装结果，请稍候。" : "");
        Result result = null;
        try {
            result = await Task.Run(() => request(version));
            if (IsDisposed) return;
            ShowHooks(result.hooks);
            if (!String.IsNullOrEmpty(result.installed)) current.Text = result.installed;
            if (!String.IsNullOrEmpty(result.latest)) latest.Text = result.latest;
            if (result.status == "error") throw new IOException(result.message ?? "更新器执行失败。");
            var message = new StringBuilder();
            switch (result.status) {
                case "available":
                    if (!Regex.IsMatch(result.latest ?? "", @"^\d+\.\d+\.\d+$")) throw new IOException("正式版版本号无效。");
                    target = result.latest;
                    SetStatus("发现新版本", Mark.Download);
                    break;
                case "updated":
                    SetStatus("已更新至 " + result.installed, Mark.Success);
                    if (result.hooks == null || result.hooks.status != "action_required")
                        message.AppendLine("在 Codex 选择「文件 → 新建窗口」加载新版。");
                    break;
                case "current": SetStatus("已是最新正式版", Mark.Success); break;
                case "ahead": SetStatus("本机版本高于最新正式版", Mark.Success); break;
                default: throw new IOException("无法识别更新结果，请重新检查。");
            }
            if (result.hooks != null && result.hooks.status == "action_required")
                message.AppendLine(result.hooks.hint ?? "文件 → 新建窗口，再到设置 → Hooks 逐项审阅「agy 接待 Hooks」。");
            else if (result.hooks == null || result.hooks.status != "ready")
                message.AppendLine("未能核验安装目录的 Hooks。请重新检查。");
            else message.AppendLine("当前项目的 Hooks 状态请在额度卡查看。");
            if (!String.IsNullOrEmpty(result.cardNotice)) message.AppendLine(result.cardNotice);
            ShowNote(message.ToString().TrimEnd());
        } catch (Exception error) {
            if (IsDisposed) return;
            if (result == null) ShowHooks(null);
            target = version;
            SetStatus(installing ? "更新未完成" : "检查更新失败", Mark.Error);
            ShowNote(error.Message);
        } finally {
            busy = false;
            installing = false;
            if (!IsDisposed) {
                check.Primary = target == null;
                close.Enabled = true;
                check.Enabled = true;
                install.AccessibleName = install.Text = target == null ? "安装" : "安装 " + target;
                install.Visible = target != null;
                if (ContainsFocus && close.Focused) check.Focus();
            }
        }
    }
}
