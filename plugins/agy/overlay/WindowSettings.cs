using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;

public sealed class CardOptions {
    public bool detached {get;set;}
    public bool resident {get;set;}
    public bool remember {get;set;}
    public bool top {get;set;}
    public bool placed {get;set;}
    public int x {get;set;}
    public int y {get;set;}
    public int width {get;set;}
    public int dpi {get;set;}
    public string screen {get;set;}
    public CardOptions() { remember=true; width=302; }
    public CardOptions Copy() { return (CardOptions)MemberwiseClone(); }
    public void Reset() { placed=false; width=302; x=y=0; screen=null; }
    private static string FileName { get {return Path.Combine(Application.StartupPath,"window.json");} }
    internal static CardOptions Read() {
        CardOptions o=null;
        try { o=new JavaScriptSerializer().Deserialize<CardOptions>(File.ReadAllText(FileName)); }
        catch (Exception) { }
        o=o??new CardOptions();
        if (!o.remember || o.width<260 || o.width>4000) o.Reset();
        return o;
    }
    internal string Stage() {
        string temp=FileName+"."+Guid.NewGuid().ToString("N")+".tmp";
        var saved=Copy();
        if (!remember) saved.Reset();
        File.WriteAllText(temp,new JavaScriptSerializer().Serialize(saved),new UTF8Encoding(false));
        return temp;
    }
    internal static void Commit(string temp) {
        if (File.Exists(FileName)) File.Replace(temp,FileName,null); else File.Move(temp,FileName);
    }
}

// Use only shortcuts owned by this installation. Inspecting Startup never
// writes a link. A foreign entry with the same name is left untouched.
internal static class LoginEntry {
    private const string Owner="Codex Gemini Relay · Windows tray";
    private const string Legacy="codex-agy · 当前用户的 Codex 订阅额度";
    private static string Folder {
        get {
            var test=Environment.GetEnvironmentVariable("CODEX_AGY_STARTUP_DIR");
            return String.IsNullOrEmpty(test) ? Environment.GetFolderPath(Environment.SpecialFolder.Startup) : test;
        }
    }
    private static string Link {get{return Path.Combine(Folder,"Codex Gemini Relay.lnk");}}
    private static string Old {get{return Path.Combine(Folder,"Codex 订阅额度.lnk");}}
    private static string Args {
        get {return "--login \""+Environment.GetEnvironmentVariable("CODEX_AGY_CARD_NODE")+"\" \""+
            Environment.GetEnvironmentVariable("CODEX_AGY_CARD_CODEX")+"\" "+(Environment.GetEnvironmentVariable("CODEX_AGY_RELEASE")??"0.6.0");}
    }
    private static bool Owned(string file, bool old, bool exact) {
        if (!File.Exists(file)) return false;
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link=null;
        try {
            link=shell.CreateShortcut(file);
            string target=link.TargetPath, args=link.Arguments, label=link.Description;
            if (old) return label==Legacy && String.Equals(Path.GetFileName(target),"powershell.exe",StringComparison.OrdinalIgnoreCase)
                && args.IndexOf(Path.Combine(Application.StartupPath,"start-installed-card.mjs").Replace("'","''"),StringComparison.OrdinalIgnoreCase)>=0;
            return label==Owner && String.Equals(Path.GetDirectoryName(target),Application.StartupPath,StringComparison.OrdinalIgnoreCase)
                && Path.GetFileName(target).StartsWith("QuotaCard-",StringComparison.OrdinalIgnoreCase)
                && args.StartsWith("--login ") && (!exact || (String.Equals(target,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase) && args==Args));
        } finally {
            if (link!=null) Marshal.FinalReleaseComObject(link);
            Marshal.FinalReleaseComObject(shell);
        }
    }
    internal static bool Enabled() { return Owned(Link,false,false) || Owned(Old,true,false); }
    internal static void Set(bool enabled) {
        bool ours=Owned(Link,false,false), legacy=Owned(Old,true,false);
        if (File.Exists(Link) && !ours) throw new IOException("启动文件夹已有其他程序的同名快捷方式，未修改。");
        if (enabled && !Owned(Link,false,true)) {
            if (!File.Exists(Environment.GetEnvironmentVariable("CODEX_AGY_CARD_NODE")) ||
                !File.Exists(Environment.GetEnvironmentVariable("CODEX_AGY_CARD_CODEX"))) throw new IOException("找不到 Node.js 或 Codex CLI。");
            Directory.CreateDirectory(Folder);
            string temp=Path.Combine(Folder,".relay-"+Guid.NewGuid().ToString("N")+".lnk");
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link=null;
            try {
                link=shell.CreateShortcut(temp);
                link.TargetPath=Application.ExecutablePath;
                link.WorkingDirectory=Application.StartupPath;
                link.Arguments=Args;
                link.Description=Owner;
                link.Save();
                if (!Owned(temp,false,true)) throw new IOException("登录项核对失败。");
                if (ours) File.Replace(temp,Link,null); else File.Move(temp,Link);
            } finally {
                if(link!=null) Marshal.FinalReleaseComObject(link);
                Marshal.FinalReleaseComObject(shell);
                if(File.Exists(temp)) File.Delete(temp);
            }
        }
        if (!enabled && ours) File.Delete(Link);
        if (legacy) File.Delete(Old);
    }
}

