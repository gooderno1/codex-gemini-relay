# Codex Gemini Relay v0.8.4

## 看图过多后，可以在原聊天继续

当请求里的图片等媒体超过 agy 的上限时，聊天会说明限制和中断情况。已记录的操作可能生效，插件不会自动重跑。下一条消息会启用新的 agy 会话，保留原 Codex 聊天和接待设置。上轮是否完成，请先核对实际结果。

- 更新后选择 **文件 → 新建窗口**，再打开原聊天。如果旧版近两轮都报无法识别答复，新版会在下一次接单时换用新的 agy 会话。无需删除历史或重新开启接待。
- 续接时按需获取历史图片。插件每次回放最多传输 16 MiB 图片，超过预算的图片会标明未传输。agy 自行读取扫描件或图片仍可能触及 CLI 的媒体上限。
- 独立的「agy 接待 Hooks」保持 0.8.1，原有启用和审阅状态不变。

Windows 实测触发 24 MiB 限制后，原聊天仅显示一条错误消息。后两条消息均正常回复，第一条中的校验码也能找回。另用合成 PPT 验证了两轮只读核对。

## English

The plugin recognizes media-limit warnings even when the CLI reports a normal end of turn. It delivers one error receipt and starts a new agy session on the next input in the same Codex chat. Previous operations are never replayed automatically. After updating, use **File → New Window** and reopen the chat. Two consecutive legacy format failures also qualify for recovery.

Previous images are fetched on demand when resuming. Each history replay has a 16 MiB image budget. The CLI still enforces its own limit on media opened by its tools. The hook companion stays at 0.8.1.

Windows x64 SHA-256 (unchanged unsigned executable) `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
