# Codex Gemini Relay v1.0.4

## Mac 看板翻页时保持吸附

- 设置、更新和帮助在原来的卡片内打开。切换页面时保持右侧卡片的对齐方式和 12 点间距，返回按钮始终在顶部。
- 看板按实际内容调整高度。展开 Hooks、切换额度摘要、加载更新结果时只移动底边。内容超过可用高度时可滚动查看。独立窗口返回首页后保留原尺寸和位置。
- 首页使用单层背景、细分隔线和中性分组，减少大面积彩色底纹。刷新图标旁显示上次刷新时间。刷新频率和时区说明移至帮助和悬停提示，仍按本地时区显示重置时间，首页约每两分钟自动刷新一次。
- 设置页在选择独立窗口后显示置顶、记住位置和恢复默认位置。点取消会放弃草稿。更新页集中展示当前看板、当前插件和最新正式版，保留三项 Hooks 状态与安装操作。

## 安装

从看板打开「更新」安装 v1.0.4，完成后点「重新启动看板」。也可在安装目录运行 `node scripts/update.mjs`，再运行 `node scripts/install-mac.mjs restart`。独立 Hooks 保持 1.0.0，已就绪的项目无需重新审阅。

## 验收

在 Mac 图形桌面运行 `node scripts/verify-mac-dock.mjs`。隔离测试驱动真实 AppKit 面板和模拟宿主，覆盖 300 点与 188 点宽度、四页导航、长内容滚动、异步内容增减、焦点恢复、移动缩放和独立窗口偏好。对已安装的看板运行 `node scripts/verify-mac-dock.mjs --live`，可以查看当前页的实际高度、卡片间距和两侧偏差。

## English

The Mac board keeps its position when you open settings, updates or help. Its height adapts to the content, with scrolling for longer pages. Quota rows use neutral colors and the refresh explanation has moved to help and tooltips. Restart the board after updating.
