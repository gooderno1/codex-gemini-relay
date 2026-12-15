# Codex Gemini Relay v0.8.3

## Windows 更新后，原聊天仍能调用 agy

之前，Codex 升级插件时会清理旧版本目录。已打开的聊天仍能列出工具，但在空闲后再次调用时找不到服务文件，出现 `Transport closed`。

从本版起，Windows 安装器把每个版本的服务、页面与依赖一起保存在本机运行目录。已打开的连接继续使用原来的文件，新连接使用新版。安装器还会为本账户中仍在运行的 0.7.0 至 0.8.2 旧入口补回缺失的启动文件。已存在的目录保持原样。

- 使用额度卡的「更新」或在原安装目录运行 `node scripts/update.mjs`。打开 **文件 → 新建窗口** 可加载新版。本次仅更新主插件，独立的「agy 接待 Hooks」保持 0.8.1，已就绪时无需重新审阅。
- 已断开的连接需要 Codex 重新建立。如果原聊天仍报错，等其他任务完成后完全退出并重新打开 Codex。插件不会自动重放失败的任务，重新发送前请先核对上次执行结果。
- 在 Windows 上使用真实旧版安装器连续升级两次。原连接和两条新版连接在空闲后均能读取两个页面并调用状态工具。另用个人订阅在一次性聊天中完成两轮合成 PPT 只读核对。

## English

Windows connections now retain a verified copy of the worker and its resources across plugin updates. The installer also restores missing launch files for detected legacy bridges still running in the same profile. The hook companion stays at 0.8.1.

If a connection already closed and the error persists, let other tasks finish, quit Codex completely and reopen the chat. Check the previous result before resubmitting. The plugin never replays the failed request automatically.

Windows x64 SHA-256 (unchanged unsigned executable) `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
