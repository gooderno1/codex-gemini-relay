# Codex Gemini Relay v0.8.1

## 多轮对话只交付一次最终结果

- 修复长回复在同一轮重复显示的问题。即使 Codex 单独保存了记忆引用，或在 Markdown 标题后加了空行，也不会触发全文重发。
- 如果显示的内容与 agy 回执有实质差异，插件会提示核对。只有确认缺少最终消息时，才尝试从缓存补取一次。未完成的交办仍需验收，下一轮提出相同问题仍会正常回答。

## 新聊天可以先开接待

在 Windows 上打开新聊天，额度卡确认草稿后就可以选 **首条起由 agy 接待** 和 **agy 全量执行**。首条消息发出前可以随时取消。选择只跟随当前草稿。多个窗口或同名项目导致草稿无法确认时，可在输入框使用 `/agy 任务`。

## 更新后检查 Hooks

本版同时更新主插件和接待 Hooks。请在 Codex 选择 **文件 → 新建窗口 → 设置 → Hooks**，审阅「agy 接待 Hooks」中标为待审阅的三项。已就绪的项目无需重复操作。自动接待需要三项均已就绪并已开启当前聊天的接待开关。

## English

A published final reply no longer triggers automatic reposts. Substantive differences produce a warning. Only a confirmed missing message can trigger one recovery from the cache. Pending work still needs review, and repeated questions in later turns are answered independently.

On Windows, select reception and optional full execution on an identified new draft before sending the first message. The choice follows that draft to its local chat. If the card cannot distinguish drafts, use `/agy <task>`.

This release updates the main plugin and hook companion. Open **File → New Window → Settings → Hooks** and review pending entries under **agy 接待 Hooks**. All three hooks must be ready for automatic reception.

The unsigned Windows x64 executable is unchanged. SHA-256 is `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
