using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

// The locator reads static heading labels and geometry from the current host only.
// It never invokes a control or retrieves transcript, file or source contents.
internal sealed class SourcesPanelLocator {
    private static readonly string[] Headings = {
        "来源", "來源", "更改", "变更", "變更", "输出内容", "輸出內容", "Sources", "Changes", "Outputs"
    };
    private readonly Condition headingFilter = new AndCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
        new OrCondition(Headings.Select(s => (Condition)new PropertyCondition(AutomationElement.NameProperty, s)).ToArray()));
    private IntPtr host;
    private AutomationElement panel;
    private DateTime nextDiscovery;

    private static Rectangle Bounds(AutomationElement item) {
        var r = item.Current.BoundingRectangle;
        if (r.IsEmpty || r.Width <= 0 || r.Height <= 0) return Rectangle.Empty;
        return Rectangle.FromLTRB((int)Math.Floor(r.Left), (int)Math.Floor(r.Top),
            (int)Math.Ceiling(r.Right), (int)Math.Ceiling(r.Bottom));
    }
    private static bool InRail(Rectangle r, Rectangle area, double scale) {
        // A long list may extend below the client. Its visible column still
        // occupies the rail, so the quota card must move beside it.
        return !r.IsEmpty && r.Width >= 100 * scale && r.Width <= area.Width * .58 &&
            r.Right > area.Left + area.Width * .55 && r.Top >= area.Top - 2 &&
            r.Top < area.Top + Math.Min(270 * scale, area.Height * .55) &&
            r.Right <= area.Right + 2 && r.Height >= 28 * scale;
    }
    private static bool SameCardWithGutter(Rectangle card, Rectangle parent, double scale) {
        int tolerance = Math.Max(2, (int)Math.Ceiling(scale));
        int gutter = parent.Right - card.Right;
        return !parent.IsEmpty && Math.Abs(card.Left - parent.Left) <= tolerance &&
            Math.Abs(card.Top - parent.Top) <= tolerance && Math.Abs(card.Bottom - parent.Bottom) <= tolerance &&
            gutter >= 2 * scale && gutter <= 30 * scale;
    }
    private AutomationElement Discover(IntPtr window, Rectangle area, double scale) {
        var root = AutomationElement.FromHandle(window);
        var walker = TreeWalker.RawViewWalker;
        var ancestors = new Dictionary<Rectangle, string>();
        AutomationElement common = null;
        long smallest = long.MaxValue;
        foreach (AutomationElement header in root.FindAll(TreeScope.Descendants, headingFilter)) {
            var headerRect = Bounds(header);
            if (headerRect.IsEmpty || headerRect.Left + headerRect.Width / 2 < area.Left + area.Width * .5 ||
                !headerRect.IntersectsWith(area) || header.Current.IsOffscreen) continue;
            var label = header.Current.Name;
            var child = walker.GetParent(header);
            for (int level = 0; level < 7 && child != null; level++) {
                var bounds = Bounds(child);
                if (bounds.Width > area.Width * .65) break;
                var parent = walker.GetParent(child);
                if (parent != null && InRail(bounds, area, scale)) {
                    // A header row and its body share a width. The full card has a
                    // separate outer group with the same edges plus the right gutter.
                    if (SameCardWithGutter(bounds, Bounds(parent), scale)) return child;
                    string previous;
                    long size = (long)bounds.Width * bounds.Height;
                    if (ancestors.TryGetValue(bounds, out previous) && previous != label && size < smallest) {
                        common = child;
                        smallest = size;
                    } else if (previous == null) ancestors[bounds] = label;
                }
                child = parent;
            }
        }
        return common;
    }
    internal void Reset() {
        host = IntPtr.Zero;
        panel = null;
        nextDiscovery = DateTime.MinValue;
    }
    internal Rectangle? Measure(IntPtr window, Rectangle area, int dpi) {
        if (host != window) { Reset(); host = window; }
        var now = DateTime.UtcNow;
        double scale = dpi / 96.0;
        if (panel != null && now < nextDiscovery && !panel.Current.IsOffscreen) {
            var current = Bounds(panel);
            if (InRail(current, area, scale)) return current;
        } else if (panel == null && now < nextDiscovery) return null;
        panel = Discover(window, area, scale);
        nextDiscovery = now.AddSeconds(panel == null ? 1 : 8);
        if (panel == null || panel.Current.IsOffscreen) return null;
        var found = Bounds(panel);
        return InRail(found, area, scale) ? (Rectangle?)found : null;
    }
}

