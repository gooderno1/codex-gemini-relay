using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

// Shared by the card (which never activates) and the two independent, focusable dialogs.
internal struct RelayPalette {
    private readonly bool dark;
    internal RelayPalette(bool darkMode) {dark=darkMode;}
    private bool high {get{return SystemInformation.HighContrast;}}
    internal Color Surface {get{return high?SystemColors.Window:dark?Color.FromArgb(38,49,66):Color.White;}}
    internal Color Ink {get{return high?SystemColors.WindowText:dark?Color.FromArgb(238,243,252):Color.FromArgb(21,34,53);}}
    internal Color Muted {get{return high?Ink:dark?Color.FromArgb(181,197,216):Color.FromArgb(91,108,130);}}
    internal Color Blue {get{return high?Ink:dark?Color.FromArgb(127,187,255):Color.FromArgb(10,98,213);}}
    internal Color Action {get{return high?SystemColors.Highlight:Color.FromArgb(10,98,213);}}
    internal Color Line {get{return high?Ink:dark?Color.FromArgb(73,91,115):Color.FromArgb(216,225,236);}}
    internal Color Edge {get{return high?Ink:dark?Color.FromArgb(99,119,146):Color.FromArgb(173,190,212);}}
    internal Color Hover {get{return high?SystemColors.Highlight:dark?Color.FromArgb(57,79,109):Color.FromArgb(224,237,255);}}
    internal Color Info {get{return high?Surface:dark?Color.FromArgb(44,68,101):Color.FromArgb(235,244,255);}}
    internal Color Good {get{return high?Ink:dark?Color.FromArgb(150,238,197):Color.FromArgb(12,117,70);}}
    internal Color GoodFill {get{return high?Surface:dark?Color.FromArgb(32,75,66):Color.FromArgb(232,248,239);}}
    internal Color Pending {get{return high?Ink:dark?Color.FromArgb(255,220,156):Color.FromArgb(147,79,0);}}
    internal Color PendingFill {get{return high?Surface:dark?Color.FromArgb(95,66,32):Color.FromArgb(255,245,223);}}
    internal Color Error {get{return high?Ink:dark?Color.FromArgb(255,188,174):Color.FromArgb(171,51,33);}}
    internal Color ErrorFill {get{return high?Surface:dark?Color.FromArgb(92,50,49):Color.FromArgb(255,239,236);}}
}

internal abstract class RelayDialog : Form {
    protected readonly bool dark;
    protected readonly RelayPalette palette;
    protected bool high {get{return SystemInformation.HighContrast;}}
    protected Color ink {get{return palette.Ink;}}
    protected Color muted {get{return palette.Muted;}}
    protected Color blue {get{return palette.Blue;}}
    protected Color action {get{return palette.Action;}}
    protected Color line {get{return palette.Line;}}
    protected Color track {get{return high?BackColor:dark?Color.FromArgb(28,39,56):Color.FromArgb(232,237,244);}}
    protected Color quiet {get{return high?SystemColors.GrayText:dark?Color.FromArgb(140,156,179):Color.FromArgb(125,140,161);}}
    protected Color paper {get{return high?BackColor:dark?Color.FromArgb(47,63,83):Color.White;}}
    protected float scale=1;
    protected int logicalHeight;
    protected readonly Command close;
    private readonly string caption;
    private readonly int minimumHeight;
    private bool initialized;

    protected RelayDialog(string title,int height,bool darkMode) {
        dark=darkMode;
        palette=new RelayPalette(dark);
        Text=caption=title;
        minimumHeight=height;
        AutoScaleMode=AutoScaleMode.None;
        FormBorderStyle=FormBorderStyle.None;
        StartPosition=FormStartPosition.CenterScreen;
        Icon=TrayHost.ProductIcon;
        MaximizeBox=MinimizeBox=false;
        BackColor=palette.Surface;
        ForeColor=ink;
        DoubleBuffered=true;
        close=Add<Command>(this,"关闭");
        close.TabIndex=99;
        close.Click+=delegate {Close();};
    }

