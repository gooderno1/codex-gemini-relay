using System;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using UIA = System.Windows.Automation;

// UI Automation proxies are confined to a single MTA. Only the immutable
// result goes back to the Windows Forms thread.
internal sealed class HeaderReader : IDisposable {
    internal sealed class Header {
        public long hwnd, started, epoch;
        public uint pid;
        public bool titleButton, newChat;
        public string project, title, documentRoute;
    }
    private UIA.AutomationElement bar, observed;
    private readonly UIA.AutomationPropertyChangedEventHandler onTitle;
    private DateTime expires;
    private IntPtr window;
    private uint owner;
    private long ownerStarted;
    private readonly object gate = new object();
    private readonly AutoResetEvent wake = new AutoResetEvent(false);
    private bool stopped;
    private Action read;
    private delegate void WinEvent(IntPtr hook, uint type, IntPtr hwnd, int obj, int child, uint thread, uint tick);
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr dll, WinEvent handler, uint pid, uint tid, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
    private readonly WinEvent foreground;
    private readonly IntPtr eventHook;
    internal HeaderReader(Action<IntPtr> signal) {
        foreground = delegate(IntPtr hook, uint type, IntPtr h, int obj, int child, uint thread, uint tick) { signal(IntPtr.Zero); };
        eventHook = SetWinEventHook(3,3,IntPtr.Zero,foreground,0,0,0);
        onTitle = delegate(object sender, UIA.AutomationPropertyChangedEventArgs e) { signal(window); };
        var threadReader = new Thread(Run) {IsBackground=true,Name="Codex foreground chat"};
        threadReader.SetApartmentState(ApartmentState.MTA);
        threadReader.Start();
    }
    internal void Request(IntPtr host, bool force, Action<Header> callback) {
        lock (gate) {
            if (stopped) return;
            read = delegate { callback(Inspect(host,force)); };
            wake.Set();
        }
    }
    private void Run() {
        try {
            for (;;) {
                wake.WaitOne();
                Action pending;
                lock(gate) { if (stopped) return; pending=read; read=null; }
                if (pending != null) pending();
            }
        } finally { Drop(); wake.Dispose(); }
    }
    private void WatchTitle(UIA.AutomationElement element) {
        if (observed != null && UIA.Automation.Compare(element,observed)) return;
        RemoveObserver();
        try {
            UIA.Automation.AddAutomationPropertyChangedEventHandler(element,UIA.TreeScope.Element,onTitle,UIA.AutomationElement.NameProperty);
            observed=element;
        } catch (Exception) { /* polling remains available */ }
    }
    private void RemoveObserver() {
        if (observed == null) return;
        try { UIA.Automation.RemoveAutomationPropertyChangedEventHandler(observed,onTitle); } catch (Exception) { }
        observed=null;
    }
    private void Drop() { bar=null; RemoveObserver(); }
    // Only a visible composer selector in this window is evidence of a draft.
    // A missing title alone can also mean an inaccessible or changing toolbar.
    internal static bool TryProjectPicker(UIA.AutomationElement root, out string project) {
        project="";
        var cache=new UIA.CacheRequest { AutomationElementMode=UIA.AutomationElementMode.None };
        cache.Add(UIA.AutomationElement.NameProperty);
        cache.Add(UIA.AutomationElement.ClassNameProperty);
        bool found=false;
        using(cache.Activate()) {
            var buttons=root.FindAll(UIA.TreeScope.Descendants,new UIA.AndCondition(
                new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty,UIA.ControlType.Button),
                new UIA.PropertyCondition(UIA.AutomationElement.IsOffscreenProperty,false)));
            foreach(UIA.AutomationElement el in buttons) {
                var name=el.Cached.Name??"";
                var classes=(el.Cached.ClassName??"").Split(' ');
                if (classes.Contains("text-conversation-title")) continue;
                string candidate=null;
                if (name=="选择项目" || name=="選擇專案" || name=="Choose project") candidate="";
                foreach(var prefix in new[]{"切换项目：","切换项目:","變更專案：","Change project:"})
                    if(name.StartsWith(prefix,StringComparison.Ordinal)) candidate=name.Substring(prefix.Length).Trim();
                // The Codex home heading also uses a custom inline picker.
                // Its accessible name contains just the underlined project.
                if(candidate==null && classes.Contains("cursor-interaction") && classes.Contains("align-baseline")
                    && classes.Contains("decoration-dotted") && classes.Contains("underline-offset-4"))
                    candidate=name.Trim().TrimEnd('?','？');
                if(candidate==null) continue;
                if(found && project!=candidate) {project="";return false;}
                found=true;project=candidate;
            }
        }
        return found;
    }
    internal Header Inspect(IntPtr host, bool force) {
        string project="",title="";
        bool titleButton=false;
        try {
            uint pid;
            Desktop.GetWindowThreadProcessId(host,out pid);
            long started;
            using (var p = Process.GetProcessById((int)pid)) started = new DateTimeOffset(p.StartTime).ToUnixTimeMilliseconds();
            if (window != host || owner != pid || ownerStarted != started || DateTime.UtcNow >= expires || force) Drop();
            window = host;
            owner = pid;
            ownerStarted = started;
            if (bar != null && bar.Current.IsOffscreen) Drop();
            if (bar == null) {
                expires = DateTime.UtcNow.AddSeconds(15);
                bar = UIA.AutomationElement.FromHandle(host).FindFirst(UIA.TreeScope.Descendants, new UIA.AndCondition(
                new UIA.PropertyCondition(UIA.AutomationElement.IsOffscreenProperty, false), new UIA.OrCondition(
                new UIA.PropertyCondition(UIA.AutomationElement.NameProperty, "聊天工具栏"),
                new UIA.PropertyCondition(UIA.AutomationElement.NameProperty, "Chat toolbar"),
                new UIA.PropertyCondition(UIA.AutomationElement.NameProperty, "聊天工具列"))));
            }
            string documentRoute = null;
            UIA.AutomationElement document=null;
            if (bar != null) {
                var parent = bar;
                while (parent != null && parent.Current.ControlType != UIA.ControlType.Document)
                    parent = UIA.TreeWalker.ControlViewWalker.GetParent(parent);
                if (parent != null) {
                    document=parent;
                    Uri url;
                    var value = parent.GetCurrentPropertyValue(UIA.ValuePattern.ValueProperty, true) as string;
                    if (Uri.TryCreate(value, UriKind.Absolute, out url) && url.Scheme == "app" && url.Host == "-") {
                        if (url.AbsolutePath.StartsWith("/local/")) documentRoute = url.PathAndQuery;
                        else if (url.Fragment.StartsWith("#/local/")) documentRoute = url.Fragment.Substring(1);
                    }
                }
                var nodes = bar.FindAll(UIA.TreeScope.Descendants, new UIA.OrCondition(
                    new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty, UIA.ControlType.Text),
                    new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty, UIA.ControlType.Button),
                    new UIA.PropertyCondition(UIA.AutomationElement.ControlTypeProperty, UIA.ControlType.Image)));
                foreach (UIA.AutomationElement e in nodes) {
                    if (e.Current.IsOffscreen) continue;
                    var name = e.Current.Name;
                    // Desktop 26.1209 exposes the title as a named button with
                    // no child text or project image. Ignore toolbar actions.
                    if (e.Current.ControlType == UIA.ControlType.Button) {
                        if (!(e.Current.ClassName ?? "").Split(' ').Contains("text-conversation-title")) continue;
                        if ((e.Current.ClassName??"").Split(' ').Contains("text-secondary") &&
                            (name.StartsWith("返回 ") || name.StartsWith("Back to "))) continue;
                        if (titleButton || String.IsNullOrWhiteSpace(name)) { title = ""; break; }
                        titleButton = true;
                        WatchTitle(e);
                    }
                    if (e.Current.ControlType == UIA.ControlType.Image) {
                        foreach (var prefix in new[]{"项目：","项目:","Project:","專案："}) if (name.StartsWith(prefix)) project=name.Substring(prefix.Length).Trim();
                    } else if (!String.IsNullOrWhiteSpace(name)) {
                        if (title.Length > 0 && name != title) { title = ""; break; }
                        if (!titleButton) WatchTitle(e);
                        title = name;
                    }
                }
            }
            bool draft=false;
            if (String.IsNullOrEmpty(title) && !titleButton &&
                (documentRoute==null || documentRoute.StartsWith("/local/client-new-thread:"))) {
                string selected;
                draft=TryProjectPicker(document??UIA.AutomationElement.FromHandle(host),out selected);
                if (draft) project=selected;
                else draft=documentRoute!=null;
            }
            uint after;
            Desktop.GetWindowThreadProcessId(host,out after);
            if (after!=pid) { Drop(); return null; }
            if (String.IsNullOrEmpty(title)) Drop();
            return new Header {pid=pid,started=started,hwnd=host.ToInt64(),project=project,title=title,
                titleButton=titleButton,documentRoute=documentRoute,newChat=draft};
        } catch (Exception) { Drop(); return null; }
    }
    public void Dispose() {
        if(eventHook != IntPtr.Zero) UnhookWinEvent(eventHook);
        lock(gate) { if (stopped) return; stopped=true; wake.Set(); }
    }
}
