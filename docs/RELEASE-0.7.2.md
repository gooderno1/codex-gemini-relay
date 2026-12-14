# Codex Gemini Relay v0.7.2

## 从吸附切换到独立

在额度卡上点 **吸附 ⌄ → 独立窗口**，或打开 **窗口设置 → 独立窗口 → 保存**。菜单打开时保留吸附卡，独立窗口画好第一帧后再撤下原卡片。切换前发出的聊天检查不会再清空独立窗口的聊天状态。要切回来，可以在卡片菜单、窗口设置或托盘菜单选择吸附。

## 蓝绿双环图标

独立窗口、任务栏、托盘、设置和更新窗口使用同一套产品图标。独立窗口按显示器缩放比例选择图标大小。插件清单也已配置彩色双环。

发布附件含透明主图、黑白图标、深浅底横版、Windows ICO、16 个尺寸的 PNG 和使用说明。详见[图标规范](https://github.com/gooderno1/codex-gemini-relay/blob/v0.7.2/docs/brand/README.md)。

在额度卡点 **更新**，或在原安装目录运行 `node scripts/update.mjs`。更新后可通过 **文件 → 新建窗口** 加载新版插件。如提示审阅 Hooks，请在 **设置 → Hooks** 核对 agy 的三项设置。

## English

The docked quota card stays visible through the display menu or settings until the standalone window paints its first frame. A late result from a docked chat scan can no longer clear the standalone card's chat state.

The standalone window, taskbar, tray, settings and updater share the blue and teal rings. The attached brand kit contains transparent artwork, monochrome variants, light and dark background lockups, a Windows ICO and 16 PNG sizes.

The included Windows x64 executable is unsigned. Its SHA-256 is `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
