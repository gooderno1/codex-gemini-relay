using System;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;
using System.Runtime.InteropServices;

// One native card, two mutually exclusive presentation modes. The detached
// form has a taskbar identity but no second title bar or global host owner.
internal sealed partial class QuotaCard {
    private readonly CardHelpButton closeButton;
    private CardOptions options = new CardOptions();
    private bool detached, tucked, preview, sizing, arranging;
    private int logicalWidth=302, scroll, scrollLimit, dockAttempt;
    private DateTime dockUntil, saveLocation;
    private Point edgeStart;
    private Rectangle edgeBounds;
    private bool leftEdge;

    private void Configure(Snapshot msg) {
        if (msg.ping) {Emit(new { kind="pong" });return;}
        if (msg.probeDock) {
            dockAttempt=msg.attempt;
            dockUntil=DateTime.UtcNow.AddSeconds(3);
            if(!Visible) {tucked=false; Show();}
            CheckDock();
            return;
        }
        bool was=detached;
        bool wasTop=options.top;
        options=msg.settings;
        preview=msg.preview;
        bool next=preview || options.detached;
        if (next!=was) {
            Follow(IntPtr.Zero,Rectangle.Empty);
            detached=next;
            if (next) PausePanelMonitor();
            TopMost=false;
            Text=next?"Codex Gemini Relay":"Codex · 订阅额度";
            if(next) Icon=TrayHost.ProductIcon;
            AccessibleName=next?"Codex Gemini Relay · 订阅额度":"订阅额度";
            ShowInTaskbar=next;
            RecreateHandle();
            scroll=0;compact=false;shortHelp=false;
            ResetIdentity(IntPtr.Zero);
        }
        if (next) {
            if (msg.open || !was) tucked=false;
            if (!was || msg.reset) RestoreBoundsFromSettings();
            TopMost=options.top;
            if(!tucked && WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
        }
        dark=DarkTheme();
        TickWindow();
        if(next && msg.open && Visible) {
            BringToFront();
            if(Desktop.ForegroundHost()==IntPtr.Zero) Activate();
        }
        if(wasTop!=options.top || next!=was) Invalidate();
    }
    private void RestoreBoundsFromSettings() {
        var surface=Screen.AllScreens.FirstOrDefault(s=>options.placed && s.DeviceName==options.screen);
        var area=(surface??Screen.FromPoint(Cursor.Position)).WorkingArea;
        logicalWidth=options.placed?Math.Max(260,options.width):302;
        Location=surface==null ? new Point(Math.Max(area.Left,area.Right-340),area.Top+24) :
            new Point(Math.Max(area.Left,Math.Min(area.Right-100,area.Left+options.x)),
                      Math.Max(area.Top,Math.Min(area.Bottom-40,area.Top+options.y)));
        if(surface==null) {
            int width=ToPixels(logicalWidth,Math.Max(96,(int)Desktop.GetDpiForWindow(Handle))/96f);
            Left=Math.Max(area.Left,area.Right-width-20);
        } else if(options.dpi>0) {
            double ratio=(double)Desktop.GetDpiForWindow(Handle)/options.dpi;
            Location=new Point(area.Left+(int)Math.Round(options.x*ratio),area.Top+(int)Math.Round(options.y*ratio));
        }
    }
    private void HideDetached() {
        if(!detached) return;
        SavePosition();
        tucked=true;
        Follow(IntPtr.Zero,Rectangle.Empty);
        Emit(new {kind="hidden"});
        if(preview) Configure(new Snapshot {settings=options});
        else TickWindow();
    }
    private void PausePanelMonitor() {
        if (panelMonitor==null) return;
        string anchor; ChatSurface view;
        panelMonitor.Read(IntPtr.Zero,Rectangle.Empty,96,out anchor,out view);
    }
    private void CheckDock() {
        if (dockAttempt==0) return;
        bool ok=false;
        var host=Desktop.ForegroundHost();
        if(host!=IntPtr.Zero) {
            var area=Desktop.ClientArea(host);
            string anchor; ChatSurface view;
            int dpi=(int)Desktop.GetDpiForWindow(host);
            if(dpi==0)dpi=96;
            var panel=panelMonitor.Read(host,area,dpi,out anchor,out view);
            bool small;
            ok=view==ChatSurface.Conversation && anchor!="pending" &&
                !Place(area,dpi,Groups.Length,Groups.Sum(g=>g.rows.Length),out small,panel,false,false,cardMode.available).IsEmpty;
        }
        if(ok || DateTime.UtcNow>=dockUntil) {
            Emit(new {kind="dock",attempt=dockAttempt,ok=ok});
            dockAttempt=0;
            PausePanelMonitor();
        }
    }
    private void SavePosition() {
        saveLocation=DateTime.MinValue;
        if (!options.remember || !Visible || WindowState!=FormWindowState.Normal) return;
        var target=Screen.FromRectangle(Bounds);
        Emit(new {kind="position",x=Left-target.WorkingArea.X,y=Top-target.WorkingArea.Y,
            width=logicalWidth,dpi=(int)Math.Round(scale*96),screen=target.DeviceName});
    }
    private void ScrollBody(Graphics g,float w,float y) {
        if(scrollLimit<=0) return;
        g.SetClip(new RectangleF(0,y,w,Height/scale-y-3));
        g.TranslateTransform(0,-scroll);
    }
    protected override void OnMouseWheel(MouseEventArgs e) {
        if(detached && scrollLimit>0) {
            scroll=Math.Max(0,Math.Min(scrollLimit,scroll-Math.Sign(e.Delta)*42));
            Invalidate();
        }
        base.OnMouseWheel(e);
    }
    private void TickDetached() {
        if(arranging) return;
        arranging=true;
        try {
            CheckDock();
            var now=DateTime.UtcNow;
            if(tucked || WindowState==FormWindowState.Minimized) {
                if(modeHost!=IntPtr.Zero) ResetIdentity(IntPtr.Zero);
                timer.Interval=500;
                Report(new {kind="window",mode="hidden",detached=true,reason=tucked?"tray":"minimized"});
                return;
            }
            timer.Interval=retryIndex>0 && retryIndex<4?65:150;
            IntPtr host=Desktop.ForegroundHost();
            if(modeHost!=host) { ResetIdentity(host); Invalidate(); }
            if(host==IntPtr.Zero) cardMode.locating=false;
            if(host==IntPtr.Zero && String.IsNullOrEmpty(cardMode.label))
                cardMode.label="打开 Codex 聊天后检查";
            if(!showHelp) ProbeMode(null);
            compact=false;
            var area=Screen.FromHandle(Handle).WorkingArea;
            int dpi=(int)Desktop.GetDpiForWindow(Handle);
            scale=dpi==0?1:dpi/96f;
            int w=Math.Min(area.Width,ToPixels(Math.Max(260,logicalWidth),scale));
            int rows=Groups.Sum(g=>g.rows.Length);
            int full=showHelp ? MeasureHelpHeight((int)(w/scale))+21*(cardMode.checks==null?0:cardMode.checks.Length)
                : 126+24*Groups.Length+21*rows+BodyOffset(cardMode.available);
            int height=Math.Min(area.Height,ToPixels(full,scale));
            scrollLimit=Math.Max(0,full-(int)(height/scale));
            scroll=Math.Min(scroll,scrollLimit);
            int x=Math.Max(area.Left,Math.Min(Left,area.Right-w));
            int y=Math.Max(area.Top,Math.Min(Top,area.Bottom-height));
            var target=new Rectangle(x,y,w,height);
            if (Bounds!=target) { Bounds=target;Invalidate(); }
            if(!Visible) Show();
            LayoutButtons(Bounds);
            if(Desktop.IsTopmost(Handle)!=options.top) Desktop.SetPinned(Handle,options.top);
            if(saveLocation!=DateTime.MinValue && now>=saveLocation) SavePosition();
            if(TakeRefreshIfDue(now,null)) {dark=DarkTheme();Invalidate();Emit(new {kind="refresh"});}
            Report(new {kind="window",mode="visible",layout="full",detached=true,preview=preview,
                systemTopmost=Desktop.IsTopmost(Handle),clickThrough=false,bounds=Box(Bounds),dpi=dpi,
                nativeVisible=Desktop.IsWindowVisible(Handle),helpOpen=showHelp,settingsVisible=settingsButton.Visible,displayVisible=displayButton.Visible,newChat=cardMode.newChat,modeAvailable=cardMode.available,
                modeActive=cardMode.active,modeReadOnly=cardMode.readOnly,hookState=cardMode.hookState,
                fullExecution=cardMode.fullExecution,paintedAt=paintedAt});
        } finally {arranging=false;}
    }
    protected override void OnFormClosing(FormClosingEventArgs e) {
        if(detached && e.CloseReason==CloseReason.UserClosing) {e.Cancel=true;HideDetached();return;}
        base.OnFormClosing(e);
    }
    private bool DetachedMessage(ref Message m) {
        if(m.Msg==0x84) {
            var p=PointToClient(Cursor.Position);
            if(p.X>=ToPixels(6,scale) && p.X<Width-ToPixels(showHelp?62:193,scale) &&
               p.Y>=ToPixels(4,scale) && p.Y<ToPixels(30,scale)) {
                m.Result=new IntPtr(2);return true; // HTCAPTION, only over the title
            }
            m.Result=new IntPtr(1);return true;
        }
        if(m.Msg==0x232) { saveLocation=DateTime.UtcNow; }
        if(m.Msg==0x03 && Visible && !arranging && WindowState==FormWindowState.Normal && closeButton!=null) {
            saveLocation=DateTime.UtcNow.AddMilliseconds(250);
            LayoutButtons(Bounds);
        }
        if (m.Msg==0x201 || m.Msg==0x200) {
            var p=PointToClient(Cursor.Position);
            bool edge=p.X<ToPixels(4,scale) || p.X>=Width-ToPixels(4,scale);
            if(!sizing) Cursor=edge?Cursors.SizeWE:Cursors.Default;
            if(edge && m.Msg==0x201) {
                leftEdge=p.X<Width/2;edgeStart=Cursor.Position;edgeBounds=Bounds;
                sizing=true;Capture=true;return true;
            }
            if(sizing) {
                int dx=Cursor.Position.X-edgeStart.X;
                logicalWidth=Math.Max(260,Math.Min((int)(Screen.FromControl(this).WorkingArea.Width/scale),
                    (int)Math.Round((edgeBounds.Width+(leftEdge?-dx:dx))/scale)));
                if(leftEdge) Left=edgeBounds.Right-ToPixels(logicalWidth,scale);
                TickDetached();return true;
            }
        }
        if(sizing && (m.Msg==0x202 || m.Msg==0x215)) {
            sizing=false;Capture=false;SavePosition();return true;
        }
        return false;
    }
}
