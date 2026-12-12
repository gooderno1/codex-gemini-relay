using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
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
            Environment.GetEnvironmentVariable("CODEX_AGY_CARD_CODEX")+"\" "+(Environment.GetEnvironmentVariable("CODEX_AGY_RELEASE")??"0.6.1");}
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

// These are native radio buttons, checkboxes and dialog buttons. Their
// keyboard groups and accessibility roles stay intact when owner-drawn.
internal sealed class WindowSettings : Form {
    internal readonly CardOptions Options;
    internal bool ResetRequested;
    internal Action Submit;
    private readonly Choice docked, window, follow, resident;
    private readonly Toggle pinned, remember;
    private readonly Command reset;
    private readonly Label note;
    private readonly ToolTip hints=new ToolTip();
    private readonly Panel display, lifetime;
    private readonly Command save, cancel, close;
    private float scale;
    private readonly bool dark=QuotaCard.DarkTheme();
    private bool high {get{return SystemInformation.HighContrast;}}
    private Color ink {get{return high?SystemColors.WindowText:dark?Color.FromArgb(238,243,252):Color.FromArgb(21,34,53);}}
    private Color muted {get{return high?ink:dark?Color.FromArgb(181,197,216):Color.FromArgb(91,108,130);}}
    private Color blue {get{return high?SystemColors.Highlight:dark?Color.FromArgb(127,187,255):Color.FromArgb(10,98,213);}}
    private Color action {get{return high?SystemColors.Highlight:Color.FromArgb(10,98,213);}}
    private Color line {get{return high?ink:dark?Color.FromArgb(73,91,115):Color.FromArgb(216,225,236);}}
    private Color track {get{return high?BackColor:dark?Color.FromArgb(28,39,56):Color.FromArgb(232,237,244);}}
    private Color quiet {get{return high?SystemColors.GrayText:dark?Color.FromArgb(140,156,179):Color.FromArgb(125,140,161);}}
    private Color paper {get{return high?BackColor:dark?Color.FromArgb(47,63,83):Color.White;}}
    private int Px(float value) {return (int)Math.Round(value*scale);}
    private void Place(Control c,int x,int y,int w,int h) {c.SetBounds(Px(x),Px(y),Px(x+w)-Px(x),Px(y+h)-Px(y));}
    private static void Box(Graphics g,Color fill,Color edge,float x,float y,float w,float h,float radius,float stroke=1) {
        using(var p=QuotaCard.Rounded(new RectangleF(x,y,w,h),radius)) {
            if(fill!=Color.Empty) using(var b=new SolidBrush(fill)) g.FillPath(b,p);
            if(edge!=Color.Empty) using(var pen=new Pen(edge,stroke)) g.DrawPath(pen,p);
        }
    }
    private void Write(Graphics g,string text,float x,float y,float w,float h,float size,Color color,bool bold=false,bool center=false) {
        using(var font=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel))
        using(var brush=new SolidBrush(color))
        using(var format=new StringFormat {Alignment=center?StringAlignment.Center:StringAlignment.Near,
            LineAlignment=StringAlignment.Center,Trimming=StringTrimming.EllipsisCharacter,FormatFlags=StringFormatFlags.NoWrap})
            g.DrawString(text,font,brush,new RectangleF(x,y,w,h),format);
    }
    private void Prepare(Graphics g) {
        g.ScaleTransform(scale,scale);
        g.SmoothingMode=SmoothingMode.AntiAlias;
        g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
    }
    private void Preview(Graphics g,float mid,bool separate,bool selected) {
        float x=mid-(separate?72:63);
        Color edge=high?ink:dark?muted:Color.FromArgb(161,177,198);
        Color soft=high?BackColor:dark?Color.FromArgb(52,72,98):Color.FromArgb(223,232,244);
        Color shade=high?ink:dark?Color.FromArgb(132,156,184):Color.FromArgb(185,198,215);
        Color accent=selected?blue:(high?ink:Color.FromArgb(119,162,226));
        Color pale=high?BackColor:dark?Color.FromArgb(40,72,116):Color.FromArgb(212,230,255);
        Box(g,paper,edge,x,17,126,68,4,1.35f);
        Box(g,soft,Color.Empty,x+1,18,124,10,3);
        Box(g,soft,Color.Empty,x+1,26,25,58,2);
        for(int i=0;i<3;i++) Box(g,edge,Color.Empty,x+5+i*7,21,3,3,1.5f);
        for(int i=0;i<4;i++) {
            Box(g,shade,Color.Empty,x+6,38+i*10,13,2.6f,1.3f);
            Box(g,shade,Color.Empty,x+32,38+i*10,i==3?33:55,2.6f,1.3f);
        }
        float cardX=x+(separate?94:96),cardY=separate?36:33;
        Box(g,pale,separate?accent:Color.Empty,cardX,cardY,separate?52:26,45,4,1.45f);
        if(separate) {
            Box(g,accent,Color.Empty,cardX+1,cardY+1,50,9,3);
            for(int i=0;i<3;i++) Box(g,paper,Color.Empty,cardX+5+i*7,cardY+4,3,3,1.5f);
        }
        for(int i=0;i<3;i++) Box(g,accent,Color.Empty,cardX+5,cardY+(separate?15:8)+i*10,separate?36-i*5:16,3,1.5f);
    }
    private void DrawSymbol(Graphics g,ButtonBase control,Color color,float y) {
        using(var p=new Pen(color,1.35f)) {
            p.StartCap=LineCap.Round;p.EndCap=LineCap.Round;p.LineJoin=LineJoin.Round;
            if(control==pinned) {
                var state=g.Save();
                g.TranslateTransform(11,y);
                g.RotateTransform(40);
                g.DrawPolygon(p,new[]{new PointF(-5,-7),new PointF(5,-7),new PointF(4,-5),new PointF(4,-1),
                    new PointF(6,2),new PointF(-6,2),new PointF(-4,-1),new PointF(-4,-5)});
                g.DrawLine(p,0,2,0,9);
                g.Restore(state);
            } else if(control==remember) {
                using(var pt=new GraphicsPath()) {
                    pt.AddArc(5,y-8,12,12,180,180);
                    pt.AddBezier(17,y-2,17,y+1,14,y+5,11,y+8);
                    pt.AddBezier(11,y+8,8,y+5,5,y+1,5,y-2);
                    g.DrawPath(p,pt);
                }
                g.DrawEllipse(p,9,y-4,4,4);
            } else {
                g.DrawLines(p,new[]{new PointF(7,y-7),new PointF(4,y-4),new PointF(7,y-1)});
                g.DrawLine(p,4,y-4,12,y-4);
                g.DrawArc(p,7,y-4,10,10,-90,180);
                g.DrawLine(p,12,y+6,6,y+6);
            }
        }
    }
    private void DrawAction(ButtonBase control,Graphics g) {
        g.Clear(control.BackColor);
        Prepare(g);
        float w=control.Width/scale,h=control.Height/scale;
        bool hover=control.Enabled && control.ClientRectangle.Contains(control.PointToClient(Cursor.Position));
        var radio=control as Choice;
        var check=control as Toggle;
        bool selected=radio!=null && radio.Checked;
        bool segment=control==follow || control==resident;
        if(radio!=null && !segment) {
            Color fill=selected?(high?BackColor:dark?Color.FromArgb(33,57,87):Color.FromArgb(235,244,255)):paper;
            Box(g,fill,selected||hover?blue:quiet,1,1,w-2,h-2,9,selected?1.7f:0.9f);
            Preview(g,w/2,control==window,selected);
            Write(g,control.Text,0,h-34,w,28,14,selected&&!high?blue:ink,selected,true);
            if(selected) {
                Box(g,action,Color.Empty,w-26,8,18,18,9);
                using(var pen=new Pen(SystemColors.HighlightText,1.9f)) g.DrawLines(pen,new[]{
                    new PointF(w-22,17),new PointF(w-18,21),new PointF(w-12,14)});
            }
        } else if(radio!=null) {
            if(selected||hover) Box(g,selected?paper:BackColor,selected?line:Color.Empty,1,1,w-2,h-2,6);
            Write(g,control.Text,0,0,w,h,13,selected&&!high?blue:ink,selected,true);
        } else if(check!=null) {
            DrawSymbol(g,control,control.Enabled?muted:quiet,h/2);
            Write(g,control.Text,32,0,w-84,h,14,control.Enabled?ink:quiet);
            Color on=control.Enabled?action:quiet;
            Color off=high?SystemColors.GrayText:dark?muted:Color.FromArgb(173,185,202);
            Box(g,check.Checked?on:off,Color.Empty,w-41,h/2-10,40,20,10);
            Box(g,SystemColors.HighlightText,Color.Empty,w-(check.Checked?19:39),h/2-8,16,16,8);
        } else if(control==reset) {
            Color fg=control.Enabled?(high?ink:blue):quiet;
            DrawSymbol(g,control,fg,h/2);
            Write(g,control.Text,21,0,w-21,h,12,fg,false,true);
        } else if(control==close) {
            if(hover) Box(g,track,Color.Empty,1,1,w-2,h-2,6);
            using(var pen=new Pen(muted,1.6f)) {
                g.DrawLine(pen,w/2-4,h/2-4,w/2+4,h/2+4);
                g.DrawLine(pen,w/2-4,h/2+4,w/2+4,h/2-4);
            }
        } else {
            bool primary=control==save;
            Box(g,primary?action:paper,primary?action:hover?blue:quiet,1,1,w-2,h-2,7);
            Write(g,control.Text,0,0,w,h,14,primary?SystemColors.HighlightText:ink,primary,true);
        }
        if(control.Focused && ShowFocusCues) {
            g.ResetTransform();
            ControlPaint.DrawFocusRectangle(g,Rectangle.Inflate(control.ClientRectangle,-4,-4),ink,control.BackColor);
        }
    }
    private sealed class Choice:RadioButton {
        public Choice() {FlatStyle=FlatStyle.Flat;DoubleBuffered=true;}
        protected override void OnPaint(PaintEventArgs e) {((WindowSettings)FindForm()).DrawAction(this,e.Graphics);}
    }
    private sealed class Toggle:CheckBox {
        public Toggle() {FlatStyle=FlatStyle.Flat;DoubleBuffered=true;}
        protected override void OnPaint(PaintEventArgs e) {((WindowSettings)FindForm()).DrawAction(this,e.Graphics);}
    }
    private sealed class Command:Button {
        public Command() {FlatStyle=FlatStyle.Flat;DoubleBuffered=true;}
        protected override void OnPaint(PaintEventArgs e) {((WindowSettings)FindForm()).DrawAction(this,e.Graphics);}
    }
    private T Add<T>(Control group,string text) where T:ButtonBase,new() {
        var c=new T {Text=text,AccessibleName=text,Cursor=Cursors.Hand,BackColor=group.BackColor};
        c.MouseEnter+=delegate {c.Invalidate();};
        c.MouseLeave+=delegate {c.Invalidate();};
        group.Controls.Add(c);
        return c;
    }
    private Panel Group(string name) {
        var panel=new Panel {AccessibleName=name,TabStop=false};
        Controls.Add(panel);
        return panel;
    }
    private void RefreshOptions() {
        note.ForeColor=muted;
        note.Text=resident.Checked?"登录 Windows 后启动，关闭 Codex 后仍可检查更新。":"关闭最后一个 Codex 窗口后退出。";
        pinned.Enabled=remember.Enabled=reset.Enabled=window.Checked;
        Invalidate(true);
    }
    internal void ShowError(string error) {
        note.ForeColor=high?ink:dark?Color.LightSalmon:Color.Firebrick;
        note.Text=error;
        hints.SetToolTip(note,error);
    }
    private void SizeFor(int dpi) {
        var area=Screen.FromHandle(Handle).WorkingArea;
        scale=Math.Min(dpi/96f,Math.Min((area.Width-12)/444f,(area.Height-12)/488f));
        scale=Math.Max(.65f,scale);
        SuspendLayout();
        ClientSize=new Size(Px(444),Px(488));
        Place(close,394,12,32,32);
        Place(display,18,86,408,128);
        Place(docked,0,0,199,128);
        Place(window,208,0,200,128);
        Place(lifetime,21,261,402,31);
        Place(follow,0,0,201,31);
        Place(resident,201,0,201,31);
        Place(note,18,295,408,23);
        var old=note.Font;
        note.Font=new Font("Microsoft YaHei UI",11.5f*scale,GraphicsUnit.Pixel);
        if(old!=Font) old.Dispose();
        Place(reset,313,324,113,29);
        Place(pinned,18,354,408,37);
        Place(remember,18,392,408,37);
        Place(cancel,254,445,80,32);
        Place(save,344,445,82,32);
        using(var outline=QuotaCard.Rounded(new RectangleF(0,0,Width,Height),Px(12))) Region=new Region(outline);
        ResumeLayout(true);
        Invalidate(true);
    }
    protected override CreateParams CreateParams {
        get {var cp=base.CreateParams;cp.ClassStyle|=0x20000;return cp;} // CS_DROPSHADOW
    }
    protected override void WndProc(ref Message m) {
        base.WndProc(ref m);
        if(m.Msg==0x84 && m.Result==(IntPtr)1 && PointToClient(Cursor.Position).Y<Px(52)) m.Result=(IntPtr)2;
        if(m.Msg==0x02E0 && note!=null) SizeFor((int)(m.WParam.ToInt64()&65535));
    }
    protected override void OnPaint(PaintEventArgs e) {
        var g=e.Graphics;
        Prepare(g);
        Box(g,BackColor,high?ink:quiet,.5f,.5f,443,487,12);
        Write(g,Text,16,10,355,35,20,ink,true);
        Write(g,"显示方式",17,51,300,30,15,ink,true);
        Write(g,"运行方式",17,224,300,30,15,ink,true);
        Box(g,track,high?line:Color.Empty,18,258,408,37,8);
        Write(g,"独立窗口选项",17,324,135,29,15,ink,true);
        if(!window.Checked) Write(g,"切换为独立窗口后可用",143,324,170,29,11,muted);
        using(var pen=new Pen(line,1)) {
            g.DrawLine(pen,18,391,426,391);
            g.DrawLine(pen,1,434,443,434);
        }
    }
    internal WindowSettings(CardOptions original) {
        Options=original.Copy();
        Text="窗口设置";
        AutoScaleMode=AutoScaleMode.None;
        FormBorderStyle=FormBorderStyle.None;
        StartPosition=FormStartPosition.CenterScreen;
        ShowIcon=false; MaximizeBox=MinimizeBox=false;
        BackColor=high?SystemColors.Window:dark?Color.FromArgb(38,49,66):Color.White;
        ForeColor=ink;
        DoubleBuffered=true;
        display=Group("显示方式");
        docked=Add<Choice>(display,"吸附在 Codex 内");
        window=Add<Choice>(display,"独立窗口");
        lifetime=Group("运行方式");
        lifetime.BackColor=track;
        follow=Add<Choice>(lifetime,"随 Codex 启停");
        resident=Add<Choice>(lifetime,"登录后常驻");
        note=new Label {AutoEllipsis=true,TextAlign=ContentAlignment.MiddleLeft};
        Controls.Add(note);
        pinned=Add<Toggle>(this,"窗口置顶");
        remember=Add<Toggle>(this,"记住窗口位置");
        reset=Add<Command>(this,"恢复默认位置");
        reset.Click+=delegate {
            ResetRequested=true;
            Options.Reset();
            reset.Text=reset.AccessibleName="保存后恢复";
        };
        cancel=Add<Command>(this,"取消");
        cancel.DialogResult=DialogResult.Cancel;
        cancel.Click+=delegate {Close();};
        save=Add<Command>(this,"保存");
        save.Click+=delegate {
            Options.resident=resident.Checked;
            Options.detached=window.Checked;
            Options.remember=remember.Checked;
            Options.top=pinned.Checked;
            if(Submit!=null) Submit();
            else DialogResult=DialogResult.OK;
        };
        close=Add<Command>(this,"关闭");
        close.Click+=delegate {Close();};
        CancelButton=cancel;AcceptButton=save;
        (Options.detached?window:docked).Checked=true;
        (Options.resident?resident:follow).Checked=true;
        pinned.Checked=Options.top;
        remember.Checked=Options.remember;
        window.CheckedChanged+=delegate {RefreshOptions();};
        resident.CheckedChanged+=delegate {RefreshOptions();};
        RefreshOptions();
        SizeFor((int)Desktop.GetDpiForWindow(Handle));
        Shown+=delegate { (window.Checked ? window : docked).Focus(); };
    }
    protected override void Dispose(bool disposing) {
        if(disposing && !IsDisposed) {
            hints.Dispose();
            if(note!=null && note.Font!=Font) note.Font.Dispose();
        }
        base.Dispose(disposing);
    }
}

