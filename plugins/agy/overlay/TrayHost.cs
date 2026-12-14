using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
using System.Threading;
using Timer=System.Windows.Forms.Timer;

// The tray owns no UI Automation objects. Its menu and updater work even
// before the data worker starts, or if either child has stopped responding.
internal sealed class TrayHost : ApplicationContext {
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip menu=new ContextMenuStrip();
    private readonly Icon icon;
    private readonly EventWaitHandle stop=new EventWaitHandle(false,EventResetMode.AutoReset,StopKey);
    private readonly Timer clock=new Timer {Interval=1000};
    private readonly Control dispatcher=new Control();
    private readonly JavaScriptSerializer json=new JavaScriptSerializer();
    private readonly ToolStripMenuItem toggle;
    private CardOptions options, pending;
    private WindowSettings settings;
    private bool settingsAfterDock;
    private Process worker, card;
    private DateTime noHost, dockDeadline;
    private bool closing, ready, preview, resetPending, unhealthy, restartTried;
    private int attempt;
    private static int Session { get { using(var p=Process.GetCurrentProcess()) return p.SessionId; } }
    private static string SessionKey {
        get {
            using(var hash=System.Security.Cryptography.SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(Application.StartupPath.ToLowerInvariant())),0,10);
        }
    }
    private static string StopKey {get{return @"Local\CodexGeminiRelay-Stop-"+SessionKey;}}
    private static string Presence {get{return Path.Combine(Application.StartupPath,"tray-"+Session+".json");}}
    private static string Paused { get { return Path.Combine(Application.StartupPath,"paused-"+Session+".txt"); } }
    private static string DesktopKey() {
        // Remains stable across MCP reconnects but not a full desktop restart.
        foreach(string name in new[]{"ChatGPT","Codex"})
            foreach(var p in Process.GetProcessesByName(name)) using(p) {
                try {
                    if (p.SessionId==Session && p.MainWindowHandle!=IntPtr.Zero && Desktop.IsClient(p))
                        return p.Id+"-"+p.StartTime.ToUniversalTime().Ticks;
                } catch (Exception) { }
            }
        return "";
    }
    private static bool OwnMutex(Mutex mutex,int wait) {
        try { return mutex.WaitOne(wait); } catch (AbandonedMutexException) {return true;}
    }
    internal static void Start(string[] args) {
        if (args.Contains("--stop-tray") || args.Contains("--tray-status")) {
            EventWaitHandle signal;
            if (EventWaitHandle.TryOpenExisting(StopKey,out signal)) using(signal) {
                if(args.Contains("--stop-tray")) signal.Set();
                else if(File.Exists(Presence)) Console.WriteLine(File.ReadAllText(Presence));
            }
            return;
        }
        bool login=args.Contains("--login"), auto=args.Contains("--auto");
        if (login) {
            if (args.Length<3) return;
            if (args.Length>=4) Environment.SetEnvironmentVariable("CODEX_AGY_RELEASE",args[3]);
            Environment.SetEnvironmentVariable("CODEX_AGY_CARD_NODE",args[1]);
            Environment.SetEnvironmentVariable("CODEX_AGY_CARD_CODEX",args[2]);
            Environment.SetEnvironmentVariable("CODEX_AGY_ENTRY",null);
            Environment.SetEnvironmentVariable("CODEX_AGY_QUOTA_WORKER",null);
            string module=Path.ChangeExtension(Application.ExecutablePath,".mjs");
            using(var child=Process.Start(new ProcessStartInfo(args[1],"\""+module+"\""){
                WorkingDirectory=Application.StartupPath,UseShellExecute=false,CreateNoWindow=true
            })) {}
            return;
        }
        if (args.Contains("--startup") || args.Contains("--remove-startup")) {
            try { LoginEntry.Set(args.Contains("--startup")); }
            catch(Exception e) { Console.Error.WriteLine(e.Message); Environment.ExitCode=1; }
            return;
        }
        string key=auto ? DesktopKey() : "";
        if(auto && key=="" && !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("CODEX_APP_RUNTIME_CLI_PATH"))) {
            for(int i=0;i<24 && key=="";i++) {Thread.Sleep(500);key=DesktopKey();}
        }
        if (auto && (key=="" || (File.Exists(Paused) && File.ReadAllText(Paused)==key))) return;
        using(var mutex=new Mutex(false,@"Local\CodexGeminiRelay-Tray-"+SessionKey)) {
            if(!OwnMutex(mutex,auto?0:4500)) return;
            try {
                if (File.Exists(Paused)) File.Delete(Paused);
                using(var host=new TrayHost(login || args.Contains("--session"))) Application.Run(host);
            } finally { mutex.ReleaseMutex(); }
        }
    }
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr handle);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr handle);
    internal static void ShowUpdater() {
        var p=new ProcessStartInfo(Application.ExecutablePath,"--update-dialog") {
            WorkingDirectory=Application.StartupPath,UseShellExecute=false
        };
        using(var child=Process.Start(p)) {}
    }
    internal static void RunUpdater() {
        using(var mutex=new Mutex(false,@"Local\CodexGeminiRelay-Update-"+SessionKey)) {
            if (!OwnMutex(mutex,0)) {
                for(int n=0;n<20;n++) {
                    foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Application.ExecutablePath))) using(p) {
                        try {
                            if (p.SessionId==Session && p.MainWindowTitle=="Codex Gemini Relay · 插件更新") {
                                Desktop.ShowWindow(p.MainWindowHandle,9);
                                SetForegroundWindow(p.MainWindowHandle);
                                return;
                            }
                        } catch (Exception) { }
                    }
                    Thread.Sleep(50);
                }
                return;
            }
            try {
                using(var dialog=new PluginUpdateForm()) {
                    dialog.TopMost=CardOptions.Read().top;
                    Application.Run(dialog);
                }
            } finally {mutex.ReleaseMutex();}
        }
    }

    // Draw the two linked strokes directly at the taskbar's device size.
    private static Icon TrayIcon() {
        int side=Math.Max(16,SystemInformation.SmallIconSize.Width);
        using(var bitmap=new Bitmap(side,side))
        using(var g=Graphics.FromImage(bitmap)) {
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.ScaleTransform(side/32f,side/32f);
            using(var pen=new Pen(Color.FromArgb(10,107,220),4)) {
                pen.StartCap=pen.EndCap=LineCap.Round;
                g.DrawArc(pen,3,11,16,16,10,300);
                pen.Color=Color.FromArgb(0,181,164);
                g.DrawArc(pen,13,5,16,16,190,300);
            }
            var h=bitmap.GetHicon();
            try {using(var temp=Icon.FromHandle(h))return (Icon)temp.Clone();}
            finally { DestroyIcon(h); }
        }
    }
    private float menuScale;
    private int Dip(int n) {return (int)Math.Round(n*menuScale);}
    private ToolStripMenuItem Item(string label,Action click) {
        var item=new ToolStripMenuItem(label) {AutoSize=false,Width=Dip(196),Height=Dip(34)};
        item.Click+=delegate { try { click(); } catch(Exception e) { Warn(e.Message); } };
        menu.Items.Add(item);
        return item;
    }
    private TrayHost(bool resident) {
        var handle=dispatcher.Handle;
        options=CardOptions.Read();
        options.resident=resident;
        icon=TrayIcon();
        menuScale=Math.Max(1f,Desktop.GetDpiForWindow(handle)/96f);
        menu.Font=new Font("Microsoft YaHei UI",9.5f);
        if (!SystemInformation.HighContrast) menu.Renderer=new TrayMenuRenderer();
        menu.ShowImageMargin=false;
        menu.Items.Add(new ToolStripLabel("订阅额度") {Font=new Font(menu.Font.FontFamily,11,FontStyle.Bold),AutoSize=false,
            Height=Dip(36),Width=Dip(196),TextAlign=ContentAlignment.MiddleLeft});
        menu.Items.Add(new ToolStripSeparator());
        Item("检查更新",ShowUpdater);
        toggle=Item("",delegate {
            SwitchDisplay(!options.detached);
        });
        Item("窗口设置…",ShowSettings);
        menu.Items.Add(new ToolStripSeparator());
        Item("退出组件",delegate {Quit(true);});
        menu.Opening+=delegate {
            toggle.Text=options.detached?"恢复吸附":"切换到独立窗口";
            toggle.Enabled=pending==null && settings==null;
        };
        tray=new NotifyIcon {Icon=icon, Text="Codex Gemini Relay · 订阅额度", ContextMenuStrip=menu,Visible=true};
        tray.MouseClick+=delegate(object sender,MouseEventArgs e) {
            if (e.Button==MouseButtons.Left) ShowQuota();
        };
        // WinForms NotifyIcon re-registers on TaskbarCreated.
        clock.Tick+=delegate { Tick(); };
        clock.Start();
        dispatcher.BeginInvoke((Action)delegate {
            try {
                if (LoginEntry.Enabled()) {options.resident=true;LoginEntry.Set(true);}
            } catch(Exception e) {Warn(e.Message);}
            Publish();
            Launch();
        });
    }
    private void Publish() {
        try {
            using(var p=Process.GetCurrentProcess()) File.WriteAllText(Presence,json.Serialize(new {
                version=Environment.GetEnvironmentVariable("CODEX_AGY_RELEASE")??"0.7.1",
                trayPid=p.Id,mode="tray-only",lifetime=options.resident?"windows-session":"plugin"
            }),new UTF8Encoding(false));
        } catch(IOException) {}
    }
    private void Warn(string message) {
        if (!closing) tray.ShowBalloonTip(5000,"订阅额度",message,ToolTipIcon.Info);
    }
    private void Post(Action run) {
        try { dispatcher.BeginInvoke((Action)delegate { if(!closing) run(); }); }
        catch (InvalidOperationException) { }
    }
    private void SwitchDisplay(bool detached) {
        if(pending!=null) return;
        if(settings!=null) { PresentSettings(); return; }
        var next=options.Copy();
        next.detached=detached;
        Save(next,false);
    }
    private void PresentSettings() {
        var dialog=settings;
        bool opening=!dialog.Visible;
        if(dialog.WindowState==FormWindowState.Minimized) dialog.WindowState=FormWindowState.Normal;
        var area=Screen.FromPoint(Cursor.Position).WorkingArea;
        if(opening || !area.Contains(dialog.Bounds)) {
            dialog.StartPosition=FormStartPosition.Manual;
            dialog.Location=new Point(area.Left+Math.Max(0,(area.Width-dialog.Width)/2),
                                      area.Top+Math.Max(0,(area.Height-dialog.Height)/2));
        }
        if(opening) dialog.Show();
        // A hidden tray launch can suppress the first native ShowWindow.
        if(!Desktop.IsWindowVisible(dialog.Handle) || Desktop.IsIconic(dialog.Handle))
            Desktop.ShowWindow(dialog.Handle,9); // SW_RESTORE
        dialog.BringToFront();
        SetForegroundWindow(dialog.Handle);
    }
    private void ShowSettings() {
        // Docking can take several seconds. Open with the final choice once the probe settles.
        if(pending!=null) {settingsAfterDock=true;return;}
        if(settings!=null) {PresentSettings();return;}
        settings=new WindowSettings(options);
        settings.TopMost=options.top;
        settings.FormClosed+=delegate {settings=null;};
        settings.Submit=delegate {
            var next=options.Copy();
            next.detached=settings.Options.detached;
            next.resident=settings.Options.resident;
            next.top=settings.Options.top;
            next.remember=settings.Options.remember;
            if(settings.ResetRequested) next.Reset();
            settings.Hide();
            Save(next,settings.ResetRequested,true);
        };
        PresentSettings();
    }
    private void SaveResult(bool fromSettings,string error) {
        if(fromSettings && settings!=null) {
            if(error==null) settings.Close();
            else {PresentSettings();settings.ShowError(error);}
        } else if(error!=null) Warn(error);
        if(settingsAfterDock) {
            settingsAfterDock=false;
            ShowSettings();
        }
    }
    private void Save(CardOptions next,bool reset,bool fromSettings=false) {
        if ((options.detached || preview) && !next.detached) {
            pending=next;
            resetPending=reset;
            saveStartup=fromSettings;
            dockDeadline=DateTime.UtcNow.AddSeconds(4);
            if (!Send(new {probeDock=true,attempt=++attempt})) FailDock();
            return;
        }
        Apply(next,reset,fromSettings);
    }
    private bool saveStartup;
    private void FailDock() {
        pending=null;
        SaveResult(saveStartup,"暂时无法吸附，请打开 Codex 聊天后重试");
    }
    private void Apply(CardOptions next,bool reset,bool fromSettings) {
        string temp=null;
        try {
            // A one-off --session launch is not a saved sign-in choice.
            bool wasRegistered=fromSettings && LoginEntry.Enabled();
            bool changed=fromSettings && next.resident!=wasRegistered;
            temp=next.Stage();
            if(changed) LoginEntry.Set(next.resident);
            try {CardOptions.Commit(temp);}
            catch {if(changed) LoginEntry.Set(wasRegistered); throw;}
            options=next;
            Publish();
            preview=false;
            if(!Send(new {settings=options,reset=reset,open=options.detached})) Launch();
            SaveResult(fromSettings,null);
        } catch(Exception e) {SaveResult(fromSettings,"未能保存窗口设置。"+e.Message);}
        finally {if(temp!=null && File.Exists(temp)) File.Delete(temp);}
    }
    private void ShowQuota() {
        preview=!options.detached;
        if(!Send(new {settings=options,open=true,preview=preview})) Launch();
    }
    private void Launch() {
        if(closing || (worker!=null && !worker.HasExited)) return;
        ready=false; unhealthy=false;
        try {
            string node=Environment.GetEnvironmentVariable("CODEX_AGY_CARD_NODE");
            string entry=Environment.GetEnvironmentVariable("CODEX_AGY_ENTRY");
            if (String.IsNullOrEmpty(entry) || !File.Exists(entry)) entry=Path.ChangeExtension(Application.ExecutablePath,".mjs");
            var start=new ProcessStartInfo(node,"\""+entry+"\" run"+(options.resident?" --session":"")) {
                WorkingDirectory=Application.StartupPath, UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true,StandardOutputEncoding=new UTF8Encoding(false)
            };
            start.EnvironmentVariables["CODEX_AGY_CARD_EXE"]=Application.ExecutablePath;
            start.EnvironmentVariables["CODEX_AGY_SESSION_ID"]=Session.ToString();
            using(var owner=Process.GetCurrentProcess())
                start.EnvironmentVariables["CODEX_AGY_TRAY_PID"]=owner.Id.ToString();
            start.EnvironmentVariables["CODEX_AGY_QUOTA_WORKER"]="1";
            var child=new Process {StartInfo=start,EnableRaisingEvents=true};
            child.OutputDataReceived+=delegate(object sender,DataReceivedEventArgs e) {
                if(e.Data!=null) Post(delegate { if(worker==child) Receive(e.Data); });
            };
            child.Exited+=delegate {Post(delegate {
                if (worker!=child) return;
                worker=null; child.Dispose(); ready=false;
                if(card!=null) {card.Dispose();card=null;}
                if(!restartTried) {restartTried=true;Launch();}
                else Warn("额度窗口无法启动，请检查更新");
            });};
            worker=child;
            child.Start();
            child.BeginOutputReadLine();
        } catch(Exception) {worker=null; Warn("额度窗口无法启动，请检查更新");}
    }
    private bool Send(object value) {
        if (worker==null || !ready || unhealthy) return false;
        try {
            var data=Encoding.UTF8.GetBytes(json.Serialize(value)+"\n");
            worker.StandardInput.BaseStream.Write(data,0,data.Length);
            worker.StandardInput.BaseStream.Flush();
            return true;
        } catch(Exception) {return false;}
    }
    private void Receive(string line) {
        try {
            var ev=json.Deserialize<TrayEvent>(line);
            switch(ev.kind) {
                case "worker":
                    card=Process.GetProcessById(ev.pid);
                    ready=true;
                    Send(new {settings=options,preview=preview,open=preview||options.detached});
                    break;
                case "stop": Quit(false);break;
                case "unresponsive":
                    unhealthy=true;
                    if(card!=null && !card.HasExited) card.Kill();
                    break;
                case "window-command":
                    if(ev.action=="settings") ShowSettings();
                    else if(ev.action=="detach" || ev.action=="dock") SwitchDisplay(ev.action=="detach");
                    break;
                case "dock":
                    if (pending==null || ev.attempt!=attempt) return;
                    var next=pending;
                    if (ev.ok) {pending=null;Apply(next,resetPending,saveStartup);}
                    else FailDock();
                    break;
                case "hidden": preview=false;break;
                case "position":
                    if (options.remember && ev.width>=260 && ev.width<=4000) {
                        options.x=ev.x;options.y=ev.y;options.width=ev.width;options.dpi=ev.dpi;
                        options.screen=ev.screen;options.placed=true;
                        CardOptions.Commit(options.Stage());
                    }
                    break;
                case "stale": Warn("聊天已切换，请重新操作");break;
                case "error": Warn("额度窗口暂不可用，请检查更新");break;
            }
        } catch(Exception e) {Warn(e.Message);}
    }
    private sealed class TrayEvent {
        public string kind {get;set;} public string action {get;set;} public string screen {get;set;}
        public bool ok {get;set;} public int attempt {get;set;}
        public int x {get;set;} public int y {get;set;} public int width {get;set;}
        public int dpi {get;set;} public int pid {get;set;}
    }
    internal static bool ExitDue(bool resident,bool open,DateTime now,ref DateTime since) {
        if(resident || open) since=DateTime.MinValue;
        else if(since==DateTime.MinValue) since=now;
        return since!=DateTime.MinValue && (now-since).TotalSeconds>=12;
    }
    private void Tick() {
        if(stop.WaitOne(0)) {Quit(false);return;}
        if(pending!=null && DateTime.UtcNow>=dockDeadline) FailDock();
        if(ExitDue(options.resident,!options.resident && Desktop.ClientOpen(),DateTime.UtcNow,ref noHost)) Quit(false);
    }
    private void Quit(bool manual) {
        if (closing) return;
        if (manual) {
            try { File.WriteAllText(Paused,DesktopKey()); } catch (IOException) {}
        }
        closing=true;
        tray.Visible=false;
        try {File.Delete(Presence);} catch(IOException) {}
        clock.Stop();
        if(settings!=null) settings.Close();
        if(worker!=null) {
            Send(new {quit=true});
            try {
                worker.StandardInput.Close();
                if(!worker.WaitForExit(1800)) worker.Kill();
            } catch(Exception) {}
            worker.Dispose();worker=null;
        }
        if(card!=null) {
            try {if(!card.WaitForExit(500))card.Kill();} catch(Exception) {}
            card.Dispose();card=null;
        }
        ExitThread();
    }
    protected override void Dispose(bool disposing) {
        if(disposing) {
            stop.Dispose();clock.Dispose();tray.Dispose();icon.Dispose();menu.Dispose();dispatcher.Dispose();
        }
        base.Dispose(disposing);
    }
}
