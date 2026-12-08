using System;
using System.Drawing;
using System.Linq;
using System.Windows.Automation;

internal enum ChatSurface { Unknown, Conversation, RightPanel, ImagePreview }

// Only the chat header's tabs switch and the image viewer's own controls are
// relevant. Inline images and the independent Summary/left navigation switches
// can all be present in an ordinary conversation.
internal sealed class ChatSurfaceReader {
    private static readonly string[] ShowTabs = { "显示标签页", "顯示分頁", "Show tabs" };
    private static readonly string[] HideTabs = { "隐藏标签页", "隱藏分頁", "Hide tabs" };
    private static readonly string[] CloseImage = {
        "关闭图片预览", "关闭图像预览", "關閉圖片預覽", "關閉圖像預覽", "Close image preview"
    };
    private static readonly string[] ImageDialog = { "图片预览", "图像预览", "圖片預覽", "圖像預覽", "Image preview" };
    private readonly CacheRequest cache = new CacheRequest { AutomationElementMode = AutomationElementMode.None };
    private readonly Condition signals;

    private static Condition Names(string[] names) {
        return new OrCondition(names.Select(name => (Condition)new PropertyCondition(AutomationElement.NameProperty, name)).ToArray());
    }
    private static Condition TypeIs(ControlType type) { return new PropertyCondition(AutomationElement.ControlTypeProperty, type); }
    internal ChatSurfaceReader() {
        signals = new OrCondition(
            new AndCondition(new OrCondition(TypeIs(ControlType.Button), TypeIs(ControlType.CheckBox)),
                Names(ShowTabs.Concat(HideTabs).Concat(CloseImage).ToArray())),
            new AndCondition(new OrCondition(TypeIs(ControlType.Window), TypeIs(ControlType.Pane), TypeIs(ControlType.Group)), Names(ImageDialog)));
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.Add(TogglePattern.ToggleStateProperty);
    }
    internal ChatSurface Inspect(IntPtr window, Rectangle area, int dpi) {
        var root = AutomationElement.FromHandle(window);
        if (root == null) return ChatSurface.Unknown;
        var view = ChatSurface.Unknown;
        using (cache.Activate()) {
            foreach (AutomationElement element in root.FindAll(TreeScope.Descendants, signals)) {
                var info = element.Cached;
                var r = info.BoundingRectangle;
                if (info.IsOffscreen || r.IsEmpty || r.Width <= 0 || r.Height <= 0 ||
                    r.Bottom <= area.Top || r.Top >= area.Bottom || r.Right <= area.Left || r.Left >= area.Right) continue;
                string name = info.Name;
                if (CloseImage.Contains(name)) return ChatSurface.ImagePreview;
                if (ImageDialog.Contains(name)) {
                    if (r.Width >= area.Width * .35 && r.Height >= area.Height * .35) return ChatSurface.ImagePreview;
                    continue;
                }
                if (r.Top > area.Top + 120 * dpi / 96.0 || r.Top < area.Top - 2) continue;
                var state = element.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true);
                if (HideTabs.Contains(name) || Equals(state, ToggleState.On)) view = ChatSurface.RightPanel;
                else if (view == ChatSurface.Unknown && (Equals(state, ToggleState.Off) || state == AutomationElement.NotSupported))
                    view = ChatSurface.Conversation;
            }
        }
        return view;
    }
}