internal sealed class WindowSettings : Form {
    internal readonly CardOptions Options;
    internal bool ResetRequested;
    private RadioButton docked, window, follow, resident;
    private CheckBox pinned, remember;
    private Label note;
    private LinkLabel reset;
    private readonly Color muted=SystemInformation.HighContrast?SystemColors.WindowText:Color.FromArgb(88,106,130);
    private readonly Color blue=SystemInformation.HighContrast?SystemColors.Highlight:Color.FromArgb(9,105,218);
    private readonly Font bold;
    private Panel Section(string text,int y,int h) {
        var panel=new Panel {Left=20,Top=y,Width=368,Height=h};
        panel.Controls.Add(new Label {Text=text,Font=bold,Left=0,Top=0,AutoSize=true});
        Controls.Add(panel);
        return panel;
    }
    private static RadioButton Radio(Panel panel,string text,int x,bool check) {
        var r=new RadioButton {Text=text,Left=x,Top=30,AutoSize=true,Checked=check};
        panel.Controls.Add(r);
        return r;
    }
    private void RefreshOptions() {
        note.Text=resident.Checked ? "登录 Windows 时启动，关闭 Codex 后仍可检查更新。" : "关闭最后一个 Codex 窗口后退出。";
        pinned.Enabled=remember.Enabled=reset.Enabled=window.Checked;
    }
    internal WindowSettings(CardOptions original) {
        SuspendLayout();
        Options=original.Copy();
        Text="窗口设置";
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        ClientSize=new Size(408,354);
        FormBorderStyle=FormBorderStyle.FixedDialog;
        StartPosition=FormStartPosition.CenterScreen;
        ShowIcon=false; MaximizeBox=MinimizeBox=false;
        Font=new Font("Microsoft YaHei UI",9.5f);
        bold=new Font(Font,FontStyle.Bold);
        BackColor=SystemColors.Window; ForeColor=SystemInformation.HighContrast?SystemColors.WindowText:Color.FromArgb(40,55,77);
        var p=Section("显示方式",15,62);
        docked=Radio(p,"吸附在 Codex 内",0,!Options.detached);
        window=Radio(p,"独立窗口",185,Options.detached);
        var life=Section("运行方式",88,92);
        follow=Radio(life,"随 Codex 启停",0,!Options.resident);
        resident=Radio(life,"登录后常驻",185,Options.resident);
        note=new Label {Left=0,Top=56,Width=368,Height=35,ForeColor=muted,Font=new Font("Microsoft YaHei UI",9)};
        life.Controls.Add(note);
        var detail=Section("独立窗口",188,98);
        pinned=new CheckBox {Text="窗口置顶",Top=30,Left=0,AutoSize=true,Checked=Options.top};
        remember=new CheckBox {Text="记住窗口位置",Top=30,Left=185,AutoSize=true,Checked=Options.remember};
        reset=new LinkLabel {Text="恢复默认位置",Top=61,Left=0,AutoSize=true,LinkColor=blue};
        reset.LinkClicked+=delegate {ResetRequested=true; Options.Reset(); reset.Text="保存后恢复默认位置";};
        detail.Controls.AddRange(new Control[]{pinned,remember,reset});
        foreach(int y in new[]{77,178}) Controls.Add(new Panel{Left=20,Top=y,Height=1,Width=368,BackColor=SystemColors.ControlLight});
        var footer=new Panel {Height=54,Dock=DockStyle.Bottom,BackColor=SystemInformation.HighContrast?SystemColors.Control:Color.FromArgb(244,247,251)};
        var cancel=new Button {Text="取消",Left=220,Top=11,Width=80,Height=32,DialogResult=DialogResult.Cancel};
        var save=new Button {Text="保存",Left=308,Top=11,Width=80,Height=32,BackColor=blue,ForeColor=SystemColors.HighlightText,FlatStyle=FlatStyle.Flat};
        save.FlatAppearance.BorderSize=0;
        save.Click+=delegate {
            Options.resident=resident.Checked;
            Options.detached=window.Checked;
            Options.remember=remember.Checked;
            Options.top=pinned.Checked;
            DialogResult=DialogResult.OK;
        };
        footer.Controls.AddRange(new Control[]{cancel,save}); Controls.Add(footer);
        CancelButton=cancel; AcceptButton=save;
        window.CheckedChanged+=delegate {RefreshOptions();};
        resident.CheckedChanged+=delegate {RefreshOptions();};
        RefreshOptions();
        ResumeLayout(true);
        Shown+=delegate { (window.Checked ? window : docked).Focus(); };
    }
    protected override void Dispose(bool disposing) {
        if (disposing) bold.Dispose();
        base.Dispose(disposing);
    }
}

