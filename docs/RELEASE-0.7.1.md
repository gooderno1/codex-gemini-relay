# Codex Gemini Relay v0.7.1

## Windows 独立额度卡

- **恢复吸附**。在独立卡上点 **独立 ⌄ → 吸附在 Codex 内**，也可以在托盘右键菜单点 **恢复吸附**，或在窗口设置中选吸附并保存。三个入口都检查同一个 Codex 窗口。右侧栏、图片预览或空间不足阻止吸附时，保留独立窗口并提示原因。
- **识别聊天**。点击或拖动独立卡后，卡片继续读取所选聊天。其他应用在前台时，开关只读。多窗口时请先切到目标聊天。操作开关会再次核对前台聊天。
- **保持可见**。未开启置顶时，独立卡也会显示在当前 Codex 窗口之上。其他应用仍可正常盖住它。点 × 收回托盘，左键点托盘图标可重新打开。

在额度卡点 **更新**，或在原安装目录运行 `node scripts/update.mjs`。更新后可通过 **文件 → 新建窗口** 加载新版插件。如提示审阅 Hooks，请在 **设置 → Hooks** 核对 agy 的三项设置。

## English

The standalone Windows card keeps the selected chat visible when it takes focus. Dock again from the card, tray or settings. The card stays above the active Codex window with global pinning off. Chat switches are read-only while another application has focus. A switch click rechecks the foreground chat.

The included Windows x64 executable is unsigned. Its SHA-256 is `189D66716B11A424B4A75F677F9C1279CFB86F711581BFC4E0450364EDEBC441`.
