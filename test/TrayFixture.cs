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
// Drive only this test's own forms, using an isolated Startup and home directory.
internal static class TrayFixture {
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
    static void Click(Control b) {
        var p=b.PointToScreen(new Point(b.Width/2,b.Height/2));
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
    static void Card() {
        int updates=0,changes=0;
        using(var card=new QuotaCard(false,false,x=>changes++,()=>updates++)) {
            var opts=new CardOptions {detached=true,top=true,placed=true,screen=Screen.PrimaryScreen.DeviceName,x=32,y=53};
            var labels=new[]{"Gemini · 7 天","Gemini · 5 小时","Claude / GPT · 7 天","Claude / GPT · 5 小时","7 天"};
            var rows=labels.Select((l,i)=>new Bucket{label=l,value=new[]{68,95,82,100,75}[i],reset=i==3?null:DateTimeOffset.Now.AddDays(4).ToString("o")}).ToArray();
            Set(card,"data",new Snapshot {@checked=DateTime.Now.ToString("o"),groups=new[]{
                new Group{name="agy",rows=rows.Take(4).ToArray()},new Group{name="Codex",manualResetsRemaining=1,rows=rows.Skip(4).ToArray()}
            }});
            Invoke(card,"Configure",new Snapshot{settings=opts,open=true});
            Desktop.ShowWindow(card.Handle,4);
            Application.DoEvents();
            Set(card,"cardMode",new CardMode{available=false,label="未识别当前聊天"});
            Invoke(card,"TickDetached");
            Capture(card,"W2");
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
            Check(controls.Count(b=>b.Visible)==6,"six independent targets");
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
                fits &= areas.Length==6 && areas.All(a=>card.Bounds.Contains(a) && areas.Count(b=>a.IntersectsWith(b))==1);
                if(!fits) throw new Exception(card.Bounds+" scale "+factor+" hits "+String.Join(" ",areas));
            }
            Check(fits,"detached controls fit at two widths and five scale factors");
            card.Close();
            Check(!card.Visible && !card.IsDisposed,"window close command hides card");
        }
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
            Check(!Field<CheckBox>(dialog,"pinned").Enabled,"docked settings disabled");
            Field<RadioButton>(dialog,"window").Checked=true;
            Field<RadioButton>(dialog,"follow").Checked=true;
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
                var selection=CardOptions.Read();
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
        if(args.Length!=3 || args[0]!="fixture") {QuotaCard.Main(args); return;}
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
        try {Card();RunTray();}
        catch(Exception e) {error=e.ToString();Environment.ExitCode=1;}
        finally {
            Cursor.Position=original;
            File.WriteAllText(Path.Combine(output,"tray.json"),new JavaScriptSerializer().Serialize(new{steps,error}));
        }
    }
}