// UI Automation calls run serially on their own MTA thread. A slow or stale
// provider cannot block painting, mouse pass-through, or a switch to another app.
internal sealed class SourcesPanelMonitor : IDisposable {
    private readonly object gate = new object();
    private readonly AutoResetEvent changed = new AutoResetEvent(false);
    private readonly Action viewChanged;
    private IntPtr host;
    private Rectangle client;
    private int dpi, revision;
    private bool stopped, checkedOnce, missing;
    private DateTime lastGood, lastViewCheck;
    private ChatSurface lastView;
    private Rectangle? relative;

    internal SourcesPanelMonitor(Action viewChanged = null) {
        this.viewChanged = viewChanged;
        var reader = new Thread(Run) { IsBackground = true, Name = "Codex quota panel geometry" };
        reader.SetApartmentState(ApartmentState.MTA);
        reader.Start();
    }
    internal Rectangle? Read(IntPtr window, Rectangle area, int windowDpi, out string mode, out ChatSurface view) {
        lock (gate) {
            var now = DateTime.UtcNow;
            if (host != window || area != client || windowDpi != dpi) {
                if (host != window || area.Size != client.Size || windowDpi != dpi) {
                    relative = null; checkedOnce = false; missing = false; lastView = ChatSurface.Unknown;
                    lastViewCheck = DateTime.MinValue;
                }
                host = window; client = area; dpi = windowDpi; revision++;
                changed.Set();
            }
            view = lastView == ChatSurface.Conversation && now - lastViewCheck > TimeSpan.FromSeconds(2) ?
                ChatSurface.Unknown : lastView;
            if (view != ChatSurface.Conversation) { mode = "pending"; return null; }
            if (relative.HasValue && now - lastGood < TimeSpan.FromSeconds(2)) {
                var result = relative.Value;
                result.Offset(area.Location);
                mode = missing ? "last-known" : "accessibility";
                return result;
            }
            mode = checkedOnce ? "calibrated" : "pending";
            return null;
        }
    }
    private void Run() {
        var finder = new SourcesPanelLocator();
        var surfaces = new ChatSurfaceReader();
        try {
            while (true) {
                IntPtr window;
                Rectangle area;
                int windowDpi, generation;
                lock (gate) {
                    if (stopped) return;
                    window = host; area = client; windowDpi = dpi; generation = revision;
                }
                if (window == IntPtr.Zero) { finder.Reset(); changed.WaitOne(); continue; }
                Rectangle? result = null;
                var view = ChatSurface.Unknown;
                try {
                    view = surfaces.Inspect(window, area, windowDpi);
                    if (view == ChatSurface.Conversation) result = finder.Measure(window, area, windowDpi);
                    else finder.Reset();
                }
                catch (ElementNotAvailableException) { finder.Reset(); }
                catch (InvalidOperationException) { finder.Reset(); }
                catch (COMException) { finder.Reset(); }
                catch (UnauthorizedAccessException) { finder.Reset(); }
                catch (ArgumentException) { finder.Reset(); }
                catch (TimeoutException) { finder.Reset(); }
                bool notify = false;
                lock (gate) {
                    if (stopped) return;
                    if (generation == revision && area == Desktop.ClientArea(window)) {
                        notify = view != lastView;
                        lastView = view; lastViewCheck = DateTime.UtcNow;
                        checkedOnce = view == ChatSurface.Conversation; missing = !result.HasValue;
                        if (!checkedOnce) relative = null;
                        if (result.HasValue) {
                            var r = result.Value;
                            r.Offset(-area.X, -area.Y);
                            relative = r; lastGood = DateTime.UtcNow;
                        }
                    }
                }
                if (notify && viewChanged != null) viewChanged();
                changed.WaitOne(250);
            }
        } finally { changed.Dispose(); }
    }
    public void Dispose() {
        lock (gate) {
            if (stopped) return;
            stopped = true;
            changed.Set();
        }
    }
}
