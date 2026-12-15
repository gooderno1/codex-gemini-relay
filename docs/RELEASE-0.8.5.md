# Codex Gemini Relay v0.8.5

## 已打开的 Windows 聊天也能用上超限恢复

有些聊天在升级前就已连接，更新后仍会启动旧版服务。这会让 0.8.4 的图片超限提示和恢复机制无法生效。现在，旧连接空闲后会在下次调用时核对已安装的兼容补丁。正在执行的任务保持原样，插件不会重放操作。

- 在原聊天继续发送消息即可。查看 `agy_status` 的 `workerVersion` 可确认实际处理请求的服务版本。初次连接时登记的版本可能仍为旧版。
- 如果版本没有切换，请先等当前任务结束。安装文件不完整、工具协议不兼容或系统不允许检查旧连接时，完全退出并重新打开 Codex 再核对。
- 安装器会为仍在运行且通过校验的 0.8.3 和 0.8.4 服务备份旧入口，再加入升级检查。独立 Hooks 保持 0.8.1，已有信任设置不变。

Windows 实测保留升级前的连接，跨两次升级检查实际服务版本。另用真实 agy 通过旧入口触发 24 MiB 限制，下一条消息在新会话找回了原校验码，第三条消息继续正常回复。

## English

An already open Windows chat could keep launching an older server after installation. Compatible patch updates now take effect on the next worker start after the connection goes idle. Check `agy_status.workerVersion` for the running version. The installer backs up verified 0.8.3 and 0.8.4 entry files before enabling this behavior. The hook companion remains at 0.8.1.

Windows x64 SHA-256 (unchanged unsigned executable) `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