    protected int Px(float value) {return (int)Math.Round(value*scale);}
    protected void Place(Control c,int x,int y,int w,int h) {c.SetBounds(Px(x),Px(y),Px(x+w)-Px(x),Px(y+h)-Px(y));}
    protected static void Box(Graphics g,Color fill,Color edge,float x,float y,float w,float h,float radius,float stroke=1) {
        using(var p=QuotaCard.Rounded(new RectangleF(x,y,w,h),radius)) {
            if(fill!=Color.Empty) using(var b=new SolidBrush(fill)) g.FillPath(b,p);
            if(edge!=Color.Empty) using(var pen=new Pen(edge,stroke)) g.DrawPath(pen,p);
        }
    }
    protected void Write(Graphics g,string text,float x,float y,float w,float h,float size,Color color,bool bold=false,bool center=false) {
        using(var font=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel))
        using(var brush=new SolidBrush(color))
        using(var format=new StringFormat {Alignment=center?StringAlignment.Center:StringAlignment.Near,
            LineAlignment=StringAlignment.Center,Trimming=StringTrimming.EllipsisCharacter,FormatFlags=StringFormatFlags.NoWrap})
            g.DrawString(text,font,brush,new RectangleF(x,y,w,h),format);
    }
    protected void Prepare(Graphics g) {
        g.ScaleTransform(scale,scale);
        g.SmoothingMode=SmoothingMode.AntiAlias;
        g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
    }
    protected T Add<T>(Control group,string text) where T:ButtonBase,new() {
        var c=new T {Text=text,AccessibleName=text,Cursor=Cursors.Hand,BackColor=group.BackColor};
        c.MouseEnter+=delegate {c.Invalidate();};
        c.MouseLeave+=delegate {c.Invalidate();};
        group.Controls.Add(c);
        return c;
    }
    protected sealed class Command:Button {
        internal bool Primary;
        public Command() { FlatStyle=FlatStyle.Flat; DoubleBuffered=true; }
        protected override void OnPaint(PaintEventArgs e) {((RelayDialog)FindForm()).DrawAction(this,e.Graphics);}
    }
    protected virtual void DrawAction(ButtonBase control,Graphics g) {
        g.Clear(control.BackColor);
        Prepare(g);
        float w=control.Width/scale,h=control.Height/scale;
        bool hover=control.Enabled && control.ClientRectangle.Contains(control.PointToClient(Cursor.Position));
        if(control==close) {
            if(hover) Box(g,palette.Hover,Color.Empty,1,1,w-2,h-2,6);
            using(var pen=new Pen(!control.Enabled?quiet:hover?(high?SystemColors.HighlightText:blue):muted,1.55f)) {
                pen.StartCap=pen.EndCap=LineCap.Round;
                g.DrawLine(pen,w/2-4,h/2-4,w/2+4,h/2+4);
                g.DrawLine(pen,w/2-4,h/2+4,w/2+4,h/2-4);
            }
        } else {
            bool primary=((Command)control).Primary && control.Enabled;
            Color fill=primary?(hover && !high?Color.FromArgb(7,82,183):action):hover?palette.Hover:paper;
            Color edge=primary?fill:hover?blue:palette.Edge;
            Color fg=!control.Enabled?quiet:primary||high&&hover?SystemColors.HighlightText:ink;
            Box(g,fill,edge,1,1,w-2,h-2,7);
            Write(g,control.Text,4,0,w-8,h,14,fg,primary,true);
        }
        DrawFocus(control,g);
    }
    protected void DrawFocus(ButtonBase c,Graphics g) {
        if(c.Focused && ShowFocusCues) {
            g.ResetTransform();
            ControlPaint.DrawFocusRectangle(g,Rectangle.Inflate(c.ClientRectangle,-4,-4),ink,c.BackColor);
        }
    }
    protected void InitializeDialog() {
        SizeFor((int)Desktop.GetDpiForWindow(Handle));
        initialized=true;
    }
    protected virtual int ExtraHeight() {return 0;}
    protected abstract void LayoutBody();
    protected void SizeFor(int dpi) {
        var area=Screen.FromHandle(Handle).WorkingArea;
        scale=Math.Min(Math.Max(96,dpi)/96f,Math.Min((area.Width-12)/444f,(area.Height-12)/(float)minimumHeight));
        scale=Math.Max(.65f,scale);
        SuspendLayout();
        try {
            int room=Math.Max(0,(int)((area.Height-12)/scale)-minimumHeight);
            logicalHeight=minimumHeight+Math.Min(room,ExtraHeight());
            var size=new Size(Px(444),Px(logicalHeight));
            if(ClientSize!=size) {
                ClientSize=size;
                using(var outline=QuotaCard.Rounded(new RectangleF(0,0,Width,Height),Px(12))) Region=new Region(outline);
                if(Visible && Bounds.IntersectsWith(area) && Bottom>area.Bottom) Top=Math.Max(area.Top,area.Bottom-Height);
            }
            Place(close,394,12,32,32);
            LayoutBody();
        } finally {ResumeLayout(true);}
        Invalidate(true);
    }
    protected override void OnLoad(EventArgs e) {
        base.OnLoad(e);
        if(StartPosition==FormStartPosition.CenterScreen) CenterToScreen();
    }
    protected override CreateParams CreateParams {
        get {var cp=base.CreateParams;cp.ClassStyle|=0x20000;return cp;} // CS_DROPSHADOW
    }
    protected override void WndProc(ref Message m) {
        base.WndProc(ref m);
        if(!initialized) return;
        if(m.Msg==0x84 && m.Result==(IntPtr)1) { // WM_NCHITTEST
            int xy=unchecked((int)m.LParam.ToInt64());
            var point=PointToClient(new Point((short)(xy&0xffff),(short)(xy>>16)));
            if(point.Y<Px(52) && !close.Bounds.Contains(point)) m.Result=(IntPtr)2;
        }
        if(m.Msg==0x02E0) SizeFor((int)(m.WParam.ToInt64()&65535));
    }
    protected override void OnPaint(PaintEventArgs e) {
        var g=e.Graphics;
        Prepare(g);
        Box(g,BackColor,palette.Edge,.5f,.5f,443,logicalHeight-1,12);
        Write(g,caption,16,10,355,35,20,ink,true);
        using(var pen=new Pen(line,1)) g.DrawLine(pen,1,logicalHeight-54,443,logicalHeight-54);
    }
}
