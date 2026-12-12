# Codex Gemini Relay v0.6.0

## Windows 托盘和独立窗口

- 在任务栏右下角或 **∧** 中找到 **Codex Gemini Relay · 订阅额度**。左键临时查看额度，右键直接「检查更新」。即使卡片定位失败或意外退出，运行中的托盘也能打开更新窗口。
- 右键选择「切换到独立窗口」。标题行保留「订阅额度」、时间、问号、更新和 ×。拖动标题移动窗口，拖动左右边缘调整宽度，点 × 收回托盘。选择「恢复吸附」可切回原界面。
- 在「窗口设置…」选择「随 Codex 启停」或「登录后常驻」，还可置顶、记住位置或恢复默认位置。新安装默认吸附并随 Codex 启停。已有的受管登录启动项会迁移并保留常驻。
- 聊天识别优先处理当前前台聊天。新聊天登记、改名和切换可触发重查。项目 Hooks 单独核验。独立窗口沿用原聊天的两个开关，遇到同名或身份不确定时保留保护。也可以在原输入框使用 `/agy` 或 `/agyoff`。

从旧卡片点 **更新 → 安装 0.6.0**，完成后在 Codex 选择 **文件 → 新建窗口**。如果托盘和卡片都未启动，可双击原安装目录中的 `Update.cmd`。升级保留现有聊天设置，Hooks 的信任仍由用户决定。

## English

The Windows tray now runs independently of the quota card. Left-click for a temporary view or right-click to check for updates, switch to a standalone window, open settings or exit. Drag the title to move the window. Click × to return it to the tray. New installations follow Codex by default. Existing managed Windows sign-in shortcuts migrate automatically.

Chat recognition prioritizes the foreground window and checks project hooks separately. The two switches remain tied to the verified chat. Quotas and updates are still available when chat controls are unavailable.

Install 0.6.0 from the old card, then open **File → New Window** in Codex. If the tray and card are unavailable, use `Update.cmd` in the original installation folder. The tray and floating card are Windows features.
