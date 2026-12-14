using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using UIA=System.Windows.Automation;
// Drive only this test's own forms, using an isolated Startup and home directory.
internal static partial class TrayFixture {
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int k);
    const BindingFlags Private=BindingFlags.NonPublic|BindingFlags.Instance;
    static T Field<T>(object obj,string name) {return (T)obj.GetType().GetField(name,Private).GetValue(obj);}
    static void Set(object obj,string name,object val) {obj.GetType().GetField(name,Private).SetValue(obj,val);}
    static void Invoke(object obj,string name,params object[] values) {obj.GetType().GetMethod(name,Private).Invoke(obj,values);}
    static void Check(bool test,string label) {if(!test)throw new Exception(label); steps.Add(label);}
    static readonly System.Collections.Generic.List<string> steps=new System.Collections.Generic.List<string>();
    static void Wait(Func<bool> ok,string label,int ms=6500) {
        var clock=Stopwatch.StartNew();
        while(!ok() && clock.ElapsedMilliseconds<ms) {Application.DoEvents(); Thread.Sleep(12);}
        Check(ok(),label);
    }
    static string output;
    static void Capture(Control c,string id) {
        Application.DoEvents();
        using(var img=new Bitmap(c.Width,c.Height)){
            c.DrawToBitmap(img,new Rectangle(Point.Empty,c.Size));
            var card=c as QuotaCard;
            if(card!=null) {
                foreach(var f in card.OwnedForms.OfType<CardHelpButton>().Where(f=>f.Visible))
                    f.Button.DrawToBitmap(img,new Rectangle(f.Left-c.Left,f.Top-c.Top,f.Width,f.Height));
                img.MakeTransparent(Color.Magenta);
            }
            img.Save(Path.Combine(output,id+".png"),System.Drawing.Imaging.ImageFormat.Png);
        }
    }
    [DllImport("user32.dll")] static extern void mouse_event(uint f,uint x,uint y,uint data,UIntPtr extra);
    static void Click(Control b,int y=-1) {
        var p=b.PointToScreen(new Point(b.Width/2,y<0?b.Height/2:y));
        if (Desktop.WindowFromPoint(p)!=b.Handle) throw new Exception("test button not visible: "+b.AccessibleName);
        Cursor.Position=p;
        if (Cursor.Position!=p || Desktop.WindowFromPoint(p)!=b.Handle) throw new Exception("button moved");
        mouse_event(2,0,0,0,UIntPtr.Zero);
        try {Application.DoEvents();} finally {mouse_event(4,0,0,0,UIntPtr.Zero);}
        Application.DoEvents();
    }
    static void DragTitle(QuotaCard card) {
        var origin=card.Location;
        var p=card.PointToScreen(new Point(45,16));
        if(Desktop.WindowFromPoint(p)!=card.Handle)throw new Exception("title is covered");
        Cursor.Position=p;
        if(Cursor.Position!=p || Desktop.WindowFromPoint(p)!=card.Handle)throw new Exception("title moved");
        int distance=card.Width-66;
        var motion=new Thread(delegate() {
            try {
                Thread.Sleep(80);
                for(int n=1;n<=10;n++) {
                    Cursor.Position=new Point(p.X+distance*n/10,p.Y+24*n/10);
                    Thread.Sleep(12);
                }
            } finally {mouse_event(4,0,0,0,UIntPtr.Zero);}
        });
        motion.IsBackground=true;
        mouse_event(2,0,0,0,UIntPtr.Zero);
        motion.Start();
        while(motion.IsAlive) {Application.DoEvents(); Thread.Sleep(10);}
        Application.DoEvents();
        Check(card.Visible && card.Left>origin.X+distance/2 && !Field<bool>(card,"showHelp"),"drag title across command positions");
    }
    static Snapshot Sample() {
        var labels=new[]{"Gemini · 7 天","Gemini · 5 小时","Claude / GPT · 7 天","Claude / GPT · 5 小时","7 天"};
        var rows=labels.Select((l,i)=>new Bucket{label=l,value=new[]{68,95,82,100,75}[i],reset=i==3?null:DateTimeOffset.Now.AddDays(4).ToString("o")}).ToArray();
        return new Snapshot {@checked=DateTime.Now.ToString("o"),groups=new[]{
            new Group{name="agy",rows=rows.Take(4).ToArray()},new Group{name="Codex",manualResetsRemaining=1,rows=rows.Skip(4).ToArray()}
        }};
    }
    static void Card() {
        int updates=0,changes=0;
        string command=null;
        using(var card=new QuotaCard(false,false,x=>changes++,()=>updates++,action=>command=action)) {
            var opts=new CardOptions {detached=true,top=true,placed=true,screen=Screen.PrimaryScreen.DeviceName,x=32,y=53};
            Set(card,"data",Sample());
            Invoke(card,"Configure",new Snapshot{settings=opts,open=true});
            Desktop.ShowWindow(card.Handle,4);
            Application.DoEvents();
            Set(card,"cardMode",new CardMode{available=false,label="请确认已打开目标聊天"});
            Invoke(card,"TickDetached");
            Capture(card,"W2");
            Set(card,"cardMode",new CardMode{newChat=true});
            Invoke(card,"TickDetached");
            Capture(card,"W3");
            Check(!Field<CardHelpButton>(card,"modeButton").Visible &&
                Field<CardHelpButton>(card,"hookButton").Button.StatusAction=="","draft without a project needs no retry");
            Set(card,"cardMode",new CardMode{newChat=true,available=true,token="draft",hookState="ready"});
            Invoke(card,"TickDetached");
            Capture(card,"W4");
            Check(Field<CardHelpButton>(card,"fullExecutionButton").Visible && Field<CardHelpButton>(card,"modeButton").Button.Enabled &&
                Field<CardHelpButton>(card,"modeButton").Button.Text.Contains("首条") &&
                Field<CardHelpButton>(card,"hookButton").Button.StatusAction=="3/3","confirmed draft shows both switches before the first message");
            Click(Field<CardHelpButton>(card,"modeButton").Button);
            Check(changes==1,"real pointer selects reception on a blank draft");
            changes=0;
            Click(Field<CardHelpButton>(card,"settingsButton").Button);
            Check(command=="settings","real pointer to settings before chat confirmation");
            Set(card,"cardMode",new CardMode{available=true,hookState="ready",token="fixture"});
            Invoke(card,"TickDetached");
            Capture(card,"W1");
            Check(card.ShowInTaskbar && card.FormBorderStyle==FormBorderStyle.None && card.Text=="Codex Gemini Relay","borderless taskbar window");
            Check(Desktop.IsTopmost(card.Handle),"independent window stays on top");
            var body=card.PointToScreen(new Point(card.Width/2,card.Height-24));
            IntPtr hit=Desktop.WindowFromPoint(body);
            if(hit!=card.Handle) throw new Exception("detached body missed "+body+" bounds "+card.Bounds+" actual "+hit+" expected "+card.Handle+" visible "+Desktop.IsWindowVisible(card.Handle)+" active "+Desktop.GetForegroundWindow()+" top "+Desktop.IsTopmost(card.Handle)+" wanted="+card.TopMost+" style="+GetWindowLong(card.Handle,-20).ToString("x")+" hitEx="+GetWindowLong(hit,-20).ToString("x"));
            Check(true,"detached body receives input");
            var controls=card.OwnedForms.OfType<CardHelpButton>().Select(f=>f.Button).ToArray();
            Check(controls.Count(b=>b.Visible)==8,"eight independent targets");
            Click(Field<CardHelpButton>(card,"displayButton").Button);
            var menu=Field<ContextMenuStrip>(card,"displayMenu");
            Check(menu.Visible && ((ToolStripMenuItem)menu.Items[1]).Checked,"current display checked");
            Capture(menu,"M1");
            Click(menu,menu.Items[0].Bounds.Top+menu.Items[0].Height/2);
            Check(!menu.Visible && command=="dock","real pointer selects docked display");
            DragTitle(card);
            Check(updates==0 && changes==0,"drag does not fire commands");
            Click(controls.Single(b=>b.AccessibleName=="更新"));
            Check(updates==1,"real pointer update");
            Click(controls.Single(b=>b.AccessibleName=="本聊天由 agy 接待"));
            Click(controls.Single(b=>b.AccessibleName=="agy 全量执行"));
            Check(changes==2,"real pointer switches on synthetic card");
            Click(controls.Single(b=>b.AccessibleName=="agy 使用说明"));
            Invoke(card,"TickDetached");
            Check(Field<bool>(card,"showHelp") && controls.Count(b=>b.Visible)==2,"help keeps close target");
            Click(controls.Single(b=>b.AccessibleName=="收回托盘"));
            Check(!card.Visible,"close hides card");
            Invoke(card,"Configure",new Snapshot{settings=opts,open=true});
            Check(card.Visible && !Field<bool>(card,"showHelp"),"restore card");
            Desktop.ShowWindow(card.Handle,6);
            Application.DoEvents();
            Invoke(card,"TickDetached");
            Check(card.WindowState==FormWindowState.Minimized,"taskbar minimize");
            var normal=opts.Copy(); normal.top=false;
            Invoke(card,"Configure",new Snapshot{settings=normal,open=true});
            Check(card.WindowState==FormWindowState.Normal && !Desktop.IsTopmost(card.Handle),"restore unpinned window");
            normal.screen="disconnected";
            normal.width=260;
            Invoke(card,"Configure",new Snapshot{settings=normal,reset=true,open=true});
            Check(Screen.FromControl(card).WorkingArea.Contains(card.Bounds),"relocate from missing screen");
            // Minimizing and changing foreground correctly revoked the prior token.
            Set(card,"cardMode",new CardMode{available=true,hookState="ready",token="scale-fixture"});
            bool fits=true;
            foreach(float factor in new[]{1f,1.25f,1.5f,1.75f,2f})
            foreach(int width in new[]{260,302}) {
                Set(card,"scale",factor);
                card.Size=new Size((int)Math.Round(width*factor),(int)Math.Round(307*factor));
                Invoke(card,"LayoutButtons",card.Bounds);
                var areas=card.OwnedForms.OfType<CardHelpButton>().Where(f=>f.Visible).Select(f=>f.Bounds).ToArray();
                fits &= areas.Length==8 && areas.All(a=>card.Bounds.Contains(a) && areas.Count(b=>a.IntersectsWith(b))==1);
                if(!fits) throw new Exception(card.Bounds+" scale "+factor+" hits "+String.Join(" ",areas));
            }
            Check(fits,"detached controls fit at two widths and five scale factors");
            card.Close();
            Check(!card.Visible && !card.IsDisposed,"window close command hides card");
        }
    }
    static void Docked() {
        using(var host=new Form {ShowInTaskbar=false,StartPosition=FormStartPosition.Manual,
            Bounds=new Rectangle(-12000,-12000,600,500)})
        using(var card=new QuotaCard(false)) {
            host.Show();Desktop.ShowWindow(host.Handle,4);
            foreach(int width in new[]{188,260,302}) {
                var box=new Rectangle(-12000,-12000,(int)Math.Round(width*1.25),width==188?240:341);
                Set(card,"scale",1.25f);Set(card,"compact",width==188);
                Invoke(card,"Follow",host.Handle,box);
                Set(card,"data",Sample());
                Set(card,"cardMode",new CardMode {newChat=true,available=true,token="draft",hookState="ready",active=true});
                Invoke(card,"Follow",host.Handle,box);
                Capture(card,"dock-"+width);
                if(width==302) {
                    Set(card,"dark",true);
                    Invoke(card,"Follow",host.Handle,box);Capture(card,"dock-dark");
                }
                Check(Field<CardHelpButton>(card,"displayButton").Button.IsTitle==(width==188) &&
                    Field<CardHelpButton>(card,"settingsButton").Visible, "display and settings targets on docked "+width);
            }
        }
    }
    private static HeaderReader.Header ReadHeader(Form form) {
        using(var reader=new HeaderReader(delegate{}))
        using(var signal=new ManualResetEvent(false)) {
            HeaderReader.Header header=null;
            reader.Request(form.Handle,true,value=>{header=value;signal.Set();});
            Wait(()=>signal.WaitOne(0),"foreground header read");
            return header;
        }
    }
    private static void Draft() {
        using(var host=new Form {ShowInTaskbar=false,Width=460,Height=175})
        using(var select=new Button {Text="切换项目：Example",Width=240,Height=35}) {
            host.Controls.Add(select);
            host.Show();Desktop.ShowWindow(host.Handle,4);Application.DoEvents();
            var h=ReadHeader(host);
            Check(h!=null && h.newChat && h.project=="Example" && h.title=="","visible picker identifies project without a toolbar");
            select.Text="Choose project"; Application.DoEvents();
            h=ReadHeader(host);
            Check(h!=null && h.newChat && h.project=="","explicit empty picker is a new chat");
            select.Visible=false;Application.DoEvents();
            h=ReadHeader(host);
            Check(h!=null && !h.newChat && h.project=="","empty header alone is not a new chat");
            select.Text="Change project: Example";select.Visible=true;
            host.Controls.Add(new Button {Text="切换项目：Other",Top=52,Width=240,Height=36});
            Application.DoEvents();
            h=ReadHeader(host);
            Check(h!=null && !h.newChat && h.project=="","conflicting pickers fail closed");
        }
    }
    private static bool OpenChildSettings(Process child) {
        // Exercise the real child -> Node -> tray connection, scoped to
        // this isolated copy of the fixture executable.
        if(child==null || child.HasExited || child.MainModule.FileName!=Application.ExecutablePath)
            throw new Exception("Expected this fixture's quota worker");
        var owned=new UIA.PropertyCondition(UIA.AutomationElement.ProcessIdProperty,child.Id);
        var settings=new UIA.AndCondition(owned,
            new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty,UIA.ControlType.Button),
            new UIA.PropertyCondition(UIA.AutomationElement.NameProperty,"窗口设置"));
        foreach(UIA.AutomationElement form in UIA.AutomationElement.RootElement.FindAll(UIA.TreeScope.Children,owned)) {
            var el=form.FindFirst(UIA.TreeScope.Descendants,settings);
            if(el==null || el.Current.IsOffscreen) continue;
            var rect=el.Current.BoundingRectangle;
            var point=new Point((int)(rect.X+rect.Width/2),(int)(rect.Y+rect.Height/2));
            var handle=new IntPtr(el.Current.NativeWindowHandle);
            uint pid;
            Desktop.GetWindowThreadProcessId(handle,out pid);
            if(pid!=child.Id || Desktop.WindowFromPoint(point)!=handle) continue;
            Cursor.Position=point;
            if(Cursor.Position!=point || Desktop.WindowFromPoint(point)!=handle) throw new Exception("child gear moved");
            mouse_event(2,0,0,0,UIntPtr.Zero);
            try { Thread.Sleep(55); } finally {mouse_event(4,0,0,0,UIntPtr.Zero);}
            return true;
        }
        return false;
    }
    static bool OnScreen(WindowSettings dlg) {
        if(dlg==null || !dlg.Visible || !Desktop.IsWindowVisible(dlg.Handle) || Desktop.IsIconic(dlg.Handle)) return false;
        var center=dlg.PointToScreen(new Point(dlg.ClientSize.Width/2,dlg.ClientSize.Height/2));
        return Screen.FromPoint(center).WorkingArea.Contains(center)
            && Desktop.GetAncestor(Desktop.WindowFromPoint(center),2)==dlg.Handle;
    }
    static void ShowTestCard(TrayHost tray) {
        // Keep the synthetic child reachable without changing the tray's stored
        // preferences or making the settings window itself always-on-top.
        var opts=Field<CardOptions>(tray,"options").Copy();
        opts.detached=opts.top=opts.placed=true;
        opts.screen=Screen.PrimaryScreen.DeviceName;
        opts.x=70; opts.y=80;
        Invoke(tray,"Send",new {settings=opts,open=true,reset=true});
    }
    static void ColdStart() {
        // No other form in the hidden tray has been shown yet.
        CardOptions.Commit(new CardOptions {detached=true}.Stage());
        using(var tray=(TrayHost)Activator.CreateInstance(typeof(TrayHost),Private,null,new object[]{true},null)) {
            try {
                Wait(()=>Field<bool>(tray,"ready"),"cold tray ready");
                ShowTestCard(tray);
                bool sent=false;
                Wait(()=>sent || (sent=OpenChildSettings(Field<Process>(tray,"card"))),"first pointer click on child gear");
                Wait(()=>Field<WindowSettings>(tray,"settings")!=null,"cold gear request reaches tray");
                var dlg=Field<WindowSettings>(tray,"settings");
                Wait(()=>OnScreen(dlg),"first settings opens in front and can be clicked",1600);
                Wait(()=>Desktop.GetForegroundWindow()==dlg.Handle,"first settings gets focus",1600);
                using(var cover=new Form {StartPosition=FormStartPosition.Manual,Bounds=dlg.Bounds}) {
                    Application.DoEvents(); // finish the Shown focus callback before covering the form
                    cover.Show();
                    Desktop.ShowWindow(cover.Handle,5);
                    cover.Activate();
                    Wait(()=>!OnScreen(dlg) && Desktop.GetForegroundWindow()==cover.Handle,"cover the open settings window");
                    sent=false;
                    Wait(()=>sent || (sent=OpenChildSettings(Field<Process>(tray,"card"))),"click gear with settings covered");
                    Wait(()=>OnScreen(dlg) && Desktop.GetForegroundWindow()==dlg.Handle,"bring covered settings to front",1600);
                }
                Field<CheckBox>(dlg,"remember").Checked=false;
                dlg.WindowState=FormWindowState.Minimized;
                Wait(()=>Desktop.IsIconic(dlg.Handle),"minimize the settings form");
                sent=false;
                Wait(()=>sent || (sent=OpenChildSettings(Field<Process>(tray,"card"))),"click gear again");
                Wait(()=>OnScreen(dlg) && Desktop.GetForegroundWindow()==dlg.Handle,"gear restores existing minimized settings",1600);
                dlg.Location=new Point(SystemInformation.VirtualScreen.Left-dlg.Width-200,0);
                Check(!OnScreen(dlg),"move settings outside the desktop");
                sent=false;
                Wait(()=>sent || (sent=OpenChildSettings(Field<Process>(tray,"card"))),"gear click with settings offscreen");
                Wait(()=>OnScreen(dlg) && Screen.FromPoint(Cursor.Position).WorkingArea.Contains(dlg.Bounds),"return settings to the clicked screen",1600);
                Desktop.ShowWindow(dlg.Handle,0);
                Check(!Desktop.IsWindowVisible(dlg.Handle),"simulate a native hidden window");
                Invoke(tray,"ShowSettings");
                Wait(()=>OnScreen(dlg),"restore a natively hidden dialog");
                dlg.Hide();
                Invoke(tray,"ShowSettings");
                Wait(()=>OnScreen(dlg) && Desktop.GetForegroundWindow()==dlg.Handle,"tray restores hidden settings");
                Check(dlg==Field<WindowSettings>(tray,"settings") && !Field<CheckBox>(dlg,"remember").Checked,
                    "reuse one dialog and keep unsaved choices");
                Check(!Desktop.IsTopmost(dlg.Handle),"restoring does not pin settings");
                dlg.Close();
                // Simulate an in-flight dock probe without using a real desktop chat.
                Set(tray,"pending",new CardOptions());
                Set(tray,"dockDeadline",DateTime.UtcNow.AddSeconds(4));
                Invoke(tray,"ShowSettings");
                Check(Field<WindowSettings>(tray,"settings")==null,"do not edit an in-flight display change");
                Invoke(tray,"FailDock");
                Wait(()=>OnScreen(Field<WindowSettings>(tray,"settings")),"open queued settings after failed docking");
                Field<WindowSettings>(tray,"settings").Close();
            } finally {Invoke(tray,"Quit",false);}
        }
        CardOptions.Commit(new CardOptions().Stage());
    }
    static void RunTray() {
        DateTime since=DateTime.MinValue;
        var now=DateTime.UtcNow;
        Check(!TrayHost.ExitDue(false,false,now,ref since) && !TrayHost.ExitDue(false,false,now.AddSeconds(11),ref since)
            && !TrayHost.ExitDue(false,true,now.AddSeconds(12),ref since) && since==DateTime.MinValue,"reopen cancels delayed exit");
        Check(!TrayHost.ExitDue(false,false,now,ref since) && TrayHost.ExitDue(false,false,now.AddSeconds(12),ref since)
            && !TrayHost.ExitDue(true,false,now.AddSeconds(13),ref since),"only follow mode exits after grace period");
        var opts=new CardOptions {detached=true,resident=true};
        using(var dialog=new WindowSettings(opts)) {
            dialog.StartPosition=FormStartPosition.Manual;dialog.Location=new Point(-10000,-10000);
            dialog.Show();Application.DoEvents();Capture(dialog,"S1");
            Field<RadioButton>(dialog,"docked").Checked=true;
            Capture(dialog,"S2");
            Check(!Field<CheckBox>(dialog,"pinned").Enabled,"docked settings disabled");
            Field<RadioButton>(dialog,"window").Checked=true;
            Field<RadioButton>(dialog,"follow").Checked=true;
            Capture(dialog,"A");
            ((Button)dialog.AcceptButton).PerformClick();
            Check(!dialog.Options.resident && dialog.Options.detached && opts.resident,"independent settings saved");
        }
        using(var cancelled=new WindowSettings(opts)) {
            cancelled.Show();
            Field<RadioButton>(cancelled,"follow").Checked=true;
            ((Button)cancelled.CancelButton).PerformClick();
            Check(opts.resident && cancelled.Options.resident && cancelled.DialogResult==DialogResult.Cancel,"cancel leaves options untouched");
        }
        string link=Path.Combine(Application.StartupPath,"Codex Gemini Relay.lnk");
        File.WriteAllText(link,"foreign");
        try {
            bool refused=false;
            try {LoginEntry.Set(true);} catch (IOException) {refused=true;} catch (COMException) {refused=true;}
            Check(refused && File.ReadAllText(link)=="foreign","protect unrelated shortcut");
        } finally {File.Delete(link);}
        LoginEntry.Set(true);
        Check(LoginEntry.Enabled(),"login registration");
        LoginEntry.Set(false);
        Check(!LoginEntry.Enabled(),"login removal");
        using(var tray=(TrayHost)Activator.CreateInstance(typeof(TrayHost),Private,null,new object[]{true},null)){
            try {
                var menu=Field<ContextMenuStrip>(tray,"menu");
                Wait(()=>Field<bool>(tray,"ready"),"tray worker ready");
                menu.Show(new Point(18,120));Application.DoEvents();
                Capture(menu,"T1");
                var items=menu.Items.OfType<ToolStripMenuItem>().ToArray();
                Check(items.Length==4 && items[0].Text=="检查更新" && items[1].Text=="切换到独立窗口","tray menu order");
                menu.Close();
                Invoke(tray,"ShowQuota");
                Check(Field<bool>(tray,"preview") && !CardOptions.Read().detached,"left click preview retains docking");
                items[1].PerformClick();
                Wait(()=>CardOptions.Read().detached,"switch from tray");
                Check(!LoginEntry.Enabled(),"one-off session never adds sign-in on display change");
                ShowTestCard(tray);
                bool sent=false;
                Wait(()=>sent || (sent=OpenChildSettings(Field<Process>(tray,"card"))),"click the child card settings button");
                Wait(()=>Field<WindowSettings>(tray,"settings")!=null,"card request passed through the worker to the tray");
                var dlg=Field<WindowSettings>(tray,"settings");
                items[2].PerformClick();
                Check(OnScreen(dlg) && dlg==Field<WindowSettings>(tray,"settings"),"one visible settings form for tray and card");
                Field<RadioButton>(dlg,"follow").Checked=true;
                Field<CheckBox>(dlg,"pinned").Checked=true;
                ((Button)dlg.AcceptButton).PerformClick();
                Check(CardOptions.Read().top && !CardOptions.Read().resident && Field<WindowSettings>(tray,"settings")==null,"save from shared form");
                var selection=CardOptions.Read();
                selection.resident=true;
                Invoke(tray,"Save",selection,false,true);
                Check(LoginEntry.Enabled(),"settings can persist a one-off session");
                selection=selection.Copy();selection.resident=false;
                Invoke(tray,"Save",selection,false,true);
                Check(!LoginEntry.Enabled() && !CardOptions.Read().resident,"switch back to follow");
                var first=Field<Process>(tray,"card");
                Check(first.MainModule.FileName==Application.ExecutablePath,"isolated child");
                int pid=first.Id;
                first.Kill();
                Wait(()=>Field<bool>(tray,"ready") && Field<Process>(tray,"card").Id!=pid,"independent tray survives card exit");
                Check(Field<NotifyIcon>(tray,"tray").Visible,"tray remains registered");
                var second=Field<Process>(tray,"card");
                if(second.MainModule.FileName!=Application.ExecutablePath) throw new Exception("not a fixture process");
                second.Kill();
                Wait(()=>Field<Process>(tray,"worker")==null,"repeat failure stops automatic restart");
                items[0].PerformClick();
                Wait(()=>Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Application.ExecutablePath)).Any(p=>p.MainWindowTitle=="Codex Gemini Relay · 插件更新"),"open updater during recovery");
                foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Application.ExecutablePath))) using(p)
                    if(p.MainWindowTitle=="Codex Gemini Relay · 插件更新" && p.MainModule.FileName==Application.ExecutablePath) p.CloseMainWindow();
                Invoke(tray,"ShowQuota");
                Wait(()=>Field<bool>(tray,"ready"),"explicit request recovers card");
            } finally {Invoke(tray,"Quit",false);}
        }
    }
    [STAThread] public static void Main(string[] args) {
        if(args.Length!=3 || (args[0]!="fixture" && args[0]!="updates" && args[0]!="states")) {QuotaCard.Main(args); return;}
        Desktop.SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        output=args[1];
        var path=Application.StartupPath;
        if(!Path.GetFileName(path).StartsWith("relay-fixture-"))throw new Exception("Expected isolated directory");
        foreach(var key in new[]{"USERPROFILE","HOME","LOCALAPPDATA","APPDATA","CODEX_HOME","CODEX_AGY_DATA","CODEX_AGY_STARTUP_DIR"})
            Environment.SetEnvironmentVariable(key,path);
        Environment.SetEnvironmentVariable("CODEX_AGY_ENTRY",args[2]);
        var standIn=Path.Combine(Environment.SystemDirectory,"where.exe");
        Environment.SetEnvironmentVariable("CODEX_AGY_CARD_CODEX",standIn);
        Environment.SetEnvironmentVariable("CODEX_AGY_CODEX_BINARY",standIn);
        Environment.SetEnvironmentVariable("CODEX_AGY_BINARY",standIn);
        var original=Cursor.Position;
        string error=null;
        try {
            if(args[0]!="fixture") Updates(args[0]=="updates");
            else {ColdStart();Card();Docked();Draft();RunTray();}
        }
        catch(Exception e) {error=e.ToString();Environment.ExitCode=1;}
        finally {
            if(args[0]!="states") Cursor.Position=original;
            File.WriteAllText(Path.Combine(output,args[0]=="fixture"?"tray.json":"updates.json"),new JavaScriptSerializer().Serialize(new{steps,error}));
        }
    }
}
