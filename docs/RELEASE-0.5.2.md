# Codex Gemini Relay 0.5.2

**修复从 0.4.4 更新时提示「Use Node.js 24+ with node:sqlite」的问题。**

1. 在原更新窗口点「重新检查」，再点「安装 0.5.2」。即使上次已下载 0.5.1，也可以直接重试，无需卸载。
2. 如果仍提示 Node 版本过低或 SQLite 不可用，请安装带内置 SQLite 的 Node.js 24 LTS，双击原安装目录的 `Update.cmd`。
3. 看到「已更新至 0.5.2」后，在 Codex 选择「文件 → 新建窗口」。如有待审阅的 agy Hooks，请在设置中逐项确认。

安装器支持带内置 SQLite 的 Node.js 22.x（从 22.13 起）或 23.4 及以上。安装与更新不再依赖 npm，仍会运行全套测试。

## English

If the 0.4.4 update dialog rejected a working Node installation, select **重新检查** and then **安装 0.5.2**. Retry in the original checkout even if it already downloaded 0.5.1. If the runtime is too old or SQLite is unavailable, install Node.js 24 LTS and run `Update.cmd` from the installation folder. Open a new Codex window and review any pending agy hooks.

The installer checks SQLite with an in-memory query and runs the full suite directly with Node. Supported runtimes include 22.x from 22.13 and 23.4 or later with built-in SQLite.