// Native menu items retain keyboard navigation, accessible names and system
// high contrast. Use the system icon font rather than bitmap menu labels.
internal sealed class TrayMenuRenderer : ToolStripProfessionalRenderer {
    private readonly Color ink=Color.FromArgb(37,51,74);
    private readonly Color action=Color.FromArgb(9,101,211);
    public TrayMenuRenderer() {RoundedEdges=false;}
    protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) {
        e.Graphics.Clear(Color.White);
    }
    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) {
        ControlPaint.DrawBorder(e.Graphics,new Rectangle(Point.Empty,e.ToolStrip.Size),Color.FromArgb(210,221,236),ButtonBorderStyle.Solid);
    }
    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
        if (!e.Item.Selected || !e.Item.Enabled) return;
        using(var shape=QuotaCard.Rounded(new RectangleF(4,1,e.Item.Width-8,e.Item.Height-2),5))
        using(var brush=new SolidBrush(Color.FromArgb(230,241,255))) e.Graphics.FillPath(brush,shape);
    }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        var item=e.Item;
        int h=item.Height;
        bool label=item is ToolStripLabel;
        Color color=item.Enabled?ink:SystemColors.GrayText;
        var flags=TextFormatFlags.VerticalCenter|TextFormatFlags.Left|TextFormatFlags.NoPadding|TextFormatFlags.SingleLine;
        if(!label) {
            string symbol=item.Text=="检查更新"?"\uE72C":item.Text=="窗口设置…"?"\uE713":
                item.Text=="退出组件"?"\uE7E8":item.Text=="恢复吸附"?"\uE8A4":"\uE8A7";
            using(var glyph=new Font("Segoe MDL2 Assets",h*.43f,GraphicsUnit.Pixel))
                TextRenderer.DrawText(e.Graphics,symbol,glyph,new Rectangle(h/3,0,h,h),item.Selected?action:color,flags);
        }
        int x=label?h/3:h+3;
        TextRenderer.DrawText(e.Graphics,item.Text,item.Font,new Rectangle(x,0,item.Width-x-5,h),color,flags);
    }
    protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e) {
        using(var pen=new Pen(Color.FromArgb(226,234,244)))e.Graphics.DrawLine(pen,8,e.Item.Height/2,e.Item.Width-8,e.Item.Height/2);
    }
}
