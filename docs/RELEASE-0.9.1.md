# Codex Gemini Relay v0.9.1

## 用自然语言指定这次由谁执行

在已开启 agy 接待的聊天里，直接告诉 agy 哪项任务由它完成。agy 根据当前消息判断分工，插件将选择绑定到本次请求。下一轮仍按聊天原有设置执行。单次指派不会开启持续全量执行，也不会改变文件权限和工具审批。

- 修复了有效指派被报成“回复格式无法识别”的问题。指派依据不匹配、未确认转交给 Codex 的步骤、模式限制和回执格式错误会分别提示。在 **订阅额度 → 查看本聊天最近回执** 可以复制脱敏诊断。
- 正常指派沿用一次接单判断。旧会话仍返回引用原句的指派，或 agy 要把具体步骤交给 Codex 时，会用独立的只读会话核对完整用户要求。
- 修复了原生操作回复中缺少 `ticket` 字段导致首次续接失败的问题。保留原有 `workId`，继续检查同一操作的单次授权。
- 更新不会重新执行失败的任务。若旧回执显示已有操作，请先核对产物。若未开始执行，在原聊天发一条新的任务消息即可。

配套 Hooks 保持 0.8.2。已审阅该版本的用户无需重新确认。Windows 旧连接空闲后会在下一次调用时检查新版，可通过 `agy_status.workerVersion` 核对。

## English

Choose who should handle the current task in your own words. agy interprets the request. The relay binds the choice to this message and preserves host approvals and chat defaults. An isolated, read-only check covers legacy quotes and requests to delegate a specific step back to Codex.

Receipts now distinguish assignment problems, handoff restrictions, mode conflicts and malformed output. Native work items provide the required `ticket` alongside `workId`. Updating never replays an earlier task. The companion remains at 0.8.2 and retains existing approvals.

Windows x64 SHA-256 (unchanged unsigned executable) `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