// Use the actual menu items for focus, keyboard selection and accessibility.
internal sealed class DisplayMenuRenderer : ToolStripProfessionalRenderer {
    private readonly bool dark;
    private Color surface {get{return dark?Color.FromArgb(40,51,68):Color.White;}}
    private Color accent {get{return dark?Color.FromArgb(159,203,255):Color.FromArgb(12,100,212);}}
    internal DisplayMenuRenderer(bool darkMode){dark=darkMode;RoundedEdges=false;}
    protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) {e.Graphics.Clear(surface);}
    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) {
        ControlPaint.DrawBorder(e.Graphics,new Rectangle(Point.Empty,e.ToolStrip.Size),dark?Color.FromArgb(90,108,134):
            Color.FromArgb(209,220,234),ButtonBorderStyle.Solid);
    }
    protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e) {}
    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
        if(!e.Item.Selected && !((ToolStripMenuItem)e.Item).Checked) return;
        using(var rect=QuotaCard.Rounded(new RectangleF(4,1,Math.Min(e.ToolStrip.Width,e.Item.Width)-8,e.Item.Height-2),6))
        using(var b=new SolidBrush(dark?Color.FromArgb(54,80,108):e.Item.Selected?Color.FromArgb(223,237,255):Color.FromArgb(237,245,255)))
            e.Graphics.FillPath(b,rect);
    }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        int h=e.Item.Height,w=Math.Min(e.ToolStrip.Width,e.Item.Width);
        var item=(ToolStripMenuItem)e.Item;
        var fg=item.Checked ? accent : dark?Color.White:Color.FromArgb(38,54,77);
        var flags=TextFormatFlags.NoPadding|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter;
        TextRenderer.DrawText(e.Graphics,item.Text,item.Font,new Rectangle(h,0,w-h-h*2/3,h),fg,flags);
        var g=e.Graphics;
        g.SmoothingMode=SmoothingMode.AntiAlias;
        float u=h/32f;
        using(var p=new Pen(fg,1.3f*u)) {
            if(item==item.Owner.Items[0]) {
                g.DrawRectangle(p,11*u,10*u,14*u,12*u);
                g.DrawLine(p,20*u,10*u,20*u,22*u);
            } else {
                g.DrawRectangle(p,10*u,14*u,10*u,9*u);
                g.DrawLines(p,new[]{new PointF(15*u,14*u),new PointF(15*u,9*u),new PointF(25*u,9*u),new PointF(25*u,18*u),new PointF(20*u,18*u)});
            }
            if(item.Checked) {
                p.Width=2*u;
                g.DrawLines(p,new[]{new PointF(w-21*u,16*u),new PointF(w-17*u,20*u),new PointF(w-10*u,12*u)});
            }
        }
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
