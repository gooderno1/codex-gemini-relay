# Codex Gemini Relay v0.8.2

## 恢复编辑重发后的文件读取

中断一条消息、编辑后重新发送，Codex 有时会为原聊天生成带额外标识的会话记录。旧版无法识别这种文件名。即使已经打开「agy 全量执行」，agy 也可能提示没有本地工具。

本版支持两种文件名，仍逐轮核对聊天、工作目录和权限。无法确认权限时，本地工具继续关闭，插件会将具体原因交给 agy 说明。不会沿用旧回合的权限或自动转交 Codex。

## 升级与验证

- 本版只更新主插件。「agy 接待 Hooks」保留 0.8.1，三项已就绪时无需重新审阅。更新后可在 Codex 选择 **文件 → 新建窗口**，打开原聊天并重新提交需要读文件的任务。
- 在 Windows 上中断并编辑重发后，agy 通过本机终端连续两轮读取两份合成 PPT。第二轮替换了文件内容，两轮共 8 个随机编号全部核对正确，读取前后文件哈希一致。

## English

Full execution now recognizes the revised session file that Codex can create when you edit and resubmit an interrupted message. The plugin still checks the current chat, active turn, project and permissions. If a check fails, agy receives the specific reason and local tools remain disabled.

Only the main plugin changes. The hook companion stays at 0.8.1. After updating, open **File → New Window** in Codex and reopen the original chat. The Windows regression test read two synthetic presentations twice, including fresh content on the follow-up. All eight values matched and both reads preserved the files.

Windows x64 SHA-256 (unchanged unsigned executable) `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
