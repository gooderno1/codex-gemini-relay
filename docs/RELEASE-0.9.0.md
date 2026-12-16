# Codex Gemini Relay v0.9.0

## 多图先分批，异常恢复时保护已完成的工作

- 同一 agy 会话按图片内容去重，优先传本轮新图。历史图片按需读取。插件按已传字节预留空间，必要时提前换会话或分批只读核验。Windows 在权限允许时先给大图预览，需要看清文字和数字时可再查原图。
- 处理文档时优先提取原生文字。允许 agy 执行命令时，可按原审批流程使用本机 Python 3.9+ 读取 DOCX、PPTX，读取 PDF 文字层还需要已有的 pypdf。不会自动安装依赖。扫描页会标明需要识别。
- 如果 agy 仍明确报告媒体超限，插件只在任务与权限仍有效、尚未发生工具操作或权限请求等安全条件下换会话恢复一次。已经开始操作、处于验收阶段或恢复仍失败时，回执会说明已知进度。请先核对结果，再在原聊天继续。Codex 历史会保留。
- 简单问答可以接收清晰的纯文字。需要修复格式时，独立会话只能整理原文。已返回的回执可重复读取。普通短句末尾单个换行不会再触发差异提醒，逐字要求、命令、代码及实质差异仍严格核对。
- 在聊天中打开 **订阅额度 → 查看本聊天最近回执**，可以复制原文或单独复制脱敏诊断。原文可能包含业务资料，排障时建议只分享诊断。

**升级后请审阅 Hooks。** 本版主插件为 0.9.0，配套 agy 接待 Hooks 为 0.8.2。更新后选「文件 → 新建窗口」，在「设置 → Hooks」审阅三项。Windows 旧连接可在空闲后切换，用 `agy_status.workerVersion` 核对实际版本。仍然显示旧版时，等任务结束后完全退出并重开 Codex。

Windows 使用真实 Codex 和 agy 完成九轮对话、三图识别和追问。另将传图预算调低以验证分批。故障测试在一次性副本注入超限和格式异常，命令及文件写入均为真实操作。两次授权写入共两行，六次重复接单或交验均读取已有回执。插件无法精确统计 agy 自行打开的所有媒体，保留超限提示和恢复入口。

## English

The relay now tracks media per session, fetches earlier images on demand and checks large sets in read-only batches. Windows can send previews when permissions allow. Document tasks prioritize existing text. A media error can trigger one fresh-session retry before tool or approval activity. Once actions may have occurred, check the recorded outcome before requesting further work. Formatting repair runs separately without execution access.

Open **订阅额度 → 查看本聊天最近回执** inside the chat to copy the original reply or sanitized diagnostics. After updating, open a new Codex window and review all three Hooks in Settings. The companion is now 0.8.2.

Windows checks used real conversations, images and file writes. Injected errors and six repeated calls left exactly two lines for two authorized appends. The relay cannot measure every image opened internally by agy.

Windows x64 SHA-256 (unchanged unsigned executable) `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
